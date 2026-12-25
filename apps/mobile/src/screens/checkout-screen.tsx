import type { Schemas } from '@suskii/api-client';
import { useFormatters } from '@suskii/i18n/react';
import {
  BOOKING_TERMS_VERSION,
  flightFacts,
  inhouseFacts,
  normalisePassport,
  normalisePhone,
  passengerDrafts,
  validateCheckout,
  type CheckoutDraft,
  type CheckoutIssue,
  type FieldIssues,
  type ItineraryFacts,
  type PassengerDraft,
} from '@suskii/shared';
import { Button, Card, Input, Modal } from '@suskii/ui-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { Checkbox } from '../components/booking/form-controls';
import { GuestForm, PassengerForm } from '../components/booking/passenger-form';
import { PromoCode, type Promo } from '../components/booking/promo-code';
import { SavedTravellerChips } from '../components/booking/saved-travellers';
import { SeatPicker, type PricedSeat } from '../components/booking/seat-picker';
import {
  chosenMethod,
  MethodChoice,
  PlanChoice,
  chosenInstallments,
  type PaymentMethodName,
  type PlanChoiceValue,
} from '../components/booking/payment-options';
import { CarsSummary, hasCarsItem } from '../components/cars/cars-summary';
import { DateTimeField } from '../components/date-field';
import { InhouseSummary } from '../components/inhouse/inhouse-summary';
import { KeyboardScreen } from '../components/keyboard-screen';
import { AssistedSummary } from '../components/quotes/assisted-summary';
import { Loading, Notice } from '../components/states';
import { useRun, type ActionResult } from '../hooks/use-run';
import { useSensitiveScreen } from '../hooks/use-sensitive-screen';
import { problemSlug } from '../lib/api';
import { attestationHeader } from '../lib/attestation';
import {
  arrivalDates,
  asIssue,
  checkAddonDetails,
  DETAIL_FIELDS,
  formPath,
  normaliseFlightNumber,
  type AddonDetailsDraft,
} from '../lib/booking-form';
import { payBooking, walletCovers } from '../lib/booking-payment';
import { IdempotencyKeys } from '../lib/idempotency';
import { openHostedCheckout } from '../lib/payment';
import {
  changesIdentity,
  fillFrom,
  travellersFor,
  withStoredPassports,
  type FilledFrom,
  type SavedTraveller,
} from '../lib/saved-travellers';
import { activeTrip, quoteTripComponent, useActiveTrip } from '../lib/trip-builder';
import { followBooking } from '../lib/push';
import { tripStore } from '../lib/trips';
import { useApp, useT } from '../providers/app-provider';

type Quote = Schemas['Quote'];
type BookingStatus = Schemas['Booking']['status'];

/** A booking this screen made, with the request it was made from. */
interface Made {
  id: string;
  headers: Record<string, string>;
  body: string;
}

/** Nothing paid yet: the booking can be let go for one with the changed details. */
const UNPAID: readonly BookingStatus[] = ['DRAFT', 'PRICED', 'AWAITING_PAYMENT', 'HELD'];
/** Over already: nothing to let go. */
const ENDED: readonly BookingStatus[] = ['CANCELLED', 'EXPIRED', 'FAILED', 'REFUNDED'];

function draftFor(quote: Quote, contact: { email: string; phone: string }): CheckoutDraft {
  const counts =
    quote.flight?.offer.passengers ??
    (quote.package ?? quote.tour ?? quote.visa ?? quote.addon ?? quote.bus ?? quote.assisted)
      ?.travellers;
  // Visa assistance is for one nationality: every applicant starts with it (ADR-026).
  const passengers = counts ? passengerDrafts(counts, quote.visa?.nationality ?? '') : [];
  // Hotels name a guest per room; a ride or a rental names its one rider or renter (ADR-051).
  const guests = quote.hotel
    ? quote.hotel.request.rooms.map(() => ({ givenNames: '', surname: '' }))
    : quote.ride || quote.rental
      ? [{ givenNames: '', surname: '' }]
      : [];
  return { passengers, guests, ...contact, terms: false };
}

/** Whether travellers give passport details: required abroad, optional on domestic flights. */
function passportMode(
  quote: Quote,
  facts: ItineraryFacts | null,
): 'required' | 'optional' | 'none' {
  if (facts?.international) return 'required';
  return quote.flight ? 'optional' : 'none';
}

