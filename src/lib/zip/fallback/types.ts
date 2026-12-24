export interface File {
  name: string;
  contents?: string | Uint8Array;
  size?: number;
}

// What is left of one upload's allowance when an archive needs recovering.
export interface RecoveryBudget {
  maxBytes: number;
  maxTextBytes: number;
  maxEntries: number;
  maxTotalEntries: number;
  timeoutMs: number;
}

// Entries counts every non-directory the extraction wrote, links included;
// directories are counted apart.
export interface RecoveredArchive {
  files: File[];
  entries: number;
  directories: number;
}
