import { describe, expect, it, vi } from "vitest";
import { cartFingerprint, createRequestKeyHolder } from "./client-request-key";

describe("createRequestKeyHolder", () => {
  it("reuses the key for the same fingerprint", () => {
    const holder = createRequestKeyHolder(() => "key-a");
    expect(holder.keyFor("fp-1")).toBe("key-a");
    expect(holder.keyFor("fp-1")).toBe("key-a");
  });

  it("creates a new key when the fingerprint changes", () => {
    let n = 0;
    const holder = createRequestKeyHolder(() => `key-${++n}`);
    const first = holder.keyFor("fp-1");
    const second = holder.keyFor("fp-2");
    expect(second).not.toBe(first);
    expect(holder.keyFor("fp-2")).toBe(second);
  });

  it("creates a new key after reset", () => {
    let n = 0;
    const holder = createRequestKeyHolder(() => `key-${++n}`);
    const first = holder.keyFor("fp-1");
    holder.reset();
    const second = holder.keyFor("fp-1");
    expect(second).not.toBe(first);
  });

  it("returns and reuses a key for an empty fingerprint", () => {
    const holder = createRequestKeyHolder(() => "key-empty");
    expect(holder.keyFor("")).toBe("key-empty");
    expect(holder.keyFor("")).toBe("key-empty");
  });

  it("calls makeKey only when a key is needed", () => {
    let n = 0;
    const makeKey = vi.fn(() => `key-${++n}`);
    const holder = createRequestKeyHolder(makeKey);

    const first = holder.keyFor("fp-1");
    holder.keyFor("fp-1");
    holder.keyFor("fp-1");
    expect(makeKey).toHaveBeenCalledTimes(1);

    const second = holder.keyFor("fp-2");
    expect(makeKey).toHaveBeenCalledTimes(2);
    expect(second).not.toBe(first);

    holder.reset();
    const third = holder.keyFor("fp-2");
    expect(makeKey).toHaveBeenCalledTimes(3);
    expect(third).not.toBe(second);
    expect(new Set([first, second, third]).size).toBe(3);
  });

  it("uses globalThis.crypto.randomUUID by default", () => {
    const holder = createRequestKeyHolder();
    const first = holder.keyFor("fp-1");
    expect(typeof first).toBe("string");
    expect(first.length).toBeGreaterThan(0);
    expect(holder.keyFor("fp-2")).not.toBe(first);
  });
});

describe("cartFingerprint", () => {
  const cart = [{ itemId: "R1", lotNo: "L1", inventoryId: 3, qty: 2 }];

  it("is the same for the same cart", () => {
    expect(cartFingerprint("dispense", cart)).toBe(cartFingerprint("dispense", [{ ...cart[0] }]));
  });

  it("changes when the kind, qty, lot, row or the number of lines changes", () => {
    const base = cartFingerprint("dispense", cart);
    expect(cartFingerprint("receive", cart)).not.toBe(base);
    expect(cartFingerprint("dispense", [{ ...cart[0], qty: 3 }])).not.toBe(base);
    expect(cartFingerprint("dispense", [{ ...cart[0], lotNo: "L2" }])).not.toBe(base);
    expect(cartFingerprint("dispense", [{ ...cart[0], inventoryId: 4 }])).not.toBe(base);
    expect(cartFingerprint("dispense", [...cart, { itemId: "R2", lotNo: "L1", qty: 1 }])).not.toBe(base);
  });
});
