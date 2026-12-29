const GENERIC_STEP = 'errors:upload.zip_too_large.detail';

const STEP_BY_EXTENSION = new Map<string, string>([
  ['pptx', 'upload.unpackedTooLargeStep.pptx'],
  ['docx', 'upload.unpackedTooLargeStep.docx'],
]);

export function unpackedTooLargeStepKey(fileName: string | null): string {
  const extension = fileName?.split('.').pop()?.toLowerCase();
  if (extension == null || extension === fileName?.toLowerCase()) {
    return GENERIC_STEP;
  }
  return STEP_BY_EXTENSION.get(extension) ?? GENERIC_STEP;
}
