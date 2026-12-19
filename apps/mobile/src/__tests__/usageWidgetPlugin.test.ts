import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { extensionInfo } = require('../../plugins/with-usage-widgets');

describe('iOS widget links', () => {
  it.each([
    { scheme: 'cindycn', expected: 'cindycn' },
    { scheme: 'cindy', expected: 'cindy' },
    { scheme: ['cindydev', 'cindy'], expected: 'cindydev' },
  ])('embeds the primary app scheme $expected in the widget extension', ({ scheme, expected }) => {
    const info = extensionInfo({ scheme, ios: { bundleIdentifier: 'org.example.app' } });
    expect(info.CindyURLScheme).toBe(expected);
  });
});
