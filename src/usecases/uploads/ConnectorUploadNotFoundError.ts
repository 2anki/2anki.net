export class ConnectorUploadNotFoundError extends Error {
  constructor() {
    super('Connector upload not found');
    this.name = 'ConnectorUploadNotFoundError';
  }
}
