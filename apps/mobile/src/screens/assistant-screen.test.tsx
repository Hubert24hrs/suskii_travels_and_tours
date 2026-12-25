import { getMessages } from '@suskii/i18n';
import type { Schemas } from '@suskii/api-client';
import { fireEvent, screen, waitFor } from '@testing-library/react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { openBrowserAsync } from 'expo-web-browser';

import { assistantSession } from '../lib/assistant';
import { json, mockApi, renderWithApp, signedInSession } from '../test/app';

import { AssistantHistoryScreen, AssistantScreen } from './assistant-screen';

jest.mock('../config', () => ({
  appConfig: {
    apiBaseUrl: 'http://api.test',
    webBaseUrl: 'https://www.suskii.test',
    attestation: 'mock',
    playIntegrityProject: '',
  },
  webHost: () => 'www.suskii.test',
  CLIENT_ID: 'mobile-android/0.1.0',
}));

const m = getMessages('en-NG');
const ID = '0192d3a0-7c1e-7b2a-9f00-00000000a001';
const RUN = '0192d3a0-7c1e-7b2a-9f00-00000000a101';
const CONFIRMATION = '0192d3a0-7c1e-7b2a-9f00-00000000a201';
const BOOKING = '0192d3a0-7c1e-7b2a-9f00-00000000a301';
const TOKEN = 'agent-token-abcdefghijklmnopqrstuvwxyz012345';
const params = useLocalSearchParams as jest.Mock;

type Message = Schemas['AgentMessage'];
type Conversation = Schemas['AgentConversation'];

const message = (patch: Partial<Message> = {}): Message => ({
  id: '0192d3a0-7c1e-7b2a-9f00-00000000a401',
  role: 'user',
  kind: 'text',
  agent: null,
  text: 'Can I change my flight to Abuja?',
  notice: null,
  cards: [],
  confirmationId: null,
  feedback: null,
  createdAt: '2026-11-11T09:00:00.000Z',
  ...patch,
});

const answer = (patch: Partial<Message> = {}): Message =>
  message({
    id: '0192d3a0-7c1e-7b2a-9f00-00000000a402',
    role: 'assistant',
    agent: 'bookings',
    text: 'Your fare allows a change for a fee.',
    createdAt: '2026-11-11T09:00:05.000Z',
    ...patch,
  });

const conversation = (patch: Partial<Conversation> = {}): Conversation => ({
  id: ID,
  reference: 'A-7Q2M4K',
  locale: 'en-NG',
  currency: 'NGN',
  status: 'open',
  bookingId: null,
  messageCount: 0,
  activeRunId: null,
  lastMessageAt: '2026-11-11T09:00:00.000Z',
  createdAt: '2026-11-11T09:00:00.000Z',
  messages: [],
  ...patch,
});

const available = () => json({ enabled: true, paused: false, available: true });

beforeEach(async () => {
  await assistantSession.remember(null);
});

afterEach(() => {
  params.mockReturnValue({});
  jest.mocked(router.push).mockClear();
  jest.mocked(router.replace).mockClear();
  jest.mocked(openBrowserAsync).mockClear();
});

