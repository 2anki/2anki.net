import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { HANDOFF_FILE_STATE_KEY } from '../../lib/deckUpload/deckUploadAnswer';
import NotADeckHandoff from './NotADeckHandoff';

vi.mock('../../lib/analytics/track', () => ({ track: vi.fn() }));

function UploadLanding() {
  const location = useLocation();
  const file = (location.state as Record<string, File> | null)?.[
    HANDOFF_FILE_STATE_KEY
  ];
  return (
    <p>
      {location.pathname} {file?.name}
    </p>
  );
}

describe('NotADeckHandoff', () => {
  it('takes the dropped file to the upload page at its final URL', () => {
    const file = new File(['notes'], 'notes.zip', { type: 'application/zip' });
    render(
      <MemoryRouter initialEntries={['/print/']}>
        <Routes>
          <Route
            path="/print"
            element={<NotADeckHandoff file={file} onCancel={vi.fn()} />}
          />
          <Route path="/upload" element={<UploadLanding />} />
        </Routes>
      </MemoryRouter>
    );
    fireEvent.click(
      screen.getByRole('button', { name: 'Make a deck from it' })
    );
    expect(screen.getByText('/upload/ notes.zip')).toBeInTheDocument();
  });
});
