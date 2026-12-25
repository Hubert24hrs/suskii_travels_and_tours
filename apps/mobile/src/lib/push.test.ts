import { getExpoPushTokenAsync } from 'expo-notifications';

import { json, mockApi, offline } from '../test/app';

import { createBareApi } from './api';
import { reportError } from './error-reporting';
import { followAccount, followBooking } from './push';

jest.mock('../config', () => ({
  appConfig: { apiBaseUrl: 'http://api.test', easProjectId: 'eas-project' },
  CLIENT_ID: 'mobile-android/0.1.0',
}));
jest.mock('./error-reporting', () => ({ reportError: jest.fn(() => Promise.resolve()) }));
jest.mock('expo-device', () => ({ isDevice: true }));
jest.mock('expo-notifications', () => ({
  PermissionStatus: { GRANTED: 'granted' },
  getPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  requestPermissionsAsync: jest.fn(() => Promise.resolve({ status: 'granted' })),
  getExpoPushTokenAsync: jest.fn(() => Promise.resolve({ data: 'ExponentPushToken[abc]' })),
}));

const BOOKING_ID = '0192d3a0-7c1e-7b2a-9f00-1234567890ab';

describe('push follow helpers', () => {
  it('register the device token with the API', async () => {
    const { calls } = mockApi({
      'PUT /v1/me/push-token': () => new Response(null, { status: 204 }),
      [`PUT /v1/bookings/${BOOKING_ID}/push-token`]: () => json({}, 200),
    });
    expect(await followAccount(createBareApi(), true)).toBe(true);
    expect(await followBooking(createBareApi(), BOOKING_ID, {}, true)).toBe(true);
    expect(await calls[0]?.json()).toEqual({ token: 'ExponentPushToken[abc]', platform: 'ios' });
  });

  it('answer false without a connection instead of throwing', async () => {
    mockApi({
      'PUT /v1/me/push-token': offline,
      [`PUT /v1/bookings/${BOOKING_ID}/push-token`]: offline,
    });
    await expect(followAccount(createBareApi(), true)).resolves.toBe(false);
    await expect(followBooking(createBareApi(), BOOKING_ID, {}, true)).resolves.toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  });

  it('report a phone that gets no token by its code alone, with nothing about the person', async () => {
    const { calls } = mockApi({});
    jest.mocked(getExpoPushTokenAsync).mockRejectedValueOnce(
      Object.assign(new Error('FirebaseApp is not initialized for ada@example.com'), {
        code: 'E_REGISTRATION_FAILED',
      }),
    );
    expect(await followAccount(createBareApi(), true)).toBe(false);
    expect(calls).toHaveLength(0);
    expect(reportError).toHaveBeenCalledTimes(1);
    const [error, tags] = jest.mocked(reportError).mock.calls[0] ?? [];
    expect((error as Error).message).toBe('Push token unavailable: E_REGISTRATION_FAILED');
    expect(tags).toEqual({ task: 'push-token' });
  });

  it('report nothing when the phone is only offline', async () => {
    mockApi({});
    jest
      .mocked(getExpoPushTokenAsync)
      .mockRejectedValueOnce(
        Object.assign(new Error('network'), { code: 'ERR_NOTIFICATIONS_NETWORK_ERROR' }),
      );
    expect(await followAccount(createBareApi(), true)).toBe(false);
    expect(reportError).not.toHaveBeenCalled();
  });
});
