'use client';

import { useFormatters } from '@suskii/i18n/react';

import { useHydrated } from '../../lib/use-hydrated';

/**
 * A deadline as a date and a time with its zone ("Thu, 10 Dec 2026, 14:30 WAT"). A free
 * cancellation ends at a moment, not with a day. The visitor's own zone is known only in the
 * browser, so the server and the first render say it in UTC. Render it in an element with
 * `suppressHydrationWarning`: Node and browsers do not write dates alike.
 */
export function useDeadline(): (instant: string) => string {
  const format = useFormatters();
  const hydrated = useHydrated();
  return (instant) => format.dateTime(instant, hydrated ? undefined : 'UTC', { year: true });
}
