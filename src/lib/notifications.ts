import nodemailer from 'nodemailer';
import { messagingApi } from '@line/bot-sdk';
import { PurchaseOrder, LowStockItem, ExpiringSoonItem, WeeklyStockSummaryItem, WeeklyStockAlertPayload } from './line-flex-templates';
import { ReagentUsageInsight } from './reagent-usage-insights';
import { itemsForVendor, lineIdsPerVendor, splitRecipientsByVendor } from './vendor-notification-scope';

// For Email (Nodemailer)
const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: false,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

export async function sendEmail(to: string, subject: string, html: string): Promise<boolean> {
  if (!process.env.SMTP_USER) {
    console.warn('SMTP_USER not set, skipping email to', to);
    return false;
  }
  try {
    await transporter.sendMail({
      from: `"Lab Stock System" <${process.env.SMTP_USER}>`,
      to,
      subject,
      html,
    });
    return true;
  } catch (error) {
    console.error('Error sending email:', error);
    return false;
  }
}

/** Durable-outbox adapter: provider failures escape so retry state is persisted. */
export async function sendEmailStrict(to: string, subject: string, html: string): Promise<void> {
  if (!process.env.SMTP_USER) throw new Error("SMTP_USER is not configured");
  await transporter.sendMail({
    from: `"Lab Stock System" <${process.env.SMTP_USER}>`,
    to,
    subject,
    html,
  });
}

export type NotifyEvent =
  | 'PO_CREATED'
  | 'PO_REVIEW_REQUIRED'
  | 'PO_CONFIRMED'
  | 'PO_STATUS_UPDATED'
  | 'PO_SHIPPED'
  | 'PO_RECEIVED'
  | 'LOW_STOCK'
  | 'EXPIRING_SOON'
  | 'WEEKLY_STOCK'
  | 'WEEKLY_STOCK_ALERTS'
  | 'REORDER_RISK'
  | 'STOCK_RECEIVED'
  | 'STOCK_DISPENSED'
  | 'TEST';
export type StockActivityPayload = {
  actor: string;
  items: Array<{
    itemId: string;
    lotNo: string;
    qty: number;
    name: string;
  }>;
};

export interface NotificationSetting {
  username: string;
  email?: string | null;
  line_user_id?: string | null;
  notify_po_created?: boolean;
  notify_po_confirmed?: boolean;
  notify_po_shipped?: boolean;
  notify_po_received?: boolean;
  notify_low_stock?: boolean;
  notify_expiring_soon?: boolean;
  notify_weekly_summary?: boolean;
  notify_reorder_risk?: boolean;
}

type DbRow = Record<string, unknown>;

type NotifyPayload =
  | PurchaseOrder
  | LowStockItem[]
  | ExpiringSoonItem[]
  | WeeklyStockSummaryItem[]
  | WeeklyStockAlertPayload
  | ReagentUsageInsight[]
  | StockActivityPayload
  | Record<string, never>;

export function normalizeNotificationSettings(rows: DbRow[]): NotificationSetting[] {
  return rows.map((row) => ({
    username: String(row.username ?? ""),
    email: row.email ? String(row.email) : null,
    line_user_id: row.line_user_id ? String(row.line_user_id) : null,
    notify_po_created: row.notify_po_created === undefined ? undefined : Boolean(row.notify_po_created),
    notify_po_confirmed: row.notify_po_confirmed === undefined ? undefined : Boolean(row.notify_po_confirmed),
    notify_po_shipped: row.notify_po_shipped === undefined ? undefined : Boolean(row.notify_po_shipped),
    notify_po_received: row.notify_po_received === undefined ? undefined : Boolean(row.notify_po_received),
    notify_low_stock: row.notify_low_stock === undefined ? undefined : Boolean(row.notify_low_stock),
    notify_expiring_soon: row.notify_expiring_soon === undefined ? undefined : Boolean(row.notify_expiring_soon),
    notify_weekly_summary: row.notify_weekly_summary === undefined ? undefined : Boolean(row.notify_weekly_summary),
    notify_reorder_risk: row.notify_reorder_risk === undefined ? undefined : Boolean(row.notify_reorder_risk),
  }));
}

