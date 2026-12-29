const GENERIC_STEP = 'errors:upload.too_large.detail';

const STEP_BY_EXTENSION = new Map<string, string>([
  ['pdf', 'upload.oversizedStep.pdf'],
  ['zip', 'upload.oversizedStep.zip'],
  ['docx', 'upload.oversizedStep.office'],
  ['pptx', 'upload.oversizedStep.office'],
]);

export function oversizedUploadStepKey(fileName: string | null): string {
  const extension = fileName?.split('.').pop()?.toLowerCase();
  if (extension == null || extension === fileName?.toLowerCase()) {
    return GENERIC_STEP;
  }
  return STEP_BY_EXTENSION.get(extension) ?? GENERIC_STEP;
}

export function largestFileName(files: readonly File[]): string | null {
  let largest: File | null = null;
  for (const file of files) {
    if (largest == null || file.size > largest.size) largest = file;
  }
  return largest?.name ?? null;
}
