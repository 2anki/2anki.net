import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InAppBrowserNotice } from './InAppBrowserNotice';
import { mockDevice } from '../../test/mockDevice';
import { forgetNoticesShownThisLoad } from '../../lib/analytics/trackNoticeOncePerLoad';

const trackMock = vi.fn();
vi.mock('../../lib/analytics/track', () => ({
  track: (...args: unknown[]) => trackMock(...args),
}));

function stubClipboard(writeText: () => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText },
  });
}

describe('InAppBrowserNotice', () => {
  let restoreDevice = () => {};

  beforeEach(() => {
    forgetNoticesShownThisLoad();
  });

  afterEach(() => {
    restoreDevice();
    trackMock.mockClear();
    Reflect.deleteProperty(navigator, 'clipboard');
  });

  it('tells an Instagram visitor on iPhone to open the page in Safari', () => {
    restoreDevice = mockDevice('instagramIphone');
    render(<InAppBrowserNotice surface="login" />);

    expect(
      screen.getByText(
        "Google sign-in doesn't work in this app's built-in browser. Open this page in Safari from the app's menu, or copy the link. Email sign-in works here."
      )
    ).toBeInTheDocument();
    expect(
      screen.getByRole('textbox', { name: 'Link to this page' })
    ).toHaveValue(globalThis.location.href);
  });

  it('says the deck cannot be saved here on the upload surface', () => {
    restoreDevice = mockDevice('instagramIphone');
    render(<InAppBrowserNotice surface="upload" />);

    expect(
      screen.getByText(
        "This app's built-in browser can't save your deck to your phone. Open this page in Safari from the app's menu, or copy the link, then choose your file there."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/Google sign-in/)).not.toBeInTheDocument();
  });

  it('names Chrome for an Android WebView', () => {
    restoreDevice = mockDevice('androidWebview');
    render(<InAppBrowserNotice surface="register" />);

    expect(
      screen.getByText(/Open this page in Chrome from the app's menu/)
    ).toBeInTheDocument();
  });

  it.each(['iphone', 'mac'] as const)(
    'shows nothing in %s Safari',
    (device) => {
      restoreDevice = mockDevice(device);
      const { container } = render(<InAppBrowserNotice surface="login" />);

      expect(container).toBeEmptyDOMElement();
      expect(trackMock).not.toHaveBeenCalled();
    }
  );

  it('records the notice once per load with its surface and platform', () => {
    restoreDevice = mockDevice('instagramIphone');
    const { unmount } = render(<InAppBrowserNotice surface="login" />);
    unmount();
    render(<InAppBrowserNotice surface="login" />);

    expect(trackMock).toHaveBeenCalledTimes(1);
    expect(trackMock).toHaveBeenCalledWith('in_app_browser_notice_shown', {
      surface: 'login',
      platform: 'ios',
    });
  });

  it('copies the page link and says where to paste it', async () => {
    restoreDevice = mockDevice('androidWebview');
    const writeText = vi.fn(() => Promise.resolve());
    stubClipboard(writeText);
    render(<InAppBrowserNotice surface="plan_unlock" />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));

    expect(writeText).toHaveBeenCalledWith(globalThis.location.href);
    expect(
      await screen.findByText('Link copied. Paste it into Chrome.')
    ).toBeInTheDocument();
    expect(trackMock).toHaveBeenCalledWith('in_app_browser_link_copied', {
      surface: 'plan_unlock',
      platform: 'android',
    });
  });

  it('points at the link field when the copy is refused', async () => {
    restoreDevice = mockDevice('instagramIphone');
    stubClipboard(() => Promise.reject(new Error('denied')));
    render(<InAppBrowserNotice surface="login" />);

    fireEvent.click(screen.getByRole('button', { name: 'Copy link' }));

    expect(
      await screen.findByText(
        "Couldn't copy the link. Select it in the field above and copy it."
      )
    ).toBeInTheDocument();
    expect(trackMock).not.toHaveBeenCalledWith(
      'in_app_browser_link_copied',
      expect.anything()
    );
  });
});