export function normalizePurchaseOrder(
  row: DbRow,
  items?: PurchaseOrder["items"]
): PurchaseOrder {
  return {
    id: row.id === undefined ? undefined : Number(row.id),
    po_number: String(row.po_number ?? ""),
    vendor: String(row.vendor ?? ""),
    status: String(row.status ?? ""),
    expected_date: row.expected_date ? String(row.expected_date) : null,
    items,
  };
}

/**
 * Sends LOW_STOCK / EXPIRING_SOON so staff see every item while each Vendor
 * only sees items of their own vendor. Rows must include users.role/vendor.
 */
export async function notifyUsersVendorScoped<T extends { vendor?: string }>(
  event: 'LOW_STOCK' | 'EXPIRING_SOON',
  items: T[],
  recipientRows: DbRow[]
) {
  const { staff, vendors } = splitRecipientsByVendor(recipientRows);
  const payload = (list: T[]) => list as unknown as LowStockItem[] & ExpiringSoonItem[];

  if (staff.length) await notifyUsers(event, payload(items), normalizeNotificationSettings(staff));
  const lineIdsOf = lineIdsPerVendor();
  for (const { vendor, row } of vendors) {
    const own = itemsForVendor(items, vendor);
    if (own.length) await notifyUsers(event, payload(own), normalizeNotificationSettings([row]), lineIdsOf(vendor));
  }
}

function isWeeklyStockPayload(data: NotifyPayload): data is WeeklyStockSummaryItem[] {
  return Array.isArray(data) && (data.length === 0 || "weeklyTarget" in data[0]);
}

function isPurchaseOrderPayload(data: NotifyPayload): data is PurchaseOrder {
  return !Array.isArray(data) && "po_number" in data;
}

function isWeeklyStockAlertPayload(data: NotifyPayload): data is WeeklyStockAlertPayload {
  return !Array.isArray(data) && "lowStockItems" in data && "expiringSoonItems" in data;
}

/**
 * Accounts may share one LINE ID (e.g. a person with two logins): it gets this message once. `notifiedLineIds` holds the
 * LINE IDs already served and is added to; pass one set to several calls only when they send the same message.
 * Email is still sent per account.
 */
