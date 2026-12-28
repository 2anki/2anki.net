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
    const deleted = await this.repo.delete(id, userId);
    if (!deleted) return;
    try {
      await this.storageCleanup.execute({ mindmapId: id, userId });
    } catch (error) {
      console.error('[mindmaps] image cleanup could not be recorded', {
        mindmapId: id,
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
