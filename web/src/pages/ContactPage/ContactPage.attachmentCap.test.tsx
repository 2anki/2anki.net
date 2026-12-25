import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';

import { ContactPage } from './ContactPage';
import { CONTACT_MAX_ATTACHMENTS } from './contactLimits';

const contactUs = vi.fn().mockResolvedValue(undefined);

vi.mock('../../lib/backend/get2ankiApi', () => ({
  get2ankiApi: () => ({ contactUs }),
}));

const CAP_NOTE = `You can attach up to ${CONTACT_MAX_ATTACHMENTS} files, so only the first ${CONTACT_MAX_ATTACHMENTS} were added.`;

function screenshots(count: number): File[] {
  return Array.from(
    { length: count },
    (_, index) => new File(['png'], `screenshot-${index}.png`)
  );
}

function pickFiles(files: File[]) {
  fireEvent.change(
    document.getElementById('contact-files') as HTMLInputElement,
    { target: { files } }
  );
}

function fillAndSend() {
  fireEvent.change(document.getElementById('contact-name') as Element, {
    target: { value: 'A Human' },
  });
  fireEvent.change(document.getElementById('contact-email') as Element, {
    target: { value: 'human@example.com' },
  });
  fireEvent.change(document.getElementById('contact-message') as Element, {
    target: { value: 'My deck came back empty.' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Send message' }));
}

describe('ContactPage attachment cap', () => {
  it('keeps the first files up to the cap and says why', async () => {
    render(<ContactPage />);
    const picked = screenshots(CONTACT_MAX_ATTACHMENTS + 1);

    pickFiles(picked);

    expect(screen.getByText(CAP_NOTE)).toBeInTheDocument();
    expect(screen.queryByText('screenshot-10.png')).toBeNull();
    fillAndSend();
    await waitFor(() =>
      expect(contactUs).toHaveBeenCalledWith(
        'A Human',
        'human@example.com',
        'My deck came back empty.',
        picked.slice(0, CONTACT_MAX_ATTACHMENTS),
        ''
      )
    );
  });

  it('adds every file at the cap without the note', () => {
    render(<ContactPage />);

    pickFiles(screenshots(CONTACT_MAX_ATTACHMENTS));

    expect(screen.getByText('screenshot-9.png')).toBeInTheDocument();
    expect(screen.queryByText(CAP_NOTE)).toBeNull();
  });
});
