export const MAX_FORM_FIELDS = 200;

export interface MultipartCountLimits {
  files: number;
  fields: number;
  parts: number;
}

export function multipartCountLimits(maxFiles: number): MultipartCountLimits {
  return {
    files: maxFiles,
    fields: MAX_FORM_FIELDS,
    parts: maxFiles + MAX_FORM_FIELDS,
  };
}
