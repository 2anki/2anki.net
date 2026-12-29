import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { render, screen } from '@testing-library/react';
import { createElement, useState } from 'react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';

interface StyledNode {
  id: string;
  style?: { border?: string; borderColor?: string };
}

vi.mock('./useMindmap', () => {
  const map = {
    data: {
      id: 'map-1',
      title: 'Heart',
      data: {
        nodes: [
          {
            id: 'red',
            label: 'Atria',
            position: { x: 0, y: 0 },
            color: '#ef4444',
          },
          { id: 'plain', label: 'Ventricles', position: { x: 200, y: 0 } },
        ],
        edges: [{ source: 'red', target: 'plain' }],
      },
    },
    isLoading: false,
  };
  return {
    useMindmapById: () => map,
    useMindmapList: () => ({ data: undefined }),
    useUpdateMindmap: () => ({ mutate: vi.fn(), mutateAsync: vi.fn() }),
    exportMindmap: vi.fn(),
    uploadMindmapImage: vi.fn(),
  };
});

vi.mock('@xyflow/react', () => ({
  ReactFlow: ({ nodes, edges }: { nodes: StyledNode[]; edges: unknown[] }) =>
    createElement(
      'pre',
      { 'data-testid': 'flow' },
      JSON.stringify({ nodes, edges })
    ),
  Controls: () => null,
  Background: () => null,
  Handle: () => null,
  NodeResizer: () => null,
  NodeToolbar: () => null,
  Position: { Top: 'top', Bottom: 'bottom', Left: 'left', Right: 'right' },
  useNodesState: (initial: unknown[]) => [...useState(initial), vi.fn()],
  useEdgesState: (initial: unknown[]) => [...useState(initial), vi.fn()],
  addEdge: vi.fn(),
  ConnectionMode: { Loose: 'loose' },
}));

const baseCss = readFileSync(join(__dirname, '../../styles/base.css'), 'utf8');

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((i) => Number.parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

const themes = [...baseCss.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, , body]) => body.includes('--color-text-tertiary:'))
  .map(([, selector, body]) => ({
    name: selector.trim().split('\n').pop() as string,
    body,
  }));

function hex(body: string, name: string): string {
  return new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`).exec(body)?.[1] ?? '';
}

describe('mind map line states', () => {
  it('keeps a chosen box colour, and gives other boxes and saved connectors the default lines', async () => {
    const { MindmapEditor } = await import('./MindmapEditor');
    render(createElement(MemoryRouter, null, createElement(MindmapEditor)));

    const flow = JSON.parse(screen.getByTestId('flow').textContent as string);
    const styleOf = (id: string) =>
      flow.nodes.find((node: StyledNode) => node.id === id).style;
    expect(styleOf('red').borderColor).toBe('#ef4444');
    expect(styleOf('plain').border).toBe(
      '1px solid var(--color-text-tertiary)'
    );
    expect(styleOf('plain').borderColor).toBeUndefined();
    expect(flow.edges).toHaveLength(1);
    expect(flow.edges[0].style).toBeUndefined();
  });

  it.each(themes)(
    'a selected connector reaches 3:1 on the canvas in $name',
    ({ body }) => {
      expect(baseCss).toMatch(
        /--xy-edge-stroke-selected:\s*var\(--color-primary\)/
      );
      const [hi, lo] = [
        luminance(hex(body, '--color-primary')),
        luminance(hex(body, '--color-bg-primary')),
      ].sort((x, y) => y - x);
      expect((hi + 0.05) / (lo + 0.05)).toBeGreaterThanOrEqual(3);
    }
  );
});
