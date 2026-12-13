// "น้ำยาล็อตใหม่" — ชนิดข้อมูลที่ฝั่งเซิร์ฟเวอร์ (stock-transactions.ts) ส่งกลับให้หน้าเว็บ
// ล็อตใหม่ = เลขล็อตที่ไม่เคยมีใน inventory ของรายการนั้น (ตรงตัวอักษร ภายในแผนกเดียวกัน)
// เบิกครั้งแรก = ล็อตที่ยังไม่เคยมี log การนำออกใช้ (เบิกไปหน้างาน / เบิกเติมจากใบงานนับ)
export interface NewLotNotice {
  itemId: string;
  lotNo: string;
  name: string;
}

const formatLot = (lot: NewLotNotice): string =>
  `${lot.name} (${lot.itemId}) ล็อต ${lot.lotNo}`;

/** ข้อความแจ้งรับเข้าน้ำยาล็อตใหม่ — คืน null เมื่อไม่มีรายการ */
export function formatNewLotReceivedNotice(lots: NewLotNotice[]): string | null {
  if (lots.length === 0) return null;

  const items = lots.map(formatLot).join('; ');
  return `รับเข้าน้ำยาล็อตใหม่: ${items}`;
}

/** ข้อความเตือนเบิกน้ำยาล็อตใหม่ครั้งแรก — ต้องตั้งค่าที่เครื่องตรวจก่อนใช้งาน */
export function formatFirstUseNotice(lots: NewLotNotice[]): string | null {
  if (lots.length === 0) return null;

  const items = lots.map(formatLot).join('; ');
  return `เบิกน้ำยาล็อตใหม่ครั้งแรก: ${items} — กรุณาตั้งค่าที่เครื่องตรวจก่อนใช้งาน`;
}
