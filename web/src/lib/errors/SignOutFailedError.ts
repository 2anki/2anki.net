export class SignOutFailedError extends Error {
  readonly status: number | null;

  constructor(status: number | null) {
    super(`Sign-out failed with status ${status ?? 'none'}`);
    this.name = 'SignOutFailedError';
    this.status = status;
  }
}
