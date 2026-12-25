import { useState } from 'react';

import { isNetworkError } from '../lib/api';
import { useT } from '../providers/app-provider';

/** What a screen's action answers: the sentence to show when it failed, else nothing. */
export type ActionResult = string | null | undefined;

/**
 * Runs a screen's actions one way: busy while one runs, never busy after it, whatever happened,
 * and a sentence on the screen when it failed. An action returns the sentence for an answer it
 * understands; a request that got no answer reads as `mobile.networkError`.
 */
export function useRun(): {
  /** The action running now, by the key it was started with. */
  busy: string | null;
  error: string | null;
  setError: (error: string | null) => void;
  run: (key: string, action: () => Promise<ActionResult>) => Promise<void>;
} {
  const { t } = useT();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (key: string, action: () => Promise<ActionResult>): Promise<void> => {
    setBusy(key);
    setError(null);
    try {
      const failed = await action();
      if (failed) setError(failed);
    } catch (problem) {
      setError(isNetworkError(problem) ? t('mobile.networkError') : t('checkout.errors.generic'));
    } finally {
      setBusy(null);
    }
  };
  return { busy, error, setError, run };
}
