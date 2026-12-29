const PAYMENT_REQUIRED = 402;
const ONE_AT_A_TIME_CODE = 'free_plan_one_at_a_time';

export const ONE_AT_A_TIME_NOTICE_KEY =
  'common:conversionResult.rescueOneAtATime';

export function isOneAtATimeRefusal(status: number, body: unknown): boolean {
  return (
    status === PAYMENT_REQUIRED &&
    body != null &&
    typeof body === 'object' &&
    'code' in body &&
    body.code === ONE_AT_A_TIME_CODE
  );
}

export async function isOneAtATimeRefusalResponse(
  response: Response
): Promise<boolean> {
  if (response.status !== PAYMENT_REQUIRED) return false;
  try {
    return isOneAtATimeRefusal(response.status, await response.json());
  } catch {
    return false;
  }
}
