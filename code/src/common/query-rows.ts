// The PostgreSQL driver can return UPDATE rows as [rows, affected].
export function queryRows<T>(result: unknown): T[] {
  if (Array.isArray(result) && Array.isArray(result[0])) return result[0] as T[];
  return Array.isArray(result) ? (result as T[]) : [];
}
