import type { Schemas } from '@suskii/api-client';
import { useFormatters } from '@suskii/i18n/react';
import { Badge, Button, Card } from '@suskii/ui-native';
import { useQuery } from '@tanstack/react-query';
import { Stack, useLocalSearchParams, useRouter, type Href } from 'expo-router';
import { useState } from 'react';
import { ScrollView, Text, View } from 'react-native';

import { PartnerOffers } from '../components/partners/partner-offers';
import { PhotoGallery } from '../components/results/hotel-photo';
import { Loading, Notice } from '../components/states';
import { openMaps } from '../lib/maps';
import { useApp, useT } from '../providers/app-provider';

type Rate = Schemas['HotelRate'];

class ExpiredError extends Error {}

/** What the supplier says of the room: who it sleeps, its size and beds, and a description. */
function RoomDetails({ room }: { room: NonNullable<Rate['room']> }) {
  const { t } = useT();
  const format = useFormatters();
  const facts = [
    room.maxGuests ? t('results.stayContent.sleeps', { count: room.maxGuests }) : null,
    room.sizeSqm ? t('results.stayContent.size', { size: format.number(room.sizeSqm) }) : null,
    ...room.beds.map((bed) =>
      t('results.stayContent.bed', {
        count: bed.count,
        type: t(`results.stayContent.bedTypes.${bed.type}`),
      }),
    ),
  ].filter((fact): fact is string => fact !== null);
  if (facts.length === 0 && !room.description) return null;
  return (
    <View testID="room-details" className="gap-1">
      {facts.length > 0 ? (
        <Text className="font-body text-body-sm text-foreground">{facts.join(' · ')}</Text>
      ) : null}
      {room.description ? (
        <Text className="font-body text-caption text-muted">{room.description}</Text>
      ) : null}
    </View>
  );
}

