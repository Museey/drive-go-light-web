import { describe, expect, it } from 'vitest';
import { billCaps, splitBill } from '@/lib/billnote-pages';

/**
 * แบ่งหน้าใบวางบิล (14 ธ.ค. 2569) — ตัวเลขความสูงวัดจากหน้าพิมพ์จริงแล้ว
 * ที่นี่ตรวจตรรกะ: ช่องเซ็นทุกหน้า · ยอดรวมหน้าสุดท้าย · ที่อยู่/หมายเหตุยาวกินที่ของรายการ
 */

const ADDR1 = 'เลขที่ 30 ซอยกรุงเทพกรีฑา 20 แขวงทับช้าง เขตสะพานสูง กรุงเทพมหานคร 10250';
const ADDR2 = 'เลขที่ 30 อาคารสาทรธานี ชั้น 12 ห้อง 1205 ซอยกรุงเทพกรีฑา 20 ถนนกรุงเทพกรีฑา แขวงทับช้าง เขตสะพานสูง กรุงเทพมหานคร 10250 (ฝ่ายบัญชีเจ้าหนี้ ติดต่อคุณสมหญิง)';
const list = (n: number) => Array.from({ length: n }, (_, i) => i + 1);

describe('จำนวนใบต่อหน้า', () => {
  it('ใบหน้าเดียวที่อยู่บรรทัดเดียวได้ 14 ใบเท่าเดิม', () => {
    expect(billCaps({ addr: ADDR1, note: '' }).last).toBe(14);
  });

  /* วัดแล้ว: ที่อยู่สองบรรทัด 14 ใบ แผ่นสูง 297.5 มม. พิมพ์ออกมาเกินแผ่น (ตัวเลขตายตัวเดิม) */
  it('ที่อยู่สองบรรทัดได้น้อยกว่าบรรทัดเดียว', () => {
    expect(billCaps({ addr: ADDR2, note: '' }).last).toBeLessThan(billCaps({ addr: ADDR1, note: '' }).last);
  });

  it('หมายเหตุยาวกินที่ของหน้าสุดท้ายเท่านั้น', () => {
    const note = Array.from({ length: 6 }, (_, i) => `หมายเหตุบรรทัดที่ ${i + 1}`).join('\n');
    const a = billCaps({ addr: ADDR1, note: '' });
    const b = billCaps({ addr: ADDR1, note });
    expect(b.last).toBeLessThan(a.last);
    expect(b.more).toBe(a.more);
  });

  it('หน้าที่มีต่อ (มีแค่ช่องเซ็น) ได้มากกว่าหน้าสุดท้าย (มียอดรวม) แต่ไม่ถึง 28 ใบแบบเดิมที่ล้นแผ่น', () => {
    const c = billCaps({ addr: ADDR1, note: '' });
    expect(c.more).toBeGreaterThan(c.last);
    expect(c.more).toBeLessThan(28);
  });
});

describe('ตัดหน้า', () => {
  const caps = billCaps({ addr: ADDR1, note: '' });

  it('ทุกใบอยู่ครบ เรียงเดิม · ไม่มีหน้าว่าง · ไม่มีหน้าเกินที่ว่าง', () => {
    for (let n = 1; n <= 150; n++) {
      const pages = splitBill(list(n), caps);
      expect(pages.flat()).toEqual(list(n));
      expect(pages.every((p) => p.length > 0)).toBe(true);
      expect(pages[pages.length - 1].length).toBeLessThanOrEqual(caps.last);
      pages.slice(0, -1).forEach((p) => expect(p.length).toBeLessThanOrEqual(caps.more));
    }
  });

  it('เกินหน้าเดียวหนึ่งใบ: หน้าแรกเต็ม หน้าสุดท้ายมีใบที่เหลือกับยอดรวม', () => {
    expect(splitBill(list(caps.last + 1), caps).map((p) => p.length)).toEqual([caps.last, 1]);
  });

  it('หมายเหตุยาวมากจนหน้าสุดท้ายไม่เหลือที่ ยังมีอย่างน้อยหนึ่งใบและจบได้', () => {
    const huge = billCaps({ addr: ADDR1, note: 'บรรทัด\n'.repeat(80) });
    expect(huge.last).toBe(1);
    expect(splitBill(list(30), huge).flat()).toHaveLength(30);
  });
});
