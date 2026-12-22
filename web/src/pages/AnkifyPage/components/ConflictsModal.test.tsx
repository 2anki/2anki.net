import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import ConflictsModal from './ConflictsModal';
import { Backend } from '../../../lib/backend/Backend';

describe('ConflictsModal', () => {
  beforeAll(() => {
    HTMLDialogElement.prototype.showModal ??= vi.fn();
    HTMLDialogElement.prototype.close ??= vi.fn();
  });

  it('closes with an icon button that keeps its accessible name', () => {
    const backend = {
      listAnkifyConflicts: vi.fn(async () => []),
    } as unknown as Backend;
    render(
      <MemoryRouter>
        <QueryClientProvider client={new QueryClient()}>
          <ConflictsModal open={false} onClose={vi.fn()} backend={backend} />
        </QueryClientProvider>
      </MemoryRouter>
    );

    const close = screen.getByRole('button', { name: /close/i, hidden: true });
    expect(close.textContent).not.toContain('×');
    expect(close.querySelector('svg')).toHaveAttribute('aria-hidden', 'true');
  });
});
