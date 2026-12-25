import { vi } from 'vitest';
import JSZip from 'jszip';

function zipObjectPrototype(): JSZip.JSZipObject {
  const probe = new JSZip().file('probe', '').file('probe');
  if (probe == null) throw new Error('jszip lost the probe entry');
  return Object.getPrototypeOf(probe);
}

// Records the name of every zip entry whose bytes mammoth reads, through the
// jszip copy mammoth itself loads.
export function recordZipEntryReads(): string[] {
  const read: string[] = [];
  const prototype = zipObjectPrototype();
  const original = prototype.async;
  vi.spyOn(prototype, 'async').mockImplementation(function (
    this: JSZip.JSZipObject,
    ...args: Parameters<typeof original>
  ) {
    read.push(this.name);
    return original.apply(this, args);
  });
  return read;
}
