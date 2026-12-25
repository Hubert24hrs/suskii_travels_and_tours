import { getMessages } from '@suskii/i18n';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { getDocumentAsync } from 'expo-document-picker';
import { File } from 'expo-file-system';
import { router, useLocalSearchParams } from 'expo-router';
import { Share } from 'react-native';

import { busHolds } from '../lib/bus-holds';
import { openSecureCache, secureCache } from '../lib/cache';
import { tripStore } from '../lib/trips';
import {
  chooseDate,
  json,
  mockApi,
  offline,
  pinClock,
  renderWithApp,
  signedInSession,
} from '../test/app';
import {
  BOOKING_ID,
  BUS_HOLD_ID,
  BUS_TRIP_ID,
  QUOTE_ID,
  RESERVATION_ID,
  RIDE_ID,
  busBooking,
  busCities,
  busTrip,
  busTripCard,
  carsFeatures,
  rentalBooking,
  rentalReservation,
  rentalVehicle,
  ride,
  rideBooking,
  ridePlaces,
} from '../test/fixtures';

import { BusSearchScreen } from './bus-search-screen';
import { BusTripScreen } from './bus-trip-screen';
import { CarsScreen } from './cars-screen';
import { HomeScreen } from './home-screen';
import { LiveRideScreen } from './live-ride-screen';
import { RentalCarScreen } from './rental-car-screen';
import { RentalSearchScreen } from './rental-search-screen';
import { RideRequestScreen } from './ride-request-screen';
import { TripScreen } from './trip-screen';

jest.mock('../lib/push', () => ({ followBooking: jest.fn(() => Promise.resolve(true)) }));

const m = getMessages('en-NG');
/** Puts a picked file in the mocked file system (jest.setup.js). */
const writeFile = (uri: string, bytes: Uint8Array): void =>
  (File as unknown as { __write: (uri: string, bytes: Uint8Array) => void }).__write(uri, bytes);
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const quoteCreated = { quoteId: QUOTE_ID, expiresAt: '2026-10-01T09:30:00.000Z' };

const [YABA, VI] = ridePlaces.places;

/** Yaba to Victoria Island on the ride request form. */
async function choosePlaces(): Promise<void> {
  await fireEvent.press(await screen.findByTestId(`ride-pickup-${YABA?.id ?? ''}`));
  await fireEvent.press(screen.getByTestId(`ride-dropoff-${VI?.id ?? ''}`));
}

async function bodyBytes(request: Request | undefined): Promise<Uint8Array> {
  return new Uint8Array((await request?.arrayBuffer()) ?? new ArrayBuffer(0));
}

