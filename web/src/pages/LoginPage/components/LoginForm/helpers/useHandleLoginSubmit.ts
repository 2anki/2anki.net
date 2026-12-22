import React, {
  FormEventHandler,
  SetStateAction,
  SyntheticEvent,
  useState,
} from 'react';
import { useCookies } from 'react-cookie';
import { useTranslation } from 'react-i18next';
import {
  ErrorHandlerType,
  getErrorMessage,
} from '../../../../../components/errors/helpers/getErrorMessage';
import { get2ankiApi } from '../../../../../lib/backend/get2ankiApi';
import {
  migrateToServer,
  hydrateFromServer,
} from '../../../../../lib/data_layer/userPreferencesSync';
import { sanitizeRelativeRedirect } from '../../../../../lib/auth/sanitizeRelativeRedirect';

interface LoginState {
  email: string;
  password: string;
  loading: boolean;
  onSubmit: FormEventHandler<HTMLFormElement>;
  setEmail: React.Dispatch<SetStateAction<string>>;
  setPassword: React.Dispatch<SetStateAction<string>>;
}

const wrongPasswordMessage = (
  hint: string | undefined,
  t: (key: string) => string
): string => {
  const wrongCredentials = t('auth.login.wrongCredentials');
  if (hint === 'password_retired') {
    return t('auth.login.passwordRetiredHint');
  }
  if (hint === 'google') {
    return `${wrongCredentials} ${t('auth.login.googleAccountHint')}`;
  }
  return wrongCredentials;
};

const getUrlRedirect = (): string | undefined => {
  const params = new URLSearchParams(globalThis.location.search);
  return sanitizeRelativeRedirect(params.get('redirect'));
};

export const useHandleLoginSubmit = (onError: ErrorHandlerType): LoginState => {
  const { t } = useTranslation();
  const [loading, setLoading] = useState(false);
  const [, setCookie] = useCookies(['token']);
  const [email, setEmail] = useState(localStorage.getItem('email') ?? '');
  const [password, setPassword] = useState('');

  const onSubmit = async (event: SyntheticEvent) => {
    event.preventDefault();
    setLoading(true);

    try {
      const res = await get2ankiApi().login(email, password);
      if (res.status === 200) {
        const { token, redirect } = await res.json();
        setCookie('token', token);
        await migrateToServer();
        await hydrateFromServer();
        globalThis.location.href = redirect ?? getUrlRedirect() ?? '/search';
      } else if (res.status === 401) {
        const data = (await res.json().catch(() => ({}))) as {
          message?: string;
          hint?: string;
        };
        onError(new Error(wrongPasswordMessage(data.hint, t)));
      } else if (res.status === 429) {
        onError(new Error(t('auth.login.tooManyAttempts')));
      } else {
        onError(new Error(t('auth.login.wrongCredentials')));
      }
      setLoading(false);
    } catch (error) {
      const errorMessage = getErrorMessage(error);
      onError(errorMessage);
      setLoading(false);
    }
  };

  return {
    email,
    password,
    loading,
    onSubmit,
    setEmail,
    setPassword,
  };
};
