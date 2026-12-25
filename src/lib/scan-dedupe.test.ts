import { describe, expect, it } from "vitest";
import { createScanDedupe } from "./scan-dedupe";

describe("scan dedupe", () => {
  it("counts the first scan of a code", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("R-001", 0)).toBe(true);
  });

  it("does not count the same code inside the quiet window", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("R-001", 0)).toBe(true);
    expect(dedupe.accept("R-001", 599)).toBe(false);
  });

  it("counts again at exactly the quiet boundary", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("R-001", 0)).toBe(true);
    expect(dedupe.accept("R-001", 600)).toBe(true);
  });

  it("counts a bottle held in frame for 5s only once", () => {
    const dedupe = createScanDedupe();
    let counted = 0;
    for (let t = 0; t <= 5000; t += 100) {
      if (dedupe.accept("R-001", t)) counted += 1;
    }
    expect(counted).toBe(1);
  });

  it("counts again once the code has been gone longer than quietMs", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("R-001", 0)).toBe(true);
    expect(dedupe.accept("R-001", 700)).toBe(true);
  });

  it("counts two codes read alternately only once each", () => {
    const dedupe = createScanDedupe();
    const results = ["A", "B", "A", "B", "A"].map((code, i) => dedupe.accept(code, i * 100));
    expect(results).toEqual([true, true, false, false, false]);
  });

  it("counts different codes read at the same moment", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("R-001", 0)).toBe(true);
    expect(dedupe.accept("R-002", 0)).toBe(true);
    expect(dedupe.accept("R-003", 0)).toBe(true);
  });

  it("ignores empty and whitespace-only codes", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("", 0)).toBe(false);
    expect(dedupe.accept("   ", 0)).toBe(false);
    expect(dedupe.accept("\t\n", 5000)).toBe(false);
  });

  it("trims codes before comparing", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("  R-001 ", 0)).toBe(true);
    expect(dedupe.accept("R-001", 100)).toBe(false);
  });

  it("forgets everything on reset", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("R-001", 0)).toBe(true);
    expect(dedupe.accept("R-001", 100)).toBe(false);
    dedupe.reset();
    expect(dedupe.accept("R-001", 100)).toBe(true);
  });

  it("honours a custom quietMs", () => {
    const dedupe = createScanDedupe({ quietMs: 3000 });
    expect(dedupe.accept("R-001", 0)).toBe(true);
    expect(dedupe.accept("R-001", 2500)).toBe(false);
    expect(dedupe.accept("R-001", 5500)).toBe(true);
  });

  it("drops old entries without breaking codes still in use", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("LIVE", 0)).toBe(true);

    // Push past the prune threshold while LIVE is still inside its quiet window.
    for (let i = 0; i < 80; i += 1) dedupe.accept(`CODE-${i}`, 100 + i);

    expect(dedupe.accept("LIVE", 200)).toBe(false);
    expect(dedupe.accept("CODE-79", 300)).toBe(false);
  });

  it("counts long-gone codes again after stale entries are pruned", () => {
    const dedupe = createScanDedupe();
    for (let i = 0; i < 80; i += 1) dedupe.accept(`CODE-${i}`, 0);

    // Well past the 60s prune age: every code counts as a new scan again.
    expect(dedupe.accept("CODE-0", 61_000)).toBe(true);
    expect(dedupe.accept("CODE-1", 61_000)).toBe(true);
    expect(dedupe.accept("CODE-1", 61_100)).toBe(false);
  });

  it("keeps accepting brand-new codes after many scans", () => {
    const dedupe = createScanDedupe();
    for (let i = 0; i < 500; i += 1) {
      expect(dedupe.accept(`CODE-${i}`, i * 2000)).toBe(true);
    }
  });
});

describe("scan dedupe check (duplicate hint)", () => {
  it("reports accept, then quiet duplicates, then one hint after the hint delay", () => {
    const dedupe = createScanDedupe({ quietMs: 1200, hintAfterMs: 800 });
    expect(dedupe.check("R-001", 0)).toBe("accept");
    expect(dedupe.check("R-001", 100)).toBe("duplicate");
    expect(dedupe.check("R-001", 799)).toBe("duplicate");
    expect(dedupe.check("R-001", 800)).toBe("duplicate-hint");
    // Bottle kept in frame: read every 100 ms, never another hint, never counted.
    for (let t = 900; t <= 5000; t += 100) {
      expect(dedupe.check("R-001", t)).toBe("duplicate");
    }
  });

  it("hints again for the next bottle after a new accept", () => {
    const dedupe = createScanDedupe({ quietMs: 1200, hintAfterMs: 800 });
    dedupe.check("R-001", 0);
    expect(dedupe.check("R-001", 800)).toBe("duplicate-hint");
    expect(dedupe.check("R-001", 3000)).toBe("accept");
    expect(dedupe.check("R-001", 3100)).toBe("duplicate");
    expect(dedupe.check("R-001", 3800)).toBe("duplicate-hint");
  });

  it("reports empty codes", () => {
    expect(createScanDedupe().check("  ", 0)).toBe("empty");
  });

  it("keeps accept() in step with check()", () => {
    const dedupe = createScanDedupe();
    expect(dedupe.accept("R-001", 0)).toBe(true);
    expect(dedupe.check("R-001", 100)).toBe("duplicate");
  });
});

describe("scan dedupe default window", () => {
  it("counts the next same-lot bottle 0.7 s after the previous one left the frame", () => {
    const dedupe = createScanDedupe();
    // bottle 1 held in frame, read every 100 ms
    expect(dedupe.accept("LOT-1", 0)).toBe(true);
    for (let t = 100; t <= 1000; t += 100) expect(dedupe.accept("LOT-1", t)).toBe(false);
    // bottle swapped: no reads for 700 ms, then the same barcode again
    expect(dedupe.accept("LOT-1", 1700)).toBe(true);
  });
});
