export function ownValue<V>(
  table: Readonly<Record<string, V>>,
  key: string
): V | undefined {
  return Object.hasOwn(table, key) ? table[key] : undefined;
}
