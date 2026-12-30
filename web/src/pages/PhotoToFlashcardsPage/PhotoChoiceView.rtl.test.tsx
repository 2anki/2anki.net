import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';

import { PhotoChoiceView } from './PhotoChoiceView';
import type { PhotoNeedsChoice } from './photoChoice';

const RESULT: PhotoNeedsChoice = {
  status: 'needs_choice',
  seen: 'A textbook page with one question.',
  extractedText: 'What is 2+2?',
  nothingToStudy: false,
  suggestedOptionId: 'sentence',
  options: [
    {
      id: 'sentence',
      title: 'Question cards',
      description: 'One card per question.',
      estimatedCards: 1,
      sampleCard: { front: 'What is 2+2?', back: 'Four.' },
      route: 'deck',
    },
  ],
};

describe('PhotoChoiceView under a right-to-left page', () => {
  it('lets the sample card front and back follow their own script', () => {
    render(
      <PhotoChoiceView
        photo={{ previewUrl: 'blob:preview' }}
        result={RESULT}
        building={false}
        error={null}
        creditsError={null}
        onBuild={vi.fn()}
        onBack={vi.fn()}
        onRetake={vi.fn()}
        onChooseDifferent={vi.fn()}
      />
    );

    expect(
      screen.getByText('What is 2+2?', { selector: 'dd' })
    ).toHaveAttribute('dir', 'auto');
    expect(screen.getByText('Four.', { selector: 'dd' })).toHaveAttribute(
      'dir',
      'auto'
    );
  });
});
