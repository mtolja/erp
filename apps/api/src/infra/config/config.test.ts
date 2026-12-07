import { describe, expect, it } from 'vitest';
import { loadConfig } from './config.js';

describe('loadConfig', () => {
  it('applies defaults', () => {
    expect(loadConfig({}).PORT).toBe(3000);
  });
  it('fails fast on invalid values', () => {
    expect(() => loadConfig({ PORT: 'abc' })).toThrow(/Invalid configuration/);
  });
  it('needs MER credentials outside mock mode', () => {
    expect(() => loadConfig({ MER_MODE: 'demo' })).toThrow(/MER_USERNAME, MER_PASSWORD, MER_COMPANY_ID, MER_SOFTWARE_ID/);
    expect(loadConfig({ MER_MODE: 'demo', MER_USERNAME: 'u', MER_PASSWORD: 'p', MER_COMPANY_ID: '48095907210', MER_SOFTWARE_ID: 's' }).MER_MODE).toBe('demo');
  });
});
