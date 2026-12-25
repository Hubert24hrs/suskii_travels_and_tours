import { Inject, Injectable, Logger } from '@nestjs/common';
import type { Redis } from 'ioredis';

import {
  fromWire,
  money,
  type ContactDetails,
  type Gender,
  type MealRequest,
  type PassengerTitle,
} from '@suskii/shared';

import { AuditService } from '../audit/audit.service';
import { APP_CONFIG, type AppConfig } from '../config/config';
import { customerIpContext } from '../crypto/encryption-contexts';
import { FieldEncryption } from '../crypto/field-encryption';
import { randomToken } from '../crypto/random';
import { documentDateTime, documentMoney } from '../documents/booking-pdf';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../infra/prisma.service';
import { REDIS } from '../infra/redis';
import { EmailProvider } from '../notifications/email';
import { bookingConfirmedTemplate } from '../notifications/templates';
import { SupplierRunner } from '../search/supplier-runner';
import {
  CircuitOpenError,
  OfferUnavailableError,
  SupplierAmbiguousError,
  SupplierError,
  SupplierRequestError,
  SupplierTimeoutError,
  SupplierUnavailableError,
} from '../suppliers/supplier.errors';
import type { FlightSupplier, HotelSupplier, SupplierPassenger } from '../suppliers/supplier.types';
import { FLIGHT_SUPPLIERS, HOTEL_SUPPLIERS } from '../suppliers/suppliers.module';

import { BookingDocumentsService } from './booking-documents.service';
import { BookingNotifications } from './booking-notifications';
import {
  itemPayload,
  itemServices,
  type BookingItemRecord,
  type BookingRecord,
} from './booking-presenter';
import {
  bookedRate,
  isInhouse,
  isSeat,
  type ItemPayload,
  type SupplierItemPayload,
} from './booking-pricing';
import { InhouseFulfilment } from './inhouse-fulfilment';
import { inhouseSummary } from './inhouse-presenter';
import { BookingTransitions, SYSTEM_ACTOR } from './booking-transitions';
import { BookingsService, passportContext } from './bookings.service';
import { bookingUrl } from './booking-urls';
import { RefundsService } from './refunds.service';
import { FlightStatusService } from './flight-status.service';
import { ScheduleChangesService } from './schedule-changes.service';
import { ticketingAttempts } from '../telemetry/metrics';

export type TicketingOutcome = 'confirmed' | 'retrying' | 'exhausted' | 'skipped';

const LOCK_TTL_MS = 5 * 60_000;
/** PAID bookings are normally ticketed right after the webhook; the worker picks up stragglers. */
const PAID_PICKUP_AFTER_MS = 60_000;
/** A TICKETING booking without a retry time and untouched this long lost its worker mid-attempt. */
const STALLED_AFTER_MS = 10 * 60_000;
/** A sweep starts no new attempt after this long (one attempt can still take a booking timeout). */
const SWEEP_BUDGET_MS = 20_000;

const RELEASE_LOCK = `if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end`;

/** Reason codes for the audit log; never supplier messages (they can echo passenger data). */
function failureReason(error: unknown): string {
  if (error instanceof CircuitOpenError) return 'circuit_open';
  if (error instanceof SupplierAmbiguousError) return 'unconfirmed';
  if (error instanceof SupplierTimeoutError) return 'timeout';
  if (error instanceof SupplierUnavailableError) return 'supplier_unavailable';
  if (error instanceof OfferUnavailableError) return 'offer_unavailable';
  if (error instanceof SupplierRequestError) return 'supplier_rejected';
  return 'internal_error';
}

/**
 * Whether a failed supplier booking may be tried again, and the reason to record. A failure
 * that may have booked anyway (a timeout, an unconfirmed answer, an internal error) is retried
 * only for suppliers that dedupe on the idempotency key; otherwise it goes to review.
 */
export function ticketingFailure(
  error: unknown,
  idempotentBooking: boolean | undefined,
): { retryable: boolean; reason: string; mayHaveBooked: boolean } {
  const transient = error instanceof SupplierUnavailableError || error instanceof CircuitOpenError;
  const ambiguous =
    error instanceof SupplierTimeoutError ||
    error instanceof SupplierAmbiguousError ||
    !(error instanceof SupplierError);
  const retryable = transient || (ambiguous && idempotentBooking === true);
  const reason =
    ambiguous && !retryable ? `${failureReason(error)}_needs_review` : failureReason(error);
  return { retryable, reason, mayHaveBooked: ambiguous };
}

