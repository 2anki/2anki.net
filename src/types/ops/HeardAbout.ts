export interface HeardAboutCount {
  month: string;
  country: string | null;
  source: string | null;
  count: number;
}

export interface HeardAboutNote {
  month: string;
  country: string | null;
  source: string | null;
  detail: string;
}

export interface HeardAboutAnswersResponse {
  counts: HeardAboutCount[];
  notes: HeardAboutNote[];
  as_of: string;
}
