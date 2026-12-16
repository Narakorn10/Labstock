import { describe, expect, it } from "vitest";
import {
  canonicalizeItems,
  hashRequestPayload,
  normalizeRequestKey,
} from "./stock-request-key";
import type { StockKeyItem } from "./stock-request-key";

const R1: StockKeyItem = { itemId: "R1", lotNo: "L1", qty: 2 };
const R2: StockKeyItem = { itemId: "R2", lotNo: "L2", qty: 3 };

describe("normalizeRequestKey", () => {
  it("returns a valid key unchanged", () => {
    expect(normalizeRequestKey("abc_123-XYZ")).toBe("abc_123-XYZ");
  });

  it("trims surrounding whitespace", () => {
    expect(normalizeRequestKey("  key-1  ")).toBe("key-1");
  });

  it("accepts exactly 128 characters", () => {
    const key = "a".repeat(128);
    expect(normalizeRequestKey(key)).toBe(key);
  });

  it("rejects 129 characters", () => {
    expect(normalizeRequestKey("a".repeat(129))).toBeNull();
  });

  it("rejects disallowed characters", () => {
    expect(normalizeRequestKey("key!")).toBeNull();
    expect(normalizeRequestKey("key 1")).toBeNull();
    expect(normalizeRequestKey("key/1")).toBeNull();
    expect(normalizeRequestKey("key.1")).toBeNull();
  });

  it("rejects non-string values", () => {
    expect(normalizeRequestKey(123)).toBeNull();
    expect(normalizeRequestKey(null)).toBeNull();
    expect(normalizeRequestKey(undefined)).toBeNull();
    expect(normalizeRequestKey({ key: "abc" })).toBeNull();
  });

  it("rejects empty and whitespace-only strings", () => {
    expect(normalizeRequestKey("")).toBeNull();
    expect(normalizeRequestKey("   ")).toBeNull();
  });
});

describe("canonicalizeItems", () => {
  it("is independent of item order", () => {
    expect(canonicalizeItems([R1, R2])).toBe(canonicalizeItems([R2, R1]));
  });

  it("emits i, l, q, r in that order and normalizes fields", () => {
    expect(canonicalizeItems([{ itemId: " R1 ", lotNo: " L1 ", qty: 2 }])).toBe(
      '[{"i":"r1","l":"L1","q":2,"r":0}]',
    );
  });

  it("drops qty 0, negative, and NaN items", () => {
    expect(
      canonicalizeItems([
        { itemId: "R1", lotNo: "L1", qty: 0 },
        { itemId: "R2", lotNo: "L2", qty: -1 },
        { itemId: "R3", lotNo: "L3", qty: Number.NaN },
      ]),
    ).toBe("[]");
  });

  it("treats itemId case-insensitively", () => {
    expect(canonicalizeItems([{ itemId: "R1", lotNo: "L1", qty: 1 }])).toBe(
      canonicalizeItems([{ itemId: "r1", lotNo: "L1", qty: 1 }]),
    );
  });

  it("treats a string qty like the same number", () => {
    expect(canonicalizeItems([{ itemId: "R1", lotNo: "L1", qty: "2" }])).toBe(
      canonicalizeItems([{ itemId: "R1", lotNo: "L1", qty: 2 }]),
    );
  });

  it("treats a missing inventoryId as 0", () => {
    expect(canonicalizeItems([{ itemId: "R1", lotNo: "L1", qty: 2 }])).toBe(
      canonicalizeItems([{ itemId: "R1", lotNo: "L1", qty: 2, inventoryId: 0 }]),
    );
    expect(
      canonicalizeItems([{ itemId: "R1", lotNo: "L1", qty: 2, inventoryId: null }]),
    ).toBe(canonicalizeItems([{ itemId: "R1", lotNo: "L1", qty: 2, inventoryId: 0 }]));
  });

  it("keeps a positive integer inventoryId", () => {
    expect(
      canonicalizeItems([{ itemId: "R1", lotNo: "L1", qty: 2, inventoryId: 7 }]),
    ).toBe('[{"i":"r1","l":"L1","q":2,"r":7}]');
  });

  it("rounds qty to 6 decimals", () => {
    expect(canonicalizeItems([{ itemId: "R1", lotNo: "L1", qty: 1.23456789 }])).toBe(
      '[{"i":"r1","l":"L1","q":1.234568,"r":0}]',
    );
  });
});

describe("hashRequestPayload", () => {
  it("returns a sha256 hex digest", () => {
    expect(hashRequestPayload("dispense", [R1])).toMatch(/^[a-f0-9]{64}$/);
  });

  it("depends on the request kind", () => {
    expect(hashRequestPayload("dispense", [R1])).not.toBe(
      hashRequestPayload("receive", [R1]),
    );
  });

  it("depends on qty", () => {
    expect(hashRequestPayload("dispense", [R1])).not.toBe(
      hashRequestPayload("dispense", [{ ...R1, qty: 5 }]),
    );
  });

  it("depends on lot number", () => {
    expect(hashRequestPayload("dispense", [R1])).not.toBe(
      hashRequestPayload("dispense", [{ ...R1, lotNo: "L2" }]),
    );
  });

  it("does not depend on item order", () => {
    expect(hashRequestPayload("dispense", [R1, R2])).toBe(
      hashRequestPayload("dispense", [R2, R1]),
    );
  });
});
