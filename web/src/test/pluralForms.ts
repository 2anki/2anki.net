const COUNTS_COPY_CAN_SHOW = Array.from({ length: 201 }, (_, count) => count);

export function pluralFormsFor(language: string): string[] {
  const rules = new Intl.PluralRules(language);
  const reachable = new Set(
    COUNTS_COPY_CAN_SHOW.map((count) => rules.select(count))
  );
  return rules
    .resolvedOptions()
    .pluralCategories.filter(
      (category) => category === 'other' || reachable.has(category)
    );
}
