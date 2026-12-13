import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ImageDropNotice } from './ImageDropNotice';
import { track } from '../../../lib/analytics/track';

vi.mock('../../../lib/analytics/track', () => ({
  track: vi.fn(),
}));

describe('ImageDropNotice', () => {
  beforeEach(() => {
    vi.mocked(track).mockClear();
  });

  it('uses singular copy for one dropped image', () => {
    render(<ImageDropNotice count={1} />);
    expect(
      screen.getByText(
        /1 image couldn't be downloaded and isn't in this deck\./
      )
    ).toBeInTheDocument();
  });

  it('uses plural copy and the count for multiple dropped images', () => {
    render(<ImageDropNotice count={4} />);
    expect(
      screen.getByText(
        /4 images couldn't be downloaded and aren't in this deck\./
      )
    ).toBeInTheDocument();
  });

  it('fires the usage event with the dropped count and notion source on mount', () => {
    render(<ImageDropNotice count={3} />);
    expect(track).toHaveBeenCalledWith('image_drop_notice_shown', {
      dropped_count: 3,
      source: 'notion',
      expired_count: 0,
      surface: 'upload_form',
      reason: null,
    });
  });

  it('uses file-oriented copy for the upload source', () => {
    render(<ImageDropNotice count={2} source="upload" />);
    expect(
      screen.getByText(/links to them on other sites we couldn't reach/)
    ).toBeInTheDocument();
    expect(screen.getByText(/aren't in this deck/)).toBeInTheDocument();
  });

  it('says "your decks" for a multi-deck batch upload', () => {
    render(<ImageDropNotice count={3} source="upload" multipleDecks />);
    expect(screen.getByText(/aren't in your decks/)).toBeInTheDocument();
  });

  it('fires the usage event with the upload source when rendered for an upload', () => {
    render(<ImageDropNotice count={1} source="upload" />);
    expect(track).toHaveBeenCalledWith('image_drop_notice_shown', {
      dropped_count: 1,
      source: 'upload',
      expired_count: 0,
      surface: 'upload_form',
      reason: null,
    });
  });

  it('uses PDF-specific copy for the pdf source', () => {
    render(<ImageDropNotice count={2} source="pdf" />);
    expect(
      screen.getByText(/images from your PDF aren't in this deck/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/We include the images we can read from a PDF/)
    ).toBeInTheDocument();
  });

  it('uses singular PDF copy for one dropped image', () => {
    render(<ImageDropNotice count={1} source="pdf" />);
    expect(
      screen.getByText(/1 image from your PDF isn't in this deck/)
    ).toBeInTheDocument();
  });

  it('fires the usage event with the pdf source', () => {
    render(<ImageDropNotice count={1} source="pdf" />);
    expect(track).toHaveBeenCalledWith('image_drop_notice_shown', {
      dropped_count: 1,
      source: 'pdf',
      expired_count: 0,
      surface: 'upload_form',
      reason: null,
    });
  });

  it('uses re-export copy when every dropped image was an expired Notion link', () => {
    render(<ImageDropNotice count={2} source="upload" expiredCount={2} />);
    expect(
      screen.getByText(
        /Export the page again and upload the new file soon after/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/isn't in this deck|aren't in this deck/)
    ).toBeInTheDocument();
  });

  it('says "your decks" for a pure-expired multi-deck batch upload', () => {
    render(
      <ImageDropNotice
        count={3}
        source="upload"
        multipleDecks
        expiredCount={3}
      />
    );
    expect(screen.getByText(/aren't in your decks/)).toBeInTheDocument();
    expect(
      screen.getByText(
        /Export the page again and upload the new file soon after/
      )
    ).toBeInTheDocument();
  });

  it('keeps the generic copy when no dropped image was an expired Notion link', () => {
    render(<ImageDropNotice count={2} expiredCount={0} />);
    expect(
      screen.queryByText(
        /Export the page again and upload the new file soon after/
      )
    ).toBeNull();
    expect(
      screen.getByText(/Convert the page again to try fetching/)
    ).toBeInTheDocument();
  });

  it('keeps the generic copy when only some dropped images were expired links', () => {
    render(<ImageDropNotice count={3} expiredCount={1} />);
    expect(
      screen.queryByText(
        /Export the page again and upload the new file soon after/
      )
    ).toBeNull();
    expect(
      screen.getByText(/Convert the page again to try fetching/)
    ).toBeInTheDocument();
  });

  it('fires the usage event carrying the expired count', () => {
    render(<ImageDropNotice count={2} source="upload" expiredCount={2} />);
    expect(track).toHaveBeenCalledWith('image_drop_notice_shown', {
      dropped_count: 2,
      source: 'upload',
      expired_count: 2,
      surface: 'upload_form',
      reason: null,
    });
  });

  it('uses kind-neutral copy for the notionAsset source', () => {
    render(<ImageDropNotice count={2} source="notionAsset" />);
    expect(
      screen.getByText(
        /2 files or images couldn't be downloaded and aren't in this deck\./
      )
    ).toBeInTheDocument();
  });

  it('uses singular kind-neutral copy for one dropped asset', () => {
    render(<ImageDropNotice count={1} source="notionAsset" />);
    expect(
      screen.getByText(
        /1 file or image couldn't be downloaded and isn't in this deck\./
      )
    ).toBeInTheDocument();
  });

  it('fires the usage event with the notionAsset source and downloads_row surface', () => {
    render(
      <ImageDropNotice count={2} source="notionAsset" surface="downloads_row" />
    );
    expect(track).toHaveBeenCalledWith('image_drop_notice_shown', {
      dropped_count: 2,
      source: 'notionAsset',
      expired_count: 0,
      surface: 'downloads_row',
      reason: null,
    });
  });

  it('uses the Notion-HTML-no-folder copy for the notionHtml source', () => {
    render(<ImageDropNotice count={2} source="notionHtml" />);
    expect(
      screen.getByText(
        /The file you uploaded is the HTML page from a Notion export/
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Upload the whole \.zip from your Notion export/)
    ).toBeInTheDocument();
  });

  it('fires the usage event with the downloads_row surface and the reason', () => {
    render(
      <ImageDropNotice count={2} source="notionHtml" surface="downloads_row" />
    );
    expect(track).toHaveBeenCalledWith('image_drop_notice_shown', {
      dropped_count: 2,
      source: 'notionHtml',
      expired_count: 0,
      surface: 'downloads_row',
      reason: 'notion_html_no_folder',
    });
  });

  it('uses the plain-text fallback copy for the plainText source', () => {
    render(<ImageDropNotice count={2} source="plainText" />);
    expect(screen.getByText(/we read it as plain text/)).toBeInTheDocument();
    expect(
      screen.getByText(/put each answer under its question/)
    ).toBeInTheDocument();
    expect(
      screen.getByText(/upload the page and its images together in one \.zip/)
    ).toBeInTheDocument();
  });

  it('fires the usage event with the plain_text_fallback reason', () => {
    render(
      <ImageDropNotice count={2} source="plainText" surface="downloads_row" />
    );
    expect(track).toHaveBeenCalledWith('image_drop_notice_shown', {
      dropped_count: 2,
      source: 'plainText',
      expired_count: 0,
      surface: 'downloads_row',
      reason: 'plain_text_fallback',
    });
  });

  it('says an asset over a limit is too large, not that its link expired', () => {
    render(
      <ImageDropNotice count={1} tooLargeCount={1} source="notionAsset" />
    );
    expect(
      screen.getByText(
        "1 file or image is too large or too slow to download, so it isn't in this deck. Images can be up to 50 MB, other files up to 100 MB, and each must download within 15 minutes. Make it smaller in Notion, then convert the page again."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/most likely expired/)).not.toBeInTheDocument();
  });

  it('splits a mix of expired and oversize assets into one sentence each', () => {
    render(
      <ImageDropNotice count={5} tooLargeCount={2} source="notionAsset" />
    );
    expect(
      screen.getByText(
        /^3 files or images couldn't be downloaded and aren't in this deck\. The links to them in Notion most likely expired\./
      )
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        /^2 files or images are too large or too slow to download, so they aren't in this deck\./
      )
    ).toBeInTheDocument();
  });

  it('keeps the expired copy when nothing was over a limit', () => {
    render(<ImageDropNotice count={2} source="notionAsset" />);
    expect(
      screen.getByText(/The links to them in Notion most likely expired\./)
    ).toBeInTheDocument();
    expect(screen.queryByText(/too large or too slow/)).not.toBeInTheDocument();
  });
});
