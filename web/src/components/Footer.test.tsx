import { render, screen } from '@testing-library/react';
import '@testing-library/jest-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Footer from './Footer';

describe('Footer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-05-10T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('renders the copyright with the current year and the founder name', () => {
    render(<Footer />);
    expect(
      screen.getByText(/© 2020–2026 Alexander Alemayhu/)
    ).toBeInTheDocument();
  });

  it('links About, Docs, Contact, Terms, Privacy', () => {
    render(<Footer />);
    expect(screen.getByRole('link', { name: 'About' })).toHaveAttribute(
      'href',
      '/about/'
    );
    expect(screen.getByRole('link', { name: 'Docs' })).toHaveAttribute(
      'href',
      '/documentation/'
    );
    expect(screen.getByRole('link', { name: 'Contact' })).toHaveAttribute(
      'href',
      '/contact/'
    );
    expect(
      screen.getByRole('link', { name: 'iOS and macOS app' })
    ).toHaveAttribute('href', '/app/');
    expect(screen.getByRole('link', { name: 'Terms' })).toHaveAttribute(
      'href',
      '/documentation/reference/terms/'
    );
    expect(screen.getByRole('link', { name: 'Privacy' })).toHaveAttribute(
      'href',
      '/documentation/reference/privacy/'
    );
  });

  it('sends people managing a subscription to their account page', () => {
    render(<Footer />);
    expect(
      screen.getByRole('link', { name: 'Manage or cancel your subscription' })
    ).toHaveAttribute('href', '/account');
  });

  it('links the Japanese seller disclosure, marked as Japanese', () => {
    render(<Footer />);
    const link = screen.getByRole('link', { name: '特定商取引法に基づく表記' });
    expect(link).toHaveAttribute('href', '/tokushoho/');
    expect(link).toHaveAttribute('lang', 'ja');
  });

  it('renders Docs label, not the long Documentation label', () => {
    render(<Footer />);
    expect(
      screen.queryByRole('link', { name: 'Documentation' })
    ).not.toBeInTheDocument();
  });

  it('does not show a DigitalOcean attribution', () => {
    render(<Footer />);
    expect(
      screen.queryByRole('link', { name: 'Supported by DigitalOcean' })
    ).not.toBeInTheDocument();
    expect(screen.queryByAltText('DigitalOcean')).not.toBeInTheDocument();
  });

  it('links to the GitHub repository', () => {
    render(<Footer />);
    expect(screen.getByRole('link', { name: 'GitHub' })).toHaveAttribute(
      'href',
      'https://github.com/2anki/server'
    );
  });
});
