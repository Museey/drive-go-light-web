import { describe, expect, it } from 'vitest';
import { FOOT_MM, SIGN_MM, pageBudget, rowLines, rowMm, splitPages, symLines, tailMm, type Head, type Tail } from '@/lib/doc-pages';

/**
 * แบ่งหน้าเอกสาร A4 ตามความสูงของรายการ (10 ธ.ค. 2569 · อู่แจ้งว่าหน้าหนึ่งพิมพ์ได้แค่ 8 บรรทัด)
 * ตัวเลขที่ว่างของหน้าวัดจากหน้าพิมพ์จริงแล้ว — ที่นี่ตรวจตรรกะการแบ่งและทิศทางของการหักส่วนท้าย
 */

const plain: Tail = { vat: false, wht: false, note: '', warranty: null, foot: 'none' };
const item = (i: number, name = `รายการ ${i}`, code = `P-${i}`) => ({ name, code, i });
const items = (n: number) => Array.from({ length: n }, (_, i) => item(i + 1));
const h = (it: { name: string; code: string }) => rowMm(rowLines(it, false));

describe('แบ่งหน้า', () => {
  it('ใบเสนอราคาจด VAT หน้าเดียวได้มากกว่า 8 รายการ (เดิมตายตัว 8)', () => {
    const b = pageBudget('QT', { ...plain, vat: true });
    expect(splitPages(items(9), h, b)).toHaveLength(1);
  });

  it('ใบเสร็จหน้าเดียวได้ไม่น้อยกว่าเดิม (12)', () => {
    const b = pageBudget('RC', { ...plain, vat: true, warranty: '' });
    expect(splitPages(items(12), h, b)).toHaveLength(1);
  });

  it('ใบหลายหน้า: หน้าแรกได้มากกว่าหน้าเดียว (มีช่องเซ็นแต่ไม่มียอดรวม) และหน้ากลางมากที่สุด', () => {
    const b = pageBudget('QT', { ...plain, vat: true });
    const pages = splitPages(items(80), h, b);
    let one = 1;
    while (splitPages(items(one + 1), h, b).length === 1) one++;
    expect(pages[0].length).toBeGreaterThan(one);
    expect(pages[1].length).toBeGreaterThan(pages[0].length);
  });

  /* ผู้ใช้ส่งใบกำกับภาษีตัวอย่าง (14 ธ.ค. 2569): ทุกหน้ามีช่องเซ็น หน้าสุดท้ายมีสรุป + เซ็น */
  it('หน้าแรกและหน้ากลางกันที่ให้ช่องลายเซ็น', () => {
    expect(SIGN_MM).toBeGreaterThanOrEqual(20);
    expect(pageBudget('RC', plain).mid).toBeCloseTo(224.3 - SIGN_MM);
  });

  it('ทุกรายการอยู่ครบ เรียงเดิม ไม่ซ้ำ · หน้าสุดท้ายมีรายการเสมอ', () => {
    for (const kind of ['QT', 'IV', 'IVT', 'RC', 'PO', 'EX']) {
      for (let n = 1; n <= 120; n++) {
        const list = items(n);
        const pages = splitPages(list, h, pageBudget(kind, plain));
        expect(pages.flat()).toEqual(list);
        expect(pages.every((p) => p.length > 0)).toBe(true);
      }
    }
  });

  it('ไม่มีหน้าไหนเกินที่ว่างของมัน', () => {
    const b = pageBudget('RC', { ...plain, foot: 'bank' });
    const list = Array.from({ length: 70 }, (_, i) =>
      item(i, i % 3 ? 'ผ้าเบรกหน้า' : 'ค่าแรงเปลี่ยนชุดคลัตช์ พร้อมตั้งระยะฟรีแป้นคลัตช์และไล่ลมระบบไฮดรอลิก'));
    const pages = splitPages(list, h, b);
    const used = pages.map((p) => p.reduce((s, it) => s + h(it), 0));
    used.forEach((mm, i) => {
      const room = pages.length === 1 ? b.one : i === 0 ? b.first : i === pages.length - 1 ? b.last : b.mid;
      expect(mm, `หน้า ${i + 1}`).toBeLessThanOrEqual(room);
    });
  });

  it('รายการเดียวสูงเกินหน้า (ชื่อยาวมาก) ยังจบ ไม่วนไม่รู้จบ', () => {
    const huge = item(1, 'ก'.repeat(3000));
    expect(splitPages([huge, item(2), item(3)], h, pageBudget('QT', plain)).flat()).toHaveLength(3);
  });
});

