export function createRequestKeyHolder(
  makeKey: () => string = () => globalThis.crypto.randomUUID(),
): {
  keyFor(fingerprint: string): string;
  reset(): void;
} {
  let fingerprint: string | null = null;
  let key: string | null = null;

  return {
    keyFor(nextFingerprint: string): string {
      if (key === null || fingerprint !== nextFingerprint) {
        key = makeKey();
        fingerprint = nextFingerprint;
      }
      return key;
    },
    reset(): void {
      fingerprint = null;
      key = null;
    },
  };
}

/**
 * Text that is the same for the same cart and different when anything the server would act on changes.
 * Used with createRequestKeyHolder: same cart -> same key (a retry); edited cart -> new key.
 * Browser-safe on purpose (no node:crypto), so it is not the server-side payload hash.
 */
export function cartFingerprint(
  kind: string,
  items: Array<{ itemId?: string; lotNo?: string; inventoryId?: number | null; qty?: number | string }>
): string {
  return `${kind}|${JSON.stringify(items.map((item) => [item.itemId ?? "", item.lotNo ?? "", item.inventoryId ?? 0, Number(item.qty)]))}`;
}
