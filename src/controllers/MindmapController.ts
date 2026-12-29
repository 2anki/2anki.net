import { Request, Response } from 'express';

import StorageHandler from '../lib/storage/StorageHandler';
import { CreateMindmapUseCase } from '../usecases/mindmaps/CreateMindmapUseCase';
import {
  MindmapLimitError,
  UpdateMindmapUseCase,
} from '../usecases/mindmaps/UpdateMindmapUseCase';
import { DeleteMindmapUseCase } from '../usecases/mindmaps/DeleteMindmapUseCase';
import { ListMindmapsUseCase } from '../usecases/mindmaps/ListMindmapsUseCase';
import { GetMindmapUseCase } from '../usecases/mindmaps/GetMindmapUseCase';
import {
  ExportMindmapUseCase,
  MindmapCardType,
} from '../usecases/mindmaps/ExportMindmapUseCase';
import { UploadMindmapImageUseCase } from '../usecases/mindmaps/UploadMindmapImageUseCase';
import { isOwnedMindmapImageKey } from '../usecases/mindmaps/mindmapImageKey';
import { MindmapsId } from '../data_layer/public/Mindmaps';
import { UsersId } from '../data_layer/public/Users';
import {
  AnkifyAccessUser,
  AnkifyAccessSubscription,
} from '../lib/ankify/access';
import { isPaying } from '../lib/isPaying';
import SubscriptionService from '../services/SubscriptionService';

interface MindmapLimitErrorBody {
  code: string;
  message: string;
  limit: number;
}

function toMindmapLimitErrorBody(
  error: MindmapLimitError
): MindmapLimitErrorBody {
  return { code: error.code, message: error.message, limit: error.limit };
}

export class MindmapController {
  constructor(
    private readonly createUseCase: CreateMindmapUseCase,
    private readonly updateUseCase: UpdateMindmapUseCase,
    private readonly deleteUseCase: DeleteMindmapUseCase,
    private readonly listUseCase: ListMindmapsUseCase,
    private readonly getUseCase: GetMindmapUseCase,
    private readonly exportUseCase: ExportMindmapUseCase,
    private readonly uploadImageUseCase: UploadMindmapImageUseCase,
    private readonly storage: StorageHandler
  ) {}

  private async resolveUserContext(res: Response): Promise<{
    userId: UsersId;
    user: AnkifyAccessUser;
    subscriptions: AnkifyAccessSubscription[];
    autoSyncProductId: string;
    isPaying: boolean;
  }> {
    const email = res.locals.email as string | undefined;
    const subscriptions = email
      ? await SubscriptionService.getUserActiveSubscriptions(email)
      : [];
    return {
      userId: res.locals.owner as UsersId,
      user: {
        patreon: (res.locals.patreon as boolean | null | undefined) ?? null,
        ankify_access: res.locals.ankify_access === true,
      },
      subscriptions,
      autoSyncProductId: process.env.AUTO_SYNC_PRODUCT_ID ?? '',
      isPaying: isPaying(res.locals),
    };
  }

  private resolveCardType(raw: unknown): MindmapCardType {
    if (raw === 'cloze') return 'cloze';
    if (raw === 'markmap') return 'markmap';
    return 'basic';
  }

  async list(_req: Request, res: Response) {
    const { userId, user, subscriptions, autoSyncProductId, isPaying } =
      await this.resolveUserContext(res);

    const result = await this.listUseCase.execute({
      userId,
      user,
      subscriptions,
      autoSyncProductId,
      isPaying,
    });
    res.status(200).json(result);
  }

  async create(req: Request, res: Response) {
    const { userId, user, subscriptions, autoSyncProductId, isPaying } =
      await this.resolveUserContext(res);
    const rawTitle =
      typeof req.body?.title === 'string' ? req.body.title.trim() : '';
    const title = rawTitle.length > 0 ? rawTitle : 'Untitled';

    const map = await this.createUseCase.execute({
      userId,
      title,
      user,
      subscriptions,
      autoSyncProductId,
      isPaying,
    });
    res.status(201).json(map);
  }

