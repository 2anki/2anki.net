import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { describe, expect, it } from 'vitest';
import DocsPage from './DocsPage';

function renderAt(path: string) {
  return render(
    <HelmetProvider>
      <MemoryRouter initialEntries={[path]}>
        <Routes>
          <Route path="/documentation/*" element={<DocsPage />} />
        </Routes>
      </MemoryRouter>
    </HelmetProvider>
  );
}

describe('DocsPage without the AI rewrite notice', () => {
  it.each([
    ['the docs home', '/documentation', '2anki documentation'],
    ['the privacy policy', '/documentation/reference/privacy', /privacy/i],
    ['the terms of service', '/documentation/reference/terms', /terms/i],
  ])('renders %s with no notice', async (_label, path, heading) => {
    renderAt(path);
    expect(
      await screen.findByRole('heading', { level: 1, name: heading })
    ).toBeInTheDocument();
    expect(
      screen.queryByText(/rewritten with help from AI/i)
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'open an issue' })
    ).not.toBeInTheDocument();
  });
});
