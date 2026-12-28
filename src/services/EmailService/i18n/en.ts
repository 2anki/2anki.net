import { EmailStrings } from './types';

export const en: EmailStrings = {
  magicLinkLogin: {
    subject: 'Your 2anki login link',
    heading: 'Sign in to 2anki.net',
    description: 'Click the button below to sign in to your account.',
    cta: 'Sign in',
    text: 'Sign in to your 2anki account using this link: {{link}}',
  },
  magicLinkReset: {
    subject: 'Reset your 2anki password',
    heading: 'Reset your 2anki.net password',
    description: 'Click the button below to reset your password.',
    cta: 'Reset password',
    text: 'Reset your 2anki password using this link: {{link}}',
  },
  magicLinkShared: {
    expiry: 'This link expires in 15 minutes.',
    disclaimer:
      'Did not request this? Ignore this message. No changes will be made to your account.',
  },
  magicLinkSignInNotes: {
    google:
      'This account was created with Google and has no password. Next time, choose "Sign in with Google" or ask for another link.',
    passwordRetired:
      'If you had set a password, it stopped working when this email address was confirmed. To use a password again, choose "Forgot your password?" on the login page.',
  },
  deckReady: {
    subject: 'Your «{{filename}}» deck is ready',
    subjectUntitled: 'Your deck is ready',
    untitledDeck: 'Untitled deck',
    heading: 'Your deck is ready',
    bodyAttached:
      'Your converted deck is attached to this email. Import it into Anki to start studying.',
    bodyTrouble: 'Having trouble? Reply to this email.',
    disclaimerPrefix: 'Did not request this conversion? Contact us at ',
    disclaimerSuffix: '.',
    cardSingular: 'card',
    cardPlural: 'cards',
    textReadyPrefix: 'Your deck is ready: ',
    textAttached: '. It is attached to this email.',
    bodyLink: 'Your deck is ready to download.',
    linkAvailability:
      'On the free plan, decks are removed in the daily cleanup at {{cleanupTime}}, so download it before then. While a paid plan is active, it stays in your account.',
    cta: 'Download deck',
    textLinkPrefix: '. Download it here: ',
  },
  inactivityWarning: {
    subject: 'Your 2anki account will be deleted on {{date}}',
    bodyWithConversion:
      "We'll delete your 2anki account on {{date}} because it hasn't been used in 6 months. Your decks on 2anki go with it. Your last deck was {{deckName}}. Signing in once before then keeps your account.",
    bodyNoConversion:
      "We'll delete your 2anki account on {{date}} because it hasn't been used in 6 months. Signing in once before then keeps it.",
    cta: 'Sign in to keep your account',
    followUpWithConversion:
      "Decks you already downloaded to Anki stay in Anki. If you don't need the account anymore, there's nothing to do. Reply to this email with any questions.",
    followUpNoConversion:
      "If you don't need the account anymore, there's nothing to do. Reply to this email with any questions.",
    signoff: 'The 2anki Team',
  },
  passEnding: {
    subject: 'Your {{passLabel}} ends tomorrow',
    title: 'Your {{passLabel}} ends tomorrow',
    intro:
      'Your {{passLabel}} ends in about a day. Here is what happens to your account next, in two versions.',
    withoutPlanHeading: 'Without a plan',
    withoutPlan1: 'Tomorrow: the free limit is back. 100 cards a month.',
    withoutPlan2:
      'Next week: a lecture that comes out at 140 cards does not convert. It waits for next month, or for another pass.',
    withoutPlan3: 'Exam week: another pass, bought the night before.',
    withPlanHeading: 'With Pro',
    withPlan1: 'Tomorrow: same login, same decks, no gap. No card limit.',
    withPlan2: 'Next week: every conversion comes out whole.',
    withPlan3: 'Exam week: nothing to buy.',
    ctaIntro:
      'To get the second version, start Pro before your pass ends. Cancel any time.',
    cta: 'Start Pro',
    otherPasses:
      'Prefer another pass? The pricing page has the Day Pass, Week Pass, and Semester Pass. Pay once, nothing recurring.',
    replyLine:
      'A conversion not coming out right? Reply to this email. Alexander reads every one.',
    signoff: 'The 2anki Team',
  },
  semesterPassEnding: {
    subject: 'Renew your Semester Pass before it ends on {{endDate}}',
    title: 'Renew your Semester Pass before it ends on {{endDate}}',
    intro:
      'Your Semester Pass ends on {{endDate}}. Here is what happens to your account next, in two versions.',
    withoutPlanHeading: 'Without a renewal',
    withoutPlan1: 'After it ends: the free limit is back. 100 cards a month.',
    withoutPlan2:
      'Next week: a lecture that comes out at 140 cards does not convert. It waits for next month.',
    withoutPlan3: 'Exam week: a new pass, bought the night before.',
    withPlanHeading: 'With a renewal',
    withPlan1:
      'After it ends: the next 120 days start. Same login, same decks, no gap.',
    withPlan2: 'Next week: every conversion comes out whole.',
    withPlan3: 'Exam week: nothing to buy.',
    ctaIntro:
      'Renew before your pass ends. The button opens your account page, where you start the renewal. A renewal is a one-time payment. Nothing renews by itself.',
    cta: 'Renew Semester Pass',
    otherPasses:
      'Prefer a plan with no end date? Pro has no card limit, and you can cancel any time. Start it from the pricing page.',
    replyLine:
      'A conversion not coming out right? Reply to this email. Alexander reads every one.',
    signoff: 'The 2anki Team',
  },
  semesterRenewal: {
    subject: 'Your Semester Pass ends on {{endDate}}',
    title: 'Your Semester Pass ends on {{endDate}}',
    intro: 'Your Semester Pass ends on {{endDate}}.',
    renewBody:
      'Renew it now and the next 120 days start the moment this one ends. You lose no days, and your login and decks stay as they are.',
    oneTime: 'A renewal is a one-time payment. Nothing renews by itself.',
    cta: 'Renew Semester Pass',
    ctaNote:
      'The button opens your account page, where you can start the renewal.',
    replyLine: 'Questions about your pass? Reply to this email.',
    signoff: 'The 2anki Team',
  },
  aiGiftReminder: {
    subject: 'Your {{credits}} free AI credits end on {{endDay}}',
    title: 'Your {{credits}} free AI credits end on {{endDay}}',
    intro:
      'You still have {{credits}} free AI credits on 2anki. They end on {{endDate}}.',
    whatFor:
      'Upload notes, a PDF, or slides, and Claude writes the flashcards.',
    cta: 'Upload a file',
    replyLine: 'Questions? Reply to this email.',
    signoff: 'The 2anki Team',
  },
  subscriptionResumingSoon: {
    subject: 'Your 2anki subscription resumes on {{resumeDate}}',
    heading: 'Your subscription resumes on {{resumeDate}}',
    bodyPerMonth:
      'Your 2anki.net subscription pause ends on {{resumeDate}}. Billing resumes automatically at {{amount}} per month from that date.',
    bodyPerYear:
      'Your 2anki.net subscription pause ends on {{resumeDate}}. Billing resumes automatically at {{amount}} per year from that date.',
    bodyAtRegularPrice:
      'Your 2anki.net subscription pause ends on {{resumeDate}}. Billing resumes automatically at your regular price from that date.',
    nothingToDo:
      'Nothing to do if you want to keep going. Your decks and settings are exactly as you left them.',
    cancelPrefix: 'To cancel instead, go to your',
    cancelLink: 'account page',
    cancelSuffix:
      " before {{resumeDate}}. Cancelling during the pause ends your subscription right away, and you won't be charged again.",
    replyLine: 'Questions? Reply to this email.',
  },
  accountDeletionCode: {
    subject: 'Your 2anki account deletion code',
    title: 'Your account deletion code',
    intro: 'Use this code to confirm you want to delete your 2anki account:',
    expiry:
      'It works once and expires in 10 minutes. Deleting removes your uploads, favorites, and settings, and cancels any subscription.',
    notYou:
      "Didn't ask for this? Without the code your account stays as it is. Someone may be signed in to it. Write to support@2anki.net.",
    signoff: 'The 2anki Team',
  },
  accountDeletedNotice: {
    subject: 'Your 2anki account was deleted',
    deleted:
      'Your 2anki account was deleted from the 2anki app. Your uploads, favorites, and settings are gone, and any subscription was cancelled.',
    wasYou: 'Was this you? Then there is nothing to do.',
    wasNotYou:
      "Wasn't you? Reply to this email or write to support@2anki.net, and tell us when you last signed in.",
    signoff: 'The 2anki Team',
  },
  commercialShared: {
    unsubscribe: "Don't want emails like this? Unsubscribe",
  },
};
