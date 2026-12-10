import { FALLBACK_PASS_PRICES } from './payment.links';
import type { PassPriceDisplay } from '../../lib/hooks/usePassPrices';

export interface PricingFaqItem {
  question: string;
  answer: string;
  questionKey: string;
  answerKey: string;
  answerValues?: Record<string, string>;
}

export const buildPricingFaq = (
  passPrices: PassPriceDisplay
): PricingFaqItem[] => [
  {
    question: 'How many cards can I make for free?',
    answer:
      '100 cards per month with a free account. Without an account, each conversion is capped at 21 cards — drop a file and download a deck.',
    questionKey: 'faq.q1.question',
    answerKey: 'faq.q1.answer',
  },
  {
    question: 'Is there a one-time payment option?',
    answer: `Day Pass (${passPrices['24h']}) lifts the free limits for 24 hours and includes 300 AI credits. Week Pass (${passPrices['7d']}) covers 7 days with 500 credits. Semester Pass (${passPrices['120d']}) covers about 4 months with 1500 credits. Credits cover AI features like flashcards, MCQ, and photo to deck; when they run out, decks still build without AI. All are one-time payments, no subscription required.`,
    questionKey: 'faq.q2.question',
    answerKey: 'faq.q2.answer',
    answerValues: {
      dayPrice: passPrices['24h'],
      weekPrice: passPrices['7d'],
      semesterPrice: passPrices['120d'],
    },
  },
  {
    question: 'What is the Pro plan?',
    answer:
      'Pro removes the 100-card limit, adds PDF support, lets you run multiple conversions at once, and includes Anki to Notion imports of up to 10,000 notes each — all with no monthly cap. AI features run on 300 credits a month; when those run out, decks still build without AI. Pricing is on the cards above.',
    questionKey: 'faq.q3.question',
    answerKey: 'faq.q3.answer',
  },
  {
    question: 'Is there a lifetime plan?',
    answer:
      'Not anymore. Lifetime is closed to new members. If you already have Lifetime, your access and every feature stay exactly as they are. For an ongoing plan, use the Pro plan on the cards above.',
    questionKey: 'faq.q4.question',
    answerKey: 'faq.q4.answer',
  },
  {
    question: 'Can I cancel anytime?',
    answer:
      'Cancel in one click from your account — no need to email support. On a yearly plan, cancelling stops the next renewal and your access stays through the year you already paid for; unused time is not refunded. Passes are one-time, so there is nothing to cancel.',
    questionKey: 'faq.q5.question',
    answerKey: 'faq.q5.answer',
  },
  {
    question: 'How can I pay?',
    answer:
      'Checkout takes credit and debit cards issued in any country, plus Apple Pay, Google Pay, Link, and PayPal where your device and region support them. Depending on your country and plan, it also offers local methods such as Klarna, Bancontact, BLIK, EPS, Przelewy24, MobilePay, TWINT, Alipay, and WeChat Pay. Prices are in USD, and checkout can show and charge them in your local currency.',
    questionKey: 'faq.q8.question',
    answerKey: 'faq.q8.answer',
  },
  {
    question: 'Is there an app?',
    answer:
      'Yes. The 2anki app for iPhone, iPad, and Mac is free to download from the App Store, alongside the web app. It converts Markdown files, PDFs, Notion exports, CSV, OPML, and Kindle highlights on the device. The same plans apply: Day Pass, Week Pass, Semester Pass, and Pro are available as in-app purchases.',
    questionKey: 'faq.q6.question',
    answerKey: 'faq.q6.answer',
  },
  {
    question: 'What happens to my decks if I stop paying?',
    answer:
      'They stay yours. Every deck exports as a native .apkg that works in any Anki client, offline, with no lock-in.',
    questionKey: 'faq.q7.question',
    answerKey: 'faq.q7.answer',
  },
];

export const PRICING_FAQ: PricingFaqItem[] =
  buildPricingFaq(FALLBACK_PASS_PRICES);