function Checkout({ quote }: { quote: Quote }) {
  const { api, user, locale } = useApp();
  const queryClient = useQueryClient();
  // Company accounts (ADR-078): members of an active company may book the trip for it.
  const company = useQuery({
    queryKey: ['company', user?.id ?? null],
    enabled: Boolean(user),
    queryFn: async () => {
      const { data } = await api.GET('/v1/me/company');
      return data?.company?.status === 'active' ? { name: data.company.name } : null;
    },
  });
  const [forCompany, setForCompany] = useState(false);
  // Company wallet (ADR-090): the booker pays the whole trip from the company's balance.
  const [fromCompanyWallet, setFromCompanyWallet] = useState(false);
  // Trip builder (ADR-099): the booking joins the traveller's trip, which takes one payment.
  // Only the part they went to choose, and only for a signed-in traveller.
  const building = useActiveTrip();
  const trip = user && building?.component === quoteTripComponent(quote) ? building : null;
  const companyWallet = !trip && Boolean(company.data) && forCompany && fromCompanyWallet;
  const { t } = useT();
  const format = useFormatters();
  const router = useRouter();
  // A signed-in traveller's contact starts from the account; both fields can be changed.
  const [draft, setDraft] = useState<CheckoutDraft>(() =>
    draftFor(quote, { email: user?.email ?? '', phone: user?.phone ?? '' }),
  );
  // Saved travellers (ADR-015): one tap fills a card, and a trip abroad uses the stored passport.
  const savedTravellers = useQuery({
    queryKey: ['travellers', user?.id ?? null],
    enabled: Boolean(user) && draft.passengers.length > 0,
    queryFn: async () => (await api.GET('/v1/me/travellers')).data?.travellers ?? [],
  });
  const [filled, setFilled] = useState<Record<number, FilledFrom>>({});
  const [promo, setPromo] = useState<Promo | null>(null);
  const [promoRefused, setPromoRefused] = useState(false);
  // The traveller's own wallet, offered when it covers the whole amount (ADR-017).
  const [fromWallet, setFromWallet] = useState(false);
  const [errors, setErrors] = useState<FieldIssues>({});
  const [plan, setPlan] = useState<PlanChoiceValue>('full');
  // How many payments follow an installment plan's deposit; null for as many as fit (ADR-124).
  const [planPayments, setPlanPayments] = useState<number | null>(null);
  // Seat selection (ADR-094): the seat map loads only when the traveller asks for it.
  const [choosingSeats, setChoosingSeats] = useState(false);
  const [seats, setSeats] = useState<PricedSeat[]>([]);
  const [method, setMethod] = useState<PaymentMethodName | null>(null);
  const { busy: running, error: formError, setError: setFormError, run } = useRun();
  const busy = running !== null;
  const [created, setCreated] = useState<Made | null>(null);
  // One key per body: pressing again after a lost answer books and pays nothing twice.
  const [keys] = useState(() => new IdempotencyKeys());
  const [priceChange, setPriceChange] = useState<Schemas['BookingPriceChange'] | null>(null);
  const [details, setDetails] = useState<AddonDetailsDraft>({
    flightNumber: '',
    arrivalTime: '',
    pickupAddress: '',
  });
  const detailFields = useMemo(
    () =>
      (quote.addon?.requiredDetails ?? []).flatMap((field) =>
        DETAIL_FIELDS[field] ? [DETAIL_FIELDS[field]] : [],
      ),
    [quote],
  );

  // Passport numbers are cleared when the app returns after a long time in the background.
  const clearPassports = useCallback(
    () =>
      setDraft((current) => ({
        ...current,
        passengers: current.passengers.map((passenger) => ({ ...passenger, passportNumber: '' })),
      })),
    [],
  );
  useSensitiveScreen(clearPassports);

  const facts = useMemo(
    () => (quote.flight ? flightFacts(quote.flight.offer) : inhouseFacts(quote)),
    [quote],
  );
  const checked = useMemo(() => {
    const result = validateCheckout(withStoredPassports(draft, filled), facts, {
      nationality: quote.visa?.nationality,
    });
    return { ...result, errors: { ...result.errors, ...checkAddonDetails(detailFields, details) } };
  }, [draft, filled, facts, quote, detailFields, details]);
  const price = promo?.price ?? quote.flight?.offer.price ?? quote.hotel?.rate.price ?? quote.price;
  const inhouse = quote.price !== null;
  // A checked bag per traveller with a seat, at the airline's price (no markup, ADR-014).
  const bag = quote.flight?.offer.services[0];
  const meals = quote.flight?.offer.mealRequests === true;
  const bagCount = bag
    ? draft.passengers.reduce(
        (count, passenger) => count + (passenger.type === 'infant' ? 0 : passenger.bags),
        0,
      )
    : 0;
  const extras =
    bag && bagCount > 0
      ? { amountMinor: bag.price.amountMinor * bagCount, currency: bag.price.currency }
      : null;
  // Chosen seats at the airline's price (ADR-094); the API prices them again when it books.
  const seatMinor = seats.reduce((sum, seat) => sum + seat.price.amountMinor, 0);
  const extrasSelected = extras !== null || seats.length > 0;
  const due = {
    amountMinor: price ? price.total.amountMinor + (extras?.amountMinor ?? 0) + seatMinor : 0,
    currency: price?.total.currency ?? quote.currency,
  };
  const wallet = !trip && !companyWallet && user ? quote.payment.wallet : null;
  const walletOffered = walletCovers(wallet, due);
  const payFromWallet = walletOffered && fromWallet;
  const passport = passportMode(quote, facts);
  // Travellers with a seat of their own, named as typed so far, else "Adult 1".
  const seatedTravellers = draft.passengers.flatMap((passenger, index) => {
    if (passenger.type === 'infant') return [];
    const number = draft.passengers
      .slice(0, index + 1)
      .filter((item) => item.type === passenger.type).length;
    return [
      {
        index,
        name: passenger.givenNames.trim() || t(`checkout.traveller.${passenger.type}`, { number }),
      },
    ];
  });
  // Reserving and installments are never offered with paid extras, seats or a wallet payment.
  const chosenPlan: PlanChoiceValue =
    extrasSelected || companyWallet || payFromWallet || trip ? 'full' : plan;
  const issue = (key: string): string | undefined => {
    const code: CheckoutIssue | undefined = errors[key];
    return code ? t(`checkout.issues.${code}`) : undefined;
  };

  /** The card stands on its own again: a stored passport no longer goes with it. */
  const unlink = (index: number) =>
    setFilled((current) =>
      Object.fromEntries(Object.entries(current).filter(([key]) => Number(key) !== index)),
    );
  const setPassenger = (index: number, patch: Partial<PassengerDraft>) => {
    const passenger = draft.passengers[index];
    if (filled[index] && passenger && changesIdentity(passenger, patch)) unlink(index);
    setDraft((current) => ({
      ...current,
      passengers: current.passengers.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
  };
  const chooseSaved = (index: number, traveller: SavedTraveller) => {
    const { patch, filled: link } = fillFrom(traveller, passport === 'required');
    setDraft((current) => ({
      ...current,
      passengers: current.passengers.map((item, i) => (i === index ? { ...item, ...patch } : item)),
    }));
    setFilled((current) => ({ ...current, [index]: link }));
    setErrors((current) =>
      Object.fromEntries(
        Object.entries(current).filter(([key]) => !key.startsWith(`passengers.${index}.`)),
      ),
    );
  };
  /** Who can take this card's place: the right age for it, and not in another card already. */
  const savedFor = (index: number, type: PassengerDraft['type']): SavedTraveller[] => {
    const elsewhere = new Set(
      Object.entries(filled).flatMap(([key, link]) =>
        Number(key) === index ? [] : [link.travellerId],
      ),
    );
    return travellersFor(
      savedTravellers.data ?? [],
      type,
      facts,
      quote.visa?.nationality ?? null,
    ).filter((traveller) => !elsewhere.has(traveller.id));
  };

  const pay = async (booking: Pick<Made, 'id' | 'headers'>): Promise<ActionResult> => {
    if (trip) {
      // The booking becomes a part of the trip; the trip's screen takes one payment for all.
      const added = await api.POST('/v1/trips/{tripId}/parts', {
        params: { path: { tripId: trip.id } },
        body: { bookingId: booking.id },
      });
      activeTrip.set(null);
      // A booking the trip cannot take stays a booking of its own, paid from its screen.
      if (added.data) router.dismissTo(`/trips/built/${trip.id}` as Href);
      else router.replace(`/trips/${booking.id}` as Href);
      return null;
    }
    if (chosenPlan !== 'full') {
      // Only a number still on offer is sent; otherwise the plan takes as many as fit.
      const payments = quote.payment.installments
        ? chosenInstallments(quote.payment.installments, planPayments).payments
        : null;
      const body = chosenPlan === 'hold' || payments === null ? {} : { payments };
      const params = {
        path: { bookingId: booking.id },
        header: {
          ...booking.headers,
          'Idempotency-Key': keys.for(
            'plan',
            `${booking.id} ${chosenPlan} ${JSON.stringify(body)}`,
          ),
        },
      };
      const result =
        chosenPlan === 'hold'
          ? await api.POST('/v1/bookings/{bookingId}/hold', { params })
          : await api.POST('/v1/bookings/{bookingId}/installment-plan', { params, body });
      keys.answered('plan', result.response.status, result.error);
      if (result.data) {
        router.replace(`/trips/${booking.id}` as Href);
        return null;
      }
      const slug = problemSlug(result.error);
      if (slug === 'hold-unavailable') {
        setPlan('full');
        return t('checkout.errors.holdUnavailable');
      }
      return slug === 'hold-limit' ? t('checkout.errors.holdLimit') : t('checkout.errors.generic');
    }
    const started = await payBooking(
      api,
      keys,
      booking.id,
      booking.headers,
      companyWallet
        ? { useCompanyWallet: true }
        : payFromWallet
          ? { useWallet: true }
          : { method: chosenMethod(quote.payment.methods, method) },
    );
    switch (started.kind) {
      case 'redirect':
        await openHostedCheckout(started.checkoutUrl);
        router.replace(`/trips/${booking.id}` as Href);
        return null;
      case 'paid':
        router.replace(`/trips/${booking.id}` as Href);
        return null;
      case 'price-changed':
        setPriceChange(started.change);
        return null;
      case 'expired':
        return t('checkout.expired.body');
      case 'provider-unavailable':
        setMethod(null);
        return t('checkout.errors.providerUnavailable');
      case 'method-unavailable':
        setMethod(null);
        return t('checkout.errors.methodUnavailable');
      case 'device':
        return t('mobile.checkout.deviceCheckFailed');
      // The booking exists: submitting again pays it another way.
      case 'wallet-insufficient':
        setFromWallet(false);
        return t('mobile.checkout.walletInsufficient');
      case 'company-wallet-insufficient':
        setFromCompanyWallet(false);
        return t('checkout.errors.companyWalletInsufficient');
      case 'company-wallet-unavailable':
        setFromCompanyWallet(false);
        return t('checkout.errors.companyWalletUnavailable');
      case 'error':
        return t('checkout.errors.generic');
    }
  };

  /**
   * Lets go of the unpaid booking made here, so that one with the changed details can take its
   * place. Answers `null` when it is gone; otherwise nothing new may be booked.
   */
  const letGo = async (made: Made): Promise<{ stop: ActionResult } | null> => {
    // The seats of a bus went into the first booking with their hold, and a price that ran out
    // cannot be booked again: cancelling would only lose what the traveller has.
    if (quote.bus || Date.parse(quote.expiresAt) <= Date.now())
      return { stop: t('mobile.checkout.detailsFixed') };
    const params = { path: { bookingId: made.id }, header: made.headers };
    const { data } = await api.GET('/v1/bookings/{bookingId}', { params });
    if (!data) return { stop: t('checkout.errors.generic') };
    if (!ENDED.includes(data.status)) {
      if (!UNPAID.includes(data.status) || data.paid.amountMinor > 0) {
        // Paid after all (an answer was lost): its own screen shows where it stands.
        router.replace(`/trips/${made.id}` as Href);
        return { stop: null };
      }
      const cancelled = await api.POST('/v1/bookings/{bookingId}/cancel', { params, body: {} });
      if (!cancelled.data) return { stop: t('checkout.errors.generic') };
    }
    setCreated(null);
    await tripStore.forget(made.id);
    return null;
  };

  const bookingBody = (): Schemas['CreateBookingRequestInput'] => ({
    quoteId: quote.quoteId,
    contact: { email: draft.email.trim(), phone: normalisePhone(draft.phone) },
    ...(draft.guests.length === 0
      ? {
          passengers: draft.passengers.map((passenger, index) => {
            // The API reads the stored passport itself; its number never comes to the phone.
            const stored = filled[index]?.passportHint ? filled[index].travellerId : null;
            return {
              type: passenger.type,
              title: passenger.title as 'mr',
              gender: passenger.gender as 'm',
              givenNames: passenger.givenNames.trim(),
              surname: passenger.surname.trim(),
              dateOfBirth: passenger.dateOfBirth,
              nationality: passenger.nationality,
              document:
                !stored && passenger.passportNumber
                  ? {
                      number: normalisePassport(passenger.passportNumber),
                      issuingCountry: passenger.issuingCountry,
                      expiryDate: passenger.passportExpiry,
                    }
                  : null,
              ...(stored ? { travellerId: stored } : {}),
              // A meal request goes only with a fare that takes one (ADR-093).
              ...(meals && passenger.meal ? { meal: passenger.meal } : {}),
            };
          }),
        }
      : {
          guests: draft.guests.map((guest) => ({
            givenNames: guest.givenNames.trim(),
            surname: guest.surname.trim(),
          })),
        }),
    ...(seats.length > 0
      ? {
          seats: seats.map(({ flight, passengerIndex, designator }) => ({
            flight,
            passengerIndex,
            designator,
          })),
        }
      : {}),
    ...(bag && extras
      ? {
          extras: draft.passengers.flatMap((passenger, index) =>
            passenger.type !== 'infant' && passenger.bags > 0
              ? [{ serviceId: bag.id, passengerIndex: index, quantity: passenger.bags }]
              : [],
          ),
        }
      : {}),
    ...(quote.addon
      ? {
          addonDetails: {
            flightNumber: detailFields.includes('flightNumber')
              ? normaliseFlightNumber(details.flightNumber)
              : null,
            arrivalTime: detailFields.includes('arrivalTime') ? details.arrivalTime.trim() : null,
            pickupAddress: detailFields.includes('pickupAddress')
              ? details.pickupAddress.trim()
              : null,
          },
        }
      : {}),
    ...(promo ? { promoCode: promo.code } : {}),
    termsVersion: BOOKING_TERMS_VERSION,
    acceptTerms: true,
    locale,
    turnstileToken: null,
    ...(!trip && company.data && forCompany ? { company: true } : {}),
  });

  /** Why the API refused the booking, with the fields it names marked. */
  const refusal = async (error: unknown, status: number): Promise<string> => {
    const slug = problemSlug(error);
    const problem = error as {
      issues?: { index: number | null; path: string[]; code: string }[];
      errors?: { path: string; message: string }[];
      missing?: string[];
    };
    const mapped: FieldIssues = {};
    if (slug === 'passengers-invalid' && problem.issues) {
      for (const item of problem.issues) {
        const key =
          item.index === null
            ? item.path[0] === 'guests'
              ? 'guests'
              : 'passengers'
            : formPath(`passengers.${item.index}.${item.path.join('.')}`);
        mapped[key] = asIssue(item.code);
        // Deleted since: the card keeps what it shows and asks for the passport itself.
        if (item.index !== null && item.path[0] === 'travellerId') unlink(item.index);
      }
      setErrors(mapped);
      return t('checkout.issues.summary');
    }
    if (slug === 'validation-failed' && problem.errors) {
      for (const item of problem.errors) mapped[formPath(item.path)] = asIssue(item.message);
      setErrors(mapped);
      return t('checkout.issues.summary');
    }
    if (slug === 'addon-details-invalid') {
      for (const field of problem.missing ?? []) {
        const key = DETAIL_FIELDS[field];
        if (key) mapped[`addonDetails.${key}`] = 'required';
      }
      setErrors(mapped);
      return t('checkout.issues.summary');
    }
    if (slug === 'sold-out') return t('checkout.errors.soldOut');
    if (slug === 'extras-invalid') return t('checkout.errors.extras');
    if (slug === 'seats-invalid') {
      // The map has changed: choose again from the airline's seats as they are now.
      setSeats([]);
      await queryClient.invalidateQueries({ queryKey: ['seat-maps', quote.quoteId] });
      return t('checkout.errors.seats');
    }
    if (slug === 'promo-invalid') {
      // The total goes back to the price without the code before anything is booked.
      setPromo(null);
      setPromoRefused(true);
      return t('checkout.promoInvalid');
    }
    if (slug === 'terms-outdated') return t('checkout.errors.terms');
    if (slug === 'bot-check-failed') return t('mobile.checkout.deviceCheckFailed');
    if (status === 410) return t('checkout.expired.body');
    if (status === 429) return t('checkout.errors.tooMany');
    return t('checkout.errors.generic');
  };

  const submit = async () => {
    setFormError(null);
    setPromoRefused(false);
    if (Object.keys(checked.errors).length > 0) {
      setErrors(checked.errors);
      setFormError(t('checkout.issues.summary'));
      return;
    }
    setErrors({});
    await run('submit', async () => {
      const body = bookingBody();
      const serialised = JSON.stringify(body);
      if (created) {
        // Paying takes the booking as it was made: changed details need a booking of their own.
        if (created.body === serialised) return pay(created);
        const kept = await letGo(created);
        if (kept) return kept.stop;
      }
      const guestProof = user ? null : await attestationHeader(api);
      const { data, error, response } = await api.POST('/v1/bookings', {
        params: {
          header: {
            'Idempotency-Key': keys.for('book', serialised),
            ...(guestProof ? { 'X-Suskii-Attestation': guestProof } : {}),
          },
        },
        body,
      });
      keys.answered('book', response.status, error);
      if (!data) return refusal(error, response.status);
      const booking = data.booking;
      const headers: Record<string, string> = data.accessToken
        ? { 'X-Booking-Token': data.accessToken }
        : {};
      const made: Made = { id: booking.id, headers, body: serialised };
      setCreated(made);
      if (data.accessToken) await tripStore.addGuestTrip(booking.id, data.accessToken);
      tripStore.saveBooking(booking);
      // The permission prompt comes with the booking, never on first launch (ADR-022).
      void followBooking(api, booking.id, headers, true);
      // A company trip waiting for an approver is paid later, from the trip screen.
      if (booking.company?.approvalStatus === 'pending') {
        router.replace(`/trips/${booking.id}` as Href);
        return null;
      }
      return pay(made);
    });
  };

  const acceptPrice = () =>
    run('accept', async () => {
      if (!created || !priceChange) return null;
      try {
        const { data, error } = await api.POST('/v1/bookings/{bookingId}/price-consent', {
          params: { path: { bookingId: created.id }, header: created.headers },
          body: { total: priceChange.current },
        });
        // When the price moved again, asking to pay shows the latest one.
        if (!data && problemSlug(error) !== 'price-consent-mismatch')
          return t('checkout.errors.generic');
      } finally {
        setPriceChange(null);
      }
      return pay(created);
    });

  const submitLabel = trip
    ? t('checkout.tripBuilder.submit')
    : chosenPlan === 'hold'
      ? t('checkout.plan.reserve')
      : chosenPlan === 'installments'
        ? t('checkout.plan.setUp')
        : t('checkout.pay');

  return (
    <KeyboardScreen>
      <ScrollView
        testID="checkout"
        className="flex-1 bg-background"
        contentContainerClassName="gap-4 p-4 pb-12"
        keyboardShouldPersistTaps="handled"
      >
        <Card className="gap-2 p-4">
          <Text accessibilityRole="header" className="font-heading text-h4 text-heading">
            {quote.hotel ? t('checkout.stay') : t('checkout.trip')}
          </Text>
          {hasCarsItem(quote) ? (
            <CarsSummary items={quote} inCheckout />
          ) : quote.assisted ? (
            // A price a person verified (ADR-104): booked by a person after payment.
            <View testID="assisted-summary" className="gap-2">
              <AssistedSummary item={quote.assisted} />
              <Text className="font-body text-body-sm text-foreground">
                {t('quotes.offer.afterPayment')}
              </Text>
            </View>
          ) : inhouse ? (
            <InhouseSummary items={quote} />
          ) : null}
          {quote.flight
            ? quote.flight.offer.slices.map((slice, index) => (
                <Text key={index} className="font-body text-body-sm text-foreground">
                  {format.date(slice.departureLocal.slice(0, 10), 'weekday')} ·{' '}
                  {slice.departureLocal.slice(11, 16)} {slice.origin.code} →{' '}
                  {slice.arrivalLocal.slice(11, 16)} {slice.destination.code}
                </Text>
              ))
            : null}
          {quote.hotel ? (
            <Text className="font-body text-body-sm text-foreground">
              {quote.hotel.name} · {quote.hotel.rate.roomName} ·{' '}
              {t('booking.nights', { count: quote.hotel.nights })}
            </Text>
          ) : null}
        </Card>

        {draft.passengers.map((passenger, index) => {
          const number = draft.passengers
            .slice(0, index + 1)
            .filter((item) => item.type === passenger.type).length;
          const link = filled[index];
          const missing = errors[`passengers.${index}.travellerId`];
          return (
            <View key={index} className="gap-2">
              <SavedTravellerChips
                testID={`passengers.${index}.saved`}
                travellers={savedFor(index, passenger.type)}
                chosen={link?.travellerId ?? null}
                onChoose={(traveller) => chooseSaved(index, traveller)}
                error={missing ? t(`checkout.issues.${missing}`) : undefined}
              />
              <PassengerForm
                index={index}
                label={t(`checkout.traveller.${passenger.type}`, { number })}
                passenger={passenger}
                onChange={(patch) => setPassenger(index, patch)}
                errors={errors}
                warnings={checked.warnings}
                passport={passport}
                bag={passenger.type === 'infant' ? undefined : bag}
                meals={meals}
              />
              {link?.passportHint ? (
                <Text
                  testID={`passengers.${index}.saved-passport`}
                  className="font-body text-body-sm text-foreground"
                >
                  {t('mobile.checkout.savedPassport', { hint: link.passportHint })}
                </Text>
              ) : null}
            </View>
          );
        })}
        {quote.flight ? (
          <Card className="gap-3 p-4">
            <Text accessibilityRole="header" className="font-heading text-h4 text-heading">
              {t('checkout.seats.heading')}
            </Text>
            <Text className="font-body text-body-sm text-foreground">
              {t('checkout.seats.intro')}
              {quote.flight.offer.passengers.infants > 0 ? ` ${t('checkout.seats.infant')}` : ''}
            </Text>
            {choosingSeats ? (
              <SeatPicker
                quoteId={quote.quoteId}
                travellers={seatedTravellers}
                value={seats}
                onChange={setSeats}
              />
            ) : (
              <Button
                testID="choose-seats"
                variant="secondary"
                onPress={() => setChoosingSeats(true)}
              >
                {t('checkout.seats.choose')}
              </Button>
            )}
          </Card>
        ) : null}
        {/* Under the travellers, where the meal choice would be: nothing above them moves. */}
        {quote.flight && !meals ? (
          <Text testID="meal-unavailable" className="font-body text-body-sm text-muted">
            {t('checkout.meal.unavailable')}
          </Text>
        ) : null}
        {quote.visa && draft.passengers.length > 0 ? (
          <Text className="font-body text-body-sm text-foreground">
            {t('checkout.visaNationality', { country: format.country(quote.visa.nationality) })}
          </Text>
        ) : null}
        {detailFields.length > 0 ? (
          <Card className="gap-3 p-4">
            <Text accessibilityRole="header" className="font-heading text-h4 text-heading">
              {t('checkout.addonDetails.heading')}
            </Text>
            <Text className="font-body text-body-sm text-muted">
              {t('checkout.addonDetails.hint')}
            </Text>
            {detailFields.includes('flightNumber') ? (
              <Input
                testID="addonDetails.flightNumber"
                label={t('checkout.addonDetails.flightNumber')}
                hint={t('checkout.addonDetails.flightNumberHint')}
                value={details.flightNumber}
                onChangeText={(flightNumber) =>
                  setDetails((current) => ({ ...current, flightNumber }))
                }
                autoCapitalize="characters"
                autoCorrect={false}
                maxLength={8}
                error={
                  errors['addonDetails.flightNumber'] === 'invalid'
                    ? t('checkout.addonDetails.invalidFlightNumber')
                    : issue('addonDetails.flightNumber')
                }
              />
            ) : null}
            {quote.addon && detailFields.includes('arrivalTime') ? (
              <DateTimeField
                testID="addonDetails.arrivalTime"
                label={t('checkout.addonDetails.arrivalTime')}
                value={details.arrivalTime}
                onChange={(arrivalTime) => setDetails((current) => ({ ...current, arrivalTime }))}
                {...arrivalDates(quote.addon)}
                opensOn={quote.addon.startDate}
                error={issue('addonDetails.arrivalTime')}
              />
            ) : null}
            {detailFields.includes('pickupAddress') ? (
              <Input
                testID="addonDetails.pickupAddress"
                label={t('checkout.addonDetails.pickupAddress')}
                value={details.pickupAddress}
                onChangeText={(pickupAddress) =>
                  setDetails((current) => ({ ...current, pickupAddress }))
                }
                autoComplete="street-address"
                maxLength={300}
                error={issue('addonDetails.pickupAddress')}
              />
            ) : null}
          </Card>
        ) : null}
        {draft.guests.map((guest, index) => (
          <GuestForm
            key={index}
            index={index}
            guest={guest}
            errors={errors}
            label={
              quote.ride
                ? t('mobile.cars.rider')
                : quote.rental
                  ? t('mobile.cars.renter')
                  : undefined
            }
            onChange={(patch) =>
              setDraft((current) => ({
                ...current,
                guests: current.guests.map((item, i) =>
                  i === index ? { ...item, ...patch } : item,
                ),
              }))
            }
          />
        ))}

        <Card className="gap-3 p-4">
          <Text accessibilityRole="header" className="font-heading text-h4 text-heading">
            {t('checkout.contact')}
          </Text>
          <Text className="font-body text-body-sm text-muted">{t('checkout.contactHint')}</Text>
          <Input
            testID="contact-email"
            label={t('checkout.fields.email')}
            value={draft.email}
            onChangeText={(email) => setDraft((current) => ({ ...current, email }))}
            keyboardType="email-address"
            autoCapitalize="none"
            autoComplete="email"
            // The account's address: typing replaces it whole, as if the field were empty.
            selectTextOnFocus={Boolean(user?.email) && draft.email === user?.email}
            error={issue('email')}
          />
          <Input
            testID="contact-phone"
            label={t('checkout.fields.phone')}
            hint={t('checkout.fields.phoneHint')}
            value={draft.phone}
            onChangeText={(phone) => setDraft((current) => ({ ...current, phone }))}
            keyboardType="phone-pad"
            autoComplete="tel"
            selectTextOnFocus={Boolean(user?.phone) && draft.phone === user?.phone}
            error={issue('phone')}
          />
        </Card>

        <PromoCode
          quoteId={quote.quoteId}
          promo={promo}
          onChange={(next) => {
            setPromo(next);
            setPromoRefused(false);
          }}
          invalid={promoRefused}
        />
        {walletOffered ? (
          <Card className="p-4">
            <Checkbox
              testID="checkout-wallet"
              label={t('booking.payFromWallet', { amount: format.money(due) })}
              checked={fromWallet}
              onChange={setFromWallet}
            />
          </Card>
        ) : null}
        {companyWallet || payFromWallet || trip ? null : (
          <>
            <PlanChoice
              vertical={quote.vertical}
              options={quote.payment}
              value={chosenPlan}
              onChange={setPlan}
              payments={planPayments}
              onPaymentsChange={setPlanPayments}
              extrasSelected={extrasSelected}
              seatsSelected={seats.length > 0}
            />
            <MethodChoice methods={quote.payment.methods} value={method} onChange={setMethod} />
          </>
        )}

        {price ? (
          <Card className="gap-2 p-4">
            <Text accessibilityRole="header" className="font-heading text-h4 text-heading">
              {t('checkout.summary')}
            </Text>
            {quote.priceBreakdown && quote.priceBreakdown.length > 0 ? (
              quote.priceBreakdown.map((line) => (
                <View key={line.code} testID="price-line" className="flex-row justify-between">
                  <Text className="font-body text-body-sm text-foreground">
                    {t(`checkout.breakdown.${line.code}`, { count: line.quantity ?? 1 })}
                  </Text>
                  <Text className="font-body text-body-sm text-foreground">
                    {format.money(line.amount)}
                  </Text>
                </View>
              ))
            ) : (
              <View className="flex-row justify-between">
                <Text className="font-body text-body-sm text-foreground">
                  {inhouse ? t('checkout.basePrice') : t('checkout.fare')}
                </Text>
                <Text className="font-body text-body-sm text-foreground">
                  {format.money(price.fare)}
                </Text>
              </View>
            )}
            {inhouse && price.taxes.amountMinor === 0 ? null : (
              <View className="flex-row justify-between">
                <Text className="font-body text-body-sm text-foreground">
                  {t('checkout.taxes')}
                </Text>
                <Text className="font-body text-body-sm text-foreground">
                  {format.money(price.taxes)}
                </Text>
              </View>
            )}
            {price.fees.map((fee) => (
              <View key={fee.code} className="flex-row justify-between">
                <Text className="font-body text-body-sm text-foreground">{fee.label}</Text>
                <Text className="font-body text-body-sm text-foreground">
                  {format.money(fee.amount)}
                </Text>
              </View>
            ))}
            {price.serviceTaxes.map((tax) => (
              <View key={tax.code} testID="service-tax" className="flex-row justify-between">
                <Text className="font-body text-body-sm text-foreground">
                  {t('checkout.serviceTax', {
                    label: tax.label,
                    rate: format.number(tax.rateBps / 100),
                  })}
                </Text>
                <Text className="font-body text-body-sm text-foreground">
                  {format.money(tax.amount)}
                </Text>
              </View>
            ))}
            {price.discount ? (
              <View testID="checkout-discount" className="flex-row justify-between">
                <Text className="font-body text-body-sm text-foreground">
                  {t('checkout.discount', { code: price.discount.code })}
                </Text>
                <Text className="font-body text-body-sm text-foreground">
                  -{format.money(price.discount.amount)}
                </Text>
              </View>
            ) : null}
            {extras ? (
              <View testID="checkout-extras" className="flex-row justify-between">
                <Text className="font-body text-body-sm text-foreground">
                  {t('checkout.extrasLine')}
                </Text>
                <Text className="font-body text-body-sm text-foreground">
                  {format.money(extras)}
                </Text>
              </View>
            ) : null}
            {seatMinor > 0 ? (
              <View testID="checkout-seats" className="flex-row justify-between">
                <Text className="font-body text-body-sm text-foreground">
                  {t('checkout.seats.total')}
                </Text>
                <Text className="font-body text-body-sm text-foreground">
                  {format.money({ amountMinor: seatMinor, currency: due.currency })}
                </Text>
              </View>
            ) : null}
            <View className="flex-row justify-between border-t border-border pt-2">
              <Text className="font-body-bold text-body text-heading">{t('checkout.total')}</Text>
              <Text testID="checkout-total" className="font-heading text-h4 text-heading">
                {format.money(due)}
              </Text>
            </View>
            {quote.rental && quote.rental.charge.deposit.amountMinor > 0 ? (
              <Text testID="checkout-deposit" className="font-body text-body-sm text-foreground">
                {t('checkout.depositNote', { amount: format.money(quote.rental.charge.deposit) })}
              </Text>
            ) : null}
            <Text className="font-body text-caption text-muted">{t('checkout.totalNote')}</Text>
            {quote.hotel?.rate.payAtProperty ? (
              <Text testID="checkout-pay-at-property" className="font-body text-caption text-muted">
                {t('checkout.payAtProperty', {
                  amount: format.money(quote.hotel.rate.payAtProperty),
                })}
              </Text>
            ) : null}
          </Card>
        ) : null}

        {company.data && !trip ? (
          <View className="gap-1">
            <Checkbox
              testID="checkout-company"
              label={t('checkout.company.label', { company: company.data.name })}
              checked={forCompany}
              onChange={setForCompany}
            />
            <Text className="font-body text-body-sm text-muted">{t('checkout.company.help')}</Text>
            {forCompany ? (
              <>
                <Checkbox
                  testID="checkout-company-wallet"
                  label={t('checkout.company.wallet')}
                  checked={fromCompanyWallet}
                  onChange={setFromCompanyWallet}
                />
                <Text className="font-body text-body-sm text-muted">
                  {t('checkout.company.walletHelp')}
                </Text>
              </>
            ) : null}
          </View>
        ) : null}
        <Checkbox
          testID="accept-terms"
          label={t('checkout.terms')}
          checked={draft.terms}
          onChange={(terms) => setDraft((current) => ({ ...current, terms }))}
          error={issue('terms')}
        />
        {formError ? (
          <Text accessibilityRole="alert" className="font-body text-body-sm text-danger">
            {formError}
          </Text>
        ) : null}
        {trip ? (
          <View testID="trip-banner" className="gap-2 rounded-md bg-primary-subtle p-4">
            <Text className="font-body text-body-sm text-foreground">
              {t('checkout.tripBuilder.banner', { reference: trip.reference })}
            </Text>
            <Button testID="trip-banner-alone" variant="ghost" onPress={() => activeTrip.set(null)}>
              {t('checkout.tripBuilder.alone')}
            </Button>
          </View>
        ) : payFromWallet ? null : (
          <Text className="font-body text-caption text-muted">
            {t('mobile.checkout.payOnProvider')}
          </Text>
        )}
        <Button testID="checkout-submit" fullWidth loading={busy} onPress={() => void submit()}>
          {busy ? t('checkout.paying') : submitLabel}
        </Button>
        {created ? (
          <Button variant="ghost" onPress={() => router.replace(`/trips/${created.id}` as Href)}>
            {t('mobile.checkout.viewBooking')}
          </Button>
        ) : null}
      </ScrollView>
      <Modal
        open={priceChange !== null}
        onOpenChange={(open) => {
          if (!open) setPriceChange(null);
        }}
        title={t('checkout.priceChange.title')}
        description={t('checkout.priceChange.body')}
        closeLabel={t('common.close')}
        footer={
          <View className="gap-2">
            <Button fullWidth loading={busy} onPress={() => void acceptPrice()}>
              {t('checkout.priceChange.accept')}
            </Button>
            <Button variant="ghost" onPress={() => setPriceChange(null)}>
              {t('checkout.priceChange.decline')}
            </Button>
          </View>
        }
      >
        {priceChange ? (
          <View className="gap-2">
            <Text className="font-body text-body text-foreground">
              {t('checkout.priceChange.previous')}: {format.money(priceChange.previous)}
            </Text>
            <Text testID="new-total" className="font-body-bold text-body text-heading">
              {t('checkout.priceChange.current')}: {format.money(priceChange.current)}
            </Text>
          </View>
        ) : null}
      </Modal>
    </KeyboardScreen>
  );
}

/** Checkout (ADR-020, ADR-021): travellers, contact, how to pay, then the hosted payment page. */
export function CheckoutScreen() {
  const { quoteId } = useLocalSearchParams<{ quoteId: string }>();
  const { api } = useApp();
  const { t } = useT();
  const router = useRouter();
  const quote = useQuery({
    queryKey: ['quote', quoteId],
    staleTime: Infinity,
    queryFn: async () => {
      const { data, response } = await api.GET('/v1/quotes/{quoteId}', {
        params: { path: { quoteId } },
      });
      if (!data) throw new Error(String(response.status));
      return data;
    },
  });
  if (quote.isPending) return <Loading label={t('checkout.loadingQuote')} />;
  if (!quote.data) {
    return (
      <Notice
        title={t('checkout.expired.heading')}
        body={t('checkout.expired.body')}
        action={t('checkout.expired.cta')}
        onAction={() => router.back()}
      />
    );
  }
  return <Checkout quote={quote.data} />;
}
