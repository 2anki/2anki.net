import { render, screen, fireEvent } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ContactPage } from './ContactPage';

describe('ContactPage when the network has used its hourly messages', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: 'Too many messages from this network. Try again in an hour.',
          }),
          { status: 429, headers: { 'Content-Type': 'application/json' } }
        )
      )
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('tells the person the message did not send and where to email instead', async () => {
    render(<ContactPage />);
    fireEvent.change(
      document.getElementById('contact-name') as HTMLInputElement,
      { target: { value: 'A Human' } }
    );
    fireEvent.change(
      document.getElementById('contact-email') as HTMLInputElement,
      { target: { value: 'human@example.com' } }
    );
    fireEvent.change(
      document.getElementById('contact-message') as HTMLTextAreaElement,
      { target: { value: 'My deck came back empty.' } }
    );

    fireEvent.click(screen.getByRole('button', { name: 'Send message' }));

    expect(
      await screen.findByText(
        (_content, element) =>
          element?.tagName === 'DIV' &&
          element.textContent ===
            "Your message didn't send. Email us at support@2anki.net."
      )
    ).toBeInTheDocument();
  });
});
