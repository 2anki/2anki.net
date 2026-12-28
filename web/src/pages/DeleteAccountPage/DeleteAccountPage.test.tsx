import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import Cookies from 'universal-cookie';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DeleteAccountPage } from './DeleteAccountPage';
import {
  getLastDeckStore,
  resetLastDeckStoreForTests,
} from '../../lib/upload/lastDeck';
import { resetPendingUploadStoreForTests } from '../../lib/upload/pendingUpload';
import {
  heldFileStoreOnThisDevice,
  memoryRecords,
  setHeldFileRecordsForTests,
  type RecordStore,
} from '../../lib/upload/heldFile';

const keptDeck = {
  recoveryToken: '0b6f2c1e-3a4d-4e5f-8a9b-1c2d3e4f5a6b',
  deckName: 'Biology.apkg',
  savedAt: Date.now(),
};

const RIGHT_PW = 'correct-horse-battery';
const WRONG_PW = 'not-the-one';

interface Answers {
  method?: 'password' | 'email_code';
  deletion?: () => Response;
  code?: () => Response;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status });

function answerApi({
  method = 'password',
  deletion = () => json({}),
  code = () => json({ sent: true }),
}: Answers = {}) {
  const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
    if (url.endsWith('users/delete-account/proof')) {
      return json({ method });
    }
    if (url.endsWith('users/delete-account/code')) {
      return code();
    }
    return deletion();
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function deletionBodies(fetchMock: ReturnType<typeof answerApi>) {
  return fetchMock.mock.calls
    .filter(([url]) => String(url).endsWith('users/delete-account'))
    .map(([, init]) => JSON.parse(String(init?.body)));
}

function openConfirmation() {
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
}

function confirmWithPassword(typed = RIGHT_PW) {
  openConfirmation();
  fireEvent.change(screen.getByLabelText('Your password'), {
    target: { value: typed },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Yes, delete account' }));
}

describe('DeleteAccountPage', () => {
  const location = { href: '' };

  beforeEach(() => {
    location.href = '';
    resetLastDeckStoreForTests();
    resetPendingUploadStoreForTests();
    vi.stubGlobal('location', location);
    answerApi();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    resetLastDeckStoreForTests();
    resetPendingUploadStoreForTests();
  });

  it('asks for the password before the account can be deleted', () => {
    const fetchMock = answerApi();
    render(<DeleteAccountPage setError={vi.fn()} />);

    openConfirmation();

    expect(screen.getByLabelText('Your password')).toHaveAttribute(
      'autocomplete',
      'current-password'
    );
    expect(
      screen.getByRole('button', { name: 'Yes, delete account' })
    ).toBeDisabled();
    expect(deletionBodies(fetchMock)).toEqual([]);
  });

  it('sends the password with the deletion', async () => {
    const fetchMock = answerApi();
    render(<DeleteAccountPage setError={vi.fn()} />);

    confirmWithPassword();

    await waitFor(() => expect(location.href).toBe('/'));
    expect(deletionBodies(fetchMock)).toEqual([{ password: RIGHT_PW }]);
  });

  it('says the password is wrong and stays on the page', async () => {
    answerApi({ deletion: () => json({ code: 'reauth_failed' }, 403) });
    const setError = vi.fn();
    render(<DeleteAccountPage setError={setError} />);

    confirmWithPassword(WRONG_PW);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That password is not right. Try again, or email yourself a code.'
    );
    expect(setError).not.toHaveBeenCalled();
    expect(location.href).toBe('');
  });

  it('says to wait after too many tries', async () => {
    answerApi({
      deletion: () =>
        json({ message: 'Too many attempts. Try again later.' }, 429),
    });
    render(<DeleteAccountPage setError={vi.fn()} />);

    confirmWithPassword();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Too many tries. Wait 15 minutes, then try again.'
    );
  });

  it('emails a code to an account without a password and deletes with it', async () => {
    const fetchMock = answerApi({ method: 'email_code' });
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Email me a code' })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      'Code sent. Check your email.'
    );
    const codeField = screen.getByLabelText('Code from the email');
    expect(codeField).toHaveAttribute('autocomplete', 'one-time-code');
    expect(codeField).toHaveAttribute('inputmode', 'numeric');
    fireEvent.change(codeField, { target: { value: '123456' } });
    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, delete account' })
    );

    await waitFor(() => expect(location.href).toBe('/'));
    expect(deletionBodies(fetchMock)).toEqual([{ code: '123456' }]);
  });

  it('keeps the delete button off until the code has six digits', async () => {
    answerApi({ method: 'email_code' });
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    fireEvent.change(await screen.findByLabelText('Code from the email'), {
      target: { value: '1234' },
    });

    expect(
      screen.getByRole('button', { name: 'Yes, delete account' })
    ).toBeDisabled();
  });

  it('lets a password account switch to an emailed code', async () => {
    answerApi();
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    fireEvent.click(
      screen.getByRole('button', { name: 'Email me a code instead' })
    );

    expect(
      await screen.findByLabelText('Code from the email')
    ).toBeInTheDocument();
    expect(screen.queryByLabelText('Your password')).toBeNull();
  });

  it('moves focus to the password field when it appears', () => {
    answerApi();
    render(<DeleteAccountPage setError={vi.fn()} />);

    openConfirmation();

    expect(document.activeElement).toBe(screen.getByLabelText('Your password'));
  });

  it('moves focus to the code field after switching to an emailed code', async () => {
    answerApi();
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    fireEvent.click(
      screen.getByRole('button', { name: 'Email me a code instead' })
    );

    const codeField = await screen.findByLabelText('Code from the email');
    await waitFor(() => expect(document.activeElement).toBe(codeField));
  });

  it('moves focus to the send button when the account proves with an emailed code', async () => {
    answerApi({ method: 'email_code' });
    render(<DeleteAccountPage setError={vi.fn()} />);

    openConfirmation();

    const sendButton = await screen.findByRole('button', {
      name: 'Email me a code',
    });
    await waitFor(() => expect(document.activeElement).toBe(sendButton));
  });

  it('moves focus to the code field once the code is sent to a passwordless account', async () => {
    answerApi({ method: 'email_code' });
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Email me a code' })
    );

    await screen.findByRole('status');
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByLabelText('Code from the email')
      )
    );
  });

  it('does not tie a failed code send to the password field', async () => {
    answerApi({ code: () => json({ code: 'send_failed' }, 502) });
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    fireEvent.click(
      screen.getByRole('button', { name: 'Email me a code instead' })
    );

    await screen.findByRole('alert');
    const field = screen.getByLabelText('Your password');
    expect(field).not.toHaveAttribute('aria-describedby');
    expect(field).not.toHaveAttribute('aria-invalid');
  });

  it('gives the switch to an emailed code a 44px hit height', () => {
    answerApi();
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    expect(
      screen.getByRole('button', { name: 'Email me a code instead' })
    ).toHaveStyle({ minHeight: '44px' });
  });

  it('ties a wrong password error to the password field', async () => {
    answerApi({ deletion: () => json({ code: 'reauth_failed' }, 403) });
    render(<DeleteAccountPage setError={vi.fn()} />);

    confirmWithPassword(WRONG_PW);

    const alert = await screen.findByRole('alert');
    const field = screen.getByLabelText('Your password');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAttribute('aria-describedby', alert.id);
    expect(alert.id).not.toBe('');
  });

  it('ties a wrong code error to the code field', async () => {
    answerApi({
      method: 'email_code',
      deletion: () => json({ code: 'reauth_failed' }, 403),
    });
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();
    fireEvent.change(await screen.findByLabelText('Code from the email'), {
      target: { value: '000000' },
    });

    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, delete account' })
    );

    const alert = await screen.findByRole('alert');
    const field = screen.getByLabelText('Code from the email');
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(field).toHaveAttribute('aria-describedby', alert.id);
  });

  it('leaves the field unmarked while there is no error', () => {
    answerApi();
    render(<DeleteAccountPage setError={vi.fn()} />);

    openConfirmation();

    const field = screen.getByLabelText('Your password');
    expect(field).not.toHaveAttribute('aria-invalid');
    expect(field).not.toHaveAttribute('aria-describedby');
  });

  it('says a code was wrong or expired', async () => {
    answerApi({
      method: 'email_code',
      deletion: () => json({ code: 'reauth_failed' }, 403),
    });
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    fireEvent.change(await screen.findByLabelText('Code from the email'), {
      target: { value: '000000' },
    });
    fireEvent.click(
      screen.getByRole('button', { name: 'Yes, delete account' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'That code is wrong or has expired. Send a new one and try again.'
    );
  });

  it('says when no more codes can be sent for now', async () => {
    answerApi({
      method: 'email_code',
      code: () => json({ code: 'rate_limited' }, 429),
    });
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Email me a code' })
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      "You've asked for 3 codes in 15 minutes."
    );
  });

  it('says to email support when the address cannot receive the code', async () => {
    answerApi({
      method: 'email_code',
      code: () => json({ code: 'email_unreachable' }, 422),
    });
    render(<DeleteAccountPage setError={vi.fn()} />);
    openConfirmation();

    fireEvent.click(
      await screen.findByRole('button', { name: 'Email me a code' })
    );

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      "We can't send a code to the email on this account. Email support@2anki.net and we'll delete the account for you."
    );
    expect(
      screen.getByRole('button', { name: 'Email me a code' })
    ).not.toHaveAttribute('aria-describedby');
  });

  it('shows the refusal and stays signed in when the account was not deleted', async () => {
    const refusal = 'A plan is billed to this email.';
    answerApi({ deletion: () => json({ message: refusal }, 409) });
    new Cookies().set('token', 'kept');
    const setError = vi.fn();
    render(<DeleteAccountPage setError={setError} />);

    confirmWithPassword();

    await waitFor(() => expect(setError).toHaveBeenCalled());
    expect(setError.mock.calls[0][0]).toMatchObject({ message: refusal });
    expect(location.href).toBe('');
    expect(new Cookies().get('token')).toBe('kept');
  });

  it('leaves clearing the HttpOnly session cookie to the server that deleted the account', async () => {
    new Cookies().set('token', 'page-set', { path: '/' });
    try {
      render(<DeleteAccountPage setError={vi.fn()} />);

      confirmWithPassword();

      await waitFor(() => expect(location.href).toBe('/'));
      expect(new Cookies().get('token')).toBe('page-set');
    } finally {
      new Cookies().remove('token', { path: '/' });
    }
  });

  it('forgets the deck a signed-out pass bought on this device', async () => {
    vi.stubGlobal('indexedDB', undefined);
    await getLastDeckStore().save(keptDeck);
    render(<DeleteAccountPage setError={vi.fn()} />);

    confirmWithPassword();

    await waitFor(() => expect(location.href).toBe('/'));
    expect(await getLastDeckStore().load()).toBeNull();
  });

  it('forgets every file held on this device for a sign-in', async () => {
    const held: RecordStore[] = [];
    setHeldFileRecordsForTests(() => {
      const records = memoryRecords(true);
      held.push(records);
      return records;
    });
    try {
      vi.stubGlobal('indexedDB', undefined);
      heldFileStoreOnThisDevice('aiGift');
      heldFileStoreOnThisDevice('print');
      const record = {
        files: [new File(['deck'], 'Biology.apkg')],
        savedAt: Date.now(),
        token: 'tab',
        ownerId: 7,
      };
      await Promise.all(held.map((records) => records.put(record)));
      render(<DeleteAccountPage setError={vi.fn()} />);

      confirmWithPassword();

      await waitFor(() => expect(location.href).toBe('/'));
      expect(held).toHaveLength(2);
      expect(await Promise.all(held.map((records) => records.get()))).toEqual([
        null,
        null,
      ]);
    } finally {
      setHeldFileRecordsForTests(null);
    }
  });

  it('still leaves the page when the browser store never answers', async () => {
    const open = vi.fn(() => ({}) as IDBOpenDBRequest);
    vi.stubGlobal('indexedDB', { open } as unknown as IDBFactory);
    render(<DeleteAccountPage setError={vi.fn()} />);

    confirmWithPassword();

    await waitFor(() => expect(location.href).toBe('/'), { timeout: 3000 });
    expect(open).toHaveBeenCalled();
  });
});