describe('ความสูงแถว', () => {
  it('ชื่อสั้นหนึ่งบรรทัด · ชื่อยาวหลายบรรทัด · รหัสยาวตัดในช่องรหัส', () => {
    expect(rowLines({ name: 'กรองอากาศ', code: 'AF-9' }, false)).toBe(1);
    expect(rowLines({ name: 'ค่าแรงเปลี่ยนชุดคลัตช์ พร้อมตั้งระยะฟรีแป้นคลัตช์และไล่ลมระบบไฮดรอลิก', code: 'L' }, false)).toBeGreaterThanOrEqual(2);
    expect(rowLines({ name: 'ลูกหมาก', code: 'SHK-MON-REVO-4WD' }, false)).toBeGreaterThanOrEqual(2);
  });

  it('มีช่องส่วนลด ช่องรายการแคบลง ชื่อเดียวกันไม่น้อยบรรทัดกว่าเดิม', () => {
    const it = { name: 'น้ำมันเครื่องสังเคราะห์แท้ 100% 5W-30 ขนาด 6 ลิตร พร้อมกรองน้ำมันเครื่อง', code: 'X' };
    expect(rowLines(it, true)).toBeGreaterThanOrEqual(rowLines(it, false));
  });

  /* อู่ส่งคลิป 14 ธ.ค. 2569: ใบเสร็จ 9 รายการ หน้าแรกเหลือบรรทัดว่างเกือบครึ่งแผ่น แต่รายการที่ 9 กับยอดรวมไปหน้าสอง
     ชื่อไทยไม่เคาะวรรคยาวสามบรรทัดบนกระดาษ — ตัวประเมินเดิมนับ 4 (ขึ้นบรรทัดใหม่ทั้งก้อนแบบคำอังกฤษ) */
  it('ชื่อไทยไม่เคาะวรรคไหลต่อบรรทัดเดิม ไม่ขึ้นบรรทัดใหม่ทั้งก้อน', () => {
    const name = 'ค่าแรงถอดรื้อตู้แอร์หน้าหลังล้างเปลือกชิ้นส่วนประกอบ-เปลี่ยนโอริงตามข้อต่อที่รั่วและขัดคราบกาวว';
    expect(rowLines({ name, code: '' }, false)).toBe(3);
  });

  it('ใบเสร็จ 9 รายการของอู่ (หมายเหตุ · การรับประกัน · แถบบัญชี) จบในหน้าเดียว', () => {
    const list = [
      'ตู้แอร์แท้วีโก้,อัลติส2011-2014(ตู้แอร์หน้า)', 'ตู้แอร์ทองแดงหลัง(ไมโครบัส)', 'วาล์วหลัง', 'ไดเออร์แท้-วีโก้',
      'ข้อต่อแปรงตู้หลัง(เปลี่ยนเป็นตู้ทองแดง)', 'แว๊กเติมน้ำยาแอร์', 'เติมน้ำมันคอม',
      'ค่าแรงถอดรื้อตู้แอร์หน้าหลังล้างเปลือกชิ้นส่วนประกอบ-เปลี่ยนโอริงตามข้อต่อที่รั่วและขัดคราบกาวว',
      'แถมกรองแอร์และฉีดล้างแผงหน้าฟรี',
    ].map((name, i) => item(i + 1, name, i === 0 ? 'DEN-R06' : i === 3 ? 'DEN-R290' : ''));
    const b = pageBudget('RC', {
      vat: false, wht: false, foot: 'bank',
      note: '*ล้างแผงแอร์คายนอกฟรีทุกๆ6เดือนและตรวจเช็คแอร์\n*หากลูกค้าไม่เข้ามาตรวจเช็คในเวลา1ปีถือว่าหมดประกัน',
      warranty: 'รับประกันตู้แอร์หน้า-หลัง1ปี\n(ช่างบอส-กาย-ช่างแจ็ค)',
    });
    expect(splitPages(list, h, b)).toHaveLength(1);
  });

  it('สระบน/ล่างและวรรณยุกต์ไม่นับความกว้าง', () => {
    expect(rowLines({ name: 'กี่'.repeat(30), code: 'X' }, false)).toBe(rowLines({ name: 'ก'.repeat(30), code: 'X' }, false));
  });
});

