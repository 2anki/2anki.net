import { fireEvent, render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { describe, expect, it, vi } from 'vitest';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';

import SettingsModal from './SettingsModal';

vi.mock('../../CardOptionsForm/CardOptionsForm', () => ({
  CardOptionsForm: () => <div data-testid="card-options-form" />,
}));

function CardOptionsProbe() {
  const location = useLocation();
  return (
    <div data-testid="card-options-probe">{JSON.stringify(location.state)}</div>
  );
}

function renderModal() {
  return render(
    <MemoryRouter initialEntries={['/notion']}>
      <Routes>
        <Route
          path="/notion"
          element={
            <SettingsModal
              pageId="page-1"
              pageTitle="Organic Chemistry"
              isActive
              onClickClose={vi.fn()}
              setError={vi.fn()}
            />
          }
        />
        <Route path="/card-options" element={<CardOptionsProbe />} />
      </Routes>
    </MemoryRouter>
  );
}

describe('SettingsModal full page link', () => {
  it('keeps the page id in the link and the title out of it', () => {
    renderModal();

    expect(
      screen.getByRole('link', { name: /Open full page/ })
    ).toHaveAttribute('href', '/card-options?pageId=page-1&returnTo=%2Fnotion');
  });

  it('hands the title to card options through navigation state', () => {
    renderModal();

    fireEvent.click(screen.getByRole('link', { name: /Open full page/ }));

    expect(screen.getByTestId('card-options-probe')).toHaveTextContent(
      '{"pageTitle":"Organic Chemistry"}'
    );
  });
});
