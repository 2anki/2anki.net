export function ownValue<V>(
  table: Readonly<Record<string, V>>,
  key: string
): V | undefined {
  return Object.prototype.hasOwnProperty.call(table, key)
    ? table[key]
    : undefined;
}
