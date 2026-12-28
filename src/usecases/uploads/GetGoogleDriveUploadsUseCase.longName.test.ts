import { vi } from 'vitest';
import { GetGoogleDriveUploadsUseCase } from './GetGoogleDriveUploadsUseCase';
import {
  GoogleDriveRepository,
  GoogleDriveUploadRow,
} from '../../data_layer/GoogleDriveRepository';
import { truncateFileNameToCodePoints } from '../../lib/misc/truncateToCodePoints';

describe('GetGoogleDriveUploadsUseCase — a pick saved with a cut name', () => {
  it('returns the stored 255-character name whole, extension kept', async () => {
    const storedName = truncateFileNameToCodePoints(
      `${'a'.repeat(296)}.pdf`,
      255
    );
    const row: GoogleDriveUploadRow = {
      id: 'long-name-id',
      iconUrl: '',
      mimeType: 'application/pdf',
      name: storedName,
      sizeBytes: '1024',
      url: '',
      owner: 42,
      last_converted_at: null,
    };
    const repo = {
      getByOwner: vi.fn().mockResolvedValue([row]),
    } as unknown as GoogleDriveRepository;

    const [result] = await new GetGoogleDriveUploadsUseCase(repo).execute(
      42,
      10,
      0
    );

    expect(Array.from(result.name)).toHaveLength(255);
    expect(result.name).toBe(`${'a'.repeat(251)}.pdf`);
  });
});
