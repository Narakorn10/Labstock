import type { LucideIcon } from "lucide-react";
import {
  Activity,
  ArrowDownToLine,
  ArrowUpFromLine,
  BarChart3,
  BellRing,
  ClipboardList,
  CheckCircle2,
  Database,
  HandHelping,
  History,
  LayoutDashboard,
  Package,
  PackagePlus,
  QrCode,
  ScanLine,
  Settings,
  Shield,
  ShieldCheck,
  ShoppingCart,
  UsersRound,
  Building2,
} from "lucide-react";
import { SHIPMENTS_ENABLED } from "@/lib/feature-flags";

export type MenuItem = {
  id: string;
  name: string;
  label: string;
  href: string;
  icon: LucideIcon;
};

export type NavigationGroup = {
  title: string;
  items: MenuItem[];
};

const SHIPMENT_MENU_IDS = new Set(["receive_vendor", "vendor_shipments"]);

const ALL_NAVIGATION_GROUPS: NavigationGroup[] = [
  {
    title: "Overview",
    items: [
      { id: "dashboard", name: "Inventory Overview", label: "Inventory Overview", href: "/dashboard", icon: LayoutDashboard },
      { id: "analysis", name: "Analysis (วิเคราะห์)", label: "Analysis", href: "/analysis", icon: BarChart3 },
      { id: "logs", name: "Logs (ประวัติ)", label: "History Logs", href: "/logs", icon: History },
      { id: "activity", name: "กิจกรรมผู้ใช้ (Activity)", label: "User Activity", href: "/activity", icon: Activity },
    ],
  },
  {
    title: "Operations",
    items: [
      { id: "dispense", name: "Dispense (เบิกจ่าย)", label: "Dispense", href: "/dispense", icon: HandHelping },
      { id: "receive", name: "Receive (รับเข้า)", label: "Receive Stock", href: "/receive", icon: PackagePlus },
      { id: "count", name: "Stock Count (นับ)", label: "Stock Count", href: "/count", icon: CheckCircle2 },
      { id: "count_central", name: "นับสต๊อกกลาง", label: "Central Count", href: "/count/central", icon: ClipboardList },
      { id: "lot_labels", name: "ปริ้น QR Lot", label: "Print Lot QR Labels", href: "/labels", icon: QrCode },
      { id: "borrow", name: "ระบบยืม (Borrow)", label: "Borrow System", href: "/borrow", icon: ArrowDownToLine },
      { id: "lend", name: "ระบบให้ยืม (Lend)", label: "Lend System", href: "/lend", icon: ArrowUpFromLine },
    ],
  },
  {
    title: "Lab Procurement",
    items: [
      { id: "orders", name: "ใบสั่งน้ำยา", label: "ใบสั่งน้ำยา", href: "/orders", icon: ShoppingCart },
      { id: "receive_vendor", name: "Receive from Vendor", label: "Receive from Vendor", href: "/receive/vendor", icon: Package },
    ],
  },
  {
    title: "Vendor Portal",
    items: [
      { id: "vendor_orders", name: "Vendor Orders", label: "Vendor Orders", href: "/vendor/orders", icon: ShoppingCart },
      { id: "vendor_shipments", name: "Vendor Shipments", label: "Vendor Shipments", href: "/vendor/shipments", icon: PackagePlus },
    ],
  },
  {
    title: "Management",
    items: [
      { id: "master_data", name: "Master Data", label: "Master Data", href: "/master", icon: Database },
      { id: "user_management", name: "User Management", label: "User Management", href: "/master/users", icon: Shield },
      { id: "rbac", name: "Permissions (RBAC)", label: "Permissions Management", href: "/master/permissions", icon: ShieldCheck },
    ],
  },
  {
    title: "Settings",
    items: [
      { id: "settings", name: "Settings (ตั้งค่า)", label: "System Settings", href: "/settings", icon: Settings },
      { id: "notifications", name: "Notifications", label: "Notifications", href: "/settings/notifications", icon: BellRing },
      { id: "barcodes", name: "สอนอ่านบาร์โค้ด", label: "Barcode Learning", href: "/settings/barcodes", icon: ScanLine },
      { id: "reagent_order_policies", name: "ตั้งค่านโยบายสั่งซื้อน้ำยา", label: "Reagent Order Policies", href: "/settings/reagent-orders", icon: ClipboardList },
      { id: "room_admin", name: "ห้องของฉัน (ผู้ดูแลห้อง)", label: "My Room", href: "/settings/room", icon: UsersRound },
      { id: "super_admin_rooms", name: "จัดการห้อง (Super admin)", label: "Manage Rooms", href: "/super-admin/rooms", icon: Building2 },
    ],
  },
];

export const NAVIGATION_GROUPS: NavigationGroup[] = ALL_NAVIGATION_GROUPS.map((group) => ({
  ...group,
  items: group.items.filter((item) => SHIPMENTS_ENABLED || !SHIPMENT_MENU_IDS.has(item.id)),
}));

export const ALL_MENUS = NAVIGATION_GROUPS.flatMap((group) => group.items);

export const ROLES = ["Admin", "Manager", "Operator", "User", "Vendor"] as const;

const ROLE_FALLBACK_MENUS: Record<string, string[]> = {
  Admin: ["dashboard", "master_data", "user_management", "rbac", "reagent_order_policies", "activity", "lot_labels", "room_admin"],
  Manager: ["dashboard", "master_data"],
};

export function getRoleFallbackMenus(role: string) {
  return ROLE_FALLBACK_MENUS[role] ?? ["dashboard"];
}

export function mergeMenus(primary: string[], fallback: string[]) {
  return Array.from(new Set([...primary, ...fallback]));
}

/** Menus a room admin ("ผู้ดูแลห้อง") gets on top of their role's menus. Never stored in the role permissions. */
export const ROOM_ADMIN_MENUS = ["room_admin", "reagent_order_policies", "master_data"];

/** Pure: adds the room admin menus when the user is a room admin, otherwise returns the same list. */
export function mergeRoomAdminMenus(menus: string[], isRoomAdmin: boolean) {
  return isRoomAdmin ? mergeMenus(menus, ROOM_ADMIN_MENUS) : menus;
}

/** Menus only the Super admin gets. Never stored in the role permissions; the page and its APIs check the flag again. */
export const SUPER_ADMIN_MENUS = ["super_admin_rooms"];

/** Pure: adds the Super admin menus when the user is the Super admin, otherwise returns the same list. */
export function mergeSuperAdminMenus(menus: string[], isSuperAdmin: boolean) {
  return isSuperAdmin ? mergeMenus(menus, SUPER_ADMIN_MENUS) : menus;
}
