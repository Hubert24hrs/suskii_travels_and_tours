import { color } from '@suskii/design-tokens';
import { useState, type ComponentProps, type ReactElement } from 'react';
import { RefreshControl } from 'react-native';

/**
 * Pull to refresh for a scroll view (`refreshControl={usePullToRefresh(...)}`). The spinner
 * follows the pull alone: a read in the background never shows one.
 */
export function usePullToRefresh(
  ...reads: (() => Promise<unknown>)[]
): ReactElement<ComponentProps<typeof RefreshControl>> {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    // Each screen says itself what could not be read.
    await Promise.allSettled(reads.map((read) => read()));
    setRefreshing(false);
  };
  return (
    <RefreshControl
      refreshing={refreshing}
      onRefresh={() => void refresh()}
      colors={[color.primary]}
      tintColor={color.primary}
    />
  );
}
