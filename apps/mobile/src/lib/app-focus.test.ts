import { focusManager } from '@tanstack/react-query';
import { AppState, type AppStateStatus } from 'react-native';

import { followAppFocus } from './app-focus';

it('tells React Query when the app comes to the front and leaves it', () => {
  const remove = jest.fn();
  let change: (state: AppStateStatus) => void = () => undefined;
  const listen = jest.spyOn(AppState, 'addEventListener').mockImplementation((event, listener) => {
    if (event === 'change') change = listener;
    return { remove };
  });
  const unsubscribe = focusManager.subscribe(() => undefined);
  followAppFocus();
  expect(listen).toHaveBeenCalledTimes(1);

  change('background');
  expect(focusManager.isFocused()).toBe(false);
  change('active');
  expect(focusManager.isFocused()).toBe(true);
  // iPhones pass through "inactive" on the way out.
  change('inactive');
  expect(focusManager.isFocused()).toBe(false);

  unsubscribe();
  focusManager.setFocused(undefined);
  listen.mockRestore();
});
