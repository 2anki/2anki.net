import type express from 'express';

import { getOwnerId } from '../User/getOwner';
import {
  hashIp,
  ipRateLimitBucket,
  resolveClientIp,
} from '../rateLimit/ipHelpers';
import type { HtmlReadTask } from './htmlReadTasks';

export function userReadOwner(userId: number | string): string {
  return `user:${userId}`;
}

export function visitorReadOwner(ipKey: string): string {
  return `ip:${ipKey}`;
}

export function passReadOwner(passId: number): string {
  return `pass:${passId}`;
}

export function laneReadOwner(task: HtmlReadTask): string {
  return `lane:${task}`;
}

// A conversion with neither an account nor a pass shares one key per process
// with every other such conversion, the lane it reads in.
export function conversionReadOwner(
  task: HtmlReadTask,
  attribution?: { userId?: number | null; anonymousPassId?: number | null }
): string {
  if (attribution?.userId != null) return userReadOwner(attribution.userId);
  if (attribution?.anonymousPassId != null) {
    return passReadOwner(attribution.anonymousPassId);
  }
  return laneReadOwner(task);
}

export function requestReadOwner(
  req: express.Request,
  res: express.Response
): string {
  const userId = getOwnerId(res);
  if (userId != null) return userReadOwner(userId);
  return visitorReadOwner(hashIp(ipRateLimitBucket(resolveClientIp(req))));
}
