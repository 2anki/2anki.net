import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it } from 'vitest';

import EmojiFeedbackCommentsList from './EmojiFeedbackCommentsList';

const comment = {
  rating: 1,
  comment: 'cards came out blank',
  page: '/upload',
  created_at: '2026-12-29T10:00:00.000Z',
};

describe('EmojiFeedbackCommentsList', () => {
  it('shows the file format and outcome a rating was stored with', () => {
    render(
      <EmojiFeedbackCommentsList
        points={[{ ...comment, file_format: 'pdf', outcome: 'success' }]}
      />
    );

    expect(screen.getByText('pdf · success')).toBeInTheDocument();
  });

  it('shows neither when the rating has none', () => {
    render(
      <EmojiFeedbackCommentsList
        points={[{ ...comment, file_format: null, outcome: null }]}
      />
    );

    expect(screen.queryByText(/·/)).not.toBeInTheDocument();
  });

  it('shows the format alone when the outcome is missing', () => {
    render(
      <EmojiFeedbackCommentsList
        points={[{ ...comment, file_format: 'notion', outcome: null }]}
      />
    );

    expect(screen.getByText('notion')).toBeInTheDocument();
  });
});
