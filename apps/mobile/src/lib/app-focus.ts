import { focusManager } from '@tanstack/react-query';
import { AppState } from 'react-native';

/**
 * Tells React Query when the app is in front: coming back reads again what has gone stale, and
 * polling rests while the app is in the background. Called once, when the app starts.
 */
export function followAppFocus(): void {
  focusManager.setEventListener((setFocused) => {
    const subscription = AppState.addEventListener('change', (state) =>
      setFocused(state === 'active'),
    );
    return () => subscription.remove();
  });
}
