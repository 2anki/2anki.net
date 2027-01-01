import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';

import { AiChoice } from './AiChoice';

const SAMPLE_LINE =
  'For notes without headings or toggles. See a free sample first.';
const CONSENT =
  "Your file goes to Anthropic's API to write the cards. Privacy policy";

function Controlled({ giftHelp }: Readonly<{ giftHelp?: string | null }>) {
  const [aiOn, setAiOn] = useState(false);
  return (
    <AiChoice
      aiOn={aiOn}
      onChange={setAiOn}
      giftHelp={giftHelp}
      providerName="Anthropic"
    />
  );
}

function describedTexts(): (string | null | undefined)[] {
  const box = screen.getByRole('checkbox', {
    name: 'Let AI write the cards',
  });
  return (box.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent);
}

describe('AiChoice', () => {
  it('is one checkbox with its label, unticked, described by the sample line', () => {
    render(<Controlled />);

    expect(
      screen.getByRole('checkbox', { name: 'Let AI write the cards' })
    ).not.toBeChecked();
    expect(screen.queryAllByRole('radio')).toEqual([]);
    expect(describedTexts()).toEqual([SAMPLE_LINE]);
    expect(screen.queryByText(/goes to Anthropic's API/)).toBeNull();
  });

  it('shows the consent line only while ticked, in a live region the checkbox points at', () => {
    render(<Controlled />);
    const box = screen.getByRole('checkbox');

    fireEvent.click(box);
    expect(describedTexts()).toEqual([SAMPLE_LINE, CONSENT]);
    expect(
      screen
        .getByText(/goes to Anthropic's API/)
        .closest('[aria-live="polite"]')
    ).not.toBeNull();

    fireEvent.click(box);
    expect(screen.queryByText(/goes to Anthropic's API/)).toBeNull();
    expect(describedTexts()).toEqual([SAMPLE_LINE]);
  });

  it('names the provider it is given in the consent line', () => {
    render(<AiChoice aiOn={true} onChange={vi.fn()} providerName="Google" />);

    expect(
      screen.getByText("Your file goes to Google's API to write the cards.")
    ).toBeInTheDocument();
  });

  it('reports each change with the new value', () => {
    const onChange = vi.fn();
    render(
      <AiChoice aiOn={false} onChange={onChange} providerName="Anthropic" />
    );

    fireEvent.click(screen.getByRole('checkbox'));

    expect(onChange.mock.calls).toEqual([[true]]);
  });

  it('shows the gift line in place of the sample line', () => {
    render(<Controlled giftHelp="The gift line." />);

    expect(describedTexts()).toEqual(['The gift line.']);
    expect(screen.queryByText(SAMPLE_LINE)).toBeNull();
  });

  it('keeps the line in place but empty while the gift status is unknown', () => {
    render(<Controlled giftHelp={null} />);

    expect(describedTexts()).toEqual(['']);
    expect(screen.queryByText(SAMPLE_LINE)).toBeNull();
  });
});
