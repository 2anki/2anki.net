import type {
  AnkifySyncLog,
  AnkifySyncLogKind,
  AnkifySyncLogStatus,
} from '../../entities/ankify';

export interface AnkifySyncLogResponse {
  id: number;
  kind: AnkifySyncLogKind;
  status: AnkifySyncLogStatus;
  created_at: Date;
}

export const toSyncLogResponse = (
  log: AnkifySyncLog
): AnkifySyncLogResponse => ({
  id: log.id,
  kind: log.kind,
  status: log.status,
  created_at: log.created_at,
});
