export type AiGiftReminderRefusal = 'gift_ended' | 'gift_off';

export interface AiGiftReminderPreview {
  subject: string;
  text: string;
  html: string;
}

export interface AiGiftReminderResponse {
  dryRun: boolean;
  count: number;
  failed: number;
  unconfirmed?: number;
  notAttempted?: number;
  suppressed: number;
  paying?: number;
  alreadyRunning: boolean;
  refused?: AiGiftReminderRefusal | null;
  preview?: AiGiftReminderPreview | null;
}

export async function sendAiGiftReminder(
  dryRun: boolean
): Promise<AiGiftReminderResponse> {
  const response = await fetch(
    `/api/ops/send-ai-gift-reminder?dryRun=${dryRun}`,
    { method: 'POST', credentials: 'include' }
  );
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(
      data.message ?? `${response.status} ${response.statusText}`
    );
  }
  return response.json();
}
