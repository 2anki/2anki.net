import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from '../../../lib/i18n';
import { UserNotice } from '../../../lib/errors/UserNotice';
import ForgotPasswordForm from './ForgotPasswordForm';

const mockRequestMagicLink = vi.fn();

vi.mock('../../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ requestMagicLink: mockRequestMagicLink }),
}));

beforeEach(() => {
  localStorage.clear();
  mockRequestMagicLink.mockReset();
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('ForgotPasswordForm in German', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('de');
  });

  it('renders the reset heading and CTA in German', () => {
    render(<ForgotPasswordForm setError={vi.fn()} />);
    expect(
      screen.getByRole('heading', { name: 'Passwort zurücksetzen' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Link zum Zurücksetzen senden' })
    ).toBeInTheDocument();
  });
});

describe('ForgotPasswordForm sent state in every locale', () => {
  it.each([
    [
      'en',
      'If reader@example.com has a 2anki account, a password reset link is on its way. Click it to reset your password. It expires in 15 minutes.',
    ],
    [
      'de',
      'Wenn reader@example.com ein 2anki-Konto hat, ist ein Link zum Zurücksetzen des Passworts unterwegs. Klicke darauf, um dein Passwort zurückzusetzen. Er läuft in 15 Minuten ab.',
    ],
    [
      'es',
      'Si reader@example.com tiene una cuenta de 2anki, el enlace para restablecer tu contraseña ya va de camino. Haz clic en él para restablecerla. Caduca en 15 minutos.',
    ],
    [
      'fr',
      'Si reader@example.com a un compte 2anki, un lien de réinitialisation du mot de passe est en route. Clique dessus pour réinitialiser ton mot de passe. Il expire dans 15 minutes.',
    ],
    [
      'it',
      'Se reader@example.com ha un account 2anki, un link per reimpostare la password è in arrivo. Cliccalo per reimpostare la password. Scade tra 15 minuti.',
    ],
    [
      'ja',
      '宛先: reader@example.com。このアドレスに 2anki のアカウントがあれば、パスワードリセットのリンクが届きます。リンクをクリックしてパスワードをリセットしてください。15 分で期限切れになります。',
    ],
    [
      'nl',
      'Als reader@example.com een 2anki-account heeft, is er een link onderweg om je wachtwoord opnieuw in te stellen. Klik erop om je wachtwoord opnieuw in te stellen. Hij verloopt over 15 minuten.',
    ],
    [
      'pl',
      'Jeśli reader@example.com ma konto 2anki, link do resetowania hasła jest już w drodze. Kliknij go, aby zresetować hasło. Wygasa za 15 minut.',
    ],
    [
      'pt',
      'Se reader@example.com tiver uma conta no 2anki, um link de redefinição de senha está a caminho. Clique nele para redefinir sua senha. Ele expira em 15 minutos.',
    ],
    [
      'ru',
      'Если у reader@example.com есть аккаунт 2anki, ссылка для сброса пароля уже в пути. Нажми на неё, чтобы сбросить пароль. Она истекает через 15 минут.',
    ],
    [
      'zh',
      '如果 reader@example.com 有 2anki 账户，密码重置链接正在发送途中。点击它即可重置密码。链接将在 15 分钟后过期。',
    ],
    [
      'ar',
      'إن كان لـ reader@example.com حساب في 2anki، فرابط إعادة تعيين كلمة المرور في طريقه إليك. اضغطه لإعادة تعيين كلمة المرور. تنتهي صلاحيته خلال 15 دقيقة.',
    ],
  ])(
    'claims no more than the server knows in %s',
    async (language, expected) => {
      await i18n.changeLanguage(language);
      mockRequestMagicLink.mockResolvedValue({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ message: 'ok' }),
      });
      render(<ForgotPasswordForm setError={vi.fn()} />);

      fireEvent.change(screen.getByRole('textbox'), {
        target: { value: 'reader@example.com' },
      });
      fireEvent.click(
        screen.getByRole('button', {
          name: i18n.t('auth.forgot.sendResetLink'),
        })
      );

      expect(
        await screen.findByText(
          (_, element) =>
            element?.tagName === 'P' && element.textContent === expected
        )
      ).toBeInTheDocument();
    }
  );
});

describe('ForgotPasswordForm failed send in every locale', () => {
  it.each([
    ['en', "Couldn't send the link just now. Try again in a moment."],
    [
      'de',
      'Der Link konnte gerade nicht gesendet werden. Versuch es gleich noch einmal.',
    ],
    [
      'es',
      'No se pudo enviar el enlace ahora mismo. Inténtalo de nuevo en un momento.',
    ],
    [
      'fr',
      "Impossible d'envoyer le lien pour l'instant. Réessaie dans un moment.",
    ],
    [
      'it',
      'Non è stato possibile inviare il link in questo momento. Riprova tra un istante.',
    ],
    [
      'ja',
      '今はリンクを送信できませんでした。少し待ってからもう一度お試しください。',
    ],
    ['nl', 'Kon de link nu niet versturen. Probeer het zo meteen opnieuw.'],
    ['pl', 'Nie udało się teraz wysłać linku. Spróbuj ponownie za chwilę.'],
    [
      'pt',
      'Não foi possível enviar o link agora. Tente de novo em um instante.',
    ],
    [
      'ru',
      'Не удалось отправить ссылку сейчас. Попробуй ещё раз через минуту.',
    ],
    ['zh', '暂时无法发送链接。请稍后重试。'],
    ['ar', 'تعذّر إرسال الرابط الآن. جرّب مرة أخرى بعد قليل.'],
  ])('reports the failed send in %s', async (language, expected) => {
    await i18n.changeLanguage(language);
    mockRequestMagicLink.mockResolvedValue({
      ok: false,
      status: 500,
      json: () => Promise.resolve({ code: 'unknown' }),
    });
    const setError = vi.fn();
    render(<ForgotPasswordForm setError={setError} />);

    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'reader@example.com' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: i18n.t('auth.forgot.sendResetLink') })
    );

    await waitFor(() => expect(setError).toHaveBeenCalledTimes(1));
    expect(mockRequestMagicLink).toHaveBeenCalledWith(
      'reader@example.com',
      'password_reset'
    );
    const [notice] = setError.mock.calls[0];
    expect(notice).toBeInstanceOf(UserNotice);
    expect(notice.message).toBe(expected);
  });
});
