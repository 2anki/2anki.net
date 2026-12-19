import { File } from '../../zip/zip';

const MISSING_SAMPLE_SIZE = 5;

export class EmbedFileSession {
  private readonly embeddedNames = new Map<string, string>();

  private indexedFiles: File[] | undefined;

  private indexedLength = 0;

  private filesByName = new Map<string, File>();

  private missingCount = 0;

  private readonly missingSample: string[] = [];

  embeddedName(key: string): string | undefined {
    return this.embeddedNames.get(key);
  }

  rememberEmbedded(key: string, newName: string): void {
    this.embeddedNames.set(key, newName);
  }

  findByExactName(files: File[], name: string): File | undefined {
    if (files !== this.indexedFiles || files.length !== this.indexedLength) {
      this.filesByName = new Map();
      for (const file of files) {
        if (!this.filesByName.has(file.name)) {
          this.filesByName.set(file.name, file);
        }
      }
      this.indexedFiles = files;
      this.indexedLength = files.length;
    }
    return this.filesByName.get(name);
  }

  recordMissing(filePath: string): void {
    this.missingCount++;
    if (this.missingSample.length < MISSING_SAMPLE_SIZE) {
      this.missingSample.push(filePath);
    }
  }

  logMissing(fileCount: number): void {
    if (this.missingCount === 0) return;
    console.debug(
      JSON.stringify({
        hint: 'Missing relative paths',
        missingCount: this.missingCount,
        missingSample: this.missingSample,
        fileCount,
      })
    );
    this.missingCount = 0;
    this.missingSample.length = 0;
  }
}
