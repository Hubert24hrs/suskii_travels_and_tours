import type { Schemas } from '@suskii/api-client';
import { getMessages } from '@suskii/i18n';
import { BOOKING_TERMS_VERSION } from '@suskii/shared';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';

import { openHostedCheckout } from '../lib/payment';
import { activeTrip } from '../lib/trip-builder';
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
  QUOTE_ID,
  assistedQuote,
  booking,
  countries,
  flightQuote,
  hotelQuote,
  inhouseQuote,
  transferQuote,
} from '../test/fixtures';

import { CheckoutScreen } from './checkout-screen';

jest.mock('../config', () => ({
  appConfig: { apiBaseUrl: 'http://api.test', attestation: 'mock', playIntegrityProject: '' },
  CLIENT_ID: 'mobile-android/0.1.0',
}));
jest.mock('../lib/push', () => ({ followBooking: jest.fn(() => Promise.resolve(false)) }));
jest.mock('../lib/payment', () => ({
  ...jest.requireActual<object>('../lib/payment'),
  openHostedCheckout: jest.fn(() => Promise.resolve()),
}));

const m = getMessages('en-NG');
const TOKEN = 'guest-token-abcdefghijklmnopqrstuvwxyz';
const CHECKOUT_URL = 'https://pay.example/checkout/1';
const change = {
  previous: { amountMinor: 8_500_000, currency: 'NGN' },
  current: { amountMinor: 9_100_000, currency: 'NGN' },
  difference: { amountMinor: 600_000, currency: 'NGN' },
  price: booking().price,
};

const paymentSession = {
  paymentId: '0192d3a0-7c1e-7b2a-9f00-0000000000a1',
  status: 'pending',
  checkoutUrl: CHECKOUT_URL,
  amount: { amountMinor: 8_500_000, currency: 'NGN' },
  expiresAt: '2026-10-01T10:00:00.000Z',
};

