export type ConversionEventName =
  | 'upload_started'
  | 'deck_downloaded'
  | 'make_another_deck_clicked'
  | 'print_started'
  | 'print_downloaded'
  | 'apkg_csv_started'
  | 'apkg_csv_downloaded';

interface AnalyticsWindow {
  hj?: (...args: unknown[]) => void;
  gtag?: (...args: unknown[]) => void;
}

export function fireAnalyticsEvent(name: ConversionEventName): void {
  const w = globalThis as AnalyticsWindow;
  w.hj?.('event', name);
  w.gtag?.('event', name);
}
