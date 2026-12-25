import type { ExpoConfig } from 'expo/config';

const load = (): ExpoConfig => {
  let config: ExpoConfig | undefined;
  jest.isolateModules(() => {
    const module = jest.requireActual<{ default: (context: unknown) => ExpoConfig }>(
      '../app.config',
    );
    config = module.default({ config: {} });
  });
  if (!config) throw new Error('no config');
  return config;
};

describe('app.config', () => {
  const before = process.env.GOOGLE_SERVICES_JSON;
  afterEach(() => {
    if (before === undefined) delete process.env.GOOGLE_SERVICES_JSON;
    else process.env.GOOGLE_SERVICES_JSON = before;
  });

  it('takes the Firebase settings from GOOGLE_SERVICES_JSON when it is set (ADR-022)', () => {
    process.env.GOOGLE_SERVICES_JSON = '/build/google-services.json';
    expect(load().android?.googleServicesFile).toBe('/build/google-services.json');
  });

  it('leaves them out when it is unset or empty, so other builds go on', () => {
    delete process.env.GOOGLE_SERVICES_JSON;
    expect(load().android).not.toHaveProperty('googleServicesFile');
    process.env.GOOGLE_SERVICES_JSON = '';
    expect(load().android).not.toHaveProperty('googleServicesFile');
  });
});
