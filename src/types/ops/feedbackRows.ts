export interface CancellationReasonCount {
  reason: string;
  count: number;
}

export interface CancellationCommentEntry {
  reason: string;
  comment: string;
  created_at: string;
}

export interface EmojiFeedbackRatingCount {
  rating: number;
  count: number;
}

export interface EmojiFeedbackCommentEntry {
  rating: number;
  comment: string;
  page: string;
  file_format: string | null;
  outcome: string | null;
  created_at: string;
}

export type HappyScoreWindowLabel = '7d' | '30d' | '90d';

export interface HappyScoreWindow {
  window: HappyScoreWindowLabel;
  love: number;
  low: number;
  n: number;
  score_pct: number | null;
  asks: number | null;
  response_rate_pct: number | null;
}
