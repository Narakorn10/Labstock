import { describe, expect, it } from 'vitest';

import {
  formatFirstUseNotice,
  formatNewLotReceivedNotice,
  type NewLotNotice,
} from './new-lot-notice';

const lot = (name: string, itemId: string, lotNo: string): NewLotNotice => ({
  name,
  itemId,
  lotNo,
});

describe('formatNewLotReceivedNotice', () => {
  it('คืน null เมื่อ lots ว่าง', () => {
    expect(formatNewLotReceivedNotice([])).toBeNull();
  });

  it('จัดรูปแบบรายการเดียว', () => {
    expect(
      formatNewLotReceivedNotice([lot('น้ำยา A', 'ITEM-1', 'LOT-01')]),
    ).toBe('รับเข้าน้ำยาล็อตใหม่: น้ำยา A (ITEM-1) ล็อต LOT-01');
  });

  it('คั่นหลายรายการด้วย "; "', () => {
    const text = formatNewLotReceivedNotice([
      lot('น้ำยา A', 'ITEM-1', 'LOT-01'),
      lot('น้ำยา B', 'ITEM-2', 'LOT-02'),
    ]);

    expect(text).toBe(
      'รับเข้าน้ำยาล็อตใหม่: น้ำยา A (ITEM-1) ล็อต LOT-01; น้ำยา B (ITEM-2) ล็อต LOT-02',
    );
  });
});

describe('formatFirstUseNotice', () => {
  it('คืน null เมื่อ lots ว่าง', () => {
    expect(formatFirstUseNotice([])).toBeNull();
  });

  it('จัดรูปแบบรายการเดียวพร้อมคำเตือนเครื่องตรวจ', () => {
    const text = formatFirstUseNotice([lot('น้ำยา A', 'ITEM-1', 'LOT-01')]);

    expect(text).toBe(
      'เบิกน้ำยาล็อตใหม่ครั้งแรก: น้ำยา A (ITEM-1) ล็อต LOT-01 — กรุณาตั้งค่าที่เครื่องตรวจก่อนใช้งาน',
    );
    expect(text).toContain('เครื่องตรวจ');
  });

  it('คั่นหลายรายการด้วย "; " และปิดท้ายด้วยคำเตือน', () => {
    const text = formatFirstUseNotice([
      lot('น้ำยา A', 'ITEM-1', 'LOT-01'),
      lot('น้ำยา B', 'ITEM-2', 'LOT-02'),
    ]);

    expect(text).toContain(
      'น้ำยา A (ITEM-1) ล็อต LOT-01; น้ำยา B (ITEM-2) ล็อต LOT-02',
    );
    expect(text).toContain('เครื่องตรวจ');
  });
});
