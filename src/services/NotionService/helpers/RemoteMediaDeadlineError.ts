export class RemoteMediaDeadlineError extends Error {
  constructor(readonly limitMs: number) {
    super(`a remote file took longer than its ${limitMs} ms download limit`);
    this.name = 'RemoteMediaDeadlineError';
  }
}