/** Every rate of one hotel: room, meals, cancellation terms, charges paid at the hotel. */
export function HotelRatesScreen() {
  const { hotelId } = useLocalSearchParams<{ hotelId: string }>();
  const { api, currency, dataSaver } = useApp();
  const { t } = useT();
  const format = useFormatters();
  const router = useRouter();
  const [selecting, setSelecting] = useState<string | null>(null);
  const [notice, setNotice] = useState<{
    rateId: string;
    text: string;
    /** The quote at the new price, once the price has changed. */
    changed?: { quoteId: string; price: Schemas['Money'] };
  } | null>(null);

  const hotel = useQuery({
    queryKey: ['hotel', hotelId, currency],
    queryFn: async () => {
      const { data, response } = await api.GET('/v1/hotels/results/{hotelId}', {
        params: { path: { hotelId }, query: { currency } },
      });
      if (response.status === 410) throw new ExpiredError();
      if (!data) throw new Error('hotel');
      return data;
    },
  });

  const select = async (rate: Rate) => {
    setSelecting(rate.id);
    setNotice(null);
    try {
      const { data, response } = await api.POST('/v1/hotels/rates/{rateId}/quote', {
        params: { path: { rateId: rate.id }, query: { currency } },
      });
      if (data?.priceChange) {
        setNotice({
          rateId: rate.id,
          changed: { quoteId: data.quoteId, price: data.priceChange.current },
          text: t('results.priceChanged', {
            previous: format.money(data.priceChange.previous),
            current: format.money(data.priceChange.current),
          }),
        });
      } else if (data) {
        router.push(`/checkout/${data.quoteId}` as Href);
      } else {
        setNotice({
          rateId: rate.id,
          text: response.status === 410 ? t('results.offerGone') : t('results.error'),
        });
      }
    } catch {
      setNotice({ rateId: rate.id, text: t('mobile.networkError') });
    } finally {
      setSelecting(null);
    }
  };

  if (hotel.isPending) return <Loading label={t('mobile.loading')} />;
  if (hotel.error instanceof ExpiredError)
    return (
      <Notice
        body={t('results.expired')}
        action={t('results.hotels.backToResults')}
        onAction={() => router.back()}
      />
    );
  if (!hotel.data)
    return (
      <Notice
        body={t('results.error')}
        action={t('results.retry')}
        onAction={() => void hotel.refetch()}
      />
    );

  const detail = hotel.data;
  return (
    <ScrollView className="flex-1 bg-background" contentContainerClassName="gap-3 p-4">
      <Stack.Screen options={{ title: detail.name }} />
      <Text accessibilityRole="header" className="font-heading text-h3 text-heading">
        {detail.name}
      </Text>
      <Text className="font-body text-body-sm text-foreground">
        {[
          detail.propertyType
            ? t('results.stayContent.stars', { count: detail.stars })
            : t('results.hotels.stars', { count: detail.stars }),
          detail.propertyType ? t(`results.propertyTypes.${detail.propertyType}`) : null,
          [detail.area, detail.cityName].filter(Boolean).join(', '),
        ]
          .filter(Boolean)
          .join(' · ')}
      </Text>
      {/* Streets and directions live in the phone's maps app (ADR-097). */}
      <Button
        testID="hotel-open-map"
        variant="ghost"
        accessibilityLabel={t('results.map.openLabel', { hotel: detail.name })}
        onPress={() => void openMaps(detail.latitude, detail.longitude, detail.name)}
      >
        {t('results.map.open')}
      </Button>
      {/* Data saver (ADR-075): the screen stays text. */}
      {dataSaver ? null : (
        <PhotoGallery
          hotel={detail.name}
          photos={detail.photos}
          sample={detail.supplier === 'mock'}
        />
      )}
      {detail.description ? (
        <View className="gap-1">
          <Text accessibilityRole="header" className="font-heading text-h4 text-heading">
            {t('results.stayContent.about')}
          </Text>
          <Text testID="hotel-description" className="font-body text-body-sm text-foreground">
            {detail.description}
          </Text>
        </View>
      ) : null}
      <Text accessibilityRole="header" className="pt-2 font-heading text-h4 text-heading">
        {t('results.hotels.rooms')}
      </Text>
      {detail.rates.map((rate) => (
        <Card key={rate.id} className="gap-2 p-4">
          <Text className="font-body-bold text-body text-heading">{rate.roomName}</Text>
          <Text className="font-body text-body-sm text-foreground">
            {t(`results.boards.${rate.board}`)}
          </Text>
          {rate.room ? <RoomDetails room={rate.room} /> : null}
          {rate.refundable ? (
            <Badge variant="success">
              {rate.freeCancellationUntil
                ? // An instant, not a day: the hour it ends at is part of the promise.
                  t('results.hotels.freeCancellationUntil', {
                    date: format.dateTime(rate.freeCancellationUntil, undefined, { year: true }),
                  })
                : t('results.hotels.freeCancellation')}
            </Badge>
          ) : (
            <Badge variant="neutral">{t('results.hotels.nonRefundable')}</Badge>
          )}
          {rate.payAtProperty ? (
            <Text className="font-body text-caption text-foreground">
              {t('results.hotels.payAtProperty', { amount: format.money(rate.payAtProperty) })}
            </Text>
          ) : null}
          {notice?.rateId === rate.id ? (
            <View accessibilityRole="alert" className="gap-2 rounded-md bg-primary-subtle p-3">
              <Text className="font-body text-body-sm text-foreground">{notice.text}</Text>
              {notice.changed ? (
                <Button
                  variant="ghost"
                  onPress={() => router.push(`/checkout/${notice.changed?.quoteId ?? ''}` as Href)}
                >
                  {t('results.continueAtPrice', { price: format.money(notice.changed.price) })}
                </Button>
              ) : null}
            </View>
          ) : null}
          <View className="flex-row items-end justify-between">
            <View>
              <Text className="font-heading text-h3 text-heading">
                {format.money(rate.price.total)}
              </Text>
              <Text className="font-body text-caption text-muted">
                {t('results.hotels.perNight', { price: format.money(rate.pricePerNight) })}
              </Text>
            </View>
            <Button
              loading={selecting === rate.id}
              accessibilityLabel={t('results.hotels.selectLabel', {
                room: rate.roomName,
                board: t(`results.boards.${rate.board}`),
                price: format.money(rate.price.total),
              })}
              onPress={() => void select(rate)}
            >
              {t('results.hotels.select')}
            </Button>
          </View>
        </Card>
      ))}
      {/* Tours and activities from partners, booked on the partner's site (ADR-069). */}
      <PartnerOffers
        source={{
          kind: 'place',
          countryCode: detail.countryCode,
          cityName: detail.cityName,
          categories: ['activity'],
          currency,
        }}
        heading={t('results.discover.thingsToDo', { city: detail.cityName })}
        testID="hotel-things-to-do"
      />
    </ScrollView>
  );
}
