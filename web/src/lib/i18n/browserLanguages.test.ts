import { afterEach, describe, expect, it, vi } from 'vitest';

import {
  browserLanguagesDetector,
  isTraditionalChinese,
} from './browserLanguages';

describe('isTraditionalChinese', () => {
  it.each(['zh-TW', 'zh-HK', 'zh-MO', 'zh-Hant', 'zh-Hant-CN', 'zh_tw'])(
    'treats %s as Traditional Chinese',
    (code) => {
      expect(isTraditionalChinese(code)).toBe(true);
    }
  );

  it.each(['zh', 'zh-CN', 'zh-SG', 'zh-Hans', 'zh-Hans-HK', 'ja-JP', 'en'])(
    'does not treat %s as Traditional Chinese',
    (code) => {
      expect(isTraditionalChinese(code)).toBe(false);
    }
  );
});

describe('browserLanguagesDetector', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('passes the browser languages on without the Traditional Chinese ones', () => {
    vi.stubGlobal('navigator', {
      languages: ['zh-TW', 'zh-CN', 'en-US'],
      language: 'zh-TW',
    });

    expect(browserLanguagesDetector.lookup({})).toEqual(['zh-CN', 'en-US']);
  });

  it('reports nothing when every browser language is Traditional Chinese', () => {
    vi.stubGlobal('navigator', { languages: ['zh-HK'], language: 'zh-HK' });

    expect(browserLanguagesDetector.lookup({})).toBeUndefined();
  });
});
