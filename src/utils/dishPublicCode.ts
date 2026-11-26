const prefix = 'FS-D-';

export function isDishPublicCode(value: unknown): value is string {
  return typeof value === 'string' && /^FS-D-(?!000000$)(?:\d{6}|[1-9]\d{6,})$/.test(value);
}

export function dishPublicCodeAllocator(codes: Iterable<unknown>): () => string {
  let highest = 0n;
  for (const code of codes) {
    if (!isDishPublicCode(code)) continue;
    const sequence = BigInt(code.slice(prefix.length));
    if (sequence > highest) highest = sequence;
  }
  return () => `${prefix}${(++highest).toString().padStart(6, '0')}`;
}
