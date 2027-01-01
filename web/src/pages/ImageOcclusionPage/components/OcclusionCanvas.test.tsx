import { fireEvent, render } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ImageEntry } from '../types';
import { OcclusionCanvas } from './OcclusionCanvas';

function makeEntry(overrides: Partial<ImageEntry> = {}): ImageEntry {
  return {
    id: 'entry-test',
    file: new File(['x'], 'test.jpg', { type: 'image/jpeg' }),
    imageName: 'test.jpg',
    header: '',
    rects: [],
    previewUrl: 'blob:fake',
    s3Key: null,
    uploading: false,
    ...overrides,
  };
}

describe('OcclusionCanvas', () => {
  it('renders the image', () => {
    const { getByRole } = render(
      <OcclusionCanvas entry={makeEntry()} onRectsChange={vi.fn()} />
    );
    expect(getByRole('img')).toBeTruthy();
  });

  it('fits the rendered image without applying its responsive scale twice', () => {
    const { getByRole, getByText } = render(
      <OcclusionCanvas entry={makeEntry()} onRectsChange={vi.fn()} />
    );
    const renderedSize = {
      clientWidth: { value: 600 },
      clientHeight: { value: 150 },
    };
    Object.defineProperties(getByRole('img'), {
      ...renderedSize,
      naturalWidth: { value: 1200 },
      naturalHeight: { value: 300 },
    });
    Object.defineProperties(getByRole('application'), renderedSize);

    const zoom = getByRole('button', { name: 'Zoom level' });
    fireEvent.click(zoom);
    fireEvent.click(getByText('200%'));
    expect(zoom).toHaveTextContent('200%');
    fireEvent.click(zoom);
    fireEvent.click(getByText('Fit'));
    expect(zoom).toHaveTextContent('100%');
  });

  it('renders existing rects as SVG rect elements', () => {
    const entry = makeEntry({
      rects: [
        {
          id: 'r1',
          x: 0.1,
          y: 0.1,
          w: 0.2,
          h: 0.2,
          label: '',
          shape: 'rect' as const,
        },
      ],
    });
    const { container } = render(
      <OcclusionCanvas entry={entry} onRectsChange={vi.fn()} />
    );
    const rects = container.querySelectorAll('rect');
    expect(rects.length).toBeGreaterThanOrEqual(1);
  });

  it('does not finalize a rect smaller than 10px in width', () => {
    const onRectsChange = vi.fn();
    const { container } = render(
      <OcclusionCanvas entry={makeEntry()} onRectsChange={onRectsChange} />
    );
    const svg = container.querySelector('svg')!;
    svg.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 500,
      bottom: 400,
      width: 500,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(svg, { clientX: 10, clientY: 10 });
    fireEvent.pointerMove(svg, { clientX: 15, clientY: 10 });
    fireEvent.pointerUp(svg, { clientX: 15, clientY: 10 });

    expect(onRectsChange).not.toHaveBeenCalled();
  });

  it('does not finalize a rect smaller than 10px in height', () => {
    const onRectsChange = vi.fn();
    const { container } = render(
      <OcclusionCanvas entry={makeEntry()} onRectsChange={onRectsChange} />
    );
    const svg = container.querySelector('svg')!;
    svg.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 500,
      bottom: 400,
      width: 500,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });

    fireEvent.pointerDown(svg, { clientX: 10, clientY: 10 });
    fireEvent.pointerMove(svg, { clientX: 10, clientY: 15 });
    fireEvent.pointerUp(svg, { clientX: 10, clientY: 15 });

    expect(onRectsChange).not.toHaveBeenCalled();
  });

  it('shows label input when a rect is selected', () => {
    const entry = makeEntry({
      rects: [
        {
          id: 'r1',
          x: 0.1,
          y: 0.1,
          w: 0.5,
          h: 0.5,
          label: 'Heart',
          shape: 'rect' as const,
        },
      ],
    });
    const { container, getByRole } = render(
      <OcclusionCanvas entry={entry} onRectsChange={vi.fn()} />
    );
    const svg = container.querySelector('svg')!;
    svg.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 500,
      bottom: 400,
      width: 500,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const rectEl = container.querySelector('[data-rect]')!;
    fireEvent.pointerDown(rectEl, {
      clientX: 100,
      clientY: 100,
      bubbles: true,
    });
    const input = getByRole('textbox', { name: /Rect label/ });
    expect(input).toBeTruthy();
  });

  it('keeps spaces and backspace in the label editor without moving or deleting its mask', () => {
    const rect = {
      id: 'r1',
      x: 0.1,
      y: 0.1,
      w: 0.5,
      h: 0.5,
      label: 'Heart',
      shape: 'rect' as const,
    };
    const onRectsChange = vi.fn();
    const { container, getByRole } = render(
      <OcclusionCanvas
        entry={makeEntry({ rects: [rect] })}
        onRectsChange={onRectsChange}
      />
    );
    fireEvent.pointerDown(container.querySelector('[data-rect]')!, {
      clientX: 10,
      clientY: 10,
    });
    const input = getByRole('textbox', { name: /Rect label/ });
    expect(fireEvent.keyDown(input, { key: ' ' })).toBe(true);
    fireEvent.keyDown(input, { key: 'Backspace' });
    expect(onRectsChange).not.toHaveBeenCalled();
    fireEvent.change(input, { target: { value: 'Heart valve' } });
    expect(onRectsChange).toHaveBeenCalledWith([
      { ...rect, label: 'Heart valve' },
    ]);
  });

  it('calls onRectsChange when Delete key pressed with selected rect', () => {
    const entry = makeEntry({
      rects: [
        {
          id: 'r1',
          x: 0.1,
          y: 0.1,
          w: 0.5,
          h: 0.5,
          label: '',
          shape: 'rect' as const,
        },
      ],
    });
    const onRectsChange = vi.fn();
    const { container } = render(
      <OcclusionCanvas entry={entry} onRectsChange={onRectsChange} />
    );
    const svg = container.querySelector('svg')!;
    svg.getBoundingClientRect = () => ({
      left: 0,
      top: 0,
      right: 500,
      bottom: 400,
      width: 500,
      height: 400,
      x: 0,
      y: 0,
      toJSON: () => ({}),
    });
    const rectEl = container.querySelector('[data-rect]')!;
    fireEvent.pointerDown(rectEl, {
      clientX: 100,
      clientY: 100,
      bubbles: true,
    });

    const appEl = container.querySelector('[role="application"]')!;
    fireEvent.keyDown(appEl, { key: 'Delete' });

    expect(onRectsChange).toHaveBeenCalledWith([]);
  });
});

describe('OcclusionCanvas Hotjar suppression', () => {
  it('suppresses the image and keeps its file name out of the alt text', () => {
    const { getByRole } = render(
      <OcclusionCanvas
        entry={makeEntry({ imageName: 'synthetic-notes.png' })}
        onRectsChange={vi.fn()}
      />
    );
    const image = getByRole('img', { name: 'Image to cover' });
    expect(image.closest('[data-hj-suppress]')).not.toBeNull();
    expect(document.querySelector('[alt*="synthetic"]')).toBeNull();
  });
});
