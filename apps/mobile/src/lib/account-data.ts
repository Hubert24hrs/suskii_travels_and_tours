import type { QueryClient } from '@tanstack/react-query';

import { assistantSession } from './assistant';
import { busHolds } from './bus-holds';
import { documentStore } from './documents';
import { offlineScanner } from './offline-scan';
import { recentFlightSearches } from './recent-flight-searches';
import { recentHotelSearches } from './recent-hotel-searches';
import { activeTrip } from './trip-builder';
import { tripStore } from './trips';

/**
 * Everything this phone keeps for the signed-in account except its tokens (`SessionStore`):
 * the trip list, booking copies and saved documents (guest trips made here stay), offline
 * scanning keys and boardings, recent searches, held bus seats and cached queries. Runs on
 * sign-out, account deletion and when the API revokes the session.
 */
export function forgetAccountData(queryClient: QueryClient): void {
  const guestTrips = tripStore.deviceTripIds();
  tripStore.forgetAccount();
  documentStore.removeAllExcept(guestTrips);
  offlineScanner.forget();
  recentHotelSearches.clear();
  recentFlightSearches.clear();
  // Seats held by the account: the next person must not go on with them.
  busHolds.clear();
  // The trip being built belongs to the account that started it (ADR-099).
  activeTrip.set(null);
  // The assistant's open conversation is the account's too; the next person starts afresh.
  void assistantSession.remember(null).catch(() => undefined);
  queryClient.clear();
}