/** Home's deals and Cars requests; the flight form's AI search status call is not counted. */
const dealsAndCars = (calls: Request[]): Request[] =>
  calls.filter((call) => /^\/v1\/(deals|cars)\//.test(new URL(call.url).pathname));

describe('Cars on mobile', () => {
  beforeEach(async () => {
    await openSecureCache();
    secureCache().clearAll();
    busHolds.clear();
  });

  describe('entry points', () => {
    it('links the Cars hub from the Cars tab only', async () => {
      mockApi({
        'GET /v1/deals/flights': () => json({ currency: 'NGN', origins: [], deals: [] }),
        'GET /v1/cars/features': () => json(carsFeatures),
      });
      await renderWithApp(<HomeScreen />);

      await screen.findByTestId('search-tab-cars');
      for (const tab of ['flights', 'hotels', 'packages', 'tours']) {
        await fireEvent.press(screen.getByTestId(`search-tab-${tab}`));
        expect(screen.queryByTestId('home-cars')).toBeNull();
      }
      await fireEvent.press(screen.getByTestId('search-tab-cars'));
      await fireEvent.press(screen.getByTestId('home-cars'));
      expect(router.push).toHaveBeenCalledWith('/cars');
    });

    it('offers each switched-on Cars product from the home search card', async () => {
      mockApi({
        'GET /v1/deals/flights': () => json({ currency: 'NGN', origins: [], deals: [] }),
        'GET /v1/cars/features': () => json({ ...carsFeatures, rentals: false }),
      });
      await renderWithApp(<HomeScreen />);

      await fireEvent.press(await screen.findByTestId('search-tab-cars'));
      expect(screen.getByTestId('home-cars-products')).toBeOnTheScreen();
      expect(screen.getByTestId('home-cars-rides')).toBeOnTheScreen();
      expect(screen.queryByTestId('home-cars-rentals')).toBeNull();
      await fireEvent.press(screen.getByTestId('home-cars-buses'));
      expect(router.push).toHaveBeenCalledWith('/buses');
      expect(screen.queryByTestId('server-unreachable')).toBeNull();
    });

    it('hides the Cars card and tab when every product is off', async () => {
      const { calls } = mockApi({
        'GET /v1/deals/flights': () => json({ currency: 'NGN', origins: [], deals: [] }),
        'GET /v1/cars/features': () =>
          json({ ...carsFeatures, buses: false, rides: false, rentals: false }),
      });
      await renderWithApp(<HomeScreen />);
      await screen.findByText(m.hero.headline);
      await waitFor(() => expect(dealsAndCars(calls)).toHaveLength(2));
      expect(screen.queryByTestId('home-cars')).toBeNull();
      expect(screen.queryByTestId('search-tab-cars')).toBeNull();
      expect(screen.queryByTestId('server-unreachable')).toBeNull();
    });

    it('keeps Cars on home and says so when the API cannot be reached', async () => {
      let reachable = false;
      const { calls } = mockApi({
        'GET /v1/deals/flights': (request) =>
          reachable ? json({ currency: 'NGN', origins: [], deals: [] }) : offline(request),
        'GET /v1/cars/features': (request) =>
          reachable ? json({ ...carsFeatures, rentals: false }) : offline(request),
      });
      await renderWithApp(<HomeScreen />);

      expect(await screen.findByTestId('server-unreachable')).toBeOnTheScreen();
      expect(screen.getByText(m.mobile.home.unreachable)).toBeOnTheScreen();
      // Only the test build points to Account, Test server.
      expect(screen.queryByTestId('server-set-test-server')).toBeNull();
      await fireEvent.press(screen.getByTestId('search-tab-cars'));
      expect(screen.getByTestId('home-cars')).toBeOnTheScreen();
      expect(screen.getByTestId('home-cars-buses')).toBeOnTheScreen();
      expect(screen.getByTestId('home-cars-rides')).toBeOnTheScreen();
      expect(screen.getByTestId('home-cars-rentals')).toBeOnTheScreen();

      reachable = true;
      await fireEvent.press(screen.getByTestId('server-retry'));
      await waitFor(() => expect(screen.queryByTestId('server-unreachable')).toBeNull());
      expect(dealsAndCars(calls)).toHaveLength(4);
      expect(screen.queryByTestId('home-cars-rentals')).toBeNull();
      expect(screen.getByTestId('home-cars-buses')).toBeOnTheScreen();
    });

    it('explains on the Cars hub when the API cannot be reached, and recovers', async () => {
      let reachable = false;
      mockApi({
        'GET /v1/cars/features': (request) => (reachable ? json(carsFeatures) : offline(request)),
      });
      await renderWithApp(<CarsScreen />, await signedInSession());

      expect(await screen.findByTestId('server-unreachable')).toBeOnTheScreen();
      expect(screen.getByTestId('cars-buses')).toBeOnTheScreen();
      expect(screen.getByTestId('cars-rides')).toBeOnTheScreen();
      expect(screen.getByTestId('cars-rentals')).toBeOnTheScreen();
      // Driver mode needs the API to confirm rides are on.
      expect(screen.queryByTestId('cars-drive')).toBeNull();

      reachable = true;
      await fireEvent.press(screen.getByTestId('server-retry'));
      expect(await screen.findByTestId('cars-drive')).toBeOnTheScreen();
      expect(screen.queryByTestId('server-unreachable')).toBeNull();
    });

    it('offers ticket scanning to operator agents only', async () => {
      mockApi({ 'GET /v1/cars/features': () => json({ ...carsFeatures, rentals: false }) });
      await renderWithApp(<CarsScreen />, await signedInSession());
      expect(await screen.findByTestId('cars-buses')).toBeOnTheScreen();
      expect(screen.getByTestId('cars-rides')).toBeOnTheScreen();
      expect(screen.getByTestId('cars-drive')).toBeOnTheScreen();
      expect(screen.queryByTestId('cars-rentals')).toBeNull();
      expect(screen.queryByTestId('cars-scan')).toBeNull();
    });

    it('shows the scanner entry to an operator agent', async () => {
      mockApi({ 'GET /v1/cars/features': () => json(carsFeatures) });
      await renderWithApp(
        <CarsScreen />,
        await signedInSession({ roles: ['customer', 'operator_agent'] }),
      );
      await fireEvent.press(await screen.findByTestId('cars-scan'));
      expect(router.push).toHaveBeenCalledWith('/operator/scan');
    });
  });

  describe('buses', () => {
    it('searches a route and opens a departure for the chosen seats', async () => {
      const { calls } = mockApi({
        'GET /v1/buses/cities': () => json(busCities),
        'GET /v1/buses/search': () => json({ trips: [busTripCard] }),
      });
      await renderWithApp(<BusSearchScreen />);

      await fireEvent.press(await screen.findByTestId('bus-from-Lagos'));
      await fireEvent.press(screen.getByTestId('bus-to-Ibadan'));
      await fireEvent.press(screen.getByTestId('bus-seats-2'));
      await fireEvent.press(screen.getByTestId('bus-search-submit'));

      const card = await screen.findByTestId(`bus-trip-${BUS_TRIP_ID}`);
      expect(card).toHaveTextContent(/Lagoon Express/);
      expect(card).toHaveTextContent(/₦8,500/);
      // Known amenities are named; one the app does not know yet is left out.
      expect(card).toHaveTextContent(/Air conditioning/);
      expect(card).not.toHaveTextContent(/a_future_amenity/);
      const search = new URL(calls.find((request) => request.url.includes('/search'))?.url ?? '');
      expect(Object.fromEntries(search.searchParams)).toMatchObject({
        from: 'Lagos',
        to: 'Ibadan',
        seats: '2',
        currency: 'NGN',
      });
      expect(search.searchParams.get('date')).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      await fireEvent.press(card);
      expect(router.push).toHaveBeenCalledWith(`/buses/trips/${BUS_TRIP_ID}?seats=2`);
    });

    it('finds a city by typing: the chips narrow, and a name typed in full is chosen', async () => {
      const { calls } = mockApi({
        'GET /v1/buses/cities': () => json(busCities),
        'GET /v1/buses/search': () => json({ trips: [busTripCard] }),
      });
      await renderWithApp(<BusSearchScreen />);

      // Typing narrows the list to what matches, whatever the case or the accents.
      await fireEvent.changeText(await screen.findByTestId('bus-from-search'), 'lag');
      expect(screen.getByTestId('bus-from-Lagos')).toBeOnTheScreen();
      expect(screen.queryByTestId('bus-from-Ibadan')).toBeNull();
      // The keyboard's search key takes the only city left; the bar then shows its name.
      await fireEvent(screen.getByTestId('bus-from-search'), 'submitEditing');
      expect(screen.getByTestId('bus-from-search').props.value).toBe('Lagos');
      expect(screen.getByTestId('bus-from-Lagos').props.accessibilityState).toMatchObject({
        checked: true,
      });

      // A name typed in full needs no tap; the city already chosen is not offered again.
      expect(screen.queryByTestId('bus-to-Lagos')).toBeNull();
      await fireEvent.changeText(screen.getByTestId('bus-to-search'), ' ibadan ');
      // Nothing we serve matches: the list says so instead of standing empty.
      await fireEvent.changeText(screen.getByTestId('bus-from-search'), 'Lagoss');
      expect(screen.getByTestId('bus-from-empty')).toHaveTextContent(m.cars.buses.noCityMatch);
      await fireEvent.press(screen.getByTestId('bus-search-submit'));
      expect(screen.getByText(m.cars.buses.anyCity)).toBeOnTheScreen();
      expect(calls.some((request) => request.url.includes('/v1/buses/search'))).toBe(false);

      await fireEvent.changeText(screen.getByTestId('bus-from-search'), 'Lagos');
      await fireEvent.press(screen.getByTestId('bus-search-submit'));
      await screen.findByTestId(`bus-trip-${BUS_TRIP_ID}`);
      const search = new URL(calls.find((request) => request.url.includes('/search'))?.url ?? '');
      expect(Object.fromEntries(search.searchParams)).toMatchObject({
        from: 'Lagos',
        to: 'Ibadan',
      });
    });

    it('holds two seats, quotes the hold and opens checkout', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ tripId: BUS_TRIP_ID });
      const { calls } = mockApi({
        [`GET /v1/buses/trips/${BUS_TRIP_ID}`]: () => json(busTrip()),
        [`POST /v1/buses/trips/${BUS_TRIP_ID}/holds`]: () =>
          json(
            {
              holdId: BUS_HOLD_ID,
              holdToken: 'hold-token',
              tripId: BUS_TRIP_ID,
              seats: ['1A', '2A'],
              expiresAt: '2026-10-01T09:10:00.000Z',
            },
            201,
          ),
        'POST /v1/inhouse-quotes': () => json(quoteCreated, 201),
      });
      await renderWithApp(<BusTripScreen />);

      expect(await screen.findByTestId('seat-1B')).toBeDisabled();
      await fireEvent.press(screen.getByTestId('seat-1A'));
      await fireEvent.press(screen.getByTestId('seat-2A'));
      expect(screen.getByTestId('seats-chosen')).toHaveTextContent(/2 seats chosen \(1A, 2A\)/);
      await fireEvent.press(screen.getByTestId('hold-seats'));

      await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE_ID}`));
      const hold = calls.find((request) => request.url.endsWith('/holds'));
      expect(await hold?.json()).toEqual({ seats: ['1A', '2A'] });
      const quote = calls.find((request) => request.url.endsWith('/v1/inhouse-quotes'));
      expect(await quote?.json()).toEqual({
        kind: 'bus',
        holdId: BUS_HOLD_ID,
        holdToken: 'hold-token',
        currency: 'NGN',
      });
    });

    describe('coming back from checkout', () => {
      const HOLDS = `/v1/buses/trips/${BUS_TRIP_ID}/holds`;
      const hold = (holdId: string, seats: string[]) => ({
        holdId,
        holdToken: 'hold-token',
        tripId: BUS_TRIP_ID,
        seats,
        expiresAt: new Date(Date.now() + 8 * 60_000).toISOString(),
      });
      /** The map as the API answers it now: this traveller's own seats read as held. */
      const heldMap = () =>
        busTrip({
          seatMap: {
            rows: [
              [{ seatNumber: '1A', state: 'held' }, null, { seatNumber: '1B', state: 'sold' }],
              [{ seatNumber: '2A', state: 'held' }, null, { seatNumber: '2B', state: 'available' }],
            ],
          },
        });
      const sent = (calls: Request[]) =>
        calls
          .filter((call) => call.method !== 'GET')
          .map((call) => `${call.method} ${new URL(call.url).pathname}`);

      beforeEach(() => {
        jest.mocked(useLocalSearchParams).mockReturnValue({ tripId: BUS_TRIP_ID });
        busHolds.remember(hold(BUS_HOLD_ID, ['1A']));
      });

      it('goes on with the seats already held, without a second hold', async () => {
        const { calls } = mockApi({
          [`GET /v1/buses/trips/${BUS_TRIP_ID}`]: () => json(heldMap()),
          'POST /v1/inhouse-quotes': () => json(quoteCreated, 201),
        });
        await renderWithApp(<BusTripScreen />);
        expect(await screen.findByTestId('seats-chosen')).toHaveTextContent(/1A/);
        // 2A is held by someone else.
        expect(screen.getByTestId('seat-2A')).toBeDisabled();
        await fireEvent.press(screen.getByTestId('hold-seats'));

        await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE_ID}`));
        expect(sent(calls)).toEqual(['POST /v1/inhouse-quotes']);
        expect(await calls.at(-1)?.json()).toMatchObject({
          holdId: BUS_HOLD_ID,
          holdToken: 'hold-token',
        });
      });

      it('gives the held seats back before holding another choice', async () => {
        const { calls } = mockApi({
          [`GET /v1/buses/trips/${BUS_TRIP_ID}`]: () => json(heldMap()),
          [`DELETE /v1/buses/holds/${BUS_HOLD_ID}`]: () => new Response(null, { status: 204 }),
          [`POST ${HOLDS}`]: () => json(hold('hold-2', ['1A', '2B']), 201),
          'POST /v1/inhouse-quotes': () => json(quoteCreated, 201),
        });
        await renderWithApp(<BusTripScreen />);
        await fireEvent.press(await screen.findByTestId('seat-2B'));
        await fireEvent.press(screen.getByTestId('hold-seats'));

        await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE_ID}`));
        expect(sent(calls)).toEqual([
          `DELETE /v1/buses/holds/${BUS_HOLD_ID}`,
          `POST ${HOLDS}`,
          'POST /v1/inhouse-quotes',
        ]);
        const released = calls.find((call) => call.method === 'DELETE');
        expect(released?.headers.get('X-Hold-Token')).toBe('hold-token');
        expect(busHolds.current(BUS_TRIP_ID)?.holdId).toBe('hold-2');
      });

      it('holds the seats afresh when the API says the hold is over', async () => {
        let quotes = 0;
        const { calls } = mockApi({
          [`GET /v1/buses/trips/${BUS_TRIP_ID}`]: () => json(heldMap()),
          [`POST ${HOLDS}`]: () => json(hold('hold-3', ['1A']), 201),
          'POST /v1/inhouse-quotes': () => {
            quotes += 1;
            return quotes === 1
              ? json({ type: 'urn:suskii:problem:seat-taken', title: 'Over', status: 409 }, 409)
              : json(quoteCreated, 201);
          },
        });
        await renderWithApp(<BusTripScreen />);
        await fireEvent.press(await screen.findByTestId('hold-seats'));

        await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE_ID}`));
        expect(sent(calls)).toEqual([
          'POST /v1/inhouse-quotes',
          `POST ${HOLDS}`,
          'POST /v1/inhouse-quotes',
        ]);
      });
    });

    it('reloads the map when someone else took a seat first', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ tripId: BUS_TRIP_ID });
      let loads = 0;
      mockApi({
        [`GET /v1/buses/trips/${BUS_TRIP_ID}`]: () => {
          loads += 1;
          return json(busTrip());
        },
        [`POST /v1/buses/trips/${BUS_TRIP_ID}/holds`]: () =>
          json({ type: 'urn:suskii:problem:seat-taken', title: 'Seat taken', status: 409 }, 409),
      });
      await renderWithApp(<BusTripScreen />);
      await fireEvent.press(await screen.findByTestId('seat-2B'));
      await fireEvent.press(screen.getByTestId('hold-seats'));

      expect(await screen.findByRole('alert')).toHaveTextContent(m.cars.buses.trip.errors.taken);
      await waitFor(() => expect(loads).toBe(2));
      expect(screen.getByTestId('seats-chosen')).toHaveTextContent(/0 seats chosen/);
      expect(router.push).not.toHaveBeenCalled();
    });

    it('shows one QR boarding pass per seat', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ id: BOOKING_ID });
      mockApi({ [`GET /v1/bookings/${BOOKING_ID}`]: () => json(busBooking()) });
      await renderWithApp(<TripScreen />);

      expect(await screen.findByTestId('ticket-qr-1A')).toBeOnTheScreen();
      expect(screen.getByTestId('ticket-qr-2A')).toBeOnTheScreen();
      expect(screen.getByLabelText('Boarding QR code for seat 1A')).toBeOnTheScreen();
      expect(screen.getByTestId('trip-cars')).toHaveTextContent(/Lagos to Ibadan/);
      expect(screen.getByText(/Seat 2A · Bola Okafor/)).toBeOnTheScreen();
    });

    it('draws the boarding passes from the copy saved on the phone when offline', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ id: BOOKING_ID });
      // No connection at the coach door: the copy saved at the last visit still draws the codes.
      tripStore.saveBooking(busBooking());
      mockApi({ [`GET /v1/bookings/${BOOKING_ID}`]: offline });
      await renderWithApp(<TripScreen />);
      expect(await screen.findByText(m.mobile.offline)).toBeOnTheScreen();
      expect(screen.getByTestId('ticket-qr-1A')).toBeOnTheScreen();
      expect(screen.getByTestId('ticket-qr-2A')).toBeOnTheScreen();
    });

    it('draws no QR code for a boarded or cancelled ticket', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ id: BOOKING_ID });
      const base = busBooking();
      mockApi({
        [`GET /v1/bookings/${BOOKING_ID}`]: () =>
          json(
            busBooking({
              busTickets: base.busTickets.map((ticket, index) => ({
                ...ticket,
                status: index === 0 ? 'boarded' : 'void',
                boardedAt: index === 0 ? '2026-11-02T06:40:00.000Z' : null,
              })),
            }),
          ),
      });
      await renderWithApp(<TripScreen />);
      expect(await screen.findByTestId('ticket-state-1A')).toHaveTextContent(
        m.booking.cars.bus.ticketStates.boarded,
      );
      expect(screen.getByTestId('ticket-state-2A')).toHaveTextContent(
        m.booking.cars.bus.ticketStates.void,
      );
      expect(screen.queryByTestId('ticket-qr-1A')).toBeNull();
      expect(screen.queryByTestId('ticket-qr-2A')).toBeNull();
    });
  });

  describe('rides', () => {
    afterEach(() => jest.useRealTimers());

    it('asks a signed-out visitor to sign in first', async () => {
      mockApi({});
      await renderWithApp(<RideRequestScreen />);
      expect(await screen.findByTestId('account-required')).toBeOnTheScreen();
    });

    it('quotes a ride between two places and opens checkout', async () => {
      const { calls } = mockApi({
        'GET /v1/rides/places': () => json(ridePlaces),
        'POST /v1/inhouse-quotes': () => json(quoteCreated, 201),
      });
      await renderWithApp(<RideRequestScreen />, await signedInSession());

      await choosePlaces();
      await fireEvent.press(screen.getByTestId('ride-category-comfort'));
      await fireEvent.press(screen.getByTestId('ride-quote'));

      await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE_ID}`));
      const quote = calls.find((request) => request.url.endsWith('/v1/inhouse-quotes'));
      expect(await quote?.json()).toEqual({
        kind: 'ride',
        category: 'comfort',
        pickup: { label: 'Yaba', lat: 6.5095, lng: 3.3711 },
        dropoff: { label: 'Victoria Island', lat: 6.4281, lng: 3.4219 },
        scheduledFor: null,
        currency: 'NGN',
      });
    });

    it('books a ride for later at a time on the 24 hour clock, from today to a week ahead', async () => {
      pinClock('2026-11-01T09:00:00Z');
      const { calls } = mockApi({
        'GET /v1/rides/places': () => json(ridePlaces),
        'POST /v1/inhouse-quotes': () => json(quoteCreated, 201),
      });
      await renderWithApp(<RideRequestScreen />, await signedInSession());

      await choosePlaces();
      await fireEvent.press(screen.getByRole('radio', { name: m.cars.rides.later }));
      expect(screen.getByTestId('ride-at')).toHaveTextContent(m.mobile.datePicker.chooseDateTime);
      await fireEvent.press(screen.getByTestId('ride-at'));
      expect(
        screen.getByRole('button', { name: m.search.datePicker.previousMonth }),
      ).toBeDisabled();
      expect(screen.getByTestId('ride-at-day-2026-11-01')).toBeEnabled();
      expect(screen.getByTestId('ride-at-day-2026-11-08')).toBeEnabled();
      expect(screen.getByTestId('ride-at-day-2026-11-09')).toBeDisabled();
      await fireEvent.press(screen.getByTestId('ride-at-sheet-close'));

      await chooseDate('ride-at', '2026-11-02T18:45');
      expect(screen.getByTestId('ride-at')).toHaveTextContent('2 Nov 2026 18:45');
      await fireEvent.press(screen.getByTestId('ride-quote'));

      await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE_ID}`));
      const quote = calls.find((request) => request.url.endsWith('/v1/inhouse-quotes'));
      // The phone's wall time as an instant, as when the time was typed.
      expect(await quote?.json()).toMatchObject({
        scheduledFor: new Date(2026, 10, 2, 18, 45).toISOString(),
      });
    });

    it('finds the pick-up and the drop-off by typing them', async () => {
      const { calls } = mockApi({
        'GET /v1/rides/places': () => json(ridePlaces),
        'POST /v1/inhouse-quotes': () => json(quoteCreated, 201),
      });
      await renderWithApp(<RideRequestScreen />, await signedInSession());

      await fireEvent.changeText(await screen.findByTestId('ride-pickup-search'), 'yab');
      expect(screen.queryByTestId(`ride-pickup-${VI?.id ?? ''}`)).toBeNull();
      await fireEvent.press(screen.getByTestId(`ride-pickup-${YABA?.id ?? ''}`));
      expect(screen.getByTestId('ride-pickup-search').props.value).toBe('Yaba');
      await fireEvent.changeText(screen.getByTestId('ride-dropoff-search'), 'victoria island');
      await fireEvent.press(screen.getByTestId('ride-quote'));

      await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE_ID}`));
      const quote = calls.find((request) => request.url.endsWith('/v1/inhouse-quotes'));
      expect(await quote?.json()).toMatchObject({
        pickup: { label: 'Yaba' },
        dropoff: { label: 'Victoria Island' },
      });
    });

    it('explains a trip outside the area served', async () => {
      mockApi({
        'GET /v1/rides/places': () => json(ridePlaces),
        'POST /v1/inhouse-quotes': () =>
          json(
            {
              type: 'urn:suskii:problem:quote-invalid',
              title: 'This ride cannot be booked',
              status: 422,
              code: 'outside_service_area',
            },
            422,
          ),
      });
      await renderWithApp(<RideRequestScreen />, await signedInSession());
      await choosePlaces();
      await fireEvent.press(screen.getByTestId('ride-quote'));
      expect(await screen.findByRole('alert')).toHaveTextContent(m.cars.rides.errors.outsideArea);
    });

    it('opens the live ride from the trip', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ id: BOOKING_ID });
      mockApi({ [`GET /v1/bookings/${BOOKING_ID}`]: () => json(rideBooking()) });
      await renderWithApp(<TripScreen />, await signedInSession());
      await fireEvent.press(await screen.findByTestId('track-ride'));
      expect(router.push).toHaveBeenCalledWith(`/rides/${RIDE_ID}`);
    });

    it('shows the driver and PIN, shares the trip and sends an SOS', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ rideId: RIDE_ID });
      const share = jest.spyOn(Share, 'share').mockResolvedValue({ action: 'sharedAction' });
      const { calls } = mockApi({
        [`GET /v1/rides/${RIDE_ID}`]: () => json(ride()),
        [`GET /v1/bookings/${BOOKING_ID}`]: () => json(rideBooking()),
        [`POST /v1/rides/${RIDE_ID}/share`]: () =>
          json(
            { token: 'share-token-abcdefghijklmnopqrstu', expiresAt: '2026-10-01T10:30:00Z' },
            201,
          ),
        [`POST /v1/rides/${RIDE_ID}/sos`]: () => new Response(null, { status: 201 }),
      });
      await renderWithApp(<LiveRideScreen />, await signedInSession());

      expect(await screen.findByTestId('ride-status')).toHaveTextContent(
        m.cars.rides.live.status.assigned,
      );
      expect(screen.getByTestId('ride-driver')).toHaveTextContent(/Tunde · 4.8/);
      expect(screen.getByTestId('ride-driver')).toHaveTextContent(
        /Silver Toyota Corolla · KJA-123-AB/,
      );
      expect(screen.getByTestId('ride-pin')).toHaveTextContent('Trip PIN: 4827');

      await fireEvent.press(screen.getByTestId('ride-share'));
      await waitFor(() =>
        expect(share).toHaveBeenCalledWith({
          message: expect.stringMatching(/\/trip\/share-token-abcdefghijklmnopqrstu$/) as string,
        }),
      );

      await fireEvent.press(screen.getByTestId('ride-sos'));
      expect(screen.getByText(m.cars.rides.live.sosBody)).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId('ride-sos-confirm'));
      expect(await screen.findByTestId('ride-notice')).toHaveTextContent(m.cars.rides.live.sosSent);
      const sos = calls.find((request) => request.url.endsWith('/sos'));
      // The app has no location access: the safety team works from the ride's own trace.
      expect(await sos?.json()).toEqual({ position: null });
    });

    it('warns about the fee once the free window has passed, then cancels', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ rideId: RIDE_ID });
      let cancelled = false;
      mockApi({
        [`GET /v1/rides/${RIDE_ID}`]: () =>
          json(
            cancelled
              ? ride({ status: 'cancelled', cancelledBy: 'rider', pin: null })
              : ride({ assignedAt: '2026-10-01T09:00:00.000Z' }),
          ),
        [`GET /v1/bookings/${BOOKING_ID}`]: () => json(rideBooking()),
        [`POST /v1/rides/${RIDE_ID}/cancel`]: () => {
          cancelled = true;
          return json(ride({ status: 'cancelled', cancelledBy: 'rider', pin: null }));
        },
      });
      await renderWithApp(<LiveRideScreen />, await signedInSession());
      await screen.findByTestId('ride-status');
      // The terms come from the booking: wait for them before opening the dialog.
      await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledTimes(2));

      await fireEvent.press(screen.getByTestId('ride-cancel'));
      expect(
        screen.getByText(m.cars.rides.live.cancelFee.replace('{fee}', '₦500')),
      ).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId('ride-cancel-confirm'));
      expect(await screen.findByTestId('ride-status')).toHaveTextContent(
        m.cars.rides.live.status.cancelled,
      );
    });

    it('rates the driver after the trip', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ rideId: RIDE_ID });
      const { calls } = mockApi({
        [`GET /v1/rides/${RIDE_ID}`]: () =>
          json(ride({ status: 'completed', pin: null, completedAt: '2026-10-01T09:40:00Z' })),
        [`GET /v1/bookings/${BOOKING_ID}`]: () => json(rideBooking()),
        [`POST /v1/rides/${RIDE_ID}/rating`]: () => new Response(null, { status: 204 }),
      });
      await renderWithApp(<LiveRideScreen />, await signedInSession());
      await fireEvent.press(await screen.findByTestId('ride-stars-4'));
      await fireEvent.press(screen.getByTestId('ride-rate'));
      expect(await screen.findByTestId('ride-notice')).toHaveTextContent(m.cars.rides.live.rated);
      const rating = calls.find((request) => request.url.endsWith('/rating'));
      expect(await rating?.json()).toEqual({ stars: 4, comment: null });
      expect(screen.queryByTestId('ride-sos')).toBeNull();
    });
  });

  describe('car rental', () => {
    // 10:00 in Lagos on 1 November: the periods below lie ahead, and pickers offer no day before
    // today. The search form starts on the 6th to the 8th.
    beforeEach(() => pinClock('2026-11-01T09:00:00Z'));
    afterEach(() => jest.useRealTimers());

    it('searches free cars for the period and opens one with the same dates', async () => {
      const { calls } = mockApi({
        'GET /v1/rentals/vehicles': () =>
          json({
            days: 2,
            vehicles: [
              {
                ...rentalVehicle,
                estimate: {
                  rental: { amountMinor: 7_000_000, currency: 'NGN' },
                  deposit: rentalVehicle.deposit,
                  blocks: { months: 0, weeks: 0, days: 2 },
                },
              },
            ],
          }),
      });
      await renderWithApp(<RentalSearchScreen />);
      expect(screen.getByTestId('rental-pickup')).toHaveTextContent('6 Nov 2026 10:00');
      await chooseDate('rental-pickup', '2026-11-05T10:00');
      await chooseDate('rental-return', '2026-11-07T10:00');
      expect(screen.getByTestId('rental-return')).toHaveTextContent('7 Nov 2026 10:00');
      await fireEvent.press(screen.getByTestId('rental-category-compact'));
      await fireEvent.press(screen.getByTestId('rental-search-submit'));

      const card = await screen.findByTestId(`rental-car-${rentalVehicle.slug}`);
      expect(card).toHaveTextContent(/₦70,000 for 2 days/);
      expect(card).toHaveTextContent(/Refundable deposit ₦100,000/);
      // The weekly rate and the minimum age are on the card; two days are priced by the day.
      expect(card).toHaveTextContent(/₦210,000 a week/);
      expect(card).toHaveTextContent(/Drivers aged 23 or over/);
      expect(screen.queryByTestId('rental-priced-as')).toBeNull();
      const search = new URL(calls[0]?.url ?? '');
      expect(Object.fromEntries(search.searchParams)).toEqual({
        pickupAt: '2026-11-05T10:00',
        returnAt: '2026-11-07T10:00',
        category: 'compact',
      });
      await fireEvent.press(card);
      expect(router.push).toHaveBeenCalledWith(
        `/rentals/${rentalVehicle.slug}?pickupAt=2026-11-05T10%3A00&returnAt=2026-11-07T10%3A00`,
      );
    });

    it('filters by transmission, airport branch and driver age, and says how a long rental is priced', async () => {
      const { calls } = mockApi({
        'GET /v1/rentals/vehicles': () =>
          json({
            days: 10,
            vehicles: [
              {
                ...rentalVehicle,
                branch: { ...rentalVehicle.branch, airportCode: 'LOS' },
                estimate: {
                  rental: { amountMinor: 31_500_000, currency: 'NGN' },
                  deposit: rentalVehicle.deposit,
                  blocks: { months: 0, weeks: 1, days: 3 },
                },
              },
            ],
          }),
      });
      await renderWithApp(<RentalSearchScreen />);
      await chooseDate('rental-pickup', '2026-11-05T10:00');
      await chooseDate('rental-return', '2026-11-15T10:00');
      await fireEvent.press(screen.getByTestId('rental-transmission-automatic'));
      await fireEvent.press(screen.getByTestId('rental-airport-only'));
      await fireEvent.changeText(screen.getByTestId('rental-driver-age'), '30');
      await fireEvent.press(screen.getByTestId('rental-search-submit'));

      const card = await screen.findByTestId(`rental-car-${rentalVehicle.slug}`);
      expect(card).toHaveTextContent(/At LOS airport/);
      expect(screen.getByTestId('rental-priced-as')).toHaveTextContent(
        'Priced as 1 week and 3 days',
      );
      expect(Object.fromEntries(new URL(calls[0]?.url ?? '').searchParams)).toEqual({
        pickupAt: '2026-11-05T10:00',
        returnAt: '2026-11-15T10:00',
        transmission: 'automatic',
        airport: 'true',
        driverAge: '30',
      });
      // The age goes with the visitor to the car, so the form there starts filled in.
      await fireEvent.press(card);
      expect(router.push).toHaveBeenCalledWith(
        `/rentals/${rentalVehicle.slug}?pickupAt=2026-11-05T10%3A00&returnAt=2026-11-15T10%3A00&driverAge=30`,
      );
    });

    it('offers no return day before the pickup, and refuses an earlier time without calling the API', async () => {
      const { calls } = mockApi({});
      await renderWithApp(<RentalSearchScreen />);
      await chooseDate('rental-pickup', '2026-11-07T10:00');
      await fireEvent.press(screen.getByTestId('rental-return'));
      expect(screen.getByTestId('rental-return-day-2026-11-06')).toBeDisabled();
      expect(screen.getByTestId('rental-return-day-2026-11-07')).toBeEnabled();
      await fireEvent.press(screen.getByTestId('rental-return-sheet-close'));

      await chooseDate('rental-return', '2026-11-07T09:00');
      await fireEvent.press(screen.getByTestId('rental-search-submit'));
      expect(screen.getByRole('alert')).toHaveTextContent(m.cars.rentals.book.errors.period);
      expect(calls).toHaveLength(0);
    });

    it('books the car for the chosen period with a chauffeur', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({
        slug: rentalVehicle.slug,
        pickupAt: '2026-11-05T10:00',
        returnAt: '2026-11-07T10:00',
      });
      const { calls } = mockApi({
        [`GET /v1/rentals/vehicles/${rentalVehicle.slug}`]: () => json(rentalVehicle),
        'POST /v1/inhouse-quotes': () => json(quoteCreated, 201),
      });
      await renderWithApp(<RentalCarScreen />, await signedInSession());

      expect(await screen.findByTestId('book-pickup')).toHaveTextContent('5 Nov 2026 10:00');
      expect(screen.getByText(m.cars.rentals.detail.licenceNote)).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId('book-chauffeur'));
      await fireEvent.press(screen.getByTestId('book-rental'));

      await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE_ID}`));
      const quote = calls.find((request) => request.url.endsWith('/v1/inhouse-quotes'));
      expect(await quote?.json()).toEqual({
        kind: 'rental',
        vehicleId: rentalVehicle.id,
        pickupAtLocal: '2026-11-05T10:00',
        returnAtLocal: '2026-11-07T10:00',
        chauffeur: true,
        delivery: null,
        // A chauffeur drives: no age is asked, and nothing else was chosen.
        driverAge: null,
        extras: [],
        returnBranch: null,
        crossBorder: false,
      });
    });

    it("shows the car's terms and books with the driver's age, extras, another return branch and cross-border cover", async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({
        slug: rentalVehicle.slug,
        pickupAt: '2026-11-05T10:00',
        returnAt: '2026-11-07T10:00',
      });
      const { calls } = mockApi({
        [`GET /v1/rentals/vehicles/${rentalVehicle.slug}`]: () => json(rentalVehicle),
        'POST /v1/inhouse-quotes': () => json(quoteCreated, 201),
      });
      await renderWithApp(<RentalCarScreen />, await signedInSession());

      expect(await screen.findByTestId('rental-rates')).toHaveTextContent(
        '₦35,000 a day · ₦210,000 a week',
      );
      expect(screen.getByText('Minimum driver age: 23')).toBeOnTheScreen();
      expect(
        screen.getByText('Child seat: ₦2,000 a day and Additional driver: ₦3,000 a day'),
      ).toBeOnTheScreen();
      expect(
        screen.getByText('Allowed in Benin and Ghana for ₦50,000 per rental.'),
      ).toBeOnTheScreen();
      expect(screen.getByText('Lagos airport branch: ₦8,000')).toBeOnTheScreen();

      // No age, then an age under the car's minimum: neither reaches the API.
      await fireEvent.press(screen.getByTestId('book-rental'));
      expect(screen.getByRole('alert')).toHaveTextContent(
        m.cars.rentals.book.errors.driverAgeRequired,
      );
      await fireEvent.changeText(screen.getByTestId('book-driver-age'), '21');
      await fireEvent.press(screen.getByTestId('book-rental'));
      expect(screen.getByRole('alert')).toHaveTextContent(m.cars.rentals.book.errors.driverAge);
      expect(calls.some((request) => request.url.endsWith('/v1/inhouse-quotes'))).toBe(false);

      await fireEvent.changeText(screen.getByTestId('book-driver-age'), '30');
      await fireEvent.press(screen.getByTestId('book-extra-child_seat-2'));
      await fireEvent.press(screen.getByTestId('book-extra-additional_driver-1'));
      await fireEvent.press(screen.getByTestId('book-return-branch-lagos-airport'));
      await fireEvent.press(screen.getByTestId('book-cross-border'));
      await fireEvent.press(screen.getByTestId('book-rental'));

      await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE_ID}`));
      const quote = calls.find((request) => request.url.endsWith('/v1/inhouse-quotes'));
      expect(await quote?.json()).toEqual({
        kind: 'rental',
        vehicleId: rentalVehicle.id,
        pickupAtLocal: '2026-11-05T10:00',
        returnAtLocal: '2026-11-07T10:00',
        chauffeur: false,
        delivery: null,
        driverAge: 30,
        extras: [
          { code: 'child_seat', quantity: 2 },
          { code: 'additional_driver', quantity: 1 },
        ],
        returnBranch: 'lagos-airport',
        crossBorder: true,
      });
    });

    it('says when the API finds the driver too young or an option withdrawn', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({
        slug: rentalVehicle.slug,
        driverAge: '30',
      });
      let code = 'driver_too_young';
      mockApi({
        [`GET /v1/rentals/vehicles/${rentalVehicle.slug}`]: () => json(rentalVehicle),
        'POST /v1/inhouse-quotes': () =>
          json({ type: 'urn:suskii:problem:quote-invalid', status: 422, code }, 422),
      });
      await renderWithApp(<RentalCarScreen />, await signedInSession());
      // The age from the search is already in the form.
      expect(await screen.findByTestId('book-driver-age')).toHaveDisplayValue('30');
      await fireEvent.press(screen.getByTestId('book-rental'));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        m.cars.rentals.book.errors.driverAge,
      );
      code = 'extra_not_offered';
      await fireEvent.press(screen.getByTestId('book-rental'));
      await waitFor(() =>
        expect(screen.getByRole('alert')).toHaveTextContent(m.cars.rentals.book.errors.option),
      );
    });

    it('takes the licence details, then the scan from the document picker', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ id: BOOKING_ID });
      const pickedUri = 'file:///data/cache/DocumentPicker/licence.png';
      writeFile(pickedUri, PNG);
      jest.mocked(getDocumentAsync).mockResolvedValueOnce({
        canceled: false,
        assets: [
          { uri: pickedUri, name: 'licence.png', mimeType: 'image/png', size: 8, lastModified: 0 },
        ],
      });
      let licence: Parameters<typeof rentalReservation>[0] = null;
      const reservation = `/v1/rentals/reservations/${RESERVATION_ID}`;
      const { calls } = mockApi({
        [`GET /v1/bookings/${BOOKING_ID}`]: () => json(rentalBooking()),
        [`GET ${reservation}`]: () => json(rentalReservation(licence)),
        [`PUT ${reservation}/licence`]: () => {
          licence = {
            status: 'pending_upload',
            expiresOn: '2029-03-31',
            numberEndsWith: 'B67',
            rejectionReason: null,
          };
          return json(rentalReservation(licence));
        },
        [`PUT ${reservation}/licence/document`]: () => {
          licence = { ...licence!, status: 'pending_review' };
          return json(rentalReservation(licence));
        },
      });
      await renderWithApp(<TripScreen />, await signedInSession());

      await fireEvent.changeText(await screen.findByTestId('licence-number'), 'lag12345ab67');
      await chooseDate('licence-expiry', '2029-03-31');
      await fireEvent.press(screen.getByTestId('licence-save'));
      expect(await screen.findByTestId('licence-status')).toHaveTextContent(
        m.booking.cars.rental.licence.states.pending_upload,
      );
      const saved = calls.find((request) => request.url.endsWith('/licence'));
      expect(await saved?.json()).toEqual({ number: 'lag12345ab67', expiresOn: '2029-03-31' });

      await fireEvent.press(screen.getByTestId('licence-upload'));
      await waitFor(() =>
        expect(screen.getByTestId('licence-status')).toHaveTextContent(
          m.booking.cars.rental.licence.states.pending_review,
        ),
      );
      const upload = calls.find((request) => request.url.endsWith('/licence/document'));
      expect(upload?.headers.get('Content-Type')).toBe('image/png');
      expect(await bodyBytes(upload)).toEqual(PNG);
      expect(new File(pickedUri).exists).toBe(false);
    });

    it('waits for the payment before asking for the licence', async () => {
      jest.mocked(useLocalSearchParams).mockReturnValue({ id: BOOKING_ID });
      await tripStore.addGuestTrip(BOOKING_ID, 'guest-token-abcdefghijklmnopqrstuvwxyz');
      mockApi({
        [`GET /v1/bookings/${BOOKING_ID}`]: () =>
          json(rentalBooking({ status: 'AWAITING_PAYMENT' })),
      });
      await renderWithApp(<TripScreen />);
      expect(await screen.findByText(m.booking.cars.rental.pending)).toBeOnTheScreen();
      expect(screen.queryByTestId('rental-licence')).toBeNull();
    });
  });
});