describe('AssistantScreen', () => {
  it('says the assistant cannot answer while the API says it is not available', async () => {
    mockApi({
      'GET /v1/agent/status': () => json({ enabled: true, paused: true, available: false }),
    });
    await renderWithApp(<AssistantScreen />);

    expect(await screen.findByTestId('assistant-unavailable')).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.notices.paused)).toBeOnTheScreen();
    expect(screen.queryByTestId('assistant-input')).toBeNull();
  });

  it('starts a guest conversation with the first message, proves the app and shows the answer', async () => {
    let reads = 0;
    const asked = message();
    const { calls } = mockApi({
      'GET /v1/agent/status': available,
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-11-11T09:05:00.000Z' }, 201),
      'POST /v1/agent/conversations': () =>
        json({ conversation: conversation(), accessToken: TOKEN }, 201),
      'POST /v1/agent/chat': () => json({ runId: RUN, message: asked }, 202),
      // The first read finds the run still answering; the next one has the answer.
      [`GET /v1/agent/conversations/${ID}`]: () => {
        reads += 1;
        return json(
          reads === 1
            ? conversation({ messages: [asked], activeRunId: RUN })
            : conversation({ messages: [asked, answer()] }),
        );
      },
    });
    await renderWithApp(<AssistantScreen />);

    // Nothing is started by opening the screen.
    expect(await screen.findByText(m.assistant.notices.greeting)).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.disclosure)).toBeOnTheScreen();
    expect(calls.some((call) => call.url.endsWith('/v1/agent/conversations'))).toBe(false);

    await fireEvent.changeText(screen.getByTestId('assistant-input'), asked.text);
    await fireEvent.press(screen.getByTestId('assistant-send'));

    expect(await screen.findByText(asked.text)).toBeOnTheScreen();
    expect(
      await screen.findByText('Your fare allows a change for a fee.', {}, { timeout: 8_000 }),
    ).toBeOnTheScreen();
    expect(screen.queryByTestId('assistant-thinking')).toBeNull();

    const started = calls.find((call) => call.url.endsWith('/v1/agent/conversations'));
    expect(started?.headers.get('X-Suskii-Attestation')).toBeTruthy();
    expect(await started?.json()).toMatchObject({ locale: 'en-NG', turnstileToken: null });
    const chat = calls.find((call) => call.url.endsWith('/v1/agent/chat'));
    expect(chat?.headers.get('X-Agent-Token')).toBe(TOKEN);
    expect(await chat?.json()).toEqual({ conversationId: ID, text: asked.text });
    // The token and the open conversation stay on this device, in the secure store.
    expect(await assistantSession.headers(ID)).toEqual({ 'X-Agent-Token': TOKEN });
    expect(await assistantSession.current()).toBe(ID);
  }, 15_000);

  it('keeps the message and waits for the answer when a read from before it lands after the send', async () => {
    const asked = message();
    let reads = 0;
    let delivered = false;
    let readArrived!: () => void;
    const earlierRead = new Promise<void>((resolve) => {
      readArrived = resolve;
    });
    let deliverEarlierRead!: () => void;
    const chatAnswered = new Promise<void>((resolve) => {
      deliverEarlierRead = resolve;
    });
    mockApi({
      'GET /v1/agent/status': available,
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-1', expiresAt: '2026-11-11T09:05:00.000Z' }, 201),
      'POST /v1/agent/conversations': () =>
        json({ conversation: conversation(), accessToken: TOKEN }, 201),
      'POST /v1/agent/chat': async () => {
        // The read reached the API before the message did.
        await earlierRead;
        // The screen takes this answer first; the earlier read arrives just after it.
        setTimeout(deliverEarlierRead, 50);
        return json({ runId: RUN, message: asked }, 202);
      },
      [`GET /v1/agent/conversations/${ID}`]: async () => {
        reads += 1;
        if (reads === 1) {
          // What the API held when this read reached it: no message yet, so no run either.
          readArrived();
          await chatAnswered;
          delivered = true;
          return json(conversation());
        }
        return json(conversation({ messages: [asked, answer()] }));
      },
    });
    await renderWithApp(<AssistantScreen />);
    expect(await screen.findByText(m.assistant.notices.greeting)).toBeOnTheScreen();

    await fireEvent.changeText(screen.getByTestId('assistant-input'), asked.text);
    await fireEvent.press(screen.getByTestId('assistant-send'));

    await waitFor(() => expect(delivered).toBe(true));
    // The late read changed nothing: the message stays and the run is still followed.
    expect(await screen.findByText(asked.text)).toBeOnTheScreen();
    expect(
      await screen.findByText('Your fare allows a change for a fee.', {}, { timeout: 8_000 }),
    ).toBeOnTheScreen();
    expect(reads).toBe(2);
  }, 15_000);

  it('shows a notice in words, an indicative price as one, and hands over to a person', async () => {
    await assistantSession.remember(ID);
    mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(
          conversation({
            messages: [
              message(),
              answer({
                text: 'Here is what I found elsewhere.',
                cards: [
                  {
                    kind: 'price',
                    title: 'Lagoon View Hotel',
                    lines: ['Sample Hotels, 2026-11-10 08:00 UTC'],
                    price: { amountMinor: 18_500_000, currency: 'NGN' },
                    indicative: true,
                  },
                  { kind: 'source', title: 'Refund policy', lines: ['2026-11-01'] },
                  // What the answer is read with: a code, put into words here (ADR-107).
                  { kind: 'note', title: 'fare_trend', lines: [] },
                  { kind: 'note', title: 'a_note_from_a_newer_server', lines: [] },
                ],
              }),
              answer({
                id: '0192d3a0-7c1e-7b2a-9f00-00000000a403',
                kind: 'notice',
                text: '',
                notice: 'cannot_answer',
              }),
              answer({
                id: '0192d3a0-7c1e-7b2a-9f00-00000000a404',
                kind: 'handover',
                text: 'I have passed this to the team.',
              }),
            ],
          }),
        ),
    });
    await renderWithApp(<AssistantScreen />);

    expect(await screen.findByText('Lagoon View Hotel')).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.cards.indicative)).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.cards.indicativeNote)).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.cards.source)).toBeOnTheScreen();
    // The note is the catalog's sentence, never its code; an unknown code shows nothing.
    expect(screen.getByTestId('assistant-note-fare_trend')).toHaveTextContent(
      m.assistant.notes.fare_trend,
    );
    expect(screen.getByText(m.assistant.notes.label)).toBeOnTheScreen();
    expect(screen.queryByText('fare_trend')).toBeNull();
    expect(screen.queryByText('a_note_from_a_newer_server')).toBeNull();
    expect(screen.getByText(m.assistant.notices.cannot_answer)).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.handover)).toBeOnTheScreen();

    await fireEvent.press(screen.getByText(m.assistant.openSupport));
    expect(router.push).toHaveBeenCalledWith('/support');
    await fireEvent.press(screen.getByTestId('assistant-person'));
    expect(router.push).toHaveBeenCalledTimes(2);
  });

  it("says a run that used its steps and the day's spend cap in different words", async () => {
    await assistantSession.remember(ID);
    const { calls } = mockApi({
      'GET /v1/agent/status': available,
      // A run that used its steps or tool calls ends in the `limit` notice.
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(
          conversation({
            messages: [message(), answer({ kind: 'notice', text: '', notice: 'limit' })],
          }),
        ),
      // The day's spend cap refuses the next message before a run starts.
      'POST /v1/agent/chat': () =>
        json(
          {
            type: 'urn:suskii:problem:agent-budget',
            title: "The assistant has reached today's limit",
            status: 429,
          },
          429,
        ),
    });
    await renderWithApp(<AssistantScreen />);

    // The run's notice asks for one thing at a time and says nothing about the day.
    expect(await screen.findByText(m.assistant.notices.limit)).toBeOnTheScreen();
    expect(screen.queryByText(m.assistant.errors.budget)).toBeNull();

    await fireEvent.changeText(screen.getByTestId('assistant-input'), 'And a hotel in Abuja?');
    await fireEvent.press(screen.getByTestId('assistant-send'));

    expect(await screen.findByText(m.assistant.errors.budget)).toBeOnTheScreen();
    expect(calls.filter((call) => call.url.endsWith('/v1/agent/chat'))).toHaveLength(1);
  });

  it('opens a prepared booking in the checkout of the app, with the notes it is read with (ADR-109)', async () => {
    const QUOTE = '0192D3A0-7C1E-7B2A-9F00-00000000A501';
    await assistantSession.remember(ID);
    mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(
          conversation({
            messages: [
              message({ text: 'I will take the Air Peace one.' }),
              answer({
                agent: 'flights',
                text: 'Your booking is prepared. Open the card to add the travellers and pay.',
                cards: [
                  {
                    kind: 'flight',
                    title: 'Lagos (LOS) → London (LHR), Air Peace',
                    lines: ['LOS → LHR  2026-12-10 07:15'],
                    price: { amountMinor: 98_500_000, currency: 'NGN' },
                    href: `/checkout/${QUOTE}`,
                  },
                  { kind: 'note', title: 'booking_handoff', lines: [] },
                  { kind: 'note', title: 'other_services', lines: [] },
                ],
              }),
            ],
          }),
        ),
    });
    await renderWithApp(<AssistantScreen />);

    expect(await screen.findByText('Lagos (LOS) → London (LHR), Air Peace')).toBeOnTheScreen();
    // Nothing is booked yet, and the rest of the trip is on offer: both in the catalog's words.
    expect(screen.getByTestId('assistant-note-booking_handoff')).toHaveTextContent(
      m.assistant.notes.booking_handoff,
    );
    expect(screen.getByTestId('assistant-note-other_services')).toHaveTextContent(
      m.assistant.notes.other_services,
    );
    // The card leads to the app's own checkout for that quote, never to a browser.
    await fireEvent.press(screen.getByText(m.assistant.cards.view));
    expect(router.push).toHaveBeenCalledWith(`/checkout/${QUOTE.toLowerCase()}`);
  });

  it('changes nothing until the traveller confirms, and sends the tap with an idempotency key', async () => {
    await assistantSession.remember(ID);
    const pending: Schemas['AgentConfirmation'] = {
      id: CONFIRMATION,
      conversationId: ID,
      action: 'bookings.cancel',
      status: 'pending',
      reason: null,
      card: {
        kind: 'booking',
        title: 'Lagos to Abuja, 12 December',
        lines: ['One traveller'],
        amounts: [
          { code: 'refund', amount: { amountMinor: 4_500_000, currency: 'NGN' } },
          { code: 'kept', amount: { amountMinor: 500_000, currency: 'NGN' } },
        ],
        ref: { type: 'booking', id: BOOKING },
      },
      expiresAt: '2026-11-11T09:15:00.000Z',
      decidedAt: null,
    };
    const { calls } = mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(
          conversation({
            messages: [message(), answer({ text: '', confirmationId: CONFIRMATION })],
          }),
        ),
      [`GET /v1/agent/confirmations/${CONFIRMATION}`]: () => json(pending),
      [`POST /v1/agent/confirmations/${CONFIRMATION}/confirm`]: () =>
        json({
          confirmation: { ...pending, status: 'confirmed', decidedAt: '2026-11-11T09:02:00.000Z' },
          runId: RUN,
        }),
    });
    await renderWithApp(<AssistantScreen />, await signedInSession());

    expect(await screen.findByText(m.assistant.confirm.actions.bookings_cancel)).toBeOnTheScreen();
    expect(screen.getByText('Lagos to Abuja, 12 December')).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.confirm.amounts.refund)).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.confirm.amounts.kept)).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.confirm.note, { exact: false })).toBeOnTheScreen();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);

    await fireEvent.press(screen.getByTestId('assistant-confirm'));

    expect(await screen.findByText(m.assistant.confirm.statuses.confirmed)).toBeOnTheScreen();
    const tap = calls.find((call) => call.url.endsWith('/confirm'));
    expect(tap?.headers.get('Idempotency-Key')).toMatch(/^[0-9a-f-]{36}$/);
    expect(screen.queryByTestId('assistant-confirm')).toBeNull();
  });

  it('shows a preference to remember by its name and value, and says it was remembered (ADR-105)', async () => {
    await assistantSession.remember(ID);
    const pending: Schemas['AgentConfirmation'] = {
      id: CONFIRMATION,
      conversationId: ID,
      action: 'memory.remember',
      status: 'pending',
      reason: null,
      // The key and the value arrive as codes; the app puts both into words.
      card: { kind: 'link', title: 'cabin', lines: ['premium_economy'], amounts: [] },
      expiresAt: '2026-11-11T09:15:00.000Z',
      decidedAt: null,
    };
    mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(
          conversation({
            messages: [message(), answer({ text: '', confirmationId: CONFIRMATION })],
          }),
        ),
      [`GET /v1/agent/confirmations/${CONFIRMATION}`]: () => json(pending),
      [`POST /v1/agent/confirmations/${CONFIRMATION}/confirm`]: () =>
        json({
          confirmation: { ...pending, status: 'confirmed', decidedAt: '2026-11-11T09:02:00.000Z' },
          runId: RUN,
        }),
    });
    await renderWithApp(<AssistantScreen />, await signedInSession());

    expect(await screen.findByText(m.assistant.confirm.actions.memory_remember)).toBeOnTheScreen();
    expect(
      screen.getByText(`${m.assistant.memory.keys.cabin}: ${m.cabins.premium_economy}`),
    ).toBeOnTheScreen();
    expect(screen.queryByText('premium_economy')).toBeNull();

    await fireEvent.press(screen.getByTestId('assistant-confirm'));
    expect(await screen.findByText(m.assistant.memory.remembered)).toBeOnTheScreen();
    // Not the words for a booking that changed.
    expect(screen.queryByText(m.assistant.confirm.statuses.confirmed)).toBeNull();
  });

  it('takes a thumb for an answer, and asks for no score out of five', async () => {
    await assistantSession.remember(ID);
    await assistantSession.saveToken(ID, TOKEN);
    const { calls } = mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(conversation({ messages: [message(), answer()] })),
      [`PUT /v1/agent/messages/${answer().id}/feedback`]: () => new Response(null, { status: 204 }),
    });
    await renderWithApp(<AssistantScreen />);

    expect(await screen.findByText('Your fare allows a change for a fee.')).toBeOnTheScreen();
    // The owner took the conversation's score away: only each answer's thumbs remain.
    expect(screen.queryByTestId('assistant-rating')).toBeNull();
    expect(screen.queryByRole('radio')).toBeNull();
    await fireEvent.press(screen.getByRole('button', { name: m.assistant.feedback.up }));

    expect(await screen.findByText(m.assistant.feedback.thanks)).toBeOnTheScreen();
    expect(screen.queryByRole('button', { name: m.assistant.feedback.down })).toBeNull();
    const rated = calls.find((call) => call.url.endsWith('/feedback'));
    expect(await rated?.json()).toEqual({ feedback: 'up' });
    expect(rated?.headers.get('X-Agent-Token')).toBe(TOKEN);
    // What the assistant remembers is for accounts: a guest is not offered the screen.
    expect(screen.queryByTestId('assistant-preferences')).toBeNull();
  });

  it("keeps a signed-in traveller's preferences and history one press away", async () => {
    await assistantSession.remember(ID);
    mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () => json(conversation({ messages: [message()] })),
    });
    await renderWithApp(<AssistantScreen />, await signedInSession());

    expect(await screen.findByText(message().text)).toBeOnTheScreen();
    await fireEvent.press(screen.getByTestId('assistant-preferences'));
    expect(router.push).toHaveBeenCalledWith('/assistant/preferences');
    await fireEvent.press(screen.getByTestId('assistant-history'));
    expect(router.push).toHaveBeenCalledWith('/assistant/history');
  });

  it('starts a new conversation from the header, and the next message starts it', async () => {
    await assistantSession.remember(ID);
    const fresh = '0192d3a0-7c1e-7b2a-9f00-00000000a002';
    const { calls } = mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(conversation({ messages: [message(), answer()] })),
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-2', expiresAt: '2026-11-11T09:05:00.000Z' }, 201),
      'POST /v1/agent/conversations': () =>
        json({ conversation: conversation({ id: fresh }), accessToken: TOKEN }, 201),
      'POST /v1/agent/chat': () =>
        json({ runId: RUN, message: message({ text: 'A hotel in Abuja?' }) }, 202),
      [`GET /v1/agent/conversations/${fresh}`]: () =>
        json(conversation({ id: fresh, messages: [message({ text: 'A hotel in Abuja?' })] })),
    });
    await renderWithApp(<AssistantScreen />);
    expect(await screen.findByText(message().text)).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('assistant-start-again'));

    // The old conversation leaves the screen and the device; the welcome is back.
    expect(await screen.findByText(m.assistant.notices.greeting)).toBeOnTheScreen();
    expect(screen.queryByText(message().text)).toBeNull();
    expect(screen.queryByTestId('assistant-start-again')).toBeNull();
    expect(await assistantSession.current()).toBeNull();

    await fireEvent.changeText(screen.getByTestId('assistant-input'), 'A hotel in Abuja?');
    await fireEvent.press(screen.getByTestId('assistant-send'));
    expect(await screen.findByText('A hotel in Abuja?')).toBeOnTheScreen();
    // The run it started ends, and the screen stops reading.
    await waitFor(() => expect(screen.queryByTestId('assistant-thinking')).toBeNull(), {
      timeout: 8_000,
    });
    expect(calls.filter((call) => call.url.endsWith('/v1/agent/conversations'))).toHaveLength(1);
    expect(await assistantSession.current()).toBe(fresh);
  }, 15_000);

  it('starts afresh from a conversation opened from History', async () => {
    params.mockReturnValue({ conversation: ID });
    mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(conversation({ messages: [message(), answer()] })),
    });
    await renderWithApp(<AssistantScreen />);
    expect(await screen.findByText(message().text)).toBeOnTheScreen();

    await fireEvent.press(screen.getByTestId('assistant-start-again'));

    expect(await screen.findByText(m.assistant.notices.greeting)).toBeOnTheScreen();
    expect(router.replace).toHaveBeenCalledWith('/assistant');
  });

  it('sends a suggested question with one tap', async () => {
    const asked = message({ text: m.assistant.suggestions.trip });
    const { calls } = mockApi({
      'GET /v1/agent/status': available,
      'POST /v1/attestation/challenges': () =>
        json({ challenge: 'challenge-3', expiresAt: '2026-11-11T09:05:00.000Z' }, 201),
      'POST /v1/agent/conversations': () =>
        json({ conversation: conversation(), accessToken: TOKEN }, 201),
      'POST /v1/agent/chat': () => json({ runId: RUN, message: asked }, 202),
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(conversation({ messages: [asked, answer()] })),
    });
    await renderWithApp(<AssistantScreen />);
    // Nothing can be sent before something is typed.
    expect(await screen.findByTestId('assistant-send')).toBeDisabled();

    await fireEvent.press(screen.getByTestId('assistant-suggestion-trip'));

    expect(await screen.findByText(m.assistant.suggestions.trip)).toBeOnTheScreen();
    expect(
      await screen.findByText('Your fare allows a change for a fee.', {}, { timeout: 8_000 }),
    ).toBeOnTheScreen();
    const chat = calls.find((call) => call.url.endsWith('/v1/agent/chat'));
    expect(await chat?.json()).toEqual({ conversationId: ID, text: m.assistant.suggestions.trip });
  }, 15_000);

  it("opens the app's own screen for a page it has, and the website only for one it lacks", async () => {
    await assistantSession.remember(ID);
    mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(
          conversation({
            messages: [
              message({ text: 'Booking' }),
              answer({
                text: 'Which part of your trip would you like to start with?',
                cards: [
                  { kind: 'link', title: 'Home', lines: [], href: '/' },
                  { kind: 'link', title: 'Visa assistance', lines: [], href: '/visa' },
                ],
              }),
            ],
          }),
        ),
    });
    await renderWithApp(<AssistantScreen />);

    // Home is the app's Home, never the website in a browser tab.
    await fireEvent.press(
      await screen.findByRole('link', { name: `Home, ${m.assistant.cards.view}` }),
    );
    expect(router.push).toHaveBeenCalledWith('/');
    expect(openBrowserAsync).not.toHaveBeenCalled();

    await fireEvent.press(
      screen.getByRole('link', { name: `Visa assistance, ${m.assistant.cards.view}` }),
    );
    expect(openBrowserAsync).toHaveBeenCalledWith('https://www.suskii.test/visa');
  });

  it('chooses an option of the newest answer with its button, and offers none on an older one (ADR-123)', async () => {
    await assistantSession.remember(ID);
    const flights = answer({
      id: '0193a000-0000-7000-8000-0000000000f1',
      text: 'Here are the flights.',
      cards: [{ kind: 'flight', title: 'Air Peace', lines: [], choose: 1 }],
    });
    const chose = message({ id: '0193a000-0000-7000-8000-0000000000f2', text: 'Option 1' });
    const hotels = answer({
      id: '0193a000-0000-7000-8000-0000000000f3',
      text: 'Now choose where to stay.',
      cards: [
        { kind: 'hotel', title: 'Eko Signature', lines: ['5\u2605'], choose: 1 },
        { kind: 'hotel', title: 'Lagoon View Suites', lines: ['4\u2605'], choose: 2 },
      ],
    });
    const asked = message({ text: 'I choose option 2: Lagoon View Suites' });
    const { calls } = mockApi({
      'GET /v1/agent/status': available,
      'POST /v1/agent/chat': () => json({ runId: RUN, message: asked }, 202),
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json(conversation({ messages: [message(), flights, chose, hotels] })),
    });
    await renderWithApp(<AssistantScreen />);

    // The newest answer's options have buttons; the flights shown earlier have none.
    expect(await screen.findByTestId('assistant-choose-2')).toBeOnTheScreen();
    expect(screen.getAllByTestId(/^assistant-choose-/)).toHaveLength(2);

    await fireEvent.press(
      screen.getByRole('button', {
        name: m.assistant.cards.chooseLabel.replace('{title}', 'Lagoon View Suites'),
      }),
    );
    await waitFor(() =>
      expect(calls.some((call) => call.url.endsWith('/v1/agent/chat'))).toBe(true),
    );
    const chat = calls.find((call) => call.url.endsWith('/v1/agent/chat'));
    expect(await chat?.json()).toEqual({
      conversationId: ID,
      text: m.assistant.cards.chosen
        .replace('{option}', '2')
        .replace('{title}', 'Lagoon View Suites'),
    });
  });

  it('tells a traveller whose asked-for conversation is gone, without starting another', async () => {
    params.mockReturnValue({ conversation: ID });
    const { calls } = mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        json({ type: 'urn:suskii:problem:not-found', title: 'Not found', status: 404 }, 404),
    });
    await renderWithApp(<AssistantScreen />);

    expect(await screen.findByTestId('assistant-missing')).toBeOnTheScreen();
    expect(screen.getByText(m.assistant.errors.gone)).toBeOnTheScreen();
    expect(calls.some((call) => call.method === 'POST')).toBe(false);
  });
});

