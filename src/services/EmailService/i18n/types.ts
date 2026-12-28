export interface MagicLinkVariantStrings {
  subject: string;
  heading: string;
  description: string;
  cta: string;
  text: string;
}

export interface MagicLinkSharedStrings {
  expiry: string;
  disclaimer: string;
}

// Told only in the sign-in link email, to the owner of the address.
export interface MagicLinkSignInNoteStrings {
  google: string;
  passwordRetired: string;
}

export interface DeckReadyStrings {
  subject: string;
  subjectUntitled: string;
  untitledDeck: string;
  heading: string;
  bodyAttached: string;
  bodyTrouble: string;
  disclaimerPrefix: string;
  disclaimerSuffix: string;
  cardSingular: string;
  cardPlural: string;
  textReadyPrefix: string;
  textAttached: string;
  bodyLink: string;
  linkAvailability: string;
  cta: string;
  textLinkPrefix: string;
}

export interface InactivityWarningStrings {
  subject: string;
  bodyWithConversion: string;
  bodyNoConversion: string;
  cta: string;
  followUpWithConversion: string;
  followUpNoConversion: string;
  signoff: string;
}

export interface PassEndingStrings {
  subject: string;
  title: string;
  intro: string;
  withoutPlanHeading: string;
  withoutPlan1: string;
  withoutPlan2: string;
  withoutPlan3: string;
  withPlanHeading: string;
  withPlan1: string;
  withPlan2: string;
  withPlan3: string;
  ctaIntro: string;
  cta: string;
  otherPasses: string;
  replyLine: string;
  signoff: string;
}

export interface SemesterRenewalStrings {
  subject: string;
  title: string;
  intro: string;
  renewBody: string;
  oneTime: string;
  cta: string;
  ctaNote: string;
  replyLine: string;
  signoff: string;
}

export interface AiGiftReminderStrings {
  subject: string;
  title: string;
  intro: string;
  whatFor: string;
  cta: string;
  replyLine: string;
  signoff: string;
}

export interface SubscriptionResumingSoonStrings {
  subject: string;
  heading: string;
  bodyPerMonth: string;
  bodyPerYear: string;
  bodyAtRegularPrice: string;
  nothingToDo: string;
  cancelPrefix: string;
  cancelLink: string;
  cancelSuffix: string;
  replyLine: string;
}

export interface AccountDeletionCodeStrings {
  subject: string;
  title: string;
  intro: string;
  expiry: string;
  notYou: string;
  signoff: string;
}

export interface AccountDeletedNoticeStrings {
  subject: string;
  deleted: string;
  wasYou: string;
  wasNotYou: string;
  signoff: string;
}

export interface CommercialSharedStrings {
  unsubscribe: string;
}

export interface EmailStrings {
  magicLinkLogin: MagicLinkVariantStrings;
  magicLinkReset: MagicLinkVariantStrings;
  magicLinkShared: MagicLinkSharedStrings;
  magicLinkSignInNotes: MagicLinkSignInNoteStrings;
  deckReady: DeckReadyStrings;
  inactivityWarning: InactivityWarningStrings;
  passEnding: PassEndingStrings;
  semesterPassEnding: PassEndingStrings;
  semesterRenewal: SemesterRenewalStrings;
  aiGiftReminder: AiGiftReminderStrings;
  subscriptionResumingSoon: SubscriptionResumingSoonStrings;
  accountDeletionCode: AccountDeletionCodeStrings;
  accountDeletedNotice: AccountDeletedNoticeStrings;
  commercialShared: CommercialSharedStrings;
}

export type SupportedEmailLanguage = 'en' | 'de';

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends string ? T[K] : DeepPartial<T[K]>;
};
