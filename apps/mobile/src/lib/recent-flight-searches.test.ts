import type { FlightSearchForm } from '@suskii/shared';

import { preferences } from './cache';
import { daysFromToday } from './dates';
import { recentFlightSearches } from './recent-flight-searches';

const search = (destination: string, days = 20, adults = 1) => ({
  form: {
    tripType: 'one_way',
    origin: 'LOS',
    destination,
    departureDate: daysFromToday(days),
    travellers: { adults, children: 0, infants: 0 },
    cabinClass: 'economy',
    directOnly: false,
    flexibleDates: false,
  } satisfies FlightSearchForm,
  from: 'Lagos',
  to: destination,
});
const names = () => recentFlightSearches.list().map(({ to }) => to);

describe('recentFlightSearches', () => {
  beforeEach(() => preferences.clearAll());

  it('keeps the last three, newest first, the same route and dates once', () => {
    for (const to of ['ABV', 'ENU', 'KAN', 'PHC']) recentFlightSearches.remember(search(to));
    expect(names()).toEqual(['PHC', 'KAN', 'ENU']);
    recentFlightSearches.remember(search('ENU', 20, 2));
    expect(names()).toEqual(['ENU', 'PHC', 'KAN']);
    expect(recentFlightSearches.list()[0]?.form.travellers.adults).toBe(2);
  });

  it('drops a search once its first day has passed', () => {
    recentFlightSearches.remember(search('ABV', 3));
    recentFlightSearches.remember(search('ENU', 30));
    expect(recentFlightSearches.list(daysFromToday(3)).map(({ to }) => to)).toEqual(['ENU', 'ABV']);
    expect(recentFlightSearches.list(daysFromToday(4)).map(({ to }) => to)).toEqual(['ENU']);
  });

  it('ignores what it cannot trust in storage', () => {
    const stored = (value: unknown) =>
      preferences.set('search.flights.recent', JSON.stringify(value));
    preferences.set('search.flights.recent', 'not json');
    expect(names()).toEqual([]);
    stored({ form: 1 });
    expect(names()).toEqual([]);
    const good = search('ABV');
    stored([
      null,
      { ...good, from: '' },
      { ...good, form: { ...good.form, origin: 'nowhere' } },
      { ...good, form: { ...good.form, departureDate: '2020-01-01' } },
      good,
    ]);
    expect(names()).toEqual(['ABV']);
  });

  it('forgets them all', () => {
    recentFlightSearches.remember(search('ABV'));
    recentFlightSearches.clear();
    expect(names()).toEqual([]);
  });
});
