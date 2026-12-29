// Must stay in step with ALLOWED_MIMES in src/controllers/ChatController.ts.
// The server has accepted zip, docx, md, and txt since chat attachments
// shipped — its rejection message names them — but the picker only offered PDF
// and images, so the four types whose text the server persists for follow-up
// turns could never be attached from any client 2anki ships.
// attachmentTypes.parity.test.ts fails when the two lists drift.
const ATTACHMENT_MIME_TYPES = [
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/gif',
  'image/webp',
  'application/zip',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'text/markdown',
  'text/plain',
];

export const ALLOWED_ATTACHMENT_TYPES = new Set(ATTACHMENT_MIME_TYPES);

// A browser reports an empty type for these often enough that a MIME-only
// accept list hides them in the picker, and an empty type reaches the server
// as application/octet-stream, which it refuses.
const TYPE_BY_EXTENSION = new Map([
  ['.zip', 'application/zip'],
  [
    '.docx',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  ],
  ['.md', 'text/markdown'],
  ['.txt', 'text/plain'],
]);

export const ATTACHMENT_ACCEPT = [
  ...ATTACHMENT_MIME_TYPES,
  ...TYPE_BY_EXTENSION.keys(),
].join(',');

const CANONICAL_TYPE_BY_ALIAS = new Map([
  ['application/x-zip-compressed', 'application/zip'],
  ['text/x-markdown', 'text/markdown'],
]);

function inferTypeFromName(name: string): string | undefined {
  const dot = name.lastIndexOf('.');
  if (dot === -1) return undefined;
  return TYPE_BY_EXTENSION.get(name.slice(dot).toLowerCase());
}

function resolveAttachmentType(file: File): string | undefined {
  if (file.type === '') return inferTypeFromName(file.name);
  return CANONICAL_TYPE_BY_ALIAS.get(file.type);
}

export function withAttachmentType(file: File): File {
  const resolved = resolveAttachmentType(file);
  if (resolved == null) return file;
  return new File([file], file.name, {
    type: resolved,
    lastModified: file.lastModified,
  });
}