function api(payments: (count: number) => Response) {
  let paymentCalls = 0;
  return mockApi({
    [`GET /v1/quotes/${QUOTE_ID}`]: () => json(flightQuote()),
    'GET /v1/catalog/countries': () => json(countries),
    'POST /v1/attestation/challenges': () =>
      json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
    'POST /v1/bookings': () =>
      json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
    [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => payments(++paymentCalls),
    [`POST /v1/bookings/${BOOKING_ID}/price-consent`]: () =>
      json(booking({ status: 'PRICED', documents: [] })),
  });
}

async function fillTraveller(): Promise<void> {
  await screen.findByTestId('checkout');
  await fireEvent.press(screen.getByRole('radio', { name: m.checkout.fields.titles.mr }));
  await fireEvent.press(screen.getByRole('radio', { name: m.checkout.fields.genders.m }));
  await fireEvent.changeText(screen.getByTestId('passengers.0.givenNames'), 'Adébáyọ̀');
  await fireEvent.changeText(screen.getByTestId('passengers.0.surname'), 'Okafor');
  await chooseDate('passengers.0.dateOfBirth', '1990-04-21');
  await fireEvent.changeText(screen.getByLabelText(m.checkout.fields.nationality), 'nig');
  await fireEvent.press(await screen.findByRole('button', { name: 'Nigeria' }));
  await fireEvent.changeText(screen.getByTestId('contact-email'), ' ada@example.com ');
  await fireEvent.changeText(screen.getByTestId('contact-phone'), '+234 803 000 0000');
  await fireEvent.press(screen.getByTestId('accept-terms'));
}

describe('CheckoutScreen', () => {
  beforeEach(() => {
    jest.mocked(useLocalSearchParams).mockReturnValue({ quoteId: QUOTE_ID });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it('books as a guest with device attestation, then opens the hosted payment page', async () => {
    const { calls } = api(() => json(paymentSession, 201));
    await renderWithApp(<CheckoutScreen />);
    expect(await screen.findByTestId('checkout-total')).toHaveTextContent(/85,000/);

    await fillTraveller();
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    expect(openHostedCheckout).toHaveBeenCalledWith(CHECKOUT_URL);

    const create = calls.find((request) => request.url.endsWith('/v1/bookings'));
    expect(create?.headers.get('X-Suskii-Attestation')).toBeTruthy();
    expect(create?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(await create?.json()).toEqual({
      quoteId: QUOTE_ID,
      contact: { email: 'ada@example.com', phone: '+2348030000000' },
      passengers: [
        {
          type: 'adult',
          title: 'mr',
          gender: 'm',
          givenNames: 'Adébáyọ̀',
          surname: 'Okafor',
          dateOfBirth: '1990-04-21',
          nationality: 'NG',
          document: null,
        },
      ],
      termsVersion: BOOKING_TERMS_VERSION,
      acceptTerms: true,
      locale: 'en-NG',
      turnstileToken: null,
    });

    const pay = calls.find((request) => request.url.endsWith('/payments'));
    expect(pay?.headers.get('X-Booking-Token')).toBe(TOKEN);
    // The guest token is kept in the secure store for Trips, never in the URL or the cache.
    expect(tripStore.deviceTripIds()).toContain(BOOKING_ID);
    expect(await tripStore.bookingHeaders(BOOKING_ID)).toEqual({ 'X-Booking-Token': TOKEN });
  });

  it('lists the ways to pay and opens the provider page on the one chosen (ADR-074)', async () => {
    const base = flightQuote();
    let paymentCalls = 0;
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () =>
        json(
          flightQuote({
            payment: {
              ...base.payment,
              methods: [
                { method: 'card', providers: ['paystack'] },
                { method: 'bank_transfer', providers: ['paystack'] },
                { method: 'agent', providers: ['paystack'] },
              ],
            },
          }),
        ),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () =>
        (paymentCalls += 1) === 1
          ? json(
              {
                type: 'urn:suskii:problem:payment-method-unavailable',
                title: 'This payment method is not available',
                status: 422,
              },
              422,
            )
          : json(paymentSession, 201),
    });
    await renderWithApp(<CheckoutScreen />);

    // Card comes first and is chosen until the traveller picks another way.
    expect(await screen.findByTestId('method-card')).toBeChecked();
    expect(screen.getByText(m.checkout.method.hints.card)).toBeOnTheScreen();
    expect(screen.queryByText(m.checkout.method.hints.agent)).toBeNull();
    await fillTraveller();
    await fireEvent.press(screen.getByTestId('method-agent'));
    expect(screen.getByTestId('method-agent')).toBeChecked();
    // Only the chosen method explains itself, so the list stays short on a phone.
    expect(screen.getByText(m.checkout.method.hints.agent)).toBeOnTheScreen();
    expect(screen.queryByText(m.checkout.method.hints.card)).toBeNull();
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    // The method went away since the quote: say so and fall back to the first one.
    expect(await screen.findByText(m.checkout.errors.methodUnavailable)).toBeOnTheScreen();
    expect(screen.getByTestId('method-card')).toBeChecked();
    expect(openHostedCheckout).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByTestId('checkout-submit'));
    await waitFor(() => expect(openHostedCheckout).toHaveBeenCalledWith(CHECKOUT_URL));
    const bodies = await Promise.all(
      calls
        .filter((request) => request.url.endsWith('/payments'))
        .map((request) => request.json() as Promise<{ method?: string }>),
    );
    expect(bodies.map((body) => body.method)).toEqual(['agent', 'card']);
  });

  it('sets up installments with the number of payments the traveller chose (ADR-124)', async () => {
    const base = flightQuote();
    const ngn = (amountMinor: number) => ({ amountMinor, currency: 'NGN' });
    const due = (day: number, amountMinor: number, sequence: number) => ({
      sequence,
      dueAt: `2026-10-${String(day).padStart(2, '0')}T09:00:00.000Z`,
      amount: ngn(amountMinor),
    });
    const deposit = due(1, 2_125_000, 0);
    const choices = [
      { payments: 1, schedule: [deposit, due(10, 6_375_000, 1)] },
      { payments: 2, schedule: [deposit, due(5, 3_187_500, 1), due(10, 3_187_500, 2)] },
      {
        payments: 3,
        schedule: [deposit, due(4, 2_125_000, 1), due(7, 2_125_000, 2), due(10, 2_125_000, 3)],
      },
    ].map((choice) => ({ ...choice, total: ngn(8_500_000), fee: ngn(0) }));
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () =>
        json(
          flightQuote({
            payment: {
              ...base.payment,
              installments: {
                deadline: '2026-10-11T09:00:00.000Z',
                total: ngn(8_500_000),
                fee: ngn(0),
                graceHours: 24,
                defaultFeeBps: 0,
                schedule: choices[2]?.schedule ?? [],
                choices,
              },
            },
          }),
        ),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/installment-plan`]: () =>
        json(booking({ status: 'HELD', documents: [] })),
    });
    await renderWithApp(<CheckoutScreen />);
    await fillTraveller();

    await fireEvent.press(await screen.findByTestId('plan-installments'));
    // As many payments as fit until the traveller chooses fewer, like a repayment term.
    expect(screen.getByTestId('installment-payments')).toBeOnTheScreen();
    expect(screen.getByTestId('plan-payments-3')).toBeChecked();
    expect(screen.getAllByText(/21,250/).length).toBeGreaterThan(1);
    await fireEvent.press(screen.getByTestId('plan-payments-1'));
    expect(screen.getByTestId('plan-payments-1')).toBeChecked();
    expect(screen.getByText(/63,750/)).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('checkout-submit'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    const plan = calls.find((request) => request.url.endsWith('/installment-plan'));
    expect(await plan?.json()).toEqual({ payments: 1 });
    expect(openHostedCheckout).not.toHaveBeenCalled();
  });

  it('keeps the one schedule of a server that offers no choice of payments', async () => {
    const base = flightQuote();
    const ngn = (amountMinor: number) => ({ amountMinor, currency: 'NGN' });
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () =>
        json(
          flightQuote({
            payment: {
              ...base.payment,
              installments: {
                deadline: '2026-10-11T09:00:00.000Z',
                total: ngn(8_500_000),
                fee: ngn(0),
                graceHours: 24,
                defaultFeeBps: 0,
                schedule: [
                  { sequence: 0, dueAt: '2026-10-01T09:00:00.000Z', amount: ngn(2_550_000) },
                  { sequence: 1, dueAt: '2026-10-10T09:00:00.000Z', amount: ngn(5_950_000) },
                ],
              },
            },
          }),
        ),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/installment-plan`]: () =>
        json(booking({ status: 'HELD', documents: [] })),
    });
    await renderWithApp(<CheckoutScreen />);
    await fillTraveller();
    await fireEvent.press(await screen.findByTestId('plan-installments'));
    expect(screen.getByTestId('installment-schedule')).toBeOnTheScreen();
    expect(screen.queryByTestId('installment-payments')).toBeNull();
    await fireEvent.press(screen.getByTestId('checkout-submit'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    const plan = calls.find((request) => request.url.endsWith('/installment-plan'));
    expect(await plan?.json()).toEqual({});
  });

  it('checks the form before calling the API', async () => {
    const { calls } = api(() => json(paymentSession, 201));
    await renderWithApp(<CheckoutScreen />);
    await screen.findByTestId('checkout');

    await fireEvent.press(screen.getByTestId('checkout-submit'));

    expect(screen.getByRole('alert')).toHaveTextContent(m.checkout.issues.summary);
    expect(screen.getByText(m.checkout.issues.terms)).toBeOnTheScreen();
    expect(calls.some((request) => request.method === 'POST')).toBe(false);
  });

  it('asks for consent when the fare changes at payment and pays the new total', async () => {
    const { calls } = api((count) =>
      count === 1
        ? json(
            {
              type: 'urn:suskii:problem:price-changed',
              title: 'Price changed',
              status: 409,
              priceChange: change,
            },
            409,
          )
        : json(paymentSession, 201),
    );
    await renderWithApp(<CheckoutScreen />);
    await fillTraveller();
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    expect(await screen.findByTestId('new-total')).toHaveTextContent(/91,000/);
    expect(router.replace).not.toHaveBeenCalled();

    await fireEvent.press(screen.getByRole('button', { name: m.checkout.priceChange.accept }));

    await waitFor(() => expect(openHostedCheckout).toHaveBeenCalledWith(CHECKOUT_URL));
    const consent = calls.find((request) => request.url.endsWith('/price-consent'));
    expect(await consent?.json()).toEqual({ total: change.current });
    expect(calls.filter((request) => request.url.endsWith('/v1/bookings'))).toHaveLength(1);
  });

  it('adds checked bags per traveller with a seat, to the total and as extras', async () => {
    const base = flightQuote();
    const flight = base.flight;
    if (!flight) throw new Error('the fixture is a flight');
    const offer = flight.offer;
    const bagged = (passengers: typeof offer.passengers) =>
      flightQuote({
        flight: {
          ...flight,
          offer: {
            ...offer,
            passengers,
            services: [
              {
                id: 'offer-1.bag23',
                type: 'checked_bag',
                weightKg: 23,
                maxQuantity: 2,
                price: { amountMinor: 1_500_000, currency: 'NGN' },
              },
            ],
          },
        },
        // Reserving is never offered with paid extras.
        payment: {
          ...base.payment,
          hold: {
            deadline: '2026-10-04T09:00:00.000Z',
            total: { amountMinor: 8_500_000, currency: 'NGN' },
          },
        },
      });

    // A lap infant cannot add a bag.
    mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(bagged({ adults: 1, children: 0, infants: 1 })),
      'GET /v1/catalog/countries': () => json(countries),
    });
    const first = await renderWithApp(<CheckoutScreen />);
    expect(await screen.findByTestId('passengers.0.bags-0')).toBeOnTheScreen();
    expect(screen.queryByTestId('passengers.1.bags-0')).toBeNull();
    first.unmount();

    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(bagged({ adults: 1, children: 0, infants: 0 })),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => json(paymentSession, 201),
    });
    await renderWithApp(<CheckoutScreen />);
    expect(await screen.findByTestId('plan-hold')).toBeOnTheScreen();
    await fillTraveller();
    await fireEvent.press(screen.getByTestId('passengers.0.bags-2'));

    expect(screen.getByTestId('checkout-extras')).toHaveTextContent(/30,000/);
    expect(screen.getByTestId('checkout-total')).toHaveTextContent(/115,000/);
    expect(screen.queryByTestId('plan-hold')).toBeNull();
    expect(screen.getByText(m.checkout.plan.notWithExtras)).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('checkout-submit'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    const create = calls.find((request) => request.url.endsWith('/v1/bookings'));
    const body = (await create?.json()) as { extras?: unknown };
    expect(body.extras).toEqual([{ serviceId: 'offer-1.bag23', passengerIndex: 0, quantity: 2 }]);
  });

  it('asks for a special meal only where the fare takes one, and sends the choice', async () => {
    const base = flightQuote();
    const flight = base.flight;
    if (!flight) throw new Error('the fixture is a flight');
    const withMeals = (passengers: typeof flight.offer.passengers) =>
      flightQuote({
        flight: { ...flight, offer: { ...flight.offer, passengers, mealRequests: true } },
      });

    // The fixture's fare takes no meal request: the traveller is told to ask the airline.
    mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(base),
      'GET /v1/catalog/countries': () => json(countries),
    });
    const plain = await renderWithApp(<CheckoutScreen />);
    expect(await screen.findByTestId('meal-unavailable')).toHaveTextContent(
      m.checkout.meal.unavailable,
    );
    expect(screen.queryByTestId('passengers.0.meal-halal')).toBeNull();
    plain.unmount();

    // A child's meal is for children, and a lap infant has no meal of their own.
    mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(withMeals({ adults: 1, children: 1, infants: 1 })),
      'GET /v1/catalog/countries': () => json(countries),
    });
    const family = await renderWithApp(<CheckoutScreen />);
    expect(await screen.findByTestId('passengers.0.meal-vegetarian')).toBeOnTheScreen();
    expect(screen.queryByTestId('passengers.0.meal-child')).toBeNull();
    expect(screen.getByTestId('passengers.1.meal-child')).toBeOnTheScreen();
    expect(screen.queryByTestId('passengers.2.meal-none')).toBeNull();
    expect(screen.queryByTestId('meal-unavailable')).toBeNull();
    family.unmount();

    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(withMeals({ adults: 1, children: 0, infants: 0 })),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => json(paymentSession, 201),
    });
    await renderWithApp(<CheckoutScreen />);
    await fillTraveller();
    await fireEvent.press(screen.getByTestId('passengers.0.meal-halal'));
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    const create = calls.find((request) => request.url.endsWith('/v1/bookings'));
    const body = (await create?.json()) as { passengers: { meal?: string }[] };
    expect(body.passengers[0]?.meal).toBe('halal');
  });

  it("offers the airline's seats, adds the chosen one to the total and sends it (ADR-094)", async () => {
    const base = flightQuote();
    const held = flightQuote({
      payment: {
        ...base.payment,
        hold: {
          deadline: '2026-10-04T09:00:00.000Z',
          total: { amountMinor: 8_500_000, currency: 'NGN' },
        },
      },
    });
    const seat = (designator: string, available: boolean, amountMinor: number) => ({
      designator,
      available,
      price: { amountMinor, currency: 'NGN' },
      features: designator.endsWith('A') ? (['window'] as const) : (['aisle'] as const),
    });
    const maps = {
      quoteId: QUOTE_ID,
      currency: 'NGN',
      seated: 1,
      flights: [
        {
          flight: 0,
          origin: { code: 'LOS', name: 'Murtala Muhammed International Airport' },
          destination: { code: 'ABV', name: 'Nnamdi Azikiwe International Airport' },
          carrier: { code: 'P4', name: 'Air Peace' },
          flightNumber: '7120',
          departureLocal: '2026-12-01T07:00:00',
          cabinClass: 'economy',
          rows: [
            {
              number: 12,
              sections: [
                [seat('12A', true, 750_000), seat('12C', false, 200_000)],
                [seat('12D', true, 0), null],
              ],
            },
          ],
        },
      ],
    };

    // An airline that sells no seats in advance: the traveller is told so.
    mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(base),
      'GET /v1/catalog/countries': () => json(countries),
      [`GET /v1/quotes/${QUOTE_ID}/seat-maps`]: () => json({ ...maps, flights: [] }),
    });
    const none = await renderWithApp(<CheckoutScreen />);
    await fireEvent.press(await screen.findByTestId('choose-seats'));
    expect(await screen.findByTestId('seats-unavailable')).toHaveTextContent(
      m.checkout.seats.unavailable,
    );
    none.unmount();

    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(held),
      'GET /v1/catalog/countries': () => json(countries),
      [`GET /v1/quotes/${QUOTE_ID}/seat-maps`]: () => json(maps),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => json(paymentSession, 201),
    });
    await renderWithApp(<CheckoutScreen />);
    expect(await screen.findByTestId('plan-hold')).toBeOnTheScreen();
    await fillTraveller();
    // No seat map is asked for until the traveller wants one.
    expect(calls.some((request) => request.url.endsWith('/seat-maps'))).toBe(false);
    await fireEvent.press(screen.getByTestId('choose-seats'));

    // A taken seat cannot be pressed; a free one names its place and price.
    expect(await screen.findByTestId('seat-0-12C')).toBeDisabled();
    expect(screen.getByTestId('seat-0-12A')).toHaveAccessibleName(/12A.*window.*7,500/);
    await fireEvent.press(screen.getByTestId('seat-0-12A'));

    expect(screen.getByTestId('seat-summary')).toHaveTextContent(/12A/);
    expect(screen.getByTestId('checkout-seats')).toHaveTextContent(/7,500/);
    expect(screen.getByTestId('checkout-total')).toHaveTextContent(/92,500/);
    // Seats rule out reserving and installments, as paid bags do.
    expect(screen.queryByTestId('plan-hold')).toBeNull();
    expect(screen.getByText(m.checkout.seats.notWithPlans)).toBeOnTheScreen();

    // Another seat for the same traveller replaces the first; their own seat hands it back.
    await fireEvent.press(screen.getByTestId('seat-0-12D'));
    expect(screen.queryByTestId('checkout-seats')).toBeNull();
    expect(screen.getByTestId('checkout-total')).toHaveTextContent(/85,000/);
    await fireEvent.press(screen.getByTestId('seat-0-12D'));
    expect(await screen.findByTestId('plan-hold')).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('seat-0-12A'));

    await fireEvent.press(screen.getByTestId('checkout-submit'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    const create = calls.find((request) => request.url.endsWith('/v1/bookings'));
    const body = (await create?.json()) as { seats?: unknown };
    expect(body.seats).toEqual([{ flight: 0, passengerIndex: 0, designator: '12A' }]);
  });

  it('asks the traveller to choose again when a chosen seat has gone', async () => {
    const maps = {
      quoteId: QUOTE_ID,
      currency: 'NGN',
      seated: 1,
      flights: [
        {
          flight: 0,
          origin: { code: 'LOS', name: 'Murtala Muhammed International Airport' },
          destination: { code: 'ABV', name: 'Nnamdi Azikiwe International Airport' },
          carrier: { code: 'P4', name: 'Air Peace' },
          flightNumber: '7120',
          departureLocal: '2026-12-01T07:00:00',
          cabinClass: 'economy',
          rows: [
            {
              number: 12,
              sections: [
                [
                  {
                    designator: '12A',
                    available: true,
                    price: { amountMinor: 0, currency: 'NGN' },
                    features: ['window'],
                  },
                ],
              ],
            },
          ],
        },
      ],
    };
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(flightQuote()),
      'GET /v1/catalog/countries': () => json(countries),
      [`GET /v1/quotes/${QUOTE_ID}/seat-maps`]: () => json(maps),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json(
          {
            type: 'urn:suskii:problem:seats-invalid',
            title: 'Seat choice not possible',
            status: 422,
            reason: 'seat_taken',
          },
          422,
        ),
    });
    await renderWithApp(<CheckoutScreen />);
    await fillTraveller();
    await fireEvent.press(screen.getByTestId('choose-seats'));
    await fireEvent.press(await screen.findByTestId('seat-0-12A'));
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    expect(await screen.findByText(m.checkout.errors.seats)).toBeOnTheScreen();
    // The choice is dropped and the map is read again.
    await waitFor(() =>
      expect(calls.filter((request) => request.url.endsWith('/seat-maps'))).toHaveLength(2),
    );
    expect(screen.getByTestId('seat-summary')).not.toHaveTextContent(/12A/);
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('shows tax on our service as its own line inside the total (ADR-072)', async () => {
    const tour = inhouseQuote('tour');
    if (!tour.price) throw new Error('the fixture is priced');
    mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () =>
        json({
          ...tour,
          price: {
            ...tour.price,
            serviceTaxes: [
              {
                code: 'vat',
                label: 'VAT',
                rateBps: 750,
                amount: { amountMinor: 712_500, currency: 'NGN' },
                registrationNumber: 'TIN 01234567-0001',
              },
            ],
            total: { amountMinor: 10_212_500, currency: 'NGN' },
          },
        }),
      'GET /v1/catalog/countries': () => json(countries),
    });
    await renderWithApp(<CheckoutScreen />);

    const line = await screen.findByTestId('service-tax');
    expect(line).toHaveTextContent(/VAT \(7\.5%\)/);
    expect(line).toHaveTextContent(/7,125/);
    expect(screen.getByTestId('checkout-total')).toHaveTextContent(/102,125/);
  });

  it('notes hotel taxes collected at the property beside the total', async () => {
    mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(hotelQuote()),
      'GET /v1/catalog/countries': () => json(countries),
    });
    await renderWithApp(<CheckoutScreen />);

    expect(await screen.findByTestId('checkout-pay-at-property')).toHaveTextContent(/5,000/);
    expect(screen.queryByTestId('service-tax')).toBeNull();
  });

  it('asks for passports for a package abroad and shows the product, not a fare', async () => {
    mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(inhouseQuote('package')),
      'GET /v1/catalog/countries': () => json(countries),
    });
    await renderWithApp(<CheckoutScreen />);

    expect(await screen.findByTestId('inhouse-package')).toHaveTextContent(/Zanzibar beach break/);
    expect(screen.getByText(m.checkout.passportRequired)).toBeOnTheScreen();
    expect(screen.getByTestId('passengers.0.passportNumber')).toBeOnTheScreen();
    expect(screen.getByText(m.checkout.basePrice)).toBeOnTheScreen();
    // In-house prices carry no separate taxes line when there are none.
    expect(screen.queryByText(m.checkout.taxes)).toBeNull();
    expect(screen.getByTestId('checkout-total')).toHaveTextContent(/1,250,000/);
  });

  it('books a tour without passport details and sends no add-on details', async () => {
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(inhouseQuote('tour')),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => json(paymentSession, 201),
    });
    await renderWithApp(<CheckoutScreen />);
    expect(await screen.findByTestId('inhouse-tour')).toBeOnTheScreen();
    expect(screen.queryByTestId('passengers.0.passportNumber')).toBeNull();

    await fillTraveller();
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    const create = calls.find((request) => request.url.endsWith('/v1/bookings'));
    const body = (await create?.json()) as { passengers: unknown[]; addonDetails?: unknown };
    expect(body.passengers).toHaveLength(1);
    expect(body).not.toHaveProperty('addonDetails');
  });

  it("takes a transfer's arrival time in the picker, around the transfer's day (ADR-114)", async () => {
    pinClock('2026-11-20T09:00:00Z');
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(transferQuote()),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => json(paymentSession, 201),
    });
    await renderWithApp(<CheckoutScreen />);
    const field = await screen.findByTestId('addonDetails.arrivalTime');
    expect(field).toHaveTextContent(m.mobile.datePicker.chooseDateTime);

    // The sheet opens on the transfer's month; a late flight may land the day after.
    await fireEvent.press(field);
    expect(screen.getByTestId('addonDetails.arrivalTime-years')).toHaveTextContent('December 2026');
    expect(screen.getByTestId('addonDetails.arrivalTime-day-2026-12-03')).toBeDisabled();
    expect(screen.getByTestId('addonDetails.arrivalTime-day-2026-12-04')).toBeEnabled();
    expect(screen.getByTestId('addonDetails.arrivalTime-day-2026-12-06')).toBeEnabled();
    expect(screen.getByTestId('addonDetails.arrivalTime-day-2026-12-07')).toBeDisabled();
    await fireEvent.press(screen.getByTestId('addonDetails.arrivalTime-sheet-close'));

    await chooseDate('addonDetails.arrivalTime', '2026-12-05T14:35');
    expect(field).toHaveTextContent('5 Dec 2026 14:35');
    await fireEvent.changeText(screen.getByTestId('addonDetails.flightNumber'), 'p4 7121');
    await fireEvent.changeText(
      screen.getByTestId('addonDetails.pickupAddress'),
      '12 Adeola Odeku Street, Victoria Island',
    );
    await fillTraveller();
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    const create = calls.find((request) => request.url.endsWith('/v1/bookings'));
    const body = (await create?.json()) as { addonDetails: unknown };
    // The same wall time the field always sent: the picker changes how it is entered, not what.
    expect(body.addonDetails).toEqual({
      flightNumber: 'P4 7121',
      arrivalTime: '2026-12-05T14:35',
      pickupAddress: '12 Adeola Odeku Street, Victoria Island',
    });
  });

  it('books a price a person verified: what it is, its terms, one traveller, no fare line (ADR-104)', async () => {
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(assistedQuote()),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => json(paymentSession, 201),
    });
    await renderWithApp(<CheckoutScreen />);

    const summary = await screen.findByTestId('assisted-summary');
    expect(summary).toHaveTextContent(/Lagoon View Hotel, sea view room/);
    expect(summary).toHaveTextContent(/Free cancellation until 5 December/);
    expect(screen.getByText(m.quotes.offer.verified)).toBeOnTheScreen();
    // A person books it after payment, and the traveller is told before they pay.
    expect(screen.getByText(m.quotes.offer.afterPayment)).toBeOnTheScreen();
    expect(screen.getByText(m.checkout.basePrice)).toBeOnTheScreen();
    expect(screen.getByTestId('checkout-total')).toHaveTextContent(/185,000/);
    expect(screen.queryByTestId('passengers.0.passportNumber')).toBeNull();

    await fillTraveller();
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    const create = calls.find((request) => request.url.endsWith('/v1/bookings'));
    const body = (await create?.json()) as { quoteId: string; passengers: unknown[] };
    expect(body.quoteId).toBe(QUOTE_ID);
    expect(body.passengers).toHaveLength(1);
  });

  it('pays a company trip from the company wallet, or another way when it falls short (ADR-090)', async () => {
    let answer: Response = json(
      { type: 'urn:suskii:problem:company-wallet-insufficient', title: 'Short', status: 409 },
      409,
    );
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(inhouseQuote('tour')),
      'GET /v1/catalog/countries': () => json(countries),
      'GET /v1/me/company': () =>
        json({ company: { name: 'Acme Logistics', status: 'active', myRole: 'booker' } }),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }) }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => answer,
    });
    await renderWithApp(<CheckoutScreen />, await signedInSession());
    await fillTraveller();
    // The wallet choice appears only for a company trip, and replaces the plan and method.
    expect(screen.queryByTestId('checkout-company-wallet')).toBeNull();
    await fireEvent.press(await screen.findByTestId('checkout-company'));
    await fireEvent.press(screen.getByTestId('checkout-company-wallet'));
    expect(screen.getByText(m.checkout.company.walletHelp)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    expect(await screen.findByText(m.checkout.errors.companyWalletInsufficient)).toBeOnTheScreen();
    const first = calls.filter((request) => request.url.endsWith('/payments'));
    expect(await first[0]?.json()).toEqual({ useCompanyWallet: true });
    expect(router.replace).not.toHaveBeenCalled();

    // The box is cleared: submitting again pays the booking with a provider.
    answer = json(paymentSession, 201);
    await fireEvent.press(screen.getByTestId('checkout-submit'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    expect(openHostedCheckout).toHaveBeenCalledWith(CHECKOUT_URL);
    const second = calls.filter((request) => request.url.endsWith('/payments'))[1];
    expect(await second?.json()).not.toHaveProperty('useCompanyWallet');
    const create = calls.filter((request) => request.url.endsWith('/v1/bookings'));
    expect(create).toHaveLength(1);
    expect(await create[0]?.json()).toMatchObject({ company: true });
  });
  it('adds the booking to the trip being built instead of taking payment (ADR-099)', async () => {
    const TRIP_ID = '0192d3a0-7c1e-7b2a-9f00-00000000d001';
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(flightQuote()),
      'GET /v1/catalog/countries': () => json(countries),
      'GET /v1/me/company': () =>
        json({ company: { name: 'Acme Logistics', status: 'active', myRole: 'booker' } }),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }) }, 201),
      [`POST /v1/trips/${TRIP_ID}/parts`]: () => json({ id: TRIP_ID }),
    });
    // The traveller pressed "Choose a flight" on the trip's screen.
    activeTrip.set({ id: TRIP_ID, reference: 'T-AB12CD', component: 'flight' });
    await renderWithApp(<CheckoutScreen />, await signedInSession());
    await fillTraveller();

    // One payment for the whole trip: no plan, no method and no company choice here.
    expect(screen.getByTestId('trip-banner')).toHaveTextContent(/T-AB12CD/);
    expect(screen.getByTestId('checkout-submit')).toHaveTextContent(m.checkout.tripBuilder.submit);
    expect(screen.queryByTestId('checkout-company')).toBeNull();
    await fireEvent.press(screen.getByTestId('checkout-submit'));

    await waitFor(() => expect(router.dismissTo).toHaveBeenCalledWith(`/trips/built/${TRIP_ID}`));
    const added = calls.find((request) => request.url.endsWith(`/v1/trips/${TRIP_ID}/parts`));
    expect(await added?.json()).toEqual({ bookingId: BOOKING_ID });
    expect(calls.some((request) => request.url.endsWith('/payments'))).toBe(false);
    expect(openHostedCheckout).not.toHaveBeenCalled();
    expect(activeTrip.get()).toBeNull();
    const create = calls.find((request) => request.url.endsWith('/v1/bookings'));
    expect(await create?.json()).not.toHaveProperty('company');
  });

  it('books on its own when the quote is not the part the trip is waiting for', async () => {
    api(() => json(paymentSession, 201));
    // A hotel was being chosen; this checkout is for a flight.
    activeTrip.set({
      id: '0192d3a0-7c1e-7b2a-9f00-00000000d001',
      reference: 'T-AB12CD',
      component: 'hotel',
    });
    await renderWithApp(<CheckoutScreen />);
    await screen.findByTestId('checkout');
    expect(screen.queryByTestId('trip-banner')).toBeNull();
    expect(screen.getByTestId('checkout-submit')).toHaveTextContent(m.checkout.pay);
    activeTrip.set(null);
  });

  describe('changed details and lost answers', () => {
    const NOW = '2026-10-01T09:00:00.000Z';
    const SECOND = '0192d3a0-7c1e-7b2a-9f00-0000000000f2';
    const priced = (patch: Partial<Schemas['Booking']> = {}) =>
      booking({ status: 'PRICED', documents: [], ...patch });
    const lost = () => offline(new Request('http://api.test'));
    const unavailable = () =>
      json({ type: 'urn:suskii:problem:internal', title: 'Down', status: 500 }, 500);
    const posts = (calls: Request[], path: string) =>
      calls.filter(
        (request) => request.method === 'POST' && new URL(request.url).pathname === path,
      );
    const routes = (extra: Parameters<typeof mockApi>[0]) => ({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(flightQuote()),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      ...extra,
    });

    beforeEach(() => pinClock(NOW));

    it('cancels the unpaid booking and books again when the details changed', async () => {
      let booked = 0;
      const { calls } = mockApi(
        routes({
          'POST /v1/bookings': () =>
            json(
              { booking: priced(++booked === 1 ? {} : { id: SECOND }), accessToken: TOKEN },
              201,
            ),
          [`GET /v1/bookings/${BOOKING_ID}`]: () =>
            json(priced({ paid: { amountMinor: 0, currency: 'NGN' } })),
          [`POST /v1/bookings/${BOOKING_ID}/cancel`]: () => json(priced({ status: 'CANCELLED' })),
          [`POST /v1/bookings/${BOOKING_ID}/payments`]: unavailable,
          [`POST /v1/bookings/${SECOND}/payments`]: () => json(paymentSession, 201),
        }),
      );
      await renderWithApp(<CheckoutScreen />);
      await fillTraveller();
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      expect(await screen.findByText(m.checkout.errors.generic)).toBeOnTheScreen();

      await fireEvent.changeText(screen.getByTestId('passengers.0.surname'), 'Okafor Eze');
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${SECOND}`));

      const cancel = posts(calls, `/v1/bookings/${BOOKING_ID}/cancel`);
      expect(cancel).toHaveLength(1);
      expect(cancel[0]?.headers.get('X-Booking-Token')).toBe(TOKEN);
      const creates = posts(calls, '/v1/bookings');
      expect(creates).toHaveLength(2);
      // The first is gone before the second is asked for.
      expect(calls.indexOf(cancel[0]!)).toBeLessThan(calls.indexOf(creates[1]!));
      expect(creates[0]?.headers.get('Idempotency-Key')).not.toBe(
        creates[1]?.headers.get('Idempotency-Key'),
      );
      expect(await creates[1]?.json()).toMatchObject({ passengers: [{ surname: 'Okafor Eze' }] });
      expect(tripStore.deviceTripIds()).toContain(SECOND);
      expect(tripStore.deviceTripIds()).not.toContain(BOOKING_ID);
    });

    it('books nothing new while the first booking cannot be cancelled', async () => {
      let cancels = 0;
      const { calls } = mockApi(
        routes({
          'POST /v1/bookings': () => json({ booking: priced(), accessToken: TOKEN }, 201),
          [`GET /v1/bookings/${BOOKING_ID}`]: () =>
            json(priced({ paid: { amountMinor: 0, currency: 'NGN' } })),
          [`POST /v1/bookings/${BOOKING_ID}/cancel`]: () =>
            ++cancels === 1 ? unavailable() : lost(),
          [`POST /v1/bookings/${BOOKING_ID}/payments`]: unavailable,
        }),
      );
      await renderWithApp(<CheckoutScreen />);
      await fillTraveller();
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      expect(await screen.findByText(m.checkout.errors.generic)).toBeOnTheScreen();

      await fireEvent.changeText(screen.getByTestId('passengers.0.surname'), 'Eze');
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      await waitFor(() => expect(cancels).toBe(1));
      expect(await screen.findByText(m.checkout.errors.generic)).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      expect(await screen.findByText(m.mobile.networkError)).toBeOnTheScreen();
      expect(posts(calls, '/v1/bookings')).toHaveLength(1);
      expect(posts(calls, `/v1/bookings/${BOOKING_ID}/payments`)).toHaveLength(1);
    });

    it('opens the booking instead of cancelling it when it was paid after all', async () => {
      const { calls } = mockApi(
        routes({
          'POST /v1/bookings': () => json({ booking: priced(), accessToken: TOKEN }, 201),
          [`GET /v1/bookings/${BOOKING_ID}`]: () => json(booking({ status: 'TICKETING' })),
          [`POST /v1/bookings/${BOOKING_ID}/payments`]: unavailable,
        }),
      );
      await renderWithApp(<CheckoutScreen />);
      await fillTraveller();
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      expect(await screen.findByText(m.checkout.errors.generic)).toBeOnTheScreen();
      await fireEvent.changeText(screen.getByTestId('passengers.0.surname'), 'Eze');
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
      expect(posts(calls, '/v1/bookings')).toHaveLength(1);
      expect(posts(calls, `/v1/bookings/${BOOKING_ID}/cancel`)).toHaveLength(0);
    });

    it('asks again with the same key when the answer to a booking or a payment was lost', async () => {
      let books = 0;
      let pays = 0;
      const { calls } = mockApi(
        routes({
          'POST /v1/bookings': () =>
            ++books === 1 ? lost() : json({ booking: priced(), accessToken: TOKEN }, 201),
          [`POST /v1/bookings/${BOOKING_ID}/payments`]: () =>
            ++pays === 1 ? lost() : json(paymentSession, 201),
        }),
      );
      await renderWithApp(<CheckoutScreen />);
      await fillTraveller();
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      expect(await screen.findByText(m.mobile.networkError)).toBeOnTheScreen();
      // The button works again: nothing stays busy.
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      await waitFor(() => expect(pays).toBe(1));
      expect(await screen.findByText(m.mobile.networkError)).toBeOnTheScreen();
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));

      const key = (request?: Request) => request?.headers.get('Idempotency-Key');
      const creates = posts(calls, '/v1/bookings');
      expect(creates).toHaveLength(2);
      expect(key(creates[0])).toBeTruthy();
      expect(key(creates[1])).toBe(key(creates[0]));
      const payments = posts(calls, `/v1/bookings/${BOOKING_ID}/payments`);
      expect(payments).toHaveLength(2);
      expect(key(payments[1])).toBe(key(payments[0]));
    });

    it('frees the new price dialog when the phone is offline', async () => {
      mockApi(
        routes({
          'POST /v1/bookings': () => json({ booking: priced(), accessToken: TOKEN }, 201),
          [`POST /v1/bookings/${BOOKING_ID}/payments`]: () =>
            json(
              {
                type: 'urn:suskii:problem:price-changed',
                title: 'Changed',
                status: 409,
                priceChange: change,
              },
              409,
            ),
          [`POST /v1/bookings/${BOOKING_ID}/price-consent`]: () => lost(),
        }),
      );
      await renderWithApp(<CheckoutScreen />);
      await fillTraveller();
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      await fireEvent.press(
        await screen.findByRole('button', { name: m.checkout.priceChange.accept }),
      );
      expect(await screen.findByText(m.mobile.networkError)).toBeOnTheScreen();
      expect(screen.queryByText(m.checkout.priceChange.accept)).toBeNull();
      expect(screen.getByTestId('checkout-submit')).toBeEnabled();
    });
  });

  describe('signed in', () => {
    const ADA = '0192d3a0-7c1e-7b2a-9f00-0000000000e1';
    const CHILD = '0192d3a0-7c1e-7b2a-9f00-0000000000e2';
    const saved = (patch: object = {}) => ({
      id: ADA,
      title: 'ms',
      gender: 'f',
      givenNames: 'Ada',
      surname: 'Okafor',
      dateOfBirth: '1990-04-21',
      nationality: 'NG',
      document: { hint: '567', issuingCountry: 'NG', expiryDate: '2031-01-01' },
      createdAt: '2026-09-01T09:00:00.000Z',
      updatedAt: '2026-09-01T09:00:00.000Z',
      ...patch,
    });
    const travellers = [
      saved(),
      saved({ id: CHILD, givenNames: 'Obi', dateOfBirth: '2020-01-01', document: null }),
    ];
    const abroad = (): Schemas['Quote'] => {
      const quote = flightQuote();
      if (!quote.flight) throw new Error('fixture without a flight');
      return {
        ...quote,
        flight: {
          ...quote.flight,
          offer: {
            ...quote.flight.offer,
            slices: quote.flight.offer.slices.map((slice) => ({
              ...slice,
              segments: slice.segments.map((segment) => ({
                ...segment,
                destination: { ...segment.destination, countryCode: 'GB' },
              })),
            })),
          },
        },
      };
    };
    const routes = (quote: Schemas['Quote'], extra: Record<string, () => Response> = {}) => ({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(quote),
      'GET /v1/catalog/countries': () => json(countries),
      'GET /v1/me/company': () => json({ company: null }),
      'GET /v1/me/travellers': () => json({ travellers }),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/bookings': () =>
        json({ booking: booking({ status: 'PRICED', documents: [] }) }, 201),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => json(paymentSession, 201),
      ...extra,
    });
    const created = async (calls: Request[], index = 0) =>
      (await calls
        .filter((request) => request.url.endsWith('/v1/bookings'))
        [index]?.clone()
        .json()) as { contact: unknown; passengers: Record<string, unknown>[] };

    it('starts with the account contact and fills the card from a saved traveller', async () => {
      const { calls } = mockApi(routes(abroad()));
      await renderWithApp(<CheckoutScreen />, await signedInSession());
      expect(await screen.findByTestId('contact-email')).toHaveProp('value', 'ada@example.com');
      expect(screen.getByTestId('contact-phone')).toHaveProp('value', '+2348012345678');

      // The child cannot take an adult's place.
      await fireEvent.press(await screen.findByTestId(`passengers.0.saved-${ADA}`));
      expect(screen.queryByTestId(`passengers.0.saved-${CHILD}`)).toBeNull();
      expect(screen.getByTestId(`passengers.0.saved-${ADA}`)).toBeChecked();
      expect(screen.getByTestId('passengers.0.surname')).toHaveProp('value', 'Okafor');
      expect(screen.getByTestId('passengers.0.saved-passport')).toHaveTextContent(
        m.mobile.checkout.savedPassport.replace('{hint}', '567'),
      );
      await fireEvent.press(screen.getByTestId('accept-terms'));
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
      expect(await created(calls)).toMatchObject({
        contact: { email: 'ada@example.com', phone: '+2348012345678' },
        passengers: [{ travellerId: ADA, givenNames: 'Ada', document: null }],
      });
    });

    it('drops the stored passport once the name is changed, and asks for one', async () => {
      const { calls } = mockApi(routes(abroad()));
      await renderWithApp(<CheckoutScreen />, await signedInSession());
      await fireEvent.press(await screen.findByTestId(`passengers.0.saved-${ADA}`));
      await fireEvent.changeText(screen.getByTestId('passengers.0.givenNames'), 'Ngozi');
      expect(screen.queryByTestId('passengers.0.saved-passport')).toBeNull();
      await fireEvent.press(screen.getByTestId('accept-terms'));
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      expect(await screen.findByText(m.checkout.issues.summary)).toBeOnTheScreen();
      expect(calls.some((request) => request.url.endsWith('/v1/bookings'))).toBe(false);
    });

    it('sends no passport and no saved traveller for a trip that needs none', async () => {
      const { calls } = mockApi(routes(flightQuote()));
      await renderWithApp(<CheckoutScreen />, await signedInSession());
      await fireEvent.press(await screen.findByTestId(`passengers.0.saved-${ADA}`));
      expect(screen.queryByTestId('passengers.0.saved-passport')).toBeNull();
      await fireEvent.press(screen.getByTestId('accept-terms'));
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      await waitFor(() => expect(router.replace).toHaveBeenCalled());
      const [passenger] = (await created(calls)).passengers;
      expect(passenger).toMatchObject({ givenNames: 'Ada', document: null });
      expect(passenger).not.toHaveProperty('travellerId');
    });

    it('offers the wallet only when it covers the amount, and pays another way when it falls short', async () => {
      const quote = flightQuote();
      const withWallet = (amountMinor: number) => ({
        ...quote,
        payment: { ...quote.payment, wallet: { amountMinor, currency: 'NGN' } },
      });
      let pays = 0;
      const { calls } = mockApi(
        routes(withWallet(9_000_000), {
          [`POST /v1/bookings/${BOOKING_ID}/payments`]: () =>
            ++pays === 1
              ? json(
                  { type: 'urn:suskii:problem:wallet-insufficient', title: 'Short', status: 409 },
                  409,
                )
              : json(paymentSession, 201),
        }),
      );
      await renderWithApp(<CheckoutScreen />, await signedInSession());
      await fireEvent.press(await screen.findByTestId(`passengers.0.saved-${ADA}`));
      await fireEvent.press(screen.getByTestId('checkout-wallet'));
      await fireEvent.press(screen.getByTestId('accept-terms'));
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      expect(await screen.findByText(m.mobile.checkout.walletInsufficient)).toBeOnTheScreen();
      expect(screen.getByTestId('checkout-wallet')).not.toBeChecked();
      await fireEvent.press(screen.getByTestId('checkout-submit'));
      await waitFor(() => expect(openHostedCheckout).toHaveBeenCalledWith(CHECKOUT_URL));
      const sent = calls.filter((request) => request.url.endsWith('/payments'));
      expect(await sent[0]?.json()).toEqual({ useWallet: true });
      expect(await sent[1]?.json()).not.toHaveProperty('useWallet');
      expect(calls.filter((request) => request.url.endsWith('/v1/bookings'))).toHaveLength(1);
    });

    it('does not offer a wallet that falls short', async () => {
      const quote = flightQuote();
      mockApi(
        routes({
          ...quote,
          payment: { ...quote.payment, wallet: { amountMinor: 100, currency: 'NGN' } },
        }),
      );
      await renderWithApp(<CheckoutScreen />, await signedInSession());
      await screen.findByTestId('checkout');
      expect(screen.queryByTestId('checkout-wallet')).toBeNull();
    });
  });

  it('prices the quote with a promo code, sends it, and takes it off when it is refused', async () => {
    const base = flightQuote();
    const price = base.flight!.offer.price;
    const discount = { code: 'LAGOS10', amount: { amountMinor: 500_000, currency: 'NGN' } };
    let valid = false;
    let books = 0;
    const { calls } = mockApi({
      [`GET /v1/quotes/${QUOTE_ID}`]: () => json(base),
      'GET /v1/catalog/countries': () => json(countries),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-10-01T09:05:00.000Z' }, 201),
      'POST /v1/pricing/promos/validate': () =>
        valid
          ? json({
              code: 'LAGOS10',
              discount: discount.amount,
              price: { ...price, discount, total: { amountMinor: 8_000_000, currency: 'NGN' } },
            })
          : json({ type: 'urn:suskii:problem:promo-invalid', title: 'No', status: 422 }, 422),
      'POST /v1/bookings': () =>
        ++books === 1
          ? json({ type: 'urn:suskii:problem:promo-invalid', title: 'No', status: 422 }, 422)
          : json(
              { booking: booking({ status: 'PRICED', documents: [] }), accessToken: TOKEN },
              201,
            ),
      [`POST /v1/bookings/${BOOKING_ID}/payments`]: () => json(paymentSession, 201),
    });
    await renderWithApp(<CheckoutScreen />);
    await fillTraveller();
    await fireEvent.changeText(screen.getByTestId('promo-code'), 'lagos10');
    await fireEvent.press(screen.getByTestId('promo-apply'));
    expect(await screen.findByText(m.checkout.promoInvalid)).toBeOnTheScreen();
    expect(screen.getByTestId('checkout-total')).toHaveTextContent(/85,000/);

    valid = true;
    await fireEvent.press(screen.getByTestId('promo-apply'));
    expect(await screen.findByTestId('promo-applied')).toHaveTextContent(/LAGOS10/);
    expect(screen.getByTestId('checkout-total')).toHaveTextContent(/80,000/);
    expect(screen.getByTestId('checkout-discount')).toHaveTextContent(/5,000/);
    const preview = calls.find((request) => request.url.endsWith('/promos/validate'));
    expect(await preview?.json()).toEqual({ code: 'lagos10', quoteId: QUOTE_ID });

    // Refused at booking: the full price is back on screen before anything is booked.
    await fireEvent.press(screen.getByTestId('checkout-submit'));
    await waitFor(() => expect(screen.queryByTestId('promo-applied')).toBeNull());
    expect(screen.getByTestId('checkout-total')).toHaveTextContent(/85,000/);
    await fireEvent.press(screen.getByTestId('checkout-submit'));
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith(`/trips/${BOOKING_ID}`));
    const sent = calls.filter((request) => request.url.endsWith('/v1/bookings'));
    expect(await sent[0]?.json()).toMatchObject({ promoCode: 'LAGOS10' });
    expect(await sent[1]?.json()).not.toHaveProperty('promoCode');
  });
});
