import { EditPayload } from './cardEditTypes';

function decodedOrNull(encoded: string | undefined): string | null {
  if (encoded == null) return null;
  try {
    return decodeURIComponent(encoded);
  } catch {
    return null;
  }
}

function readDispositionFilename(disposition: string): string | null {
  const encoded = /filename\*=UTF-8''([^;\s]+)/i.exec(disposition)?.[1];
  const quoted = /filename="([^"]+)"/i.exec(disposition)?.[1];
  return decodedOrNull(encoded) ?? quoted ?? null;
}

function countHeader(response: Response, name: string): number {
  const count = Number.parseInt(response.headers.get(name) ?? '', 10);
  return Number.isFinite(count) && count > 0 ? count : 0;
}

export interface EditedDownloadOutcome {
  saved: boolean;
  refused: number;
}

export async function downloadEditedApkg(
  key: string,
  edits: EditPayload[]
): Promise<EditedDownloadOutcome> {
  const response = await fetch(
    `/api/apkg/${encodeURIComponent(key)}/download-edited`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/octet-stream',
      },
      body: JSON.stringify({ edits }),
    }
  );
  if (!response.ok) {
    const err = await response
      .json()
      .catch(() => ({ message: response.statusText }));
    // The status lets reportClientError skip a 4xx: an upload that expired
    // while the preview tab sat open is expected, not a bug to investigate.
    throw Object.assign(new Error(err.message ?? 'Download failed.'), {
      status: response.status,
    });
  }
  const refused = countHeader(response, 'X-Edits-Refused');
  const applied = countHeader(response, 'X-Edits-Applied');
  if (refused > 0 && applied === 0) {
    return { saved: false, refused };
  }
  const blob = await response.blob();
  const filename =
    readDispositionFilename(
      response.headers.get('Content-Disposition') ?? ''
    ) ?? key.replace(/\.apkg$/i, '-edited.apkg');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
  return { saved: true, refused };
}
