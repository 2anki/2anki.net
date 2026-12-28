import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { EmptyBackNotice } from './EmptyBackNotice';
import { track } from '../../../lib/analytics/track';
import { forgetNoticesShownThisLoad } from '../../../lib/analytics/trackNoticeOncePerLoad';

vi.mock('../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

describe('EmptyBackNotice', () => {
  beforeEach(() => {
    vi.mocked(track).mockClear();
    forgetNoticesShownThisLoad();
  });

  it('uses singular copy for one skipped card', () => {
    render(<EmptyBackNotice count={1} />);
    expect(
      screen.getByText(
        /1 card had no answer and was skipped, so it isn't in this deck\./
      )
    ).toBeInTheDocument();
  });

  it('uses plural copy and the count for multiple skipped cards', () => {
    render(<EmptyBackNotice count={3} />);
    expect(
      screen.getByText(
        /3 cards had no answer and were skipped, so they aren't in this deck\./
      )
    ).toBeInTheDocument();
  });

  it('says the backs are blank, not skipped, for cards the deck kept', () => {
    render(<EmptyBackNotice count={6} source="blank" />);
    expect(
      screen.getByText(
        /6 cards have no answer, so their backs are blank\. 2anki couldn't tell your questions from your answers.*Put each question in a bullet/
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/spreadsheet/)).not.toBeInTheDocument();
    expect(screen.queryByText(/skipped/)).not.toBeInTheDocument();
  });

  it('gives a spreadsheet the column advice', () => {
    render(<EmptyBackNotice count={1} source="blankSheet" />);
    expect(
      screen.getByText(
        '1 card has no answer, so its back is blank. Put each answer in the column next to its question, then convert again.'
      )
    ).toBeInTheDocument();
    expect(track).toHaveBeenCalledWith('empty_back_notice_shown', {
      empty_back_count: 1,
      kind: 'blank_back',
    });
  });

  it('tags the event so blank backs stay apart from skipped cards', () => {
    render(<EmptyBackNotice count={6} source="blank" />);
    expect(track).toHaveBeenCalledWith('empty_back_notice_shown', {
      empty_back_count: 6,
      kind: 'blank_back',
    });
  });

  it('says how many answerless lines the free limit left out', () => {
    render(<EmptyBackNotice count={7} source="leftOut" />);
    expect(
      screen.getByText(
        /7 more lines were past the free limit and had no answer, so they aren't in this deck\./
      )
    ).toBeInTheDocument();
    expect(track).toHaveBeenCalledWith('empty_back_notice_shown', {
      empty_back_count: 7,
      kind: 'left_out_at_limit',
    });
  });

  it.each([
    [
      1,
      "1 answer couldn't be loaded from Notion. Convert again to pick it up.",
    ],
    [
      3,
      "3 answers couldn't be loaded from Notion. Convert again to pick them up.",
    ],
  ])('says %i answers did not load, not that they are empty', (count, copy) => {
    render(<EmptyBackNotice count={count} source="notionNotLoaded" />);
    expect(screen.getByText(copy)).toBeInTheDocument();
    expect(track).toHaveBeenCalledWith('empty_back_notice_shown', {
      empty_back_count: count,
      kind: 'back_fetch_failed',
    });
  });

  it('says "your decks" for a multi-deck batch upload', () => {
    render(<EmptyBackNotice count={4} multipleDecks />);
    expect(screen.getByText(/aren't in your decks/)).toBeInTheDocument();
  });

  it('fires the usage event with the empty-back count on mount', () => {
    render(<EmptyBackNotice count={2} />);
    expect(track).toHaveBeenCalledWith('empty_back_notice_shown', {
      empty_back_count: 2,
    });
  });

  it('tracks a keyed notice once when it remounts in the same page load', () => {
    const { unmount } = render(
      <EmptyBackNotice count={5} noticeKey="upload:remount.apkg" />
    );
    unmount();
    render(<EmptyBackNotice count={5} noticeKey="upload:remount.apkg" />);

    expect(track).toHaveBeenCalledTimes(1);
  });

  it('tracks the notice again for a different upload', () => {
    render(<EmptyBackNotice count={5} noticeKey="upload:first.apkg" />);
    render(<EmptyBackNotice count={5} noticeKey="upload:second.apkg" />);

    expect(track).toHaveBeenCalledTimes(2);
  });

  it('tracks each kind of notice about the same upload', () => {
    render(<EmptyBackNotice count={5} noticeKey="upload:both.apkg" />);
    render(
      <EmptyBackNotice count={2} source="blank" noticeKey="upload:both.apkg" />
    );

    expect(track).toHaveBeenNthCalledWith(2, 'empty_back_notice_shown', {
      empty_back_count: 2,
      kind: 'blank_back',
    });
  });

  it('tags the event when the notice sits on a My decks upload row', () => {
    render(<EmptyBackNotice count={4} surface="downloads_row" />);
    expect(track).toHaveBeenCalledWith('empty_back_notice_shown', {
      empty_back_count: 4,
      surface: 'downloads_row',
    });
  });
});
