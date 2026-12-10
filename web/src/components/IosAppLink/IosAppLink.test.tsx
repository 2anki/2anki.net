import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { IosAppLink, isTooLargeUploadCode } from './IosAppLink';
import { mockDevice } from '../../test/mockDevice';

const trackMock = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));

const renderLink = (copy: 'study' | 'tooLarge' = 'study') =>
  render(
    <MemoryRouter>
      <IosAppLink placement="upload_too_large" copy={copy} />
    </MemoryRouter>
  );

describe('IosAppLink', () => {
  let restoreDevice = () => {};

  afterEach(() => {
    restoreDevice();
    trackMock.mockClear();
  });

  it('links an iPhone visitor to the app page', () => {
    restoreDevice = mockDevice('iphone');
    renderLink();
    expect(
      screen.getByRole('link', {
        name: 'On iPhone or iPad? Build decks on your device with the 2anki app →',
      })
    ).toHaveAttribute('href', '/app/');
  });

  it('links an iPad that reports itself as a Mac', () => {
    restoreDevice = mockDevice('ipad');
    renderLink('tooLarge');
    expect(
      screen.getByRole('link', {
        name: 'On iPhone or iPad? The 2anki app converts Markdown, PDF, and Notion exports on your device, with nothing to upload →',
      })
    ).toHaveAttribute('href', '/app/');
  });

  it('shows nothing on a Mac', () => {
    restoreDevice = mockDevice('mac');
    const { container } = renderLink();
    expect(container).toBeEmptyDOMElement();
  });

  it('records the click with its placement', () => {
    restoreDevice = mockDevice('iphone');
    renderLink();
    fireEvent.click(screen.getByRole('link'));
    expect(trackMock).toHaveBeenCalledWith('home_native_app_link_clicked', {
      placement: 'upload_too_large',
    });
  });
});

describe('isTooLargeUploadCode', () => {
  it.each([
    ['too_large', true],
    ['zip_too_large', true],
    ['zip_damaged', false],
    ['apkg_too_large_for_anki', false],
    [undefined, false],
  ])('says %s is a too-large code: %s', (code, expected) => {
    expect(isTooLargeUploadCode(code)).toBe(expected);
  });
});
