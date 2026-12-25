import { bookingHeaders } from '../../lib/booking-token';
import { browserApi, type Schemas } from '../../lib/browser-api';

type BookingStatus = Schemas['Booking']['status'];

/** Nothing has been paid: cancelling costs nothing and puts seats, cars and promo codes back. */
const UNPAID: readonly BookingStatus[] = ['DRAFT', 'PRICED', 'HELD', 'AWAITING_PAYMENT'];
/** Already over without a payment, as when an earlier cancellation's answer was lost. */
const CLOSED: readonly BookingStatus[] = ['CANCELLED', 'EXPIRED', 'FAILED'];

/**
 * What a booking is made of, as one string: the request without the parts that differ between
 * two sends of the same details (the single-use bot check and the ad attribution). Two equal
 * strings are the same booking; anything else needs a new one.
 */
export function bookedDetails(request: object): string {
  const { turnstileToken, marketing, ...details } = request as Record<string, unknown>;
  void turnstileToken;
  void marketing;
  return JSON.stringify(details);
}

/**
 * Closes the unpaid booking the traveller's edits replace. `released` only when it can no longer
 * be paid, so the caller may book again; `settled` when it took a payment meanwhile (in another
 * tab), which nothing here may undo; `failed` when the API could not cancel it.
 */
export async function releaseUnpaidBooking(
  bookingId: string,
): Promise<'released' | 'settled' | 'failed'> {
  const params = { path: { bookingId } };
  const current = await browserApi().GET('/v1/bookings/{bookingId}', {
    params,
    headers: bookingHeaders(bookingId),
  });
  if (!current.data) return 'failed';
  if (CLOSED.includes(current.data.status)) return 'released';
  if (!UNPAID.includes(current.data.status)) return 'settled';
  const cancelled = await browserApi().POST('/v1/bookings/{bookingId}/cancel', {
    params,
    headers: bookingHeaders(bookingId),
    body: {},
  });
  return cancelled.data?.status === 'CANCELLED' ? 'released' : 'failed';
}
