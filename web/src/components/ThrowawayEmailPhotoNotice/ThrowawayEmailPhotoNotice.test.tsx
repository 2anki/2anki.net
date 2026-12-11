import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';

import { UPLOAD_ERROR_CODES } from '../../types/UploadErrorBody';
import {
  ThrowawayEmailPhotoHint,
  ThrowawayEmailPhotoRefusal,
  UploadErrorDetail,
} from './ThrowawayEmailPhotoNotice';

const MAIN_ERROR_TEXT = 'That file type is not supported yet.';

function renderInRouter(node: React.ReactNode) {
  return render(<MemoryRouter>{node}</MemoryRouter>);
}

function expectPlainLinks() {
  expect(
    screen.getByRole('link', { name: 'Change your email' })
  ).toHaveAttribute('href', '/account');
  expect(screen.getByRole('link', { name: 'see the plans' })).toHaveAttribute(
    'href',
    '/pricing/?from=photo'
  );
}

describe('UploadErrorDetail', () => {
  it.each([
    ...UPLOAD_ERROR_CODES.filter((code) => code !== 'disposable_email'),
    undefined,
  ])(
    'renders the %s error text exactly as the upload page did before',
    (code) => {
      const { container } = render(
        <p>
          <UploadErrorDetail code={code} text={MAIN_ERROR_TEXT} />
        </p>
      );
      const { container: main } = render(<p>{MAIN_ERROR_TEXT}</p>);

      expect(container.innerHTML).toBe(main.innerHTML);
    }
  );

  it('names the throwaway address with both links in place of the error text', () => {
    const { container } = renderInRouter(
      <UploadErrorDetail code="disposable_email" text={MAIN_ERROR_TEXT} />
    );

    expect(container.textContent).toBe(
      "Free photos aren't available on a throwaway email address. Change your email to get them, or see the plans."
    );
    expectPlainLinks();
  });
});

describe('ThrowawayEmailPhotoRefusal and ThrowawayEmailPhotoHint', () => {
  it('sends the plans link with a source that names the surface, not the address', () => {
    renderInRouter(<ThrowawayEmailPhotoRefusal />);

    expectPlainLinks();
  });

  it('tells the account bought AI credits still work, with the same links', () => {
    const { container } = renderInRouter(<ThrowawayEmailPhotoHint />);

    expect(container.textContent).toBe(
      "Free photos aren't available on a throwaway email address; bought AI credits still work. Change your email to get free photos, or see the plans."
    );
    expectPlainLinks();
  });
});
