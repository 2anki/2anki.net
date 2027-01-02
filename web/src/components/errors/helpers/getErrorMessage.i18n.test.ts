import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import i18n from '../../../lib/i18n';
import { classifyError, classifyUploadError } from './getErrorMessage';
import type { UploadErrorBody } from '../../../types/UploadErrorBody';

describe('classifyError in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders the network error copy in German', () => {
    const result = classifyError(new TypeError('Failed to fetch'));
    expect(result.title).toBe('2anki nicht erreichbar.');
    expect(result.detail).toBe('Prüfe deine Verbindung und versuch es erneut.');
  });

  it('renders session-expiry copy in German while keeping the /login target', () => {
    const result = classifyError(new Error('unauthorized'));
    expect(result.title).toBe('Sitzung abgelaufen.');
    expect(result.actionLink).toEqual({ text: 'Anmelden', to: '/login' });
  });

  it('renders the Notion reconnect copy in German while keeping the /notion target', () => {
    const result = classifyError(new Error('API token is invalid.'));
    expect(result.title).toBe('Deine Notion-Verbindung ist abgelaufen');
    expect(result.actionLink).toEqual({
      text: 'Notion neu verbinden',
      to: '/notion',
    });
  });

  it('keeps support@2anki.net verbatim in the German fallback detail', () => {
    const result = classifyError(undefined);
    expect(result.title).toBe('Etwas ist schiefgelaufen.');
    expect(result.detail).toContain('support@2anki.net');
  });

  it('renders the unreadable .apkg copy in German while keeping the /downloads target', () => {
    const err = Object.assign(new Error('status: 400'), {
      status: 400,
      url: '/api/apkg/deck.apkg/meta',
    });
    const result = classifyError(err);
    expect(result.title).toBe('Diese .apkg-Datei konnte nicht gelesen werden.');
    expect(result.actionLink).toEqual({
      text: 'Zurück zu Meine Stapel',
      to: '/downloads',
    });
  });

  it('does not translate a raw server message', () => {
    const result = classifyError(new Error('No active subscription.'));
    expect(result.title).toBe('No active subscription.');
  });
});

describe('classifyUploadError in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('renders unsupported_format copy in German with the format list verbatim', () => {
    const body: UploadErrorBody = {
      code: 'unsupported_format',
      message: 'raw',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe('Dieser Dateityp wird nicht unterstützt.');
    expect(result.detail).toBe(
      'Verwende .zip, .html, .md, .pdf, .docx, .xlsx, .pptx, .csv, .epub, .opml oder .txt.'
    );
  });

  it('keeps support@2anki.net verbatim in the German corrupted_apkg detail', () => {
    const body: UploadErrorBody = {
      code: 'corrupted_apkg',
      message: 'raw',
    };
    const result = classifyUploadError(body);
    expect(result.title).toBe('Diese .apkg-Datei ist beschädigt.');
    expect(result.detail).toContain('support@2anki.net');
  });

  it('names the file cap in German, not the English server sentence', () => {
    const result = classifyUploadError({
      code: 'too_many_files',
      cap: 21,
      message:
        'Upload failed — that’s more than 21 files at once. Send them in smaller batches.',
    });
    expect(result).toEqual({
      title: 'Das sind mehr als 21 Dateien für einen Upload.',
      detail:
        'Pack sie in ein ZIP und lade es hoch, oder lade sie in kleineren Gruppen hoch.',
    });
  });
});

describe('deck-builder crash and Claude refusal copy in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    ['deck_builder_crash', 'Beim Erstellen dieses Stapels'],
    ['claude_refusal', 'Die KI hat abgelehnt'],
  ] as const)(
    'translates %s instead of showing the English server message',
    (code, german) => {
      const body: UploadErrorBody = { code, message: 'English server text' };
      const result = classifyUploadError(body);
      expect(result.title).toContain(german);
      expect(result.detail).toContain('support@2anki.net');
    }
  );
});

describe('upload codes the server explains in English, in Russian', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ru');
  });

  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    [
      'pdf_processing_failed',
      'We could not read this PDF. It may be corrupted, password-protected, or an unsupported variant. Try re-exporting the PDF or splitting it into smaller files.',
      'Не удалось прочитать этот PDF.',
    ],
    [
      'docx_processing_failed',
      "We couldn't read this .docx. It may have been renamed from another format. Try re-exporting it from Word or Google Docs.",
      'Не удалось прочитать этот .docx.',
    ],
    [
      'notion_unavailable',
      'Notion is having trouble right now. Try again in a minute.',
      'У Notion сейчас неполадки.',
    ],
  ] as const)(
    'shows %s in Russian instead of the server text',
    (code, serverMessage, russianTitle) => {
      const result = classifyUploadError({ code, message: serverMessage });
      expect(result.title).toBe(russianTitle);
      expect(result.detail).toMatch(/[А-Яа-яЁё]/);
    }
  );
});

describe('classifyUploadError translated answers', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it('says a photo with no cards in it was read, in Portuguese', async () => {
    await i18n.changeLanguage('pt');
    expect(
      classifyUploadError({
        code: 'no_cards_generated',
        message: 'Read the photo, but found nothing in it to turn into cards.',
      })
    ).toEqual({
      title: 'Foto lida, mas não há nada nela para transformar em cartões.',
      detail: 'Tente uma foto com mais conteúdo para estudar.',
    });
  });

  it('names the over-long deck name setting in Spanish', async () => {
    await i18n.changeLanguage('es');
    expect(
      classifyUploadError({
        code: 'setting_too_long',
        message: 'Your saved deck name is too long.',
        setting: 'deck_name',
      })
    ).toEqual({
      title: 'El nombre del mazo que guardaste es demasiado largo.',
      detail:
        'Acórtalo en Nombre del mazo dentro de Ajustes y vuelve a subir el archivo.',
    });
  });

  it('says in German that the AI provider changed, not in the English server text', async () => {
    await i18n.changeLanguage('de');
    expect(
      classifyUploadError({
        code: 'ai_provider_changed',
        message:
          "You changed AI provider, so this file wasn't converted. Upload it again.",
      })
    ).toEqual({
      title:
        'Du hast den KI-Anbieter gewechselt, deshalb wurde diese Datei nicht umgewandelt.',
      detail: 'Lade sie noch einmal hoch.',
    });
  });

  it('says the picked AI provider is unavailable in German, not in the English server text', async () => {
    await i18n.changeLanguage('de');
    expect(
      classifyUploadError({
        code: 'ai_provider_unavailable',
        message:
          "The AI provider you picked isn't available right now. No credits were used. Pick another one on your account page.",
      })
    ).toEqual({
      title:
        'Der KI-Anbieter, den du gewählt hast, ist gerade nicht verfügbar.',
      detail:
        'Es wurde kein Guthaben verbraucht. Wähle auf deiner Kontoseite einen anderen.',
    });
  });
});
