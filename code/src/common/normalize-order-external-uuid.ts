export function normalizeOrderExternalUuid(value: string): string {
  const code = value.trim().toUpperCase();
  return code.length === 8 ? `${code.slice(0, 4)}-${code.slice(4)}` : code;
}
