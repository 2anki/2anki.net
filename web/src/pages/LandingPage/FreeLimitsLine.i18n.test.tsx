import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it } from 'vitest';

import i18n from '../../lib/i18n';
import { FreeLimitsLine } from './FreeLimits';

describe('FreeLimitsLine upsell in other languages', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    {
      language: 'de',
      line: 'oder kostenlos registrieren. Hol dir einen Day Pass für $5.',
      dayPass: 'Hol dir einen Day Pass für $5.',
    },
    {
      language: 'ja',
      line: 'または 無料で登録。$5 の Day Pass を購入。',
      dayPass: '$5 の Day Pass を購入。',
    },
  ])(
    'reads as two sentences in $language',
    async ({ language, line, dayPass }) => {
      await i18n.changeLanguage(language);
      const { container } = render(
        <FreeLimitsLine registerHref="/register" dayPassPrice="$5" />
      );
      expect(container.querySelector('p')).toHaveTextContent(line);
      expect(screen.getByRole('link', { name: dayPass })).toHaveAttribute(
        'href',
        '/pricing/'
      );
    }
  );
});
