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

// Entries counts everything the extraction wrote except directories, links
// included, which is more than the files it returns.
export interface RecoveredArchive {
  files: File[];
  entries: number;
  directories: number;
}
