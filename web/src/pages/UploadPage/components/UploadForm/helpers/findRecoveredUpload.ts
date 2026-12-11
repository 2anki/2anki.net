import type UserUpload from '../../../../../lib/interfaces/UserUpload';

const CLOCK_SKEW_MS = 60_000;

function baseName(name: string): string {
  const trimmed = name.trim();
  const dot = trimmed.lastIndexOf('.');
  const stem = dot > 0 ? trimmed.slice(0, dot) : trimmed;
  return stem.toLowerCase();
}

function namesRelated(a: string, b: string): boolean {
  if (a.length === 0 || b.length === 0) return false;
  return a === b || a.includes(b) || b.includes(a);
}

function newestRelatedSince(
  uploads: UserUpload[],
  inputFilename: string,
  earliestMs: number
): UserUpload | null {
  const target = baseName(inputFilename);
  if (target.length === 0) return null;

  const match = uploads
    .map((upload) => ({
      upload,
      createdMs: upload.created_at ? Date.parse(upload.created_at) : Number.NaN,
    }))
    .filter(
      (candidate) =>
        Number.isFinite(candidate.createdMs) &&
        candidate.createdMs >= earliestMs
    )
    .sort((a, b) => b.createdMs - a.createdMs)
    .find((candidate) =>
      namesRelated(baseName(candidate.upload.filename), target)
    );

  return match ? match.upload : null;
}

export function findRecoveredUpload(
  uploads: UserUpload[],
  inputFilename: string,
  submittedAtMs: number
): UserUpload | null {
  return newestRelatedSince(
    uploads,
    inputFilename,
    submittedAtMs - CLOCK_SKEW_MS
  );
}

// The Date header has whole seconds, so a deck made in the same second as
// the answer can carry a later created_at than the header says.
const SERVER_DATE_RESOLUTION_MS = 1000;

export function serverDateMs(headers: Headers): number | null {
  const value = headers.get('Date');
  if (value == null) return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// A Claude resend goes out from a screen that may already have made a deck
// from the same file, so that deck must not be taken for the resend's own.
// The server's time on the answer that offered the resend separates the two
// on the server's clock, whatever the browser's clock says. A save without it
// falls back to the browser's send time.
export function findRecoveredClaudeResend(
  uploads: UserUpload[],
  inputFilename: string,
  submittedAtMs: number,
  offeredAtServerMs: number | undefined
): UserUpload | null {
  const earliestMs =
    offeredAtServerMs == null
      ? submittedAtMs
      : offeredAtServerMs + SERVER_DATE_RESOLUTION_MS;
  return newestRelatedSince(uploads, inputFilename, earliestMs);
}
