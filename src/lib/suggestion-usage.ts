import { spreadRefillEvents, type CountEvent } from "@/lib/real-usage";

// The demand the order suggestion sees: front-line dispense + count work-order refills + central-count shortages the
// user marked "taken without recording". Refills and shortages are spread over the days before their count, the same way
// /analysis shows real usage.

export const USAGE_WINDOW_DAYS = 60;
const RECENT_DAYS = 30;
const RECENT_WEIGHT = 0.6;
/** Below this many days the older part is too thin to carry 40% of the weight. */
const MIN_OLDER_DAYS = 14;
/** A count older than this no longer bounds the window: the item is probably not being counted any more. */
const STALE_COUNT_DAYS = 14;

export type DirectDispense = { itemId: string; date: string; qty: number };
export type ItemUsage = { dailyDemand: number; recordDays: number; spanDays: number };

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

    // What was refilled after the last work-order count is not known yet, so the window stops the day before it.
    const lastCount = itemRefills.reduce((last, event) => (event.date > last ? event.date : last), "");
    const end = lastCount && daysBetween(lastCount, today) <= STALE_COUNT_DAYS ? addDays(lastCount, -1) : today;
    const start = addDays(end, -(USAGE_WINDOW_DAYS - 1));

    const byDay = new Map<string, number>();
    const add = (date: string, qty: number) => {
      if (date >= start && date <= end) byDay.set(date, (byDay.get(date) ?? 0) + qty);
    };
    for (const row of itemDirect) add(row.date, row.qty);
    for (const events of [itemRefills, itemUnrecorded]) {
      for (const [date, cents] of spreadRefillEvents(events).get(key)?.days ?? []) add(date, cents / 100);
    }
    if (byDay.size === 0) continue;

    // Days somebody actually wrote something down (a spread fills every day, so it cannot measure this).
    const records = [...new Set([
      ...itemDirect.map((row) => row.date).filter((date) => date >= start && date <= end),
      ...[...itemRefills, ...itemUnrecorded]
        .filter((event) => event.qty > 0 && event.date >= start && event.date <= addDays(end, 1))
        .map((event) => event.date),
    ])].sort();

    const first = [...byDay.keys()].sort()[0];
    const length = daysBetween(first, end) + 1;
    const recentStart = addDays(end, -(RECENT_DAYS - 1));
    let total = 0;
    let recent = 0;
    for (const [date, qty] of byDay) {
      total += qty;
      if (date >= recentStart) recent += qty;
    }
    const olderDays = length - RECENT_DAYS;
    const dailyDemand = olderDays >= MIN_OLDER_DAYS
      ? RECENT_WEIGHT * (recent / RECENT_DAYS) + (1 - RECENT_WEIGHT) * ((total - recent) / olderDays)
      : total / length;

    result.set(key, {
      dailyDemand,
      recordDays: records.length,
      spanDays: records.length ? daysBetween(records[0], records[records.length - 1]) + 1 : 0,
    });
  }
  return result;
}
