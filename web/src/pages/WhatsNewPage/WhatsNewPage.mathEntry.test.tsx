import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router-dom';
import { changelog } from './changelog/index';
import WhatsNewPage from './WhatsNewPage';

vi.mock('../../components/FeedbackWidget/FeedbackWidget', () => ({
  FeedbackWidget: () => null,
}));

const MATH_ENTRY_TITLE =
  'The Markdown and Obsidian pages show block math as $$...$$, the way you write it in your notes';

describe('WhatsNewPage with the shipped changelog', () => {
  it('loads the math-examples entry from its JSON file', () => {
    expect(
      changelog.find((entry) => entry.id === '2026-12-11-landing-math-examples')
    ).toEqual({
      id: '2026-12-11-landing-math-examples',
      date: '2026-12-11',
      type: 'fix',
      title: MATH_ENTRY_TITLE,
    });
  });

  it('renders the math-examples title with its $$ as written', () => {
    render(
      <MemoryRouter>
        <WhatsNewPage />
      </MemoryRouter>
    );
    const title = screen.getByText(MATH_ENTRY_TITLE);
    expect(title).toHaveAttribute('lang', 'en');
    expect(title.textContent).toContain('$$...$$');
  });
});
