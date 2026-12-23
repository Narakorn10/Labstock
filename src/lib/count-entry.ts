// Entry helpers of the bench count page: what is shown (machine, then type) and how a number is typed.

export const OTHER = "อื่นๆ";
const MAX_COUNT = 9999;

export type GroupItem = { itemId: string; machineType: string; reagentType: string };
export type Group = { key: string; counted: number; total: number };

const keyOf = (value: string | null | undefined) => value?.trim() || OTHER;

/** count: counted for a refill lately. dispense: taken during work, so it does not belong in the count round. */
export function splitByUse<T extends { itemId: string }>(items: T[], recentlyCounted: string[]): { count: T[]; dispense: T[] } {
  const recent = new Set(recentlyCounted.map((id) => id.toLowerCase()));
  return {
    count: items.filter((item) => recent.has(item.itemId.toLowerCase())),
    dispense: items.filter((item) => !recent.has(item.itemId.toLowerCase())),
  };
}

export function groupBy<T extends { itemId: string }>(items: T[], key: (item: T) => string, counted: ReadonlySet<string>): Group[] {
  const groups = new Map<string, Group>();
  for (const item of items) {
    const group = groups.get(key(item)) ?? { key: key(item), counted: 0, total: 0 };
    group.total += 1;
    if (counted.has(item.itemId)) group.counted += 1;
    groups.set(group.key, group);
  }
  return [...groups.values()].sort((a, b) => b.total - a.total || a.key.localeCompare(b.key));
}

export const machineGroups = (items: GroupItem[], counted: ReadonlySet<string>) => groupBy(items, (item) => keyOf(item.machineType), counted);

/** Types found in the chosen machines (no machine chosen = all of them). */
export const typeGroups = (items: GroupItem[], machines: string[], counted: ReadonlySet<string>) =>
  groupBy(items.filter((item) => inGroup(item, machines, [])), (item) => keyOf(item.reagentType), counted);

/** Matches any chosen machine and any chosen type. An empty choice means all. */
export function inGroup(item: GroupItem, machines: string[], types: string[]): boolean {
  return (!machines.length || machines.includes(keyOf(item.machineType))) && (!types.length || types.includes(keyOf(item.reagentType)));
}

export const toggle = (selected: string[], key: string) => selected.includes(key) ? selected.filter((other) => other !== key) : [...selected, key];

export const keepAvailable = (selected: string[], groups: Group[]) => selected.filter((key) => groups.some((group) => group.key === key));

/** null means "not a count": decimals, signs, a barcode scanned into the box. */
export function parseCountInput(raw: string): number | "" | null {
  if (raw === "") return "";
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  return value <= MAX_COUNT ? value : null;
}

/**
 * What the box shows and what it counts for. A bad entry stays visible and counts as nothing: rejecting single keys
 * would turn "2.5" into 25 and a scanned barcode into its first digits.
 */
export function typeCount(text: string): { text: string; actual: number | ""; invalid: boolean } {
  const value = parseCountInput(text);
  return { text, actual: value ?? "", invalid: value === null };
}

export function stepCount(actual: number | "", delta: 1 | -1): number {
  return Math.min(MAX_COUNT, Math.max(0, (actual === "" ? 0 : actual) + delta));
}

/** The next uncounted id after currentId, wrapping to the top; null when nothing else is left. */
export function nextPendingId(ids: string[], currentId: string, counted: ReadonlySet<string>): string | null {
  const start = ids.indexOf(currentId);
  const order = [...ids.slice(start + 1), ...ids.slice(0, Math.max(start, 0))];
  return order.find((id) => !counted.has(id)) ?? null;
}
