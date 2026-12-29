import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  PREVIEW_MESSAGE_TYPE,
  PREVIEW_READY_TYPE,
  PREVIEW_SHELL,
  PreviewFrame,
} from './PreviewFrame';

const DOCUMENT = '<p>Qzx synthetic card</p>';

const frameWithSpy = () => {
  const frame = screen.getByTitle('Preview') as HTMLIFrameElement;
  const target = frame.contentWindow;
  if (target == null) throw new Error('frame has no window');
  return { frame, target, postMessage: vi.spyOn(target, 'postMessage') };
};

const announce = (source: Window, data: unknown) => {
  window.dispatchEvent(new MessageEvent('message', { data, source }));
};

const announceReady = (source: Window) =>
  announce(source, { type: PREVIEW_READY_TYPE });

describe('PreviewFrame', () => {
  it('loads the static shell, so the document is in no attribute', () => {
    render(
      <PreviewFrame previewDocument={DOCUMENT} title="Preview" className="f" />
    );

    const frame = screen.getByTitle('Preview') as HTMLIFrameElement;
    expect(frame.getAttribute('srcdoc')).toBe(PREVIEW_SHELL);
    expect(frame).toHaveAttribute('sandbox', 'allow-scripts');
    expect(
      [...frame.attributes].filter((attribute) =>
        attribute.value.includes('Qzx')
      )
    ).toEqual([]);
  });

  it('posts the document into the frame once, after the frame says ready', () => {
    render(
      <PreviewFrame previewDocument={DOCUMENT} title="Preview" className="f" />
    );
    const { target, postMessage } = frameWithSpy();

    announceReady(target);
    announceReady(target);

    expect(postMessage.mock.calls).toEqual([
      [{ type: PREVIEW_MESSAGE_TYPE, html: DOCUMENT }, '*'],
    ]);
  });

  it('does not post on load alone, so an early about:blank load loses nothing', () => {
    render(
      <PreviewFrame previewDocument={DOCUMENT} title="Preview" className="f" />
    );
    const { frame, target, postMessage } = frameWithSpy();

    fireEvent.load(frame);
    expect(postMessage).not.toHaveBeenCalled();

    announceReady(target);
    expect(postMessage.mock.calls).toEqual([
      [{ type: PREVIEW_MESSAGE_TYPE, html: DOCUMENT }, '*'],
    ]);
  });

  it('ignores a ready message from another window or of another type', () => {
    render(
      <PreviewFrame previewDocument={DOCUMENT} title="Preview" className="f" />
    );
    const { target, postMessage } = frameWithSpy();

    announceReady(window);
    announce(target, { type: PREVIEW_MESSAGE_TYPE });
    announce(target, null);

    expect(postMessage).not.toHaveBeenCalled();
  });

  it('posts the new document into a fresh frame when it changes', () => {
    const { rerender } = render(
      <PreviewFrame previewDocument={DOCUMENT} title="Preview" className="f" />
    );
    announceReady(frameWithSpy().target);

    rerender(
      <PreviewFrame
        previewDocument="<p>Qzx second card</p>"
        title="Preview"
        className="f"
      />
    );
    const { target, postMessage } = frameWithSpy();
    announceReady(target);

    expect(postMessage.mock.calls).toEqual([
      [{ type: PREVIEW_MESSAGE_TYPE, html: '<p>Qzx second card</p>' }, '*'],
    ]);
  });

  it('stops listening once unmounted', () => {
    const removeListener = vi.spyOn(window, 'removeEventListener');
    const { unmount } = render(
      <PreviewFrame previewDocument={DOCUMENT} title="Preview" className="f" />
    );

    unmount();

    expect(removeListener).toHaveBeenCalledWith(
      'message',
      expect.any(Function)
    );
    removeListener.mockRestore();
  });
});