describe('ส่วนท้ายใบกินที่ของหน้าเดียวและหน้าสุดท้าย', () => {
  it('จด VAT มีแถวยอดรวมเพิ่ม · ใบเสร็จมีชำระแล้ว/คงค้าง', () => {
    expect(tailMm('IV', { ...plain, vat: true })).toBeGreaterThan(tailMm('IV', plain));
    expect(tailMm('RC', { ...plain, warranty: '' })).toBeGreaterThan(tailMm('IV', plain));
  });

  it('หมายเหตุยาวหลายบรรทัดเกินความสูงยอดรวม → ที่ให้รายการลดลง', () => {
    const note = Array.from({ length: 8 }, (_, i) => `หมายเหตุบรรทัดที่ ${i + 1}`).join('\n');
    const a = pageBudget('IVT', { ...plain, vat: true });
    const b = pageBudget('IVT', { ...plain, vat: true, note });
    expect(b.one).toBeLessThan(a.one);
    expect(b.last).toBeLessThan(a.last);
    expect(b.first).toBe(a.first);
  });

  it('คิวอาร์พร้อมเพย์กินที่มากกว่าแถบบัญชี · หน้าแรก/หน้ากลางไม่เกี่ยว', () => {
    const bank = pageBudget('RC', { ...plain, foot: 'bank' });
    const qr = pageBudget('RC', { ...plain, foot: 'qr' });
    expect(bank.one - qr.one).toBeCloseTo(FOOT_MM.qr - FOOT_MM.bank);
    expect(qr.first).toBe(bank.first);
    expect(qr.mid).toBe(bank.mid);
  });
});

/* กรอบอาการแสดงเฉพาะข้อที่กรอก (15 ธ.ค. 2569 · ทีมแจ้ง: กล่องกินสามบรรทัดแม้ไม่ได้กรอก)
   วัดจริง: ตารางขยับขึ้น 26.5 มม. เมื่อไม่มีอาการ · 10.2 มม. เมื่ออาการกล่องละข้อ (เทียบใบที่วัดซึ่งมีครบสามข้อ) */
describe('กรอบอาการของใบเสนอราคา', () => {
  const head = (complaints: string[], findings: string[]): Head =>
    ({ name: 'นาย ก', addr: '', vehicleOther: false, complaints, findings });
  const full = pageBudget('QT', plain, head(['ก', 'ข', 'ค'], ['ง', 'จ', 'ฉ']));

  it('นับเฉพาะข้อที่กรอก (ช่องว่าง/เว้นวรรคไม่นับ) สูงสุดสามข้อ', () => {
    expect(symLines(['', ' ', 'แอร์ไม่เย็น'])).toEqual(['แอร์ไม่เย็น']);
    expect(symLines(['1', '2', '3', '4'])).toEqual(['1', '2', '3']);
  });

  it('ไม่มีอาการเลย → ได้ที่เพิ่มเกือบเท่าที่วัดจริง แต่ไม่เกิน (ไม่ล้น)', () => {
    const none = pageBudget('QT', plain, head([], ['', '']));
    expect(none.one - full.one).toBeGreaterThan(24);
    expect(none.one - full.one).toBeLessThanOrEqual(26.5);
    expect(none.first - full.first).toBeCloseTo(none.one - full.one);
    expect(none.mid).toBe(full.mid);
  });

  it('อาการกล่องละข้อ → ได้ที่เพิ่มสองบรรทัด ไม่เกินที่วัดได้', () => {
    const one = pageBudget('QT', plain, head(['เสียงดัง'], []));
    expect(one.one - full.one).toBeGreaterThan(8);
    expect(one.one - full.one).toBeLessThanOrEqual(10.2);
  });

  it('ใบชนิดอื่นไม่มีกรอบอาการ ไม่เปลี่ยน', () => {
    expect(pageBudget('RC', plain, head([], []))).toEqual(pageBudget('RC', plain, head(['ก'], ['ข'])));
  });
});
