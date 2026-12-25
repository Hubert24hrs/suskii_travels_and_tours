import type { ApiClient, Schemas } from './api';
import { problemSlug } from './api';
import { attestationHeader } from './attestation';
import type { IdempotencyKeys } from './idempotency';
import type { PaymentStart } from './payment';

export type BookingPayment = PaymentStart | { kind: 'wallet-insufficient' };

/**
 * Starts a booking's payment from checkout or the trip screen (ADR-021), under the screen's own
 * idempotency keys: after a lost answer the same payment is asked for again, never a second one.
 * A request without an answer throws `NetworkError`, so the screen can say what happened.
 */
export async function payBooking(
  api: ApiClient,
  keys: IdempotencyKeys,
  bookingId: string,
  headers: Record<string, string>,
  body: Schemas['StartPaymentRequestInput'],
): Promise<BookingPayment> {
  const attestation = await attestationHeader(api);
  const { data, error, response } = await api.POST('/v1/bookings/{bookingId}/payments', {
    params: {
      path: { bookingId },
      header: {
        ...headers,
        'Idempotency-Key': keys.for('pay', `${bookingId} ${JSON.stringify(body)}`),
        ...(attestation ? { 'X-Suskii-Attestation': attestation } : {}),
      },
    },
    body,
  });
  keys.answered('pay', response.status, error);
  if (data)
    return data.checkoutUrl
      ? { kind: 'redirect', checkoutUrl: data.checkoutUrl }
      : { kind: 'paid' };
  if (response.status === 410) return { kind: 'expired' };
  switch (problemSlug(error)) {
    case 'price-changed': {
      const change = (error as { priceChange?: Schemas['BookingPriceChange'] }).priceChange;
      return change ? { kind: 'price-changed', change } : { kind: 'error' };
    }
    case 'payment-provider-unavailable':
      return { kind: 'provider-unavailable' };
    case 'payment-method-unavailable':
      return { kind: 'method-unavailable' };
    case 'attestation-required':
      return { kind: 'device' };
    case 'wallet-insufficient':
      return { kind: 'wallet-insufficient' };
    // Company wallet (ADR-090): short of funds, or not this traveller's to spend.
    case 'company-wallet-insufficient':
      return { kind: 'company-wallet-insufficient' };
    case 'company-wallet-unavailable':
      return { kind: 'company-wallet-unavailable' };
    case null:
    default:
      return { kind: 'error' };
  }
}

/** The balance of the traveller's own wallet pays the whole amount, or it is not offered. */
export const walletCovers = (
  wallet: Schemas['Money'] | null | undefined,
  due: Schemas['Money'] | null,
): boolean =>
  Boolean(
    wallet &&
    due &&
    due.amountMinor > 0 &&
    wallet.currency === due.currency &&
    wallet.amountMinor >= due.amountMinor,
  );
