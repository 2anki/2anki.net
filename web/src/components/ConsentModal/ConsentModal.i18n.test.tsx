import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';

import i18n from '../../lib/i18n';
import ConsentModal from './ConsentModal';

describe('ConsentModal in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('translates the heading and action buttons', () => {
    render(
      <MemoryRouter>
        <ConsentModal
          onAccept={vi.fn()}
          onDismiss={vi.fn()}
          providerId="anthropic"
        />
      </MemoryRouter>
    );
    expect(
      screen.getByText('Der Chat sendet deine Nachrichten an Anthropic')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Chat starten' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Nicht jetzt' })
    ).toBeInTheDocument();
  });
});

describe('ConsentModal in Italian', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('it');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    ['anthropic', 'Anthropic'],
    ['openai', 'OpenAI'],
    ['gemini', 'Google'],
    ['mistral', 'Mistral AI'],
  ] as const)(
    'names %s without an article that depends on the provider',
    (providerId, provider) => {
      render(
        <MemoryRouter>
          <ConsentModal
            onAccept={vi.fn()}
            onDismiss={vi.fn()}
            providerId={providerId}
          />
        </MemoryRouter>
      );
      expect(
        screen.getByText(`${provider} riceve i tuoi messaggi della chat`)
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          `I tuoi messaggi e i file che alleghi vengono inviati all'API del fornitore di IA (${provider}) per generare le risposte. Non vengono usati per addestrare i modelli.`
        )
      ).toBeInTheDocument();
    }
  );
});

describe('ConsentModal in French', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('fr');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    ['anthropic', 'Anthropic'],
    ['openai', 'OpenAI'],
    ['gemini', 'Google'],
    ['mistral', 'Mistral AI'],
  ] as const)(
    'names %s without an article that depends on the provider',
    (providerId, provider) => {
      render(
        <MemoryRouter>
          <ConsentModal
            onAccept={vi.fn()}
            onDismiss={vi.fn()}
            providerId={providerId}
          />
        </MemoryRouter>
      );
      expect(
        screen.getByText(`Le chat envoie tes messages à ${provider}`)
      ).toBeInTheDocument();
      expect(
        screen.getByText(
          `Tes messages et les fichiers que tu joins sont envoyés au fournisseur d’IA (${provider}) pour générer les réponses. Ils ne servent pas à entraîner des modèles.`
        )
      ).toBeInTheDocument();
    }
  );
});
