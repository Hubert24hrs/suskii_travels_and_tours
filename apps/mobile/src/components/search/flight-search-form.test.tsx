import type { Schemas } from '@suskii/api-client';
import { getMessages } from '@suskii/i18n';
import type { FlightFormDraft } from '@suskii/shared';
import { fireEvent, screen, within } from '@testing-library/react-native';
import { router } from 'expo-router';

import { daysFromToday } from '../../lib/dates';
import { json, mockApi, offline, renderWithApp } from '../../test/app';

import { FlightSearchForm, defaultFlightDraft, resetFlightSearchForm } from './flight-search-form';

const m = getMessages('en-NG');

const airport = (code: string, name: string, cityName: string): Schemas['PlaceSuggestion'] => ({
  type: 'airport',
  code,
  name,
  cityId: null,
  cityName,
  countryCode: 'NG',
  countryName: 'Nigeria',
  timeZone: 'Africa/Lagos',
});

const PLACES: Record<string, Schemas['PlaceSuggestion']> = {
  lagos: airport('LOS', 'Murtala Muhammed International Airport', 'Lagos'),
  enugu: airport('ENU', 'Akanu Ibiam International Airport', 'Enugu'),
};

/** The catalog answers the first word typed, as the real place search does. */
const places = (request: Request) => {
  const q = new URL(request.url).searchParams.get('q')?.toLowerCase() ?? '';
  const match = Object.entries(PLACES).find(([key]) => key.startsWith(q));
  return json({ items: match ? [match[1]] : [] });
};

/** A local calendar day as the pickers' test ids spell it. */
const dayId = (iso: string): string => `search-dates-day-${iso}`;

async function pick(testID: string, text: string, code: string): Promise<void> {
  await fireEvent.changeText(screen.getByTestId(testID), text);
  await fireEvent.press(await screen.findByTestId(`${testID}-option-${code}`));
}

/** Renders the form and answers how to take it down, as leaving its tab does. */
async function renderForm(initial?: FlightFormDraft): Promise<() => Promise<void>> {
  await renderWithApp(<FlightSearchForm initial={initial} />);
  return async () => {
    await screen.unmount();
  };
}

