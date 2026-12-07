// What a checkout started from a connector arrival sends along, so a cancelled
// checkout comes back to the same page and the purchase keeps its labels.
export interface ConnectorCheckoutLabels {
  k?: string;
  a?: string;
  held_until?: string;
}
