import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { MindmapNode } from './MindmapNode';

vi.mock('@xyflow/react', () => ({
  Handle: () => null,
  NodeResizer: () => null,
  NodeToolbar: ({
    children,
    isVisible,
  }: {
    children: React.ReactNode;
    isVisible?: boolean;
  }) => (isVisible ? children : null),
  Position: { Left: 'left', Right: 'right', Top: 'top', Bottom: 'bottom' },
}));

function renderEditingNode() {
  const onCommit = vi.fn();
  render(
    <MindmapNode
      {...({
        data: {
          label: 'Test node',
          editing: true,
          onCommit,
          onCancel: vi.fn(),
        },
        id: 'node-1',
        type: 'mindmap',
        selected: false,
        dragging: false,
        zIndex: 0,
        isConnectable: true,
        positionAbsoluteX: 0,
        positionAbsoluteY: 0,
        draggable: true,
        selectable: true,
        deletable: true,
      } as Parameters<typeof MindmapNode>[0])}
    />
  );
  const input = screen.getByRole('textbox');
  fireEvent.change(input, { target: { value: '化学' } });
  return { input, onCommit };
}

describe('MindmapNode rename Enter during IME composition', () => {
  it('does not commit on an Enter Safari reports as keyCode 229', () => {
    const { input, onCommit } = renderEditingNode();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 });

    expect(onCommit).not.toHaveBeenCalled();
  });

  it('commits on a plain Enter', () => {
    const { input, onCommit } = renderEditingNode();

    fireEvent.keyDown(input, { key: 'Enter', keyCode: 13 });

    expect(onCommit).toHaveBeenCalledWith('化学');
  });
});