export async function notifyUsers(
  event: NotifyEvent,
  data: NotifyPayload,
  settings: NotificationSetting[],
  notifiedLineIds: Set<string> = new Set()
) {
  console.log(`[Notification] Dispatching event: ${event} to ${settings.length} users`);
  
  for (const setting of settings) {
    let shouldNotify = false;
    switch (event) {
      case 'PO_CREATED':
      case 'PO_REVIEW_REQUIRED': shouldNotify = Boolean(setting.notify_po_created); break;
      case 'PO_CONFIRMED': shouldNotify = Boolean(setting.notify_po_confirmed); break;
      case 'PO_STATUS_UPDATED': shouldNotify = Boolean(setting.notify_po_confirmed); break;
      case 'PO_SHIPPED':   shouldNotify = Boolean(setting.notify_po_shipped);   break;
      case 'PO_RECEIVED':  shouldNotify = Boolean(setting.notify_po_received);  break;
      case 'LOW_STOCK':    shouldNotify = Boolean(setting.notify_low_stock);    break;
      case 'EXPIRING_SOON': shouldNotify = Boolean(setting.notify_expiring_soon); break;
      case 'WEEKLY_STOCK': shouldNotify = Boolean(setting.notify_weekly_summary); break;
      case 'WEEKLY_STOCK_ALERTS': shouldNotify = Boolean(setting.notify_weekly_summary); break;
      case 'REORDER_RISK': shouldNotify = Boolean(setting.notify_reorder_risk); break;
      case 'TEST':         shouldNotify = true;                        break;
    }

    if (!shouldNotify) continue;

    // Send LINE Push
    if (setting.line_user_id && !notifiedLineIds.has(setting.line_user_id)) {
      notifiedLineIds.add(setting.line_user_id);
      try {
        const { pushPONotification, pushLowStockAlert, pushExpiringSoonAlert, pushWeeklyStockSummary, pushWeeklyStockAlerts, sendLinePush } = await import('./line-bot');
        const { generatePOStatusTemplate } = await import('./line-flex-templates');

        if (event === 'TEST') {
          await sendLinePush(setting.line_user_id, [{ type: 'text', text: '🔔 นี่คือข้อความทดสอบจากระบบ LabStock ค่ะ! หากคุณเห็นข้อความนี้ แสดงว่าการตั้งค่า LINE User ID ของคุณถูกต้องแล้ว 🎉' }]);
        } else if (event === 'PO_CREATED' || event === 'PO_REVIEW_REQUIRED') {
          await pushPONotification(setting.line_user_id, data as PurchaseOrder);
        } else if (event === 'LOW_STOCK') {
          await pushLowStockAlert(setting.line_user_id, data as LowStockItem[]);
        } else if (event === 'EXPIRING_SOON') {
          await pushExpiringSoonAlert(setting.line_user_id, data as ExpiringSoonItem[]);
        } else if (event === 'WEEKLY_STOCK' && isWeeklyStockPayload(data)) {
          const vendors = new Set(data.map((item) => item.vendor));
          const vendor = vendors.size === 1 ? data[0]?.vendor || setting.username : "ภาพรวมสต็อก";
          await pushWeeklyStockSummary(setting.line_user_id, vendor, data);
        } else if (event === 'WEEKLY_STOCK_ALERTS' && isWeeklyStockAlertPayload(data)) {
          await pushWeeklyStockAlerts(setting.line_user_id, data);
        } else if (event === 'REORDER_RISK') {
          const items = data as ReagentUsageInsight[];
          const lines = items.slice(0, 8).map((item) => {
            const days = item.daysUntilMin === null ? 'ข้อมูลไม่พอ' : `${Math.ceil(item.daysUntilMin)} วัน`;
            return `• ${item.name}: ${item.status === 'critical' ? 'วิกฤต' : 'ควรสั่ง'} (เหลือ ${days}, แนะนำ ${Math.ceil(item.recommendedOrderQty)} ${item.unit})`;
          });
          await sendLinePush(setting.line_user_id, [{ type: 'text', text: `📦 สรุปความเสี่ยงจัดซื้อน้ำยา\n${lines.join('\n')}` }]);
        } else if (isPurchaseOrderPayload(data)) {
          const { messagingApi } = await import('@line/bot-sdk');
          const lineClient = new messagingApi.MessagingApiClient({
            channelAccessToken: process.env.LINE_CHANNEL_ACCESS_TOKEN || 'DUMMY_TOKEN',
          });
          const msg = generatePOStatusTemplate(data);
          await lineClient.pushMessage({ to: setting.line_user_id, messages: [msg as messagingApi.Message] });
        }
      } catch (err) {
        console.error(`[Notification] LINE Error for user ${setting.username}:`, err);
      }
    }

    // Send Email
    if (setting.email) {
      try {
        let subject = '';
        let html = '';

        if (event === 'TEST') {
          subject = 'Test Notification from LabStock';
          html = '<h3>Hello!</h3><p>This is a test email from your Lab Stock System. If you receive this, your email settings are working correctly.</p>';
        } else if (event === 'PO_CREATED') {
          subject = `New Purchase Order: ${(data as PurchaseOrder).po_number}`;
          html = `<h3>A new purchase order has been created</h3><p>PO Number: ${(data as PurchaseOrder).po_number}</p><p>Vendor: ${(data as PurchaseOrder).vendor}</p>`;
        } else if (event === 'PO_REVIEW_REQUIRED') {
          subject = `Purchase order needs Lab review: ${(data as PurchaseOrder).po_number}`;
          html = `<h3>Vendor submitted or revised a purchase-order list for Lab review</h3><p>PO Number: ${(data as PurchaseOrder).po_number}</p><p>Status: ${(data as PurchaseOrder).status}</p>`;
        } else if (event === 'PO_CONFIRMED') {
          subject = `PO Confirmed: ${(data as PurchaseOrder).po_number}`;
          html = `<h3>Purchase order confirmed by vendor</h3><p>PO Number: ${(data as PurchaseOrder).po_number}</p>`;
        } else if (event === 'PO_SHIPPED') {
          subject = `PO Shipped: ${(data as PurchaseOrder).po_number}`;
          html = `<h3>Your order has been shipped</h3><p>PO Number: ${(data as PurchaseOrder).po_number}</p>`;
        } else if (event === 'PO_RECEIVED') {
          subject = `PO Received: ${(data as PurchaseOrder).po_number}`;
          html = `<h3>Order received into stock</h3><p>PO Number: ${(data as PurchaseOrder).po_number}</p>`;
        } else if (event === 'LOW_STOCK') {
          subject = `Low Stock Alert`;
          const items = data as LowStockItem[];
          html = `<h3>The following items are low in stock:</h3><ul>${items.map(i => `<li>${i.name}: ${i.quantity} ${i.unit} (Min: ${i.minThreshold})</li>`).join('')}</ul>`;
        } else if (event === 'EXPIRING_SOON') {
          subject = 'Expiring Soon Alert';
          const items = data as ExpiringSoonItem[];
          html = `<h3>The following lots will expire within 30 days:</h3><ul>${items.map((item) => `<li>${item.name} (Lot ${item.lotNo}) expires on ${item.expDate} and has ${item.quantity} ${item.unit} remaining.</li>`).join('')}</ul>`;
        } else if (event === 'WEEKLY_STOCK') {
          subject = 'Weekly Stock Summary';
          const items = data as WeeklyStockSummaryItem[];
          html = `<h3>Weekly stock summary</h3><ul>${items.map((item) => `<li>${item.name}: ${item.quantity} ${item.unit} remaining (weekly target ${item.weeklyTarget})</li>`).join('')}</ul>`;
        } else if (event === 'WEEKLY_STOCK_ALERTS' && isWeeklyStockAlertPayload(data)) {
          subject = 'Weekly stock risk summary';
          html = `<h3>Weekly stock risk summary</h3><p>Low stock: ${data.lowStockItems.length} items</p><p>Expiring within 30 days: ${data.expiringSoonItems.length} lots</p>`;
        } else if (event === 'REORDER_RISK') {
          const items = data as ReagentUsageInsight[];
          subject = 'Reagent reorder risk';
          html = `<h3>Reagent reorder risk</h3><ul>${items.map((item) => `<li>${item.name}: ${item.status}, recommended order ${Math.ceil(item.recommendedOrderQty)} ${item.unit}</li>`).join('')}</ul>`;
        } else if (event === 'PO_STATUS_UPDATED') {
          subject = `Purchase order status updated: ${(data as PurchaseOrder).po_number}`;
          html = `<h3>Purchase order status updated</h3><p>PO Number: ${(data as PurchaseOrder).po_number}</p><p>Status: ${(data as PurchaseOrder).status}</p>`;
        } else {
          subject = `PO Status Update: ${isPurchaseOrderPayload(data) ? data.po_number : ''}`;
          html = `<h3>Order status updated</h3><p>Status: ${event}</p>`;
        }

        await sendEmail(setting.email, subject, html);
      } catch (err) {
        console.error(`[Notification] Email Error for user ${setting.username}:`, err);
      }
    }
  }
}
