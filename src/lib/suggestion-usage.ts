import { spreadRefillEvents, type CountEvent } from "@/lib/real-usage";

// The demand the order suggestion sees: front-line dispense + count work-order refills + central-count shortages the
// user marked "taken without recording". Refills and shortages are spread over the days before their count, the same way
// /analysis shows real usage. Each source is averaged over its own window, so a source that is not known yet for the
// latest days never waters down the others.

export const USAGE_WINDOW_DAYS = 60;
const RECENT_DAYS = 30;
const RECENT_WEIGHT = 0.6;
/** Below this many days the older part is too thin to carry 40% of the weight. */
const MIN_OLDER_DAYS = 14;
/** Fewest days any source is divided by, so one entry is never read as a daily rate. */
const MIN_AVERAGING_DAYS = 21;

export type DirectDispense = { itemId: string; date: string; qty: number };
export type ItemUsage = {
  dailyDemand: number;
  recordDays: number;
  spanDays: number;
  /** True when the item has refills that are all too old to use, so the rest may understate its usage. */
  stale: boolean;
};

export type UsageInput = {
  /** Thai calendar day, YYYY-MM-DD */
  today: string;
  direct: DirectDispense[];
  refills: CountEvent[];
  unrecorded: CountEvent[];
};

const DAY_MS = 86_400_000;
const addDays = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY_MS).toISOString().slice(0, 10);
const daysBetween = (from: string, to: string) => Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS);
const keyOf = (itemId: string) => String(itemId).toLowerCase();

function groupByItem<T extends { itemId: string }>(rows: T[]) {
  const map = new Map<string, T[]>();
  for (const row of rows) {
    const list = map.get(keyOf(row.itemId));
    if (list) list.push(row);
    else map.set(keyOf(row.itemId), [row]);
  }
  return map;
}

type Source = { byDay: Map<string, number>; start: string; end: string };

function windowEnding(end: string): Source {
  return { byDay: new Map(), start: addDays(end, -(USAGE_WINDOW_DAYS - 1)), end };
}

function add(source: Source, date: string, qty: number) {
  if (date >= source.start && date <= source.end) source.byDay.set(date, (source.byDay.get(date) ?? 0) + qty);
}

/** Boxes a day of one source, averaged from `first` (or its own first day of data) to the end of its window. */
function dailyRate({ byDay, end }: Source, first?: string) {
  if (byDay.size === 0) return 0;
  const length = daysBetween(first ?? [...byDay.keys()].sort()[0], end) + 1;
  const recentStart = addDays(end, -(RECENT_DAYS - 1));
  let total = 0;
  let recent = 0;
  for (const [date, qty] of byDay) {
    total += qty;
    if (date >= recentStart) recent += qty;
  }
  const olderDays = length - RECENT_DAYS;
  return olderDays >= MIN_OLDER_DAYS
    ? RECENT_WEIGHT * (recent / RECENT_DAYS) + (1 - RECENT_WEIGHT) * ((total - recent) / olderDays)
    : total / Math.max(length, MIN_AVERAGING_DAYS);
}

/** A count spreads over the days before it, so its window stops the day before the latest count. */
function spreadSource(key: string, events: CountEvent[], today: string): Source {
  const lastCount = events.reduce((last, event) => (event.date > last ? event.date : last), "");
  const source = windowEnding(lastCount ? addDays(lastCount, -1) : today);
  // Nothing counted within the window: what was refilled back then no longer describes today.
  if (!lastCount || daysBetween(lastCount, today) >= USAGE_WINDOW_DAYS) return source;
  for (const [date, cents] of spreadRefillEvents(events).get(key)?.days ?? []) add(source, date, cents / 100);
  return source;
}

export function summarizeUsage({ today, direct, refills, unrecorded }: UsageInput): Map<string, ItemUsage> {
  const past = (events: CountEvent[]) => events.filter((event) => event.date && event.date <= today);
  const directByItem = groupByItem(direct.filter((row) => row.date <= today && row.qty > 0));
  const refillByItem = groupByItem(past(refills));
  const unrecordedByItem = groupByItem(past(unrecorded));
  const result = new Map<string, ItemUsage>();

  for (const key of new Set([...directByItem.keys(), ...refillByItem.keys(), ...unrecordedByItem.keys()])) {
    const itemDirect = directByItem.get(key) ?? [];
    const itemRefills = refillByItem.get(key) ?? [];
    const itemUnrecorded = unrecordedByItem.get(key) ?? [];

    const dispensed = windowEnding(today);
    for (const row of itemDirect) add(dispensed, row.date, row.qty);
    const refilled = spreadSource(key, itemRefills, today);
    const shortages = spreadSource(key, itemUnrecorded, today);
    if (!dispensed.byDay.size && !refilled.byDay.size && !shortages.byDay.size) continue;

    // Direct dispense is divided by the whole time the item has been observed, not only since its first dispense.
    const firstSeen = [dispensed, refilled, shortages]
      .flatMap((source) => [...source.byDay.keys()])
      .filter((date) => date >= dispensed.start)
      .sort()[0];
    // A count that needed nothing is evidence of no usage, so refills are averaged from the first count in the window.
    const firstRefill = [...refilled.byDay.keys(), ...itemRefills.map((event) => event.date)]
      .filter((date) => date >= refilled.start && date <= refilled.end)
      .sort()[0];
    const dailyDemand = dailyRate(dispensed, firstSeen) + dailyRate(refilled, firstRefill) + dailyRate(shortages);
    const stale = !refilled.byDay.size && itemRefills.some((event) => event.qty > 0);

    // Days somebody actually wrote something down (a spread fills every day, so it cannot measure this).
    const counted = (events: CountEvent[], source: Source) => events
      .filter((event) => event.qty > 0 && event.date >= source.start && event.date <= addDays(source.end, 1))
      .map((event) => event.date);
    const records = [...new Set([
      ...dispensed.byDay.keys(),
      ...counted(itemRefills, refilled),
      ...counted(itemUnrecorded, shortages),
    ])].sort();

    result.set(key, {
      dailyDemand,
      recordDays: records.length,
      spanDays: records.length ? daysBetween(records[0], records[records.length - 1]) + 1 : 0,
      stale,
    });
  }
  return result;
}
