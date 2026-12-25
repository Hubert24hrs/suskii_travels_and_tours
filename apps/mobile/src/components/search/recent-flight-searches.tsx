import { useFormatters } from '@suskii/i18n/react';
import { flightFormToParams } from '@suskii/shared';
import { useFocusEffect, useRouter, type Href } from 'expo-router';
import { useCallback, useState } from 'react';
import { Pressable, Text, View } from 'react-native';

import {
  firstDeparture,
  recentFlightSearches,
  type RecentFlightSearch,
} from '../../lib/recent-flight-searches';
import { useT } from '../../providers/app-provider';

import { travellerSummary } from './traveller-labels';

/**
 * "Continue your search" for flights, as the hotel form has it (ADR-097). It sits under the
 * search card, never in it: the list changes when the traveller comes back from the results, and
 * the form must not move. Nothing renders when there are none.
 */
export function RecentFlightSearches() {
  const { t } = useT();
  const format = useFormatters();
  const router = useRouter();
  const [searches, setSearches] = useState<RecentFlightSearch[]>(() => recentFlightSearches.list());
  // Home stays mounted under the results and while someone signs out: read again on the way back.
  useFocusEffect(useCallback(() => setSearches(recentFlightSearches.list()), []));
  if (searches.length === 0) return null;

  const describe = ({ form, from, to }: RecentFlightSearch): string => {
    const places = { origin: from, destination: to };
    const last =
      form.tripType === 'round_trip'
        ? form.returnDate
        : form.tripType === 'multi_city'
          ? (form.legs.at(-1)?.departureDate ?? '')
          : '';
    const first = firstDeparture(form);
    return [
      form.tripType === 'multi_city'
        ? t('mobile.trips.multiCity', places)
        : t('mobile.trips.oneWay', places),
      last && last !== first ? format.dateRange(first, last) : format.date(first, 'short'),
      travellerSummary(t, form.travellers),
    ].join(' · ');
  };

  return (
    <View testID="recent-flight-searches" className="gap-2">
      <Text accessibilityRole="header" className="font-heading text-h3 text-heading">
        {t('results.discover.recentHeading')}
      </Text>
      <View className="flex-row flex-wrap gap-2">
        {searches.map((search) => {
          const params = flightFormToParams(search.form).toString();
          return (
            <Pressable
              key={params}
              testID="recent-flight-search"
              accessibilityRole="button"
              onPress={() => router.push(`/search/flights?${params}` as Href)}
              className="min-h-12 justify-center rounded-pill border border-border-strong bg-surface px-4"
            >
              <Text className="font-body-bold text-body-sm text-foreground">
                {describe(search)}
              </Text>
            </Pressable>
          );
        })}
      </View>
      <View className="flex-row flex-wrap items-center gap-2">
        <Text className="font-body text-caption text-muted">
          {t('results.discover.recentFlightsNote')}
        </Text>
        <Pressable
          testID="recent-flight-clear"
          accessibilityRole="button"
          onPress={() => {
            recentFlightSearches.clear();
            setSearches([]);
          }}
          className="min-h-12 justify-center"
        >
          <Text className="font-body-bold text-caption text-primary">
            {t('results.discover.recentClear')}
          </Text>
        </Pressable>
      </View>
    </View>
  );
}
