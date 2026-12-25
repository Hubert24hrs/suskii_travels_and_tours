import { HeaderHeightContext } from 'expo-router/react-navigation';
import { use, type ReactNode } from 'react';
import { KeyboardAvoidingView } from 'react-native';

/**
 * A form screen under the navigator's header that shrinks to the space above the keyboard, so
 * the field being typed in stays in view. Both platforms pad: Android draws edge to edge, where
 * the keyboard covers the screen instead of resizing it (ADR-121). The view measures itself from
 * under the header, so the header's height is part of what the keyboard overlaps.
 */
export function KeyboardScreen({ children }: { children: ReactNode }) {
  const header = use(HeaderHeightContext) ?? 0;
  return (
    <KeyboardAvoidingView
      testID="keyboard-screen"
      behavior="padding"
      keyboardVerticalOffset={header}
      className="flex-1"
    >
      {children}
    </KeyboardAvoidingView>
  );
}
