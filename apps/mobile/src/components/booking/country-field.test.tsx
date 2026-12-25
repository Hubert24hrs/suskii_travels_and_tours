import { getMessages } from '@suskii/i18n';
import { fireEvent, screen } from '@testing-library/react-native';

import { json, mockApi, renderWithApp } from '../../test/app';
import { countries } from '../../test/fixtures';

import { CountryField } from './form-controls';

const m = getMessages('en-NG');

it('asks for the countries again after a failed read, instead of keeping an empty list', async () => {
  let up = false;
  const { calls } = mockApi({
    'GET /v1/catalog/countries': () =>
      up ? json(countries) : json({ title: 'Down', status: 503 }, 503),
  });
  await renderWithApp(
    <CountryField testID="country" label="Country" value="" onChange={jest.fn()} />,
  );

  await fireEvent.changeText(screen.getByTestId('country'), 'N');
  expect(await screen.findByText(m.mobile.networkError)).toBeOnTheScreen();
  expect(screen.queryByText(m.search.visa.noCountries)).toBeNull();

  up = true;
  await fireEvent.changeText(screen.getByTestId('country'), 'Nigeria');
  expect(await screen.findByTestId('country-option-NG')).toBeOnTheScreen();
  const asked = calls.length;
  // Once read, the list stays: typing asks for nothing more.
  await fireEvent.changeText(screen.getByTestId('country'), 'Nig');
  expect(calls).toHaveLength(asked);
});
