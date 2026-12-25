import { screen } from '@testing-library/react-native';
import { useLocalSearchParams } from 'expo-router';
import type { ReactElement } from 'react';
import { Platform } from 'react-native';

import { json, mockApi, renderWithApp, signedInSession } from '../test/app';
import { carsFeatures } from '../test/fixtures';

import { SignInScreen } from './auth-screens';
import { GroupRequestScreen } from './group-request-screen';
import { PriceRequestsScreen } from './price-requests-screen';
import { RentalSearchScreen } from './rental-search-screen';
import { SupportScreen } from './support-screen';

/** Forms sit on the keyboard on both platforms: Android draws edge to edge (ADR-121). */
describe.each(['android', 'ios'] as const)('forms above the keyboard on %s', (os) => {
  const before = Platform.OS;
  beforeEach(() => {
    Platform.OS = os;
    jest.mocked(useLocalSearchParams).mockReturnValue({});
  });
  afterEach(() => {
    Platform.OS = before;
  });

  const screens: [string, ReactElement][] = [
    ['sign in', <SignInScreen key="s" />],
    ['support', <SupportScreen key="p" />],
    ['group request', <GroupRequestScreen key="g" />],
    ['price request', <PriceRequestsScreen key="q" />],
    ['rental search', <RentalSearchScreen key="r" />],
  ];
  it.each(screens)('%s', async (_name, ui) => {
    mockApi({
      'GET /v1/cars/features': () => json(carsFeatures),
      'GET /v1/me/assisted-quotes': () => json({ quotes: [] }),
    });
    await renderWithApp(ui, await signedInSession());
    // The padding that lifts the form; without a behaviour the view has none.
    expect(await screen.findByTestId('keyboard-screen')).toHaveStyle({ paddingBottom: 0 });
  });
});