  async getById(req: Request, res: Response) {
    const userId = res.locals.owner as UsersId;
    const id = req.params.id as MindmapsId;
    const map = await this.getUseCase.execute(id, userId);
    if (map == null) {
      res.status(404).json({ message: 'Mind map not found' });
      return;
    }
    res.status(200).json(map);
  }

  async update(req: Request, res: Response) {
    const { userId, user, subscriptions, autoSyncProductId, isPaying } =
      await this.resolveUserContext(res);
    const id = req.params.id as MindmapsId;
    const title =
      req.body?.title != null ? String(req.body.title).trim() : undefined;
    const data = req.body?.data ?? undefined;

    let map: Awaited<ReturnType<UpdateMindmapUseCase['execute']>>;
    try {
      map = await this.updateUseCase.execute({
        id,
        userId,
        title,
        data,
        user,
        subscriptions,
        autoSyncProductId,
        isPaying,
      });
    } catch (error) {
      if (error instanceof MindmapLimitError) {
        res.status(error.status).json(toMindmapLimitErrorBody(error));
        return;
      }
      throw error;
    }
    if (map == null) {
      res.status(404).json({ message: 'Mind map not found' });
      return;
    }
    res.status(200).json(map);
  }

  async remove(req: Request, res: Response) {
    const userId = res.locals.owner as UsersId;
    const id = req.params.id as MindmapsId;
    await this.deleteUseCase.execute(id, userId);
    res.status(204).send();
  }

  async exportDeck(req: Request, res: Response) {
    const userId = res.locals.owner as UsersId;
    const id = req.params.id as MindmapsId;
    const deckName =
      typeof req.body?.deck_name === 'string' &&
      req.body.deck_name.trim().length > 0
        ? req.body.deck_name.trim()
        : undefined;
    const cardType = this.resolveCardType(req.body?.card_type);

    const { buffer, excludedNodeCount, savedToMyDecks } =
      await this.exportUseCase.execute({
        id,
        userId,
        deckName,
        cardType,
        isPaying: isPaying(res.locals),
      });
    const fileName = `${(deckName ?? id).replace(/[^a-zA-Z0-9._-]/g, '_')}.apkg`;
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
    res.setHeader('X-Excluded-Node-Count', String(excludedNodeCount));
    if (savedToMyDecks) {
      res.setHeader('X-Saved-To-My-Decks', '1');
    }
    res.status(200).send(buffer);
  }

  async uploadImage(req: Request, res: Response) {
    const userId = res.locals.owner as UsersId;
    const mapId = req.params.id as MindmapsId;
    const file = req.file;

    if (file == null) {
      res.status(400).json({ message: 'No image file provided' });
      return;
    }

    const result = await this.uploadImageUseCase.execute({
      userId,
      mapId,
      file: { buffer: file.buffer, size: file.size },
    });
    res.status(201).json({
      url: result.presignedUrl,
      width: result.width,
      height: result.height,
    });
  }

  async serveImage(req: Request, res: Response): Promise<void> {
    const { userId, mapId, file } = req.params;
    const authenticatedUserId = res.locals.owner as number;

    const s3Key = `mindmaps/${userId}/${mapId}/${file}`;
    const isOwnKey = isOwnedMindmapImageKey(s3Key, {
      userId: authenticatedUserId as UsersId,
      mapId: mapId as MindmapsId,
    });
    if (!isOwnKey) {
      res.status(403).json({ message: 'Forbidden' });
      return;
    }

    const exists = await this.storage.objectExists(s3Key);
    if (exists) {
      const presignedUrl = await this.storage.getPresignedUrl(s3Key);
      res.redirect(302, presignedUrl);
      return;
    }

    res
      .status(410)
      .json({ code: 'image_missing', message: 'Image no longer available' });
  }
}
