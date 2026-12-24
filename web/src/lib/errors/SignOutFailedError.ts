export class SignOutFailedError extends Error {
  readonly status: number;

  constructor(status: number) {
    super(`Sign-out failed with status ${status}`);
    this.name = 'SignOutFailedError';
    this.status = status;
  }
}
