export class ImageTooLargeToShrinkError extends Error {
  constructor() {
    super(
      'Could not shrink this image enough. Try a smaller or lower-resolution photo.'
    );
    this.name = 'ImageTooLargeToShrinkError';
  }
}
