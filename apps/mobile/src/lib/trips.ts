import type { Schemas } from '@suskii/api-client';
import { utcToLocal } from '@suskii/shared';

import { readJson, secureCache, writeJson } from './cache';
import { toIso } from './dates';
import { secureStorage } from './secure-storage';

export type Booking = Schemas['Booking'];
export type BookingSummary = Schemas['BookingSummary'];

const DEVICE_TRIPS = 'trips.device';
const ACCOUNT_TRIPS = 'trips.account';
const bookingKey = (id: string): string => `booking.${id}`;

export interface CachedBooking {
  booking: Booking;
  /** When this copy was fetched (ISO), shown when the app is offline. */
  savedAt: string;
}

/**
 * Trips kept on the device (ADR-020): guest bookings made here (their access token lives in the
 * secure store), the account's trip list, and a copy of each opened booking for offline use.
 */
export const tripStore = {
  deviceTripIds(): string[] {
    return readJson<string[]>(secureCache(), DEVICE_TRIPS) ?? [];
  },

  async addGuestTrip(bookingId: string, token: string): Promise<void> {
    await secureStorage.saveBookingToken(bookingId, token);
    const ids = tripStore.deviceTripIds();
    if (!ids.includes(bookingId)) writeJson(secureCache(), DEVICE_TRIPS, [bookingId, ...ids]);
  },

  /** Removes a trip and everything kept for it on this device (not the booking itself). */
  async forget(bookingId: string): Promise<void> {
    writeJson(
      secureCache(),
      DEVICE_TRIPS,
      tripStore.deviceTripIds().filter((id) => id !== bookingId),
    );
    secureCache().remove(bookingKey(bookingId));
    await secureStorage.removeBookingToken(bookingId);
  },

  bookingHeaders: async (bookingId: string): Promise<Record<string, string>> => {
    const token = await secureStorage.bookingToken(bookingId);
    return token ? { 'X-Booking-Token': token } : {};
  },

  cachedBooking(bookingId: string): CachedBooking | null {
    return readJson<CachedBooking>(secureCache(), bookingKey(bookingId));
  },

  saveBooking(booking: Booking, now = new Date()): void {
    writeJson(secureCache(), bookingKey(booking.id), {
      booking,
      savedAt: now.toISOString(),
    } satisfies CachedBooking);
  },

  accountTrips(): BookingSummary[] {
    return readJson<BookingSummary[]>(secureCache(), ACCOUNT_TRIPS) ?? [];
  },

  saveAccountTrips(trips: BookingSummary[]): void {
    writeJson(secureCache(), ACCOUNT_TRIPS, trips);
  },

  /**
   * On sign-out: the account's list and every booking copy that is not a guest trip made here
   * go (including bookings opened from a link or a notification, which are not in the list).
   */
  forgetAccount(): void {
    const guest = new Set(tripStore.deviceTripIds().map(bookingKey));
    for (const key of secureCache().getAllKeys()) {
      if (key.startsWith(bookingKey('')) && !guest.has(key)) secureCache().remove(key);
    }
    secureCache().remove(ACCOUNT_TRIPS);
  },
};

/** A summary for a guest booking known only by its full record. */
export function summaryOf(booking: Booking): BookingSummary {
  const flight = booking.flight;
  const first = flight?.slices[0];
  const last = flight?.slices.at(-1);
  const roundTrip =
    flight?.slices.length === 2 &&
    flight.slices[1]?.origin.code === first?.destination.code &&
    flight.slices[1]?.destination.code === first?.origin.code;
  return {
    id: booking.id,
    reference: booking.reference,
    status: booking.status,
    vertical: booking.vertical,
    createdAt: booking.createdAt,
    total: booking.price.total,
    startsOn: first
      ? first.departureLocal.slice(0, 10)
      : (booking.hotel?.checkIn ?? startOf(booking)),
    endsOn:
      flight && flight.slices.length > 1 && last
        ? last.departureLocal.slice(0, 10)
        : (booking.hotel?.checkOut ?? endOf(booking)),
    flight:
      flight && first && last
        ? {
            tripType:
              flight.slices.length === 1 ? 'one_way' : roundTrip ? 'round_trip' : 'multi_city',
            origin: { code: first.origin.code, cityName: first.origin.cityName ?? null },
            destination: roundTrip
              ? { code: first.destination.code, cityName: first.destination.cityName ?? null }
              : { code: last.destination.code, cityName: last.destination.cityName ?? null },
            airline: flight.owner.name,
          }
        : null,
    hotel: booking.hotel ? { name: booking.hotel.name, cityName: booking.hotel.cityName } : null,
    product: productOf(booking),
  };
}

/**
 * The first and last local day of everything but flights and hotels, as the API's own list
 * counts them. A ride for now and a membership not yet started count from the booking's day.
 */
const startOf = (booking: Booking): string =>
  booking.package?.startDate ??
  booking.tour?.startsAtLocal.slice(0, 10) ??
  booking.visa?.travelDate ??
  booking.addon?.startDate ??
  booking.bus?.departsAtLocal.slice(0, 10) ??
  booking.rental?.pickupAtLocal.slice(0, 10) ??
  booking.assisted?.startDate ??
  (booking.ride ? toIso(new Date(booking.ride.scheduledFor ?? booking.createdAt)) : null) ??
  (booking.membership
    ? (booking.membership.term?.startsAt ?? booking.createdAt).slice(0, 10)
    : null) ??
  '';

const endOf = (booking: Booking): string | null => {
  const end =
    booking.package?.endDate ??
    booking.addon?.endDate ??
    (booking.bus
      ? utcToLocal(new Date(booking.bus.arrivesAt), booking.bus.timeZone).slice(0, 10)
      : null) ??
    booking.rental?.returnAtLocal.slice(0, 10) ??
    booking.assisted?.endDate ??
    booking.membership?.term?.endsAt.slice(0, 10) ??
    null;
  return end && end !== startOf(booking) ? end : null;
};

/** Everything but flights and hotels: title and place for the Trips list. */
function productOf(booking: Booking): BookingSummary['product'] {
  if (booking.package)
    return {
      title: booking.package.product.title,
      cityName: booking.package.cityName,
      countryCode: booking.package.countryCode,
    };
  if (booking.tour)
    return {
      title: booking.tour.product.title,
      cityName: booking.tour.cityName,
      countryCode: booking.tour.countryCode,
    };
  if (booking.visa)
    return {
      title: booking.visa.product.title,
      cityName: null,
      countryCode: booking.visa.destination,
    };
  if (booking.addon)
    return {
      title: booking.addon.product.title,
      cityName: booking.addon.cityName,
      countryCode: booking.addon.countryCode,
    };
  if (booking.bus)
    return {
      title: booking.bus.product.title,
      cityName: booking.bus.destination.cityName,
      countryCode: null,
    };
  if (booking.assisted)
    return {
      title: booking.assisted.product.title,
      cityName: booking.assisted.cityName,
      countryCode: booking.assisted.countryCode,
    };
  const local = booking.rental ?? booking.ride;
  if (local) return { title: local.product.title, cityName: local.cityName, countryCode: null };
  if (booking.membership)
    return { title: booking.membership.product.title, cityName: null, countryCode: null };
  return null;
}
