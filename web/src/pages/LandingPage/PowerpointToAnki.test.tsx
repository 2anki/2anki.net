import { render, screen, within } from '@testing-library/react';
import '@testing-library/jest-dom';
import { vi } from 'vitest';
import { HelmetProvider } from 'react-helmet-async';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';

import PowerpointToAnki from './PowerpointToAnki';
import { ACCEPTED_FORMATS } from '../UploadPage/helpers/getAcceptedContentTypes';
import {
  DEFAULT_LANDING_FORMATS,
  DEFAULT_LANDING_STEPS,
} from './landingDefaults';
import powerpointCopy from './copy/powerpoint';

function renderPowerpointToAnki() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <MemoryRouter>
      <QueryClientProvider client={queryClient}>
        <HelmetProvider>
          <PowerpointToAnki setErrorMessage={vi.fn()} />
        </HelmetProvider>
      </QueryClientProvider>
    </MemoryRouter>
  );
}

describe('PowerpointToAnki', () => {
  it('names PowerPoint in the first How it works step', () => {
    renderPowerpointToAnki();
    const steps = screen.getByRole('heading', { name: 'How it works' })
      .nextElementSibling as HTMLElement;
    const first = within(steps).getAllByRole('listitem')[0];
    expect(first).toHaveTextContent('Drop your .pptx');
    expect(first).toHaveTextContent('Google Slides export');
  });

  it('lists PowerPoint first under Supported formats', () => {
    renderPowerpointToAnki();
    const list = screen.getByRole('heading', { name: 'Supported formats' })
      .nextElementSibling as HTMLElement;
    const items = within(list)
      .getAllByRole('listitem')
      .map((item) => item.textContent);
    expect(items).toEqual([
      'PowerPoint',
      'Notion',
      'PDF',
      'Markdown',
      'HTML',
      'CSV',
      'Word',
      'Quizlet',
    ]);
  });

  it('keeps every shared format and adds only PowerPoint', () => {
    expect(powerpointCopy.formats).toEqual([
      'PowerPoint',
      ...DEFAULT_LANDING_FORMATS,
    ]);
  });

  it('changes only the first shared step', () => {
    expect(powerpointCopy.steps?.slice(1)).toEqual(
      DEFAULT_LANDING_STEPS.slice(1)
    );
  });

  it('only promises an extension the upload accepts', () => {
    expect(ACCEPTED_FORMATS).toContain('.pptx');
  });
});
