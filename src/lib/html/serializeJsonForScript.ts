const SCRIPT_UNSAFE_CHARACTERS = new RegExp(
  `[<>&${String.fromCodePoint(0x2028)}${String.fromCodePoint(0x2029)}]`,
  'g'
);

function toUnicodeEscape(character: string): string {
  const hex = (character.codePointAt(0) ?? 0).toString(16).padStart(4, '0');
  return `\\u${hex}`;
}

export function serializeJsonForScript(value: unknown): string {
  return JSON.stringify(value).replace(
    SCRIPT_UNSAFE_CHARACTERS,
    toUnicodeEscape
  );
}
