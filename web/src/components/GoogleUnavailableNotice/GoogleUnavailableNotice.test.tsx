import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it } from 'vitest';
import { GoogleUnavailableNotice } from './GoogleUnavailableNotice';

describe('GoogleUnavailableNotice', () => {
  it('tells Drive users to upload from their device', () => {
    render(<GoogleUnavailableNotice />);

    expect(
      screen.getByText(
        'Google Drive import isn’t working right now. Upload the file from your device instead.'
      )
    ).toBeInTheDocument();
  });
});
