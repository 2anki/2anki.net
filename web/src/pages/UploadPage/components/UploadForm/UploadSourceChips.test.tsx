import { render, act, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UploadSourceChips, type UploadSource } from './UploadSourceChips';

describe('UploadSourceChips', () => {
  it('renders the source chips with no "or" divider above them', () => {
    const { container } = render(
      <UploadSourceChips
        active="local"
        onChange={vi.fn()}
        dropboxAvailable={true}
        googleDriveAvailable={true}
      />
    );
    const group = container.querySelector(
      '[role="group"][aria-label="Other upload sources"]'
    );
    expect(group).not.toBeNull();
    expect(container.textContent).toBe('DropboxGoogle Drive');
  });

  it('renders the Dropbox chip when available', () => {
    const { container } = render(
      <UploadSourceChips
        active="local"
        onChange={vi.fn()}
        dropboxAvailable={true}
        googleDriveAvailable={false}
      />
    );
    const dropboxBtn = within(container).getByRole('button', {
      name: 'Dropbox',
    });
    expect(dropboxBtn.hasAttribute('disabled')).toBe(false);
  });

  it('leaves the Dropbox chip out when Dropbox is not available', () => {
    const { container } = render(
      <UploadSourceChips
        active="local"
        onChange={vi.fn()}
        dropboxAvailable={false}
        googleDriveAvailable={true}
      />
    );
    expect(
      within(container).queryByRole('button', { name: 'Dropbox' })
    ).toBeNull();
    expect(
      within(container)
        .getAllByRole('button')
        .map((b) => b.textContent)
    ).toEqual(['Google Drive']);
  });

  it('renders the Google Drive chip when available', () => {
    const { container } = render(
      <UploadSourceChips
        active="local"
        onChange={vi.fn()}
        dropboxAvailable={false}
        googleDriveAvailable={true}
      />
    );
    const driveBtn = within(container).getByRole('button', {
      name: 'Google Drive',
    });
    expect(driveBtn.hasAttribute('disabled')).toBe(false);
  });

  it('leaves the Google Drive chip out when Drive is not available', () => {
    const { container } = render(
      <UploadSourceChips
        active="local"
        onChange={vi.fn()}
        dropboxAvailable={true}
        googleDriveAvailable={false}
      />
    );
    expect(
      within(container).queryByRole('button', { name: 'Google Drive' })
    ).toBeNull();
    expect(
      within(container)
        .getAllByRole('button')
        .map((b) => b.textContent)
    ).toEqual(['Dropbox']);
  });

  it('calls onChange with "dropbox" when the Dropbox chip is clicked and local is active', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <UploadSourceChips
        active="local"
        onChange={onChange}
        dropboxAvailable={true}
        googleDriveAvailable={false}
      />
    );
    const dropboxBtn = within(container).getByRole('button', {
      name: 'Dropbox',
    });
    await act(async () => {
      dropboxBtn.click();
    });
    expect(onChange).toHaveBeenCalledWith('dropbox');
  });

  it('calls onChange with "local" when the active Dropbox chip is clicked again (toggle off)', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <UploadSourceChips
        active={'dropbox' as UploadSource}
        onChange={onChange}
        dropboxAvailable={true}
        googleDriveAvailable={false}
      />
    );
    const dropboxBtn = within(container).getByRole('button', {
      name: 'Dropbox',
    });
    await act(async () => {
      dropboxBtn.click();
    });
    expect(onChange).toHaveBeenCalledWith('local');
  });

  it('calls onChange with "google_drive" when the Google Drive chip is clicked and local is active', async () => {
    const onChange = vi.fn();
    const { container } = render(
      <UploadSourceChips
        active="local"
        onChange={onChange}
        dropboxAvailable={false}
        googleDriveAvailable={true}
      />
    );
    const driveBtn = within(container).getByRole('button', {
      name: 'Google Drive',
    });
    await act(async () => {
      driveBtn.click();
    });
    expect(onChange).toHaveBeenCalledWith('google_drive');
  });

  it('marks the active chip with aria-pressed="true"', () => {
    const { container } = render(
      <UploadSourceChips
        active={'dropbox' as UploadSource}
        onChange={vi.fn()}
        dropboxAvailable={true}
        googleDriveAvailable={false}
      />
    );
    const dropboxBtn = within(container).getByRole('button', {
      name: 'Dropbox',
    });
    expect(dropboxBtn.getAttribute('aria-pressed')).toBe('true');
  });

  it('does not render null class names', () => {
    const { container } = render(
      <UploadSourceChips
        active="local"
        onChange={vi.fn()}
        dropboxAvailable={true}
        googleDriveAvailable={true}
      />
    );
    expect(container.querySelector('.null')).toBeNull();
  });
});
