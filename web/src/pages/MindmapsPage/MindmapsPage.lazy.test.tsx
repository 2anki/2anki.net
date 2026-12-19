import { Suspense } from 'react';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

import MindmapsPage from '.';

const editorModule = vi.hoisted(() => ({ loads: 0 }));

vi.mock('./MindmapEditor', () => {
  editorModule.loads += 1;
  return { MindmapEditor: () => <p>mindmap editor</p> };
});

vi.mock('./MindmapList', () => ({
  MindmapList: () => <p>mindmap list</p>,
}));

const renderAt = (path: string) =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <Suspense fallback={<p>loading page</p>}>
        <Routes>
          <Route path="/mindmaps" element={<MindmapsPage />} />
          <Route path="/mindmaps/:id" element={<MindmapsPage />} />
        </Routes>
      </Suspense>
    </MemoryRouter>
  );

describe('MindmapsPage editor loading', () => {
  it('shows the list without loading the editor code', async () => {
    renderAt('/mindmaps');

    expect(await screen.findByText('mindmap list')).toBeInTheDocument();
    expect(editorModule.loads).toBe(0);
  });

  it('loads the editor when a map is opened', async () => {
    renderAt('/mindmaps/42');

    expect(await screen.findByText('mindmap editor')).toBeInTheDocument();
    expect(editorModule.loads).toBe(1);
  });
});
