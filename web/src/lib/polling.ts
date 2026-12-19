export function isTabHidden(): boolean {
  return document.visibilityState === 'hidden';
}

export function pollWhileVisible(
  poll: () => void,
  intervalMs: number
): () => void {
  const intervalId = setInterval(() => {
    if (isTabHidden()) return;
    poll();
  }, intervalMs);
  const pollOnReturn = () => {
    if (isTabHidden()) return;
    poll();
  };
  document.addEventListener('visibilitychange', pollOnReturn);
  return () => {
    clearInterval(intervalId);
    document.removeEventListener('visibilitychange', pollOnReturn);
  };
}

export function keepIfUnchanged<T>(previous: T, next: T): T {
  return JSON.stringify(previous) === JSON.stringify(next) ? previous : next;
}
