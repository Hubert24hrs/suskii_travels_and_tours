import { act, render, screen } from '@testing-library/react-native';
import { ScrollView, type RefreshControlProps } from 'react-native';
import type { ReactElement } from 'react';

import { usePullToRefresh } from './use-pull-to-refresh';

function List({ reads }: { reads: (() => Promise<unknown>)[] }) {
  return <ScrollView testID="list" refreshControl={usePullToRefresh(...reads)} />;
}
const control = () =>
  (screen.getByTestId('list').props.refreshControl as ReactElement<RefreshControlProps>).props;

it('reads everything on a pull and stops the spinner, also when a read fails', async () => {
  let finish: () => void = () => undefined;
  const slow = jest.fn(() => new Promise<void>((resolve) => (finish = resolve)));
  const failing = jest.fn(() => Promise.reject(new Error('offline')));
  await render(<List reads={[slow, failing]} />);
  expect(control().refreshing).toBe(false);

  await act(async () => {
    control().onRefresh?.();
    await Promise.resolve();
  });
  expect(slow).toHaveBeenCalledTimes(1);
  expect(failing).toHaveBeenCalledTimes(1);
  expect(control().refreshing).toBe(true);

  await act(async () => {
    finish();
    await Promise.resolve();
  });
  expect(control().refreshing).toBe(false);
});
