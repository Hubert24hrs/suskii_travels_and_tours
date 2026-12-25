import { render, screen } from '@testing-library/react-native';
import { HeaderHeightContext } from 'expo-router/react-navigation';
import { Platform, Text } from 'react-native';

import { KeyboardScreen } from './keyboard-screen';

/** What the screen asks of React Native's own view, which does the measuring. */
jest.mock('react-native/Libraries/Components/Keyboard/KeyboardAvoidingView', () => {
  const { View } = jest.requireActual<{ View: unknown }>('react-native');
  return { __esModule: true, default: View };
});

describe('KeyboardScreen (ADR-121)', () => {
  it.each(['android', 'ios'] as const)(
    'pads by the keyboard and the header above it on %s',
    async (os) => {
      jest.replaceProperty(Platform, 'OS', os);
      await render(
        <HeaderHeightContext value={56}>
          <KeyboardScreen>
            <Text>Form</Text>
          </KeyboardScreen>
        </HeaderHeightContext>,
      );
      const view = screen.getByTestId('keyboard-screen');
      expect(view).toHaveProp('behavior', 'padding');
      expect(view).toHaveProp('keyboardVerticalOffset', 56);
      expect(screen.getByText('Form')).toBeOnTheScreen();
    },
  );
});
