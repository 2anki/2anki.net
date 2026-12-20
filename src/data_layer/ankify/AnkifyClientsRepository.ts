import { Knex } from 'knex';

import {
  AnkifyClient,
  AnkifyClientStatus,
  NewAnkifyClient,
} from '../../entities/ankify';

const TABLE = 'ankify_clients';

export interface AnkifyClientsRepositoryInterface {
  create(input: NewAnkifyClient): Promise<AnkifyClient>;
  listByOwner(owner: number): Promise<AnkifyClient[]>;
  findActiveById(id: number, owner: number): Promise<AnkifyClient | null>;
  findActiveByOwner(owner: number): Promise<AnkifyClient | null>;
  setStatus(id: number, status: AnkifyClientStatus): Promise<void>;
  deleteByIdAndContainer(id: number, containerId: string): Promise<number>;
  touchLastActiveAt(id: number): Promise<void>;
  reservedPorts(): Promise<number[]>;
  listIdleSince(cutoff: Date): Promise<AnkifyClient[]>;
  replaceContainer(
    id: number,
    currentContainerId: string,
    container: ReplacementContainer
  ): Promise<number>;
}

export interface ReplacementContainer {
  container_id: string;
  container_name: string | null;
  anki_connect_api_key: string;
}

export class AnkifyClientsRepository implements AnkifyClientsRepositoryInterface {
  constructor(private readonly database: Knex) {}

  async create(input: NewAnkifyClient): Promise<AnkifyClient> {
    const [row] = await this.database(TABLE)
      .insert({
        owner: input.owner,
        container_id: input.container_id,
        container_name: input.container_name,
        anki_port: input.anki_port,
        vnc_port: input.vnc_port,
        novnc_port: input.novnc_port,
        anki_connect_api_key: input.anki_connect_api_key,
      })
      .returning<AnkifyClient[]>('*');
    return row;
  }

  listByOwner(owner: number): Promise<AnkifyClient[]> {
    return this.database<AnkifyClient>(TABLE)
      .select('*')
      .where({ owner })
      .orderBy('created_at', 'desc');
  }

  async findActiveById(
    id: number,
    owner: number
  ): Promise<AnkifyClient | null> {
    const row = await this.database<AnkifyClient>(TABLE)
      .select('*')
      .where({ id, owner, status: 'active' })
      .first();
    return row ?? null;
  }

  async findActiveByOwner(owner: number): Promise<AnkifyClient | null> {
    const row = await this.database<AnkifyClient>(TABLE)
      .select('*')
      .where({ owner, status: 'active' })
      .first();
    return row ?? null;
  }

  async setStatus(id: number, status: AnkifyClientStatus): Promise<void> {
    await this.database(TABLE).update({ status }).where({ id });
  }

  async touchLastActiveAt(id: number): Promise<void> {
    await this.database(TABLE)
      .update({ last_active_at: this.database.fn.now() })
      .where({ id });
  }

  async reservedPorts(): Promise<number[]> {
    const rows = await this.database<AnkifyClient>(TABLE)
      .select('anki_port', 'novnc_port')
      .where({ status: 'active' });
    const ports: number[] = [];
    for (const row of rows) {
      ports.push(row.anki_port, row.novnc_port);
    }
    return ports;
  }

  listIdleSince(cutoff: Date): Promise<AnkifyClient[]> {
    return this.database<AnkifyClient>(TABLE)
      .select('*')
      .where({ status: 'active' })
      .andWhere('last_active_at', '<', cutoff);
  }

  async replaceContainer(
    id: number,
    currentContainerId: string,
    container: ReplacementContainer
  ): Promise<number> {
    return this.buildReplaceContainerQuery(id, currentContainerId, container);
  }

  buildReplaceContainerQuery(
    id: number,
    currentContainerId: string,
    container: ReplacementContainer
  ): Knex.QueryBuilder<AnkifyClient, number> {
    return this.database<AnkifyClient, number>(TABLE)
      .update({
        container_id: container.container_id,
        container_name: container.container_name,
        anki_connect_api_key: container.anki_connect_api_key,
        last_active_at: this.database.fn.now(),
      })
      .where({ id, status: 'active', container_id: currentContainerId });
  }

  async deleteByIdAndContainer(
    id: number,
    containerId: string
  ): Promise<number> {
    return this.buildDeleteByIdAndContainerQuery(id, containerId);
  }

  buildDeleteByIdAndContainerQuery(
    id: number,
    containerId: string
  ): Knex.QueryBuilder<AnkifyClient, number> {
    return this.database<AnkifyClient, number>(TABLE)
      .delete()
      .where({ id, container_id: containerId });
  }
}
