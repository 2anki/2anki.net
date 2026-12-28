import { MindmapRepositoryInterface } from '../../data_layer/MindmapRepository';
import { MindmapsId } from '../../data_layer/public/Mindmaps';
import { UsersId } from '../../data_layer/public/Users';
import { CleanUpMindmapStorageUseCase } from './CleanUpMindmapStorageUseCase';

export class DeleteMindmapUseCase {
  constructor(
    private readonly repo: MindmapRepositoryInterface,
    private readonly storageCleanup: CleanUpMindmapStorageUseCase
  ) {}

  async execute(id: MindmapsId, userId: UsersId): Promise<void> {
    const deletedId = await this.repo.delete(id, userId);
    if (deletedId == null) return;
    try {
      await this.storageCleanup.execute({ mindmapId: deletedId, userId });
    } catch (error) {
      console.error('[mindmaps] image cleanup could not be recorded', {
        mindmapId: deletedId,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