/**
 * Books paid bookings with the supplier (ADR-014 step 5). The booking item id is the supplier
 * idempotency key, so a retry can never issue twice. Transient failures retry with exponential
 * backoff (1, 2, 4, 8, 16 minutes); definitive failures, an exhausted budget, or an ambiguous
 * failure with a supplier that cannot retry safely move the booking to REFUND_PENDING.
 */
@Injectable()
export class TicketingService {
  private readonly logger = new Logger(TicketingService.name);

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(FLIGHT_SUPPLIERS) private readonly flightSuppliers: FlightSupplier[],
    @Inject(HOTEL_SUPPLIERS) private readonly hotelSuppliers: HotelSupplier[],
    private readonly prisma: PrismaService,
    private readonly runner: SupplierRunner,
    private readonly encryption: FieldEncryption,
    private readonly bookings: BookingsService,
    private readonly transitions: BookingTransitions,
    private readonly audit: AuditService,
    private readonly documents: BookingDocumentsService,
    private readonly email: EmailProvider,
    private readonly refunds: RefundsService,
    private readonly notifications: BookingNotifications,
    private readonly fulfilment: InhouseFulfilment,
    private readonly scheduleChanges: ScheduleChangesService,
    private readonly flightStatus: FlightStatusService,
  ) {}

  /** One ticketing attempt for a booking, if it is due. Safe to call concurrently. */
  async process(bookingId: string, now = new Date()): Promise<TicketingOutcome> {
    const key = `lock:booking-ticketing:${bookingId}`;
    const token = randomToken(16);
    const acquired = await this.redis.set(key, token, 'PX', LOCK_TTL_MS, 'NX');
    if (acquired !== 'OK') return 'skipped';
    try {
      const outcome = await this.attempt(bookingId, now);
      if (outcome !== 'skipped') ticketingAttempts.add(1, { outcome });
      return outcome;
    } finally {
      await this.redis.eval(RELEASE_LOCK, 1, key, token);
    }
  }

  /** Every booking due for a (re)try; used by the worker every minute. */
  async processDue(now = new Date()): Promise<Record<TicketingOutcome | 'attempted', number>> {
    const due = await this.prisma.booking.findMany({
      where: {
        OR: [
          {
            status: 'PAID',
            updatedAt: { lt: new Date(now.getTime() - PAID_PICKUP_AFTER_MS) },
            // Held by a payment risk review until staff decide (ADR-040).
            riskReviews: { none: { status: 'open' } },
          },
          { status: 'TICKETING', nextTicketingAt: { lte: now } },
          {
            status: 'TICKETING',
            nextTicketingAt: null,
            updatedAt: { lt: new Date(now.getTime() - STALLED_AFTER_MS) },
            // What a person books by hand is not stalled: it waits for them (ADR-104).
            vertical: { not: 'assisted' },
          },
        ],
      },
      select: { id: true },
      orderBy: { updatedAt: 'asc' },
      take: 20,
    });
    const counts = { attempted: 0, confirmed: 0, retrying: 0, exhausted: 0, skipped: 0 };
    // Keeps the worker's HTTP call bounded: what is left waits for the next sweep a minute later.
    const stopStartingAt = Date.now() + SWEEP_BUDGET_MS;
    for (const { id } of due) {
      if (Date.now() > stopStartingAt) break;
      const outcome = await this.process(id);
      counts[outcome] += 1;
      if (outcome !== 'skipped') counts.attempted += 1;
    }
    return counts;
  }

  private async attempt(bookingId: string, now: Date): Promise<TicketingOutcome> {
    let booking = await this.bookings.reload(bookingId);
    if (booking.status === 'PAID') {
      const held = await this.prisma.paymentRiskReview.count({
        where: { bookingId, status: 'open' },
      });
      if (held > 0) return 'skipped';
      const paid = booking;
      await this.prisma.$transaction((tx) =>
        this.transitions.apply(tx, paid, 'start_ticketing', SYSTEM_ACTOR),
      );
      booking = await this.bookings.reload(bookingId);
    }
    if (booking.status !== 'TICKETING') return 'skipped';
    if (booking.nextTicketingAt && booking.nextTicketingAt > now) return 'skipped';
    // An assisted booking is booked by a person (ADR-104): it stays here, paid and waiting,
    // until staff record the supplier's confirmation (`confirmByHand`) or that it could not
    // be booked (`abandon`). No attempt is counted for it.
    if (booking.items.some((item) => !item.bookedAt && itemPayload(item).kind === 'assisted')) {
      return 'skipped';
    }

    // An attempt that started and never recorded its end (a deploy, a crash) may have booked. A
    // supplier that dedupes on our key is asked again; any other would sell a second time or
    // refuse as "already used", so a person looks before anything is bought or refunded.
    const interrupted =
      booking.ticketingAttempts > 0 && booking.nextTicketingAt === null
        ? booking.items.find((item) => {
            const payload = itemPayload(item);
            // A held order is safe to pay again: its supplier says whether it was paid.
            return (
              !item.bookedAt &&
              !item.supplierOrderId &&
              !isInhouse(payload) &&
              !this.dedupesBookings(payload)
            );
          })
        : undefined;
    if (interrupted) {
      return this.failed(
        booking,
        interrupted,
        booking.ticketingAttempts,
        new SupplierAmbiguousError(interrupted.supplier, 'The last attempt never reported back'),
        now,
      );
    }

    const attempt = booking.ticketingAttempts + 1;
    await this.prisma.booking.update({
      where: { id: booking.id },
      data: { ticketingAttempts: attempt, nextTicketingAt: null },
    });
    const contact = this.bookings.contact(booking);
    for (const item of booking.items) {
      // Held items already carry the airline reference; `bookedAt` marks them ticketed.
      if (item.bookedAt) continue;
      const payload = itemPayload(item);
      // Our own products are fulfilled with the confirmation itself, below.
      if (isInhouse(payload)) continue;
      try {
        const result = await this.bookItem(booking, item, payload, contact);
        await this.prisma.bookingItem.update({
          where: { id: item.id },
          data: {
            supplierReference: result.reference,
            ticketNumbers: result.tickets ?? Prisma.DbNull,
            bookedAt: new Date(),
            // Booked: the checkout IP a supplier needed for this call has served its purpose.
            customerIpEncrypted: null,
            // The supplier's order, for cancellation later (ADR-064); held orders already have it.
            ...(result.orderId && !item.supplierOrderId ? { supplierOrderId: result.orderId } : {}),
            // Ticketed orders are then watched for airline schedule changes (ADR-065).
            ...(payload.kind === 'flight' && (result.orderId ?? item.supplierOrderId)
              ? { nextChangeCheckAt: this.scheduleChanges.firstCheckAt(item.supplier) }
              : {}),
            // Its live status is read from a day before each flight leaves (ADR-095).
            ...(payload.kind === 'flight'
              ? { nextStatusCheckAt: this.flightStatus.firstCheckAt(payload.offer.slices) }
              : {}),
          },
        });
      } catch (error) {
        return this.failed(booking, item, attempt, error, now);
      }
    }

    await this.prisma.$transaction(async (tx) => {
      for (const item of booking.items) {
        const payload = itemPayload(item);
        if (isInhouse(payload)) await this.fulfilment.fulfil(tx, booking, item, payload);
      }
      await this.transitions.apply(
        tx,
        { id: booking.id, status: 'TICKETING' },
        'ticketed',
        SYSTEM_ACTOR,
        {
          data: { confirmedAt: new Date(), nextTicketingAt: null },
        },
      );
    });
    await this.confirm(booking.id);
    return 'confirmed';
  }

  private async bookItem(
    booking: BookingRecord,
    item: BookingItemRecord,
    payload: SupplierItemPayload,
    contact: ContactDetails,
  ): Promise<{
    reference: string;
    tickets: { passengerIndex: number; number: string }[] | null;
    orderId?: string | undefined;
  }> {
    const timeout = this.config.SUPPLIER_BOOKING_TIMEOUT_MS;
    if (payload.kind === 'flight' && item.supplierOrderId) {
      // A held order (ADR-018): pay it instead of creating a new one.
      const supplier = this.flightSupplier(payload);
      const orderId = item.supplierOrderId;
      const result = await this.runner.call(
        'flights',
        supplier.name,
        'pay-held',
        (signal) =>
          supplier.payHeld(
            { orderId, price: payload.offer.price, idempotencyKey: item.id },
            signal,
          ),
        timeout,
      );
      return { reference: result.supplierReference, tickets: result.tickets };
    }
    if (payload.kind === 'flight') {
      const supplier = this.flightSupplier(payload);
      const passengers = this.supplierPassengers(booking);
      const result = await this.runner.call(
        'flights',
        supplier.name,
        'book',
        (signal) =>
          supplier.book(
            {
              offer: payload.offer,
              passengers,
              contact,
              services: itemServices(item)
                .filter((selection) => !isSeat(selection))
                .map(({ serviceId, passengerIndex, quantity }) => ({
                  serviceId,
                  passengerIndex,
                  quantity,
                })),
              // Chosen seats at the price the traveller paid for them (ADR-094).
              seats: itemServices(item)
                .filter(isSeat)
                .map(({ flight, designator, passengerIndex, price }) => ({
                  flight,
                  designator,
                  passengerIndex,
                  price: fromWire(price),
                })),
              idempotencyKey: item.id,
            },
            signal,
          ),
        timeout,
      );
      return {
        reference: result.supplierReference,
        tickets: result.tickets,
        orderId: result.orderId,
      };
    }
    const supplier = this.hotelSupplier(payload);
    const result = await this.runner.call(
      'hotels',
      supplier.name,
      'book',
      (signal) =>
        supplier.book(
          {
            hotel: payload.hotel,
            rate: bookedRate(payload),
            query: payload.query,
            guests: booking.passengers.map(({ givenNames, surname }) => ({ givenNames, surname })),
            contact,
            idempotencyKey: item.id,
            customerIp: item.customerIpEncrypted
              ? this.encryption.decrypt(item.customerIpEncrypted, customerIpContext(item.id))
              : null,
          },
          signal,
        ),
      timeout,
    );
    return { reference: result.confirmationNumber, tickets: null };
  }

  /** Passengers as suppliers need them, passports decrypted in memory only. */
  supplierPassengers(booking: BookingRecord): SupplierPassenger[] {
    return booking.passengers.map((passenger) => this.supplierPassenger(passenger));
  }

  private supplierPassenger(passenger: BookingRecord['passengers'][number]): SupplierPassenger {
    const date = (value: Date | null): string => value?.toISOString().slice(0, 10) ?? '';
    return {
      type: passenger.type,
      title: passenger.title as PassengerTitle,
      gender: passenger.gender as Gender,
      givenNames: passenger.givenNames,
      surname: passenger.surname,
      dateOfBirth: date(passenger.dateOfBirth),
      nationality: passenger.nationality ?? '',
      document:
        passenger.passportEncrypted && passenger.issuingCountry && passenger.documentExpiry
          ? {
              number: this.encryption.decrypt(
                passenger.passportEncrypted,
                passportContext('booking-passenger', passenger.id),
              ),
              issuingCountry: passenger.issuingCountry,
              expiryDate: date(passenger.documentExpiry),
            }
          : null,
      meal: (passenger.mealRequest as MealRequest | null) ?? null,
    };
  }

  /** Whether the supplier returns the first booking again for the same idempotency key. */
  private dedupesBookings(payload: ItemPayload): boolean {
    if (payload.kind === 'flight')
      return (
        this.flightSuppliers.find((s) => s.name === payload.offer.supplier)?.idempotentBooking ??
        false
      );
    if (payload.kind === 'hotel')
      return (
        this.hotelSuppliers.find((s) => s.name === payload.hotel.supplier)?.idempotentBooking ??
        false
      );
    return true;
  }

  private flightSupplier(payload: Extract<ItemPayload, { kind: 'flight' }>): FlightSupplier {
    const supplier = this.flightSuppliers.find((s) => s.name === payload.offer.supplier);
    if (!supplier) throw new SupplierRequestError(payload.offer.supplier, 'Supplier is disabled');
    return supplier;
  }

  private hotelSupplier(payload: Extract<ItemPayload, { kind: 'hotel' }>): HotelSupplier {
    const supplier = this.hotelSuppliers.find((s) => s.name === payload.hotel.supplier);
    if (!supplier) throw new SupplierRequestError(payload.hotel.supplier, 'Supplier is disabled');
    return supplier;
  }

  private async failed(
    booking: BookingRecord,
    item: BookingItemRecord,
    attempt: number,
    error: unknown,
    now: Date,
  ): Promise<TicketingOutcome> {
    const payload = itemPayload(item);
    const { retryable, reason, mayHaveBooked } = ticketingFailure(
      error,
      this.dedupesBookings(payload),
    );
    // One unclear attempt is enough: a later refusal ("already booked", "offer gone") or an
    // outage does not prove that the earlier attempt issued nothing.
    const unclear = booking.ticketingUnclear || mayHaveBooked;
    this.logger.warn({ bookingId: booking.id, attempt, reason }, 'ticketing attempt failed');

    if (retryable && attempt < this.config.TICKETING_MAX_ATTEMPTS) {
      const retryAt = new Date(now.getTime() + 2 ** (attempt - 1) * 60_000);
      await this.prisma.$transaction(async (tx) => {
        await tx.booking.update({
          where: { id: booking.id },
          data: { nextTicketingAt: retryAt, ticketingUnclear: unclear },
        });
        await this.audit.record(
          {
            action: 'booking.ticketing_failed',
            actorType: 'system',
            targetType: 'booking',
            targetId: booking.id,
            metadata: { attempt, reason, retryAt: retryAt.toISOString() },
          },
          tx,
        );
      });
      return 'retrying';
    }

    // Payment succeeded but nothing was issued: refund automatically, unless the airline may have
    // issued tickets after all (ambiguous failure), where operations check first (ADR-019).
    const needsReview = unclear;
    const refundIds = await this.prisma.$transaction(async (tx) => {
      await this.transitions.apply(
        tx,
        { id: booking.id, status: 'TICKETING' },
        'ticketing_exhausted',
        SYSTEM_ACTOR,
        { reason, data: { nextTicketingAt: null } },
      );
      // No more booking calls: the checkout IP kept for them goes now (ADR-086).
      await tx.bookingItem.updateMany({
        where: { bookingId: booking.id, customerIpEncrypted: { not: null } },
        data: { customerIpEncrypted: null },
      });
      await this.audit.record(
        {
          action: 'booking.ticketing_failed',
          actorType: 'system',
          targetType: 'booking',
          targetId: booking.id,
          metadata: { attempt, reason, final: true, needsReview },
        },
        tx,
      );
      return this.refunds.refundBookingBalance(tx, booking, 'ticketing_failed', {
        needsApproval: needsReview,
      });
    });
    if (!needsReview) this.refunds.executeLater(refundIds);
    await this.notifications.ops(
      needsReview ? 'ticketing.needs_review' : 'ticketing.failed_refunding',
      booking.reference,
      {
        bookingId: booking.id,
        reason,
        attempt: String(attempt),
        refunds: String(refundIds.length),
      },
    );
    // An order that may have been paid is not cancelled before operations have looked at it.
    if (!needsReview) await this.releaseHold(item, payload);
    return 'exhausted';
  }

  /**
   * Staff booked a paid assisted booking with its supplier (ADR-104): the supplier's
   * confirmation goes on the item and the booking is confirmed as any other, with its email.
   * False when the booking is not waiting to be booked (unpaid, held by a risk review, done).
   */
  async confirmByHand(bookingId: string, supplierReference: string): Promise<boolean> {
    // A booking paid a moment ago may not have been picked up yet.
    await this.process(bookingId);
    const booking = await this.bookings.reload(bookingId);
    const item = booking.items.find((candidate) => itemPayload(candidate).kind === 'assisted');
    if (booking.status !== 'TICKETING' || !item || item.bookedAt) return false;
    const claimed = await this.prisma.bookingItem.updateMany({
      where: { id: item.id, bookedAt: null },
      data: { supplierReference, bookedAt: new Date() },
    });
    if (claimed.count === 0) return false;
    return (await this.process(bookingId)) === 'confirmed';
  }

  /**
   * Staff could not book a paid assisted booking (ADR-104): everything paid goes back, as
   * when ticketing gives up. False when the booking is not waiting to be booked.
   */
  async abandon(bookingId: string, reason: string): Promise<boolean> {
    await this.process(bookingId);
    const booking = await this.bookings.reload(bookingId);
    const item = booking.items.find((candidate) => itemPayload(candidate).kind === 'assisted');
    if (booking.status !== 'TICKETING' || !item || item.bookedAt) return false;
    const refundIds = await this.prisma.$transaction(async (tx) => {
      await this.transitions.apply(
        tx,
        { id: booking.id, status: 'TICKETING' },
        'ticketing_exhausted',
        SYSTEM_ACTOR,
        { reason, data: { nextTicketingAt: null } },
      );
      await this.audit.record(
        {
          action: 'booking.ticketing_failed',
          actorType: 'system',
          targetType: 'booking',
          targetId: booking.id,
          metadata: { reason, final: true, byHand: true },
        },
        tx,
      );
      return this.refunds.refundBookingBalance(tx, booking, 'ticketing_failed');
    });
    this.refunds.executeLater(refundIds);
    return true;
  }

  /** A held order that will not be paid any more is released at the airline (best effort). */
  private async releaseHold(item: BookingItemRecord, payload: ItemPayload): Promise<void> {
    if (payload.kind !== 'flight' || !item.supplierOrderId || item.bookedAt) return;
    const supplier = this.flightSuppliers.find((s) => s.name === payload.offer.supplier);
    const orderId = item.supplierOrderId;
    if (!supplier) return;
    try {
      await this.runner.call('flights', supplier.name, 'cancel-hold', (signal) =>
        supplier.cancelHold(orderId, signal),
      );
    } catch (error) {
      this.logger.warn(
        { itemId: item.id, reason: failureReason(error) },
        'releasing the hold failed',
      );
    }
  }

  /** Documents and the confirmation email. Failures are logged; the booking stays confirmed. */
  private async confirm(bookingId: string): Promise<void> {
    try {
      await this.sendConfirmationEmail(bookingId);
      await this.notifications.confirmed(bookingId);
    } catch (error) {
      this.logger.error(
        { bookingId, reason: (error as Error).name },
        'booking documents or confirmation email failed',
      );
    }
  }

  /**
   * The confirmation email with the booking's documents attached (created if missing). Staff
   * resend it from the admin console; it throws when the email cannot be sent.
   */
  async sendConfirmationEmail(bookingId: string): Promise<void> {
    const documents = await this.documents.ensure(bookingId);
    const booking = await this.bookings.reload(bookingId);
    const item = booking.items[0];
    if (!item) return;
    const payload = itemPayload(item);
    const contact = this.bookings.contact(booking);
    const template = bookingConfirmedTemplate({
      reference: booking.reference,
      vertical: booking.vertical,
      summary: summaryOf(payload),
      supplierLabel: supplierLabel(payload),
      supplierReference: item.supplierReference ?? '',
      total: documentMoney(money(booking.totalMinor, booking.currency)),
      bookingUrl: booking.userId ? bookingUrl(this.config, booking.id) : null,
    });
    await this.email.send({
      to: contact.email,
      ...template,
      attachments: documents.map((document) => ({
        filename: document.fileName,
        content: document.bytes,
        contentType: document.contentType,
      })),
    });
  }
}

function supplierLabel(payload: ItemPayload): string | null {
  if (payload.kind === 'flight') return 'Airline booking reference';
  if (payload.kind === 'hotel') return 'Hotel confirmation number';
  // What staff booked by hand carries its supplier's own confirmation (ADR-104).
  if (payload.kind === 'assisted') return 'Confirmation number';
  return null;
}

function summaryOf(payload: ItemPayload): string {
  if (isInhouse(payload)) return inhouseSummary(payload);
  if (payload.kind === 'hotel') {
    return `${payload.hotel.name}, ${payload.hotel.cityName}, ${documentDateTime(
      payload.request.checkIn,
    )} to ${documentDateTime(payload.request.checkOut)}`;
  }
  const first = payload.offer.slices[0];
  if (!first) return '';
  const place = (point: { code: string; cityName: string | null }) =>
    `${point.cityName ?? point.code} (${point.code})`;
  return `${place(first.origin)} to ${place(first.destination)}, ${documentDateTime(
    first.departureLocal,
  )}`;
}
