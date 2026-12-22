import { Suspense, createElement } from 'react';
import { act, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { lazyPreloadable } from './lazyPreloadable';

function Page({ name }: Readonly<{ name: string }>) {
  return createElement('h1', null, name);
}

function renderInSuspense(
  Route: ReturnType<typeof lazyPreloadable<typeof Page>>
) {
  return render(
    <Suspense fallback={<p>loading</p>}>
      <Route name="Notion to Anki" />
    </Suspense>
  );
}

describe('lazyPreloadable', () => {
  it('renders a preloaded page on the first commit without the fallback', async () => {
    const factory = vi.fn(async () => ({ default: Page }));
    const Route = lazyPreloadable(factory, './pages/Preloaded');

    await Route.preload();
    renderInSuspense(Route);

    expect(screen.queryByText('loading')).toBeNull();
    expect(screen.getByRole('heading').textContent).toBe('Notion to Anki');
  });

  it('shows the fallback and then the page when nothing was preloaded', async () => {
    const Route = lazyPreloadable(
      async () => ({ default: Page }),
      './pages/Cold'
    );

    renderInSuspense(Route);
    expect(screen.getByText('loading')).not.toBeNull();
    await act(async () => {});

    expect(screen.getByRole('heading').textContent).toBe('Notion to Anki');
  });

  it('leaves a failed preload to the lazy load, which tries again', async () => {
    const factory = vi
      .fn<() => Promise<{ default: typeof Page }>>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue({ default: Page });
    const Route = lazyPreloadable(factory, './pages/Flaky');

    await expect(Route.preload()).resolves.toBeUndefined();
    renderInSuspense(Route);
    await act(async () => {});

    expect(screen.getByRole('heading').textContent).toBe('Notion to Anki');
    expect(factory).toHaveBeenCalledTimes(2);
  });

  it('leaves a chunk the preload error handler swallowed to the lazy load', async () => {
    const factory = vi
      .fn<() => Promise<{ default: typeof Page }>>()
      .mockResolvedValueOnce(undefined as never)
      .mockResolvedValue({ default: Page });
    const Route = lazyPreloadable(factory, './pages/Swallowed');

    await expect(Route.preload()).resolves.toBeUndefined();
    renderInSuspense(Route);
    await act(async () => {});

    expect(screen.getByRole('heading').textContent).toBe('Notion to Anki');
  });
});
