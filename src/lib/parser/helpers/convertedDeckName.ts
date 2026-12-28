const CONVERTED_SOURCE_EXTENSION =
  /\.(docx?|dotx|docm|dotm|xlsx|pdf|pptx?|png|jpe?g|gif|bmp|svg)$/i;
const ANY_EXTENSION = /\.[^./\\\s]+$/;
const NOTION_PAGE_ID = / [0-9a-f]{32}$/i;
const NAMES_SOMETHING = /[^\s./\\]/;

interface ConvertedDeckNameInput {
  chosenName: string;
  fileName: string;
  uploadedNames: string[];
  siblingNames: string[];
  applyNumbering: (name: string) => string;
}

function baseName(name: string): string {
  return name.slice(name.lastIndexOf('/') + 1);
}

export function withoutConvertedExtension(name: string): string {
  const stem = name.replace(CONVERTED_SOURCE_EXTENSION, '').trimEnd();
  return NAMES_SOMETHING.test(baseName(stem)) ? stem : name;
}

function comparable(name: string): string {
  return name.normalize('NFC').trim().toLowerCase();
}

function namesASiblingDeckMayTake(sibling: string): string[] {
  const stem = sibling.replace(ANY_EXTENSION, '').replace(NOTION_PAGE_ID, '');
  return [sibling, stem, baseName(sibling), baseName(stem)];
}

export function convertedDeckName({
  chosenName,
  fileName,
  uploadedNames,
  siblingNames,
  applyNumbering,
}: ConvertedDeckNameInput): string {
  const source = uploadedNames.find((name) => `${name}.html` === fileName);
  if (source == null) return applyNumbering(chosenName);

  const base = baseName(source);
  const namedWithFolder = [`${source}.html`, source].includes(chosenName);
  const namedWithoutFolder = [base, base.replace(/\.pptx?$/i, '.pdf')].includes(
    chosenName
  );
  if (!namedWithFolder && !namedWithoutFolder) {
    return applyNumbering(chosenName);
  }

  const sourceName = namedWithFolder ? source : base;
  const cleanName = applyNumbering(withoutConvertedExtension(sourceName));
  const taken = siblingNames
    .filter((name) => name !== source)
    .flatMap(namesASiblingDeckMayTake)
    .some((name) => comparable(applyNumbering(name)) === comparable(cleanName));
  return taken ? applyNumbering(sourceName) : cleanName;
}