describe('FlightSearchForm', () => {
  beforeEach(() => resetFlightSearchForm());

  it('keeps every place with its flight when a flight in the middle is removed', async () => {
    mockApi({ 'GET /v1/catalog/places': places });
    await renderWithApp(<FlightSearchForm />);
    await fireEvent.press(
      screen.getByRole('radio', { name: m.search.flights.tripTypes.multi_city }),
    );
    await fireEvent.press(screen.getByTestId('search-add-leg'));
    await pick('search-legs-0-from', 'Lagos', 'LOS');
    await pick('search-legs-1-from', 'Lagos', 'LOS');
    await pick('search-legs-2-from', 'Enugu', 'ENU');
    const third = screen.getByTestId('search-legs-2-from').props.value as string;
    expect(third).toMatch(/Enugu/);

    await fireEvent.press(screen.getByRole('button', { name: /Remove flight 2/ }));

    expect(screen.getByTestId('search-legs-0-from').props.value).toMatch(/Lagos/);
    expect(screen.getByTestId('search-legs-1-from').props.value).toBe(third);
    expect(screen.queryByTestId('search-legs-2-from')).toBeNull();
  });

  it('keeps what was typed when its tab is left, and starts afresh once a day has passed', async () => {
    mockApi({ 'GET /v1/catalog/places': places });
    const first = await renderForm();
    await pick('search-from', 'Lagos', 'LOS');
    await fireEvent.press(screen.getByRole('radio', { name: m.search.flights.tripTypes.one_way }));
    const shown = screen.getByTestId('search-from').props.value as string;
    await first();

    const second = await renderForm();
    expect(screen.getByTestId('search-from').props.value).toBe(shown);
    expect(screen.getByRole('radio', { name: m.search.flights.tripTypes.one_way })).toBeChecked();
    await second();

    // The app stayed open until after the chosen day.
    const past = { ...defaultFlightDraft(), origin: 'LOS', departureDate: daysFromToday(-1) };
    const third = await renderForm(past);
    await third();
    await renderForm();
    expect(screen.getByTestId('search-from').props.value).toBe('');
  });

  it('opens the date and traveller pickers and searches the trip (Lagos to Enugu)', async () => {
    mockApi({ 'GET /v1/catalog/places': places });
    await renderWithApp(<FlightSearchForm />);

    await pick('search-from', 'Lagos', 'LOS');
    await pick('search-to', 'Enugu', 'ENU');

    // Depart - Return opens its sheet; two taps choose the range.
    const depart = daysFromToday(14);
    const back = daysFromToday(21);
    await fireEvent.press(screen.getByTestId('search-dates'));
    const calendar = await screen.findByTestId('search-dates-sheet');
    await fireEvent.press(within(calendar).getByTestId(dayId(depart)));
    await fireEvent.press(within(calendar).getByTestId(dayId(back)));
    await fireEvent.press(screen.getByTestId('search-dates-done'));
    expect(screen.queryByTestId('search-dates-sheet')).toBeNull();

    // Travellers opens its sheet; add an adult and a child.
    await fireEvent.press(screen.getByTestId('search-travellers'));
    expect(await screen.findByTestId('search-travellers-sheet')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('search-travellers-adults-add'));
    await fireEvent.press(screen.getByTestId('search-travellers-children-add'));
    await fireEvent.press(screen.getByTestId('search-travellers-done'));

    await fireEvent.press(screen.getByTestId('search-submit'));
    const path = jest.mocked(router.push).mock.calls[0]?.[0];
    expect(path).toMatch(/^\/search\/flights\?/);
    expect(path).toContain('trip=round_trip');
    expect(path).toContain('from=LOS');
    expect(path).toContain('to=ENU');
    expect(path).toContain(`depart=${depart}`);
    expect(path).toContain(`return=${back}`);
    expect(path).toContain('adults=2');
    expect(path).toContain('children=1');
  });

  it('carries direct-only and flexible dates into the search, and links to group requests', async () => {
    mockApi({ 'GET /v1/catalog/places': places });
    await renderWithApp(<FlightSearchForm />);

    await pick('search-from', 'Lagos', 'LOS');
    await pick('search-to', 'Enugu', 'ENU');
    await fireEvent.press(screen.getByTestId('search-direct'));
    await fireEvent.press(screen.getByTestId('search-flexible'));
    await fireEvent.press(screen.getByTestId('search-submit'));
    const path = jest.mocked(router.push).mock.calls[0]?.[0];
    expect(path).toContain('direct=1');
    expect(path).toContain('flex=1');

    // A booking takes up to nine travellers; a larger group is a request to the team.
    await fireEvent.press(screen.getByTestId('search-group-request'));
    expect(router.push).toHaveBeenLastCalledWith('/search/groups');

    // A multi-city trip has no strip of nearby days to show.
    await fireEvent.press(
      screen.getByRole('radio', { name: m.search.flights.tripTypes.multi_city }),
    );
    expect(screen.queryByTestId('search-flexible')).toBeNull();
  });

  it('closes a picker from its close button and from the backdrop', async () => {
    mockApi({});
    await renderWithApp(<FlightSearchForm />);

    await fireEvent.press(screen.getByTestId('search-travellers'));
    await fireEvent.press(await screen.findByTestId('search-travellers-sheet-close'));
    expect(screen.queryByTestId('search-travellers-sheet')).toBeNull();

    await fireEvent.press(screen.getByTestId('search-dates'));
    // The backdrop is hidden from screen readers behind the modal sheet; they use Close.
    await fireEvent.press(
      await screen.findByTestId('search-dates-sheet-backdrop', { includeHiddenElements: true }),
    );
    expect(screen.queryByTestId('search-dates-sheet')).toBeNull();
  });

  it('says when places cannot load, and asks for a pick instead of "required"', async () => {
    mockApi({ 'GET /v1/catalog/places': offline });
    await renderWithApp(<FlightSearchForm />);

    await fireEvent.changeText(screen.getByTestId('search-from'), 'Lagos');
    expect(await screen.findByText(m.search.places.unavailable)).toBeOnTheScreen();
    expect(screen.queryByText(m.search.places.noResults)).toBeNull();

    await fireEvent.press(screen.getByTestId('search-submit'));
    expect(await screen.findByText(m.search.places.choose)).toBeOnTheScreen();
    expect(router.push).not.toHaveBeenCalled();
  });
});
