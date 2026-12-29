import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

import {
  PREVIEW_MESSAGE_TYPE,
  PREVIEW_SHELL,
  PreviewFrame,
} from './PreviewFrame';

const DOCUMENT = '<p>Qzx synthetic card</p>';

const frameWithSpy = () => {
  const frame = screen.getByTitle('Preview') as HTMLIFrameElement;
  const target = frame.contentWindow;
  if (target == null) throw new Error('frame has no window');
  return { frame, postMessage: vi.spyOn(target, 'postMessage') };
};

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

  it('posts the document into the frame once, on its first load', () => {
    render(
      <PreviewFrame previewDocument={DOCUMENT} title="Preview" className="f" />
    );
    const { frame, postMessage } = frameWithSpy();

    fireEvent.load(frame);
    fireEvent.load(frame);

    expect(postMessage.mock.calls).toEqual([
      [{ type: PREVIEW_MESSAGE_TYPE, html: DOCUMENT }, '*'],
    ]);
  });

  it('posts the new document into a fresh frame when it changes', () => {
    const { rerender } = render(
      <PreviewFrame previewDocument={DOCUMENT} title="Preview" className="f" />
    );
    fireEvent.load(screen.getByTitle('Preview'));

    rerender(
      <PreviewFrame
        previewDocument="<p>Qzx second card</p>"
        title="Preview"
        className="f"
      />
    );
    const { frame, postMessage } = frameWithSpy();
    fireEvent.load(frame);

    expect(postMessage.mock.calls).toEqual([
      [{ type: PREVIEW_MESSAGE_TYPE, html: '<p>Qzx second card</p>' }, '*'],
    ]);
  });
});
