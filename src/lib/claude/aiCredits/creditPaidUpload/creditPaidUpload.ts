// What pays for an upload's Claude calls when the account has no plan: the
// free gift ('only'), bought credits, or both, the gift first. The gift's mode
// is read as a plain string so this folder never depends on the gift's.
export interface UploadCreditFunding {
  aiGift?: string | null;
  boughtCredits?: boolean;
}

// An upload admitted on credits with no plan: its Claude cards are delivered
// whatever the month's card count and are not counted toward it, while the
// cards Claude did not make still follow the free monthly limit. Nothing else
// opens: card limits, page caps, image quizzes and comprehensive mode still
// read the plan alone.
export function paidWithCredits(funding: UploadCreditFunding): boolean {
  return funding.aiGift === 'only' || funding.boughtCredits === true;
}
