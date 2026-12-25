import { useFormatters } from '@suskii/i18n/react';
import { Button, Card, Input } from '@suskii/ui-native';
import { useState } from 'react';
import { Text, View } from 'react-native';

import { isNetworkError, type Schemas } from '../../lib/api';
import { useApp, useT } from '../../providers/app-provider';

export type Promo = Schemas['PromoValidation'];

/**
 * A promo code at checkout: the API prices the quote with it and the screen shows that price.
 * The booking sends the applied code and the API checks it once more (`invalid` when it refuses).
 */
export function PromoCode({
  quoteId,
  promo,
  onChange,
  invalid,
}: {
  quoteId: string;
  promo: Promo | null;
  onChange: (promo: Promo | null) => void;
  /** The booking refused the code that was applied. */
  invalid: boolean;
}) {
  const { api } = useApp();
  const { t } = useT();
  const format = useFormatters();
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const apply = async () => {
    setBusy(true);
    setError(null);
    try {
      const { data, response } = await api.POST('/v1/pricing/promos/validate', {
        body: { code: code.trim(), quoteId },
      });
      if (data) onChange(data);
      else
        setError(
          response.status === 429 ? t('checkout.errors.tooMany') : t('checkout.promoInvalid'),
        );
    } catch (problem) {
      setError(isNetworkError(problem) ? t('mobile.networkError') : t('checkout.promoInvalid'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card className="gap-3 p-4">
      {promo ? (
        <>
          <Text accessibilityRole="header" className="font-heading text-h4 text-heading">
            {t('checkout.promo')}
          </Text>
          <Text
            testID="promo-applied"
            accessibilityLiveRegion="polite"
            className="font-body text-body-sm text-foreground"
          >
            {t('checkout.promoApplied', {
              code: promo.code,
              amount: format.money(promo.discount),
            })}
          </Text>
          <Button testID="promo-remove" variant="ghost" onPress={() => onChange(null)}>
            {t('checkout.promoRemove')}
          </Button>
        </>
      ) : (
        <View className="gap-3">
          <Input
            testID="promo-code"
            label={t('checkout.promo')}
            value={code}
            onChangeText={(value) => {
              setCode(value);
              setError(null);
            }}
            autoCapitalize="characters"
            autoCorrect={false}
            autoComplete="off"
            error={error ?? (invalid ? t('checkout.promoInvalid') : undefined)}
          />
          <Button
            testID="promo-apply"
            variant="secondary"
            loading={busy}
            disabled={code.trim().length < 3}
            onPress={() => void apply()}
          >
            {t('checkout.promoApply')}
          </Button>
        </View>
      )}
    </Card>
  );
}