describe('an open conversation that cannot be read', () => {
  it('is kept while the API fails, and shown once it answers', async () => {
    await assistantSession.saveToken(ID, TOKEN);
    await assistantSession.remember(ID);
    let up = false;
    mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () =>
        up
          ? json(conversation({ messages: [answer()] }))
          : json({ title: 'Unavailable', status: 503 }, 503),
    });
    await renderWithApp(<AssistantScreen />);

    expect(await screen.findByTestId('assistant-unread')).toBeOnTheScreen();
    expect(await assistantSession.current()).toBe(ID);
    up = true;
    await fireEvent.press(screen.getByRole('button', { name: m.mobile.retry }));
    expect(await screen.findByText('Your fare allows a change for a fee.')).toBeOnTheScreen();
  });

  it('is forgotten when the API says it is not there', async () => {
    await assistantSession.saveToken(ID, TOKEN);
    await assistantSession.remember(ID);
    mockApi({
      'GET /v1/agent/status': available,
      [`GET /v1/agent/conversations/${ID}`]: () => json({ title: 'Not found', status: 404 }, 404),
    });
    await renderWithApp(<AssistantScreen />);

    expect(await screen.findByText(m.assistant.notices.greeting)).toBeOnTheScreen();
    await waitFor(async () => expect(await assistantSession.current()).toBeNull());
  });
});

describe('AssistantHistoryScreen', () => {
  it("lists an account's conversations and opens one", async () => {
    mockApi({
      'GET /v1/agent/conversations': () =>
        json({
          conversations: [
            {
              id: ID,
              reference: 'A-7Q2M4K',
              status: 'open',
              messageCount: 4,
              lastMessageAt: '2026-11-11T09:30:00.000Z',
              createdAt: '2026-11-11T09:00:00.000Z',
            },
          ],
        }),
    });
    await renderWithApp(<AssistantHistoryScreen />, await signedInSession());

    await fireEvent.press(await screen.findByTestId(`assistant-conversation-${ID}`));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith(`/assistant?conversation=${ID}`));
  });

  it('asks a guest to sign in, and reads nothing', async () => {
    const { calls } = mockApi({});
    await renderWithApp(<AssistantHistoryScreen />);

    expect(await screen.findByTestId('assistant-history-guest')).toBeOnTheScreen();
    expect(calls).toHaveLength(0);
  });
});
