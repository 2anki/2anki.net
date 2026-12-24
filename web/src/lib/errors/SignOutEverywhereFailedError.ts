export class SignOutEverywhereFailedError extends Error {
  readonly status: number | null;

  constructor(status: number | null) {
    super(`Sign-out everywhere failed with status ${status ?? 'none'}`);
    this.name = 'SignOutEverywhereFailedError';
    this.status = status;
  }
}
