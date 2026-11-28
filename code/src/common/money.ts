export function moneyMinor(value: string): bigint {
  if (!/^(0|[1-9]\d*)\.\d{2}$/.test(value)) throw new Error('Invalid decimal amount');
  return BigInt(value.replace('.', ''));
}

export function moneyString(value: bigint): string {
  if (value < 0n) throw new Error('Negative amount');
  return (value / 100n).toString() + '.' + (value % 100n).toString().padStart(2, '0');
}
