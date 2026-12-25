import { createFlightSearchFormSchema, type FlightSearchForm } from '@suskii/shared';

import { preferences } from './cache';
import { localToday } from './recent-hotel-searches';

/** A flight search worth offering again: the form and the cities it names. Nothing personal. */
export interface RecentFlightSearch {
  form: FlightSearchForm;
  /** The first origin and the last destination, as the results named them. */
  from: string;
  to: string;
}

const KEY = 'search.flights.recent';
const KEPT = 3;

const isName = (value: unknown): value is string =>
  typeof value === 'string' && value.length > 0 && value.length <= 80;

/** The first day of travel. */
export const firstDeparture = (form: FlightSearchForm): string =>
  form.tripType === 'multi_city' ? (form.legs[0]?.departureDate ?? '') : form.departureDate;

/** Checked with the rules of the form itself: a search it would refuse is not offered. */
function checked(entry: unknown): RecentFlightSearch | null {
  if (typeof entry !== 'object' || entry === null) return null;
  const { form, from, to } = entry as Record<string, unknown>;
  if (!isName(from) || !isName(to)) return null;
  const result = createFlightSearchFormSchema().safeParse(form);
  return result.success ? { form: result.data, from, to } : null;
}

/** The route and dates, whatever the travellers and the cabin. */
const trip = (form: FlightSearchForm): string =>
  JSON.stringify(
    form.tripType === 'multi_city'
      ? form.legs.map((leg) => [leg.origin, leg.destination, leg.departureDate])
      : [
          form.origin,
          form.destination,
          form.departureDate,
          form.tripType === 'round_trip' ? form.returnDate : null,
        ],
  );

/**
 * The last flight searches on this device, newest first, under the rules of the hotel searches
 * (ADR-097): kept in the app's settings store, never sent anywhere, checked again when read,
 * dropped once the first flight's day has passed and cleared with the account's data.
 */
export const recentFlightSearches = {
  list(today = localToday()): RecentFlightSearch[] {
    let stored: unknown;
    try {
      stored = JSON.parse(preferences.getString(KEY) ?? '[]');
    } catch {
      return [];
    }
    return (Array.isArray(stored) ? stored : [])
      .map(checked)
      .filter((search): search is RecentFlightSearch => search !== null)
      .filter((search) => firstDeparture(search.form) >= today)
      .slice(0, KEPT);
  },
  /** Remembers a search that returned flights; the same route and dates move to the front. */
  remember(search: RecentFlightSearch, today = localToday()): void {
    if (!checked(search)) return;
    const others = this.list(today).filter((entry) => trip(entry.form) !== trip(search.form));
    preferences.set(KEY, JSON.stringify([search, ...others].slice(0, KEPT)));
  },
  clear(): void {
    preferences.remove(KEY);
  },
};
