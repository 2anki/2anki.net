import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it } from 'vitest';
import { GoogleUnavailableNotice } from './GoogleUnavailableNotice';

describe('GoogleUnavailableNotice', () => {
  it('points sign-in at the email link button by its own label', () => {
    render(
      <GoogleUnavailableNotice
        kind="signIn"
        emailLinkLabel="Email me a sign-in link"
      />
    );

    expect(
      screen.getByText(
        'Google sign-in isn’t working right now. Use “Email me a sign-in link” with the same email address.'
      )
    ).toBeInTheDocument();
  });

  it('points sign-up at the email form and existing accounts at the email link', () => {
    render(
      <GoogleUnavailableNotice
        kind="signUp"
        emailLinkLabel="Email me a sign-in link"
      />
    );

    expect(
      screen.getByText(
        'Google sign-in isn’t working right now. Sign up with your email below, or log in with “Email me a sign-in link” if you already have an account.'
      )
    ).toBeInTheDocument();
  });

  it('tells Drive users to upload from their device', () => {
    render(<GoogleUnavailableNotice kind="drive" />);

    expect(
      screen.getByText(
        'Google Drive import isn’t working right now. Upload the file from your device instead.'
      )
    ).toBeInTheDocument();
  });
});
