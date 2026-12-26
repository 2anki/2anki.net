import knex, { type Knex } from 'knex';

import NotionRepository from '../data_layer/NotionRespository';
import hashToken from '../lib/misc/hashToken';

export async function createNotionConnectionsDatabase(): Promise<Knex> {
  const database = knex({
    client: 'better-sqlite3',
    connection: { filename: ':memory:' },
    useNullAsDefault: true,
  });
  await database.schema.createTable('notion_tokens', (t) => {
    t.integer('owner').primary();
    t.text('token').notNullable();
    t.string('token_type').nullable();
    t.string('bot_id').nullable();
    t.string('workspace_name').nullable();
    t.string('workspace_icon').nullable();
    t.string('workspace_id').nullable();
    t.text('notion_owner').nullable();
    t.timestamp('invalidated_at').nullable();
    t.timestamp('reconnect_email_sent_at').nullable();
  });
  await database.schema.createTable('ankify_notion_subscriptions', (t) => {
    t.increments('id').primary();
    t.integer('owner').notNullable();
    t.boolean('enabled').notNullable();
    t.string('last_error').nullable();
    t.timestamp('updated_at').nullable();
  });
  await database.schema.createTable('notion_native_connect_attempts', (t) => {
    t.increments('id').primary();
    t.integer('owner').notNullable();
    t.string('state_hash', 64).notNullable().unique();
    t.string('challenge', 43).notNullable();
    t.timestamp('state_used_at').nullable();
    t.string('handoff_hash', 64).nullable().unique();
    t.text('pending_grant').nullable();
    t.integer('failed_completions').notNullable().defaultTo(0);
    t.timestamp('expires_at').notNullable();
  });
  return database;
}

export const connectNotion = (
  repository: NotionRepository,
  owner: number,
  accessToken: string,
  botId: string | null
) =>
  repository.saveNotionToken(
    owner,
    {
      access_token: accessToken,
      token_type: 'bearer',
      bot_id: botId as string,
      workspace_id: 'ws-1',
      workspace_name: 'Workspace',
    },
    hashToken
  );

export async function storePendingNativeGrant(
  database: Knex,
  owner: number,
  sealedGrant: string,
  expiresAt: Date
): Promise<void> {
  await database('notion_native_connect_attempts').insert({
    owner,
    state_hash: `state-${owner}-${expiresAt.getTime()}`,
    challenge: 'challenge',
    state_used_at: new Date(),
    handoff_hash: `handoff-${owner}-${expiresAt.getTime()}`,
    pending_grant: sealedGrant,
    expires_at: expiresAt,
  });
}

export const sealNotionGrant = (accessToken: string, botId: string) =>
  hashToken(
    JSON.stringify({
      access_token: accessToken,
      token_type: 'bearer',
      bot_id: botId,
    })
  );
