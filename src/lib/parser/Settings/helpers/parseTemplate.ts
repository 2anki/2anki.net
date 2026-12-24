import { TemplateFile } from '../types';

function isTemplateFile(value: unknown): value is TemplateFile {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const candidate = value as Partial<Record<keyof TemplateFile, unknown>>;
  return (
    typeof candidate.front === 'string' &&
    typeof candidate.back === 'string' &&
    typeof candidate.styling === 'string'
  );
}

export const parseTemplate = (
  json: string | undefined
): TemplateFile | undefined => {
  if (!json) {
    return undefined;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    return undefined;
  }
  return isTemplateFile(parsed) ? parsed : undefined;
};
