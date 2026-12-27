import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  line: [] as Array<{ to: string; itemIds: string[] }>,
  mail: [] as string[],
}));

// notifyUsers destructures all of these from the module, and a vitest factory mock throws on an export it does not define.
vi.mock("@/lib/line-bot", () => {
  const record = async (to: string, items: Array<{ itemId: string }>) => {
    mocks.line.push({ to, itemIds: items.map((item) => item.itemId) });
  };
  return {
    sendLinePush: vi.fn(),
    pushPONotification: vi.fn(),
    pushLowStockAlert: record,
    pushExpiringSoonAlert: record,
    pushWeeklyStockSummary: vi.fn(),
    pushWeeklyStockAlerts: vi.fn(),
  };
});
vi.mock("nodemailer", () => ({
  default: { createTransport: () => ({ sendMail: async ({ to }: { to: string }) => { mocks.mail.push(to); } }) },
}));

import { notifyUsers, notifyUsersVendorScoped } from "./notifications";

const item = (itemId: string, vendor: string) => ({ itemId, name: itemId, quantity: 1, minThreshold: 2, unit: "SET", vendor });
const items = [item("P-1", "PCL"), item("R-1", "Roch")];
const account = (username: string, line: string | null, extra: Record<string, unknown> = {}) => ({
  username, line_user_id: line, email: null, notify_low_stock: true, notify_expiring_soon: true, role: "Manager", vendor: "", ...extra,
});
const vendorAccount = (username: string, line: string, vendor: string) => account(username, line, { role: "Vendor", vendor });

beforeEach(() => {
  mocks.line.length = 0;
  mocks.mail.length = 0;
  vi.stubEnv("SMTP_USER", "test@example.com");
  vi.spyOn(console, "log").mockImplementation(() => undefined);
});

describe("one LINE message per LINE ID", () => {
  it("two staff accounts with the same LINE ID get one message", async () => {
    await notifyUsersVendorScoped("LOW_STOCK", items, [account("admin", "U1"), account("5783", "U1")]);
    expect(mocks.line).toEqual([{ to: "U1", itemIds: ["P-1", "R-1"] }]);
  });

  it("different LINE IDs still get one each", async () => {
    await notifyUsersVendorScoped("LOW_STOCK", items, [account("a", "U1"), account("b", "U2")]);
    expect(mocks.line.map((message) => message.to)).toEqual(["U1", "U2"]);
  });

  it("an account that turned the alert off does not use up the LINE ID", async () => {
    await notifyUsers("LOW_STOCK", items, [account("off", "U1", { notify_low_stock: false }), account("on", "U1")]);
    expect(mocks.line).toHaveLength(1);
  });

  it("each event is sent again: nothing is remembered between calls", async () => {
    const staff = [account("admin", "U1"), account("5783", "U1")];
    await notifyUsersVendorScoped("LOW_STOCK", items, staff);
    await notifyUsersVendorScoped("LOW_STOCK", items, staff);
    expect(mocks.line).toHaveLength(2);
  });

  it("email is still sent to every account that shares a LINE ID", async () => {
    await notifyUsers("LOW_STOCK", items, [account("a", "U1", { email: "a@x.test" }), account("b", "U1", { email: "b@x.test" })]);
    expect(mocks.line).toHaveLength(1);
    expect(mocks.mail).toEqual(["a@x.test", "b@x.test"]);
  });
});

describe("shared LINE IDs and vendor scope", () => {
  // The staff text shows only the first 15 items, so it cannot stand in for the vendor's own message.
  it("a Vendor sharing a staff LINE ID keeps its own message", async () => {
    await notifyUsersVendorScoped("EXPIRING_SOON", items, [vendorAccount("pcl", "U1", "PCL"), account("admin", "U1")]);
    expect(mocks.line).toEqual([{ to: "U1", itemIds: ["P-1", "R-1"] }, { to: "U1", itemIds: ["P-1"] }]);
  });

  it("a Vendor still gets its items when the staff account sharing the LINE ID has the alert off", async () => {
    await notifyUsersVendorScoped("LOW_STOCK", items, [account("admin", "U1", { notify_low_stock: false }), vendorAccount("pcl", "U1", "PCL")]);
    expect(mocks.line).toEqual([{ to: "U1", itemIds: ["P-1"] }]);
  });

  it("two companies sharing a LINE ID each keep their own message", async () => {
    await notifyUsersVendorScoped("LOW_STOCK", items, [vendorAccount("pcl", "U1", "PCL"), vendorAccount("roch", "U1", "Roch")]);
    expect(mocks.line).toEqual([{ to: "U1", itemIds: ["P-1"] }, { to: "U1", itemIds: ["R-1"] }]);
  });

  it("two accounts of one company sharing a LINE ID get one message", async () => {
    await notifyUsersVendorScoped("LOW_STOCK", items, [vendorAccount("pcl1", "U1", "PCL"), vendorAccount("pcl2", "U1", "PCL")]);
    expect(mocks.line).toEqual([{ to: "U1", itemIds: ["P-1"] }]);
  });
});
