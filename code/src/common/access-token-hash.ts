import { createHash } from 'node:crypto';

export function accessTokenHash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}
