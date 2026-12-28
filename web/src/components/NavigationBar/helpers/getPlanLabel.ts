import { getVisibleText } from '../../../lib/text/getVisibleText';

type DatedPassKind = '24h' | '7d' | '120d';

interface PlanLocals {
  patreon?: boolean;
  subscriber?: boolean;
  autoSyncActive?: boolean;
  passKind?: DatedPassKind | 'unlimited' | null;
}

const DATED_PASS_NAMES: Record<DatedPassKind, string> = {
  '24h': 'Day Pass',
  '7d': 'Week Pass',
  '120d': 'Semester Pass',
};

function isDatedPassKind(kind: PlanLocals['passKind']): kind is DatedPassKind {
  return kind === '24h' || kind === '7d' || kind === '120d';
}

export function getDatedPassName(
  locals: PlanLocals | undefined | null
): string | null {
  if (locals?.patreon) return null;
  const kind = locals?.passKind;
  return isDatedPassKind(kind) ? DATED_PASS_NAMES[kind] : null;
}

export function getPlanLabel(locals: PlanLocals | undefined | null): string {
  if (locals?.patreon) return getVisibleText('navigation.plan.patreon');
  const passName = getDatedPassName(locals);
  if (passName != null) return passName;
  if (locals?.subscriber) return getVisibleText('navigation.plan.subscriber');
  return getVisibleText('navigation.plan.free');
}

export function isPayingUser(locals: PlanLocals | undefined | null): boolean {
  return Boolean(locals?.patreon || locals?.subscriber);
}
