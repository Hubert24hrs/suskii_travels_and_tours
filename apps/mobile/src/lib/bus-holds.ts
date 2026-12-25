import type { Schemas } from '@suskii/api-client';

import type { ApiClient } from './api';

export type BusHold = Schemas['BusHold'];

/**
 * The seats this traveller holds, by departure (ADR-051). Kept while the app is open so that
 * coming back from checkout goes on with the same hold: a second one for the same seats would be
 * refused, because the first still has them. Memory only: a hold lasts ten minutes, and a guest's
 * token opens it.
 */
const holds = new Map<string, BusHold>();

const sameSeats = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((seat) => b.includes(seat));

export const busHolds = {
  /** The live hold on this departure, or null once it has run out. */
  current(tripId: string, now = Date.now()): BusHold | null {
    const hold = holds.get(tripId);
    if (!hold) return null;
    if (Date.parse(hold.expiresAt) > now) return hold;
    holds.delete(tripId);
    return null;
  },
  /** The live hold when it is for exactly these seats. */
  matching(tripId: string, seats: readonly string[]): BusHold | null {
    const hold = busHolds.current(tripId);
    return hold && sameSeats(hold.seats, seats) ? hold : null;
  },
  remember(hold: BusHold): void {
    holds.set(hold.tripId, hold);
  },
  forget(tripId: string): void {
    holds.delete(tripId);
  },
  /** Gives the seats back, so another choice can take them again. A booked hold stays booked. */
  async release(api: ApiClient, tripId: string): Promise<void> {
    const hold = busHolds.current(tripId);
    if (!hold) return;
    await api.DELETE('/v1/buses/holds/{holdId}', {
      params: {
        path: { holdId: hold.holdId },
        header: hold.holdToken ? { 'X-Hold-Token': hold.holdToken } : {},
      },
    });
    holds.delete(tripId);
  },
  clear(): void {
    holds.clear();
  },
};
