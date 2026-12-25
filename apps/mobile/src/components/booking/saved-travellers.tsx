import { Pressable, ScrollView, Text, View } from 'react-native';

import type { SavedTraveller } from '../../lib/saved-travellers';
import { useT } from '../../providers/app-provider';

/**
 * The account's saved travellers over a traveller card, in one row that scrolls sideways: one tap
 * fills the card (`{testID}-{travellerId}`). Nothing is drawn when there is nobody to offer.
 */
export function SavedTravellerChips({
  travellers,
  chosen,
  onChoose,
  error,
  testID,
}: {
  travellers: readonly SavedTraveller[];
  chosen: string | null;
  onChoose: (traveller: SavedTraveller) => void;
  error?: string | undefined;
  testID: string;
}) {
  const { t } = useT();
  if (travellers.length === 0 && !error) return null;
  const label = t('mobile.checkout.fillFrom');
  return (
    <View testID={testID} className="gap-1">
      {travellers.length > 0 ? (
        <>
          <Text className="font-body-medium text-body-sm text-foreground">{label}</Text>
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            accessibilityRole="radiogroup"
            accessibilityLabel={label}
            contentContainerClassName="gap-2"
          >
            {travellers.map((traveller) => {
              const checked = traveller.id === chosen;
              return (
                <Pressable
                  key={traveller.id}
                  testID={`${testID}-${traveller.id}`}
                  accessibilityRole="radio"
                  accessibilityState={{ checked }}
                  onPress={() => onChoose(traveller)}
                  className={
                    checked
                      ? 'min-h-12 justify-center rounded-pill bg-primary px-4'
                      : 'min-h-12 justify-center rounded-pill border border-border-strong px-4'
                  }
                >
                  <Text
                    className={
                      checked
                        ? 'font-body-bold text-body-sm text-on-primary'
                        : 'font-body text-body-sm text-foreground'
                    }
                  >
                    {`${traveller.givenNames} ${traveller.surname}`}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>
        </>
      ) : null}
      {error ? (
        <Text accessibilityLiveRegion="polite" className="font-body text-caption text-danger">
          {error}
        </Text>
      ) : null}
    </View>
  );
}
