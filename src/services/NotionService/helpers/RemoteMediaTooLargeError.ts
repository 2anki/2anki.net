export class RemoteMediaTooLargeError extends Error {
  constructor(readonly limitBytes: number) {
    super(`a remote file is over its ${limitBytes} byte download limit`);
    this.name = 'RemoteMediaTooLargeError';
  }
}
