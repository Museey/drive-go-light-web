/**
 * แบ่งรายการของเอกสาร A4 เป็นหน้า (components/doc-paper.tsx)
 *
 * 10 ธ.ค. 2569 · อู่แจ้งว่าหน้าหนึ่งพิมพ์ได้แค่ 8 บรรทัด
 * เดิมนับจำนวนรายการตายตัว (หน้าแรก 8 ใบเสนอราคา / 12 อื่น ๆ · หน้าต่อไป 26) ซึ่งผิดสองทาง
 *   - หน้าแรกเหลือที่ว่างมาก (ใบซื้อ ใบเสร็จ) แต่ใส่รายการเพิ่มไม่ได้
 *   - แถวสูงไม่เท่ากัน — ชื่อยาวหรือหน่วยยาว ("1 แกลลอน") ตัดเป็นสองบรรทัด
 *     ใบเสนอราคาแปดรายการสองบรรทัดจึงล้นเป็นสองหน้าต่อชุด
 *
 * ตอนนี้คิดเป็น **ความสูง (มม.)** — ประเมินว่าแต่ละรายการกินกี่บรรทัดจากความยาวชื่อและรหัส
 * แล้วใส่จนเต็มที่ว่างของหน้า ที่ว่างวัดจากหน้าพิมพ์จริง (Chromium · A4 · ขอบ 16/10/6 มม. · ฟอนต์ของแอป)
 * ประเมินแบบเผื่อไว้: ประเมินเกิน = รายการลงหน้าถัดไปเร็วขึ้นนิดหน่อย ไม่มีอะไรล้น
 * ที่ว่างที่เหลือของทุกแผ่นอยู่ในตาราง: แถว tr.fill ยืดจนท่อนล่างติดท้ายกระดาษ (globals.css · แบบทีม 15 ธ.ค. 2569)
 *
 * หน้าแต่ละแบบจุไม่เท่ากัน
 *   one   หน้าเดียวจบ: หัวเอกสาร + กรอบลูกค้า/รถ(/อาการ) + ตาราง + ยอดรวม/ลายเซ็น
 *   first หน้าแรกของใบหลายหน้า: มีกรอบลูกค้า + ช่องลายเซ็น ไม่มียอดรวม
 *   mid   หน้ากลาง: หัวเอกสาร + ตาราง + ช่องลายเซ็น
 *   last  หน้าสุดท้าย: หัวเอกสาร + ตาราง + ยอดรวม/ลายเซ็น
 */
export type Budget = { one: number; first: number; mid: number; last: number };

/** ความสูงแถวรายการ: บรรทัดเดียว 7.33 มม. · บรรทัดต่อไปบรรทัดละ 5.48 มม. (วัดแล้ว ปัดขึ้น) */
export const ROW_MM = 7.35;
export const LINE_MM = 5.6;

/* ---- ที่ว่างของหน้า (มม.) วัด 10 ธ.ค. 2569 จากใบที่หัวสูงที่สุดในข้อมูลตัวอย่าง แล้วหักเผื่อ 1.5 มม. ----
   ใบที่วัด: ที่อยู่ลูกค้า 70 ตัวอักษร (สองบรรทัด) · ชื่อบรรทัดเดียว · อาการบรรทัดละข้อ · ไม่มีช่อง "อื่นๆ" ของรถ
   ส่วนที่ยาวกว่านั้นคิดเพิ่มใน headMm · one/last คือที่ว่างของแถวรายการรวมกับส่วนท้าย (หักใน pageBudget)
   ใบเสนอราคามีกรอบอาการ · ใบซื้อ/ค่าใช้จ่ายไม่มีกรอบรถ · หน้ากลางและหน้าสุดท้ายมีแค่หัวเอกสาร จึงเท่ากันทุกชนิด */
const HEAD = {
  QT: { one: 106.2, first: 124.6 },
  sale: { one: 132.7, first: 151.1 },
  buy: { one: 161.7, first: 180 },
} as const;
const MID_MM = 224.3;
const LAST_MM = 201.9;

/* ช่องลายเซ็นท้ายหน้าแรกและหน้ากลางของใบหลายหน้า (14 ธ.ค. 2569 · ผู้ใช้กำหนดตามใบกำกับภาษีตัวอย่าง:
   "ทุกหน้าต้องมีช่องให้เซ็น หน้าสุดท้ายมีสรุป + เซ็น") — วัดแล้ว 18.2 มม. + ระยะห่างบน 2.1 มม. ปัดขึ้น
   ที่ว่างของ first/mid ข้างบนวัดตอนหน้าเหล่านี้ยังไม่มีช่องเซ็น จึงหักออกที่นี่ · one/last มีช่องเซ็นอยู่แล้วตอนวัด */
export const SIGN_MM = 21;

/* ---- กรอบลูกค้า/รถ/อาการ (หน้าแรกเท่านั้น) — ส่วนที่ยาวกว่าใบที่วัด ----
   ค่าในกรอบตัวอักษร 13.5px บรรทัดละ 4.9 มม. · ช่องซ้ายของกรอบลูกค้าและกรอบอาการแต่ละกล่องกว้างราว 330px */
const KV_LINE_MM = 4.9;
const HALF_PX = 330;
/* กรอบอาการทั้งกรอบ (สามข้อ + หัวกล่อง + ระยะห่าง) วัดได้ 26.5 มม. ปัดลง — ใบที่ไม่มีอาการเลยไม่มีกรอบนี้
   ข้อละ 5.1 มม. (คิดที่ KV_LINE_MM 4.9 ซึ่งน้อยกว่า = ประเมินที่ว่างเพิ่มน้อยกว่าจริงเล็กน้อย ไม่ล้น) */
const SYM_BOX_MM = 26;
const SEED_ADDR = '164 หมู่ 10 ถ.บางนา-ตราด แขวง/ต.บางมด เขต/อ.จอมทอง กรุงเทพมหานคร 10150';

export type Head = { name: string; addr: string; vehicleOther: boolean; complaints: string[]; findings: string[] };

/** ข้ออาการที่พิมพ์ — สามข้อแรกเฉพาะที่กรอก (doc-sheets.tsx ใช้ตัวเดียวกัน ตัวประเมินกับหน้าพิมพ์จึงนับตรงกัน) */
export const symLines = (xs: readonly (string | null | undefined)[]): string[] =>
  xs.slice(0, 3).map((x) => (x ?? '').trim()).filter(Boolean);

export function headExtraMm(kind: string, d: Head): number {
  const kv = (t: string) => paraLines(t, HALF_PX, 13.5);
  let lines = Math.max(0, kv(d.addr) - kv(SEED_ADDR)) + Math.max(0, kv(`ชื่อ: ${d.name}`) - 1);
  let sym = 0;
  if (kind === 'QT') {
    /* กรอบอาการแสดงเฉพาะข้อที่กรอก (15 ธ.ค. 2569) — ใบที่วัดมีครบสามข้อ จึงลดลงได้ (ค่าติดลบ = ที่ว่างเพิ่ม)
       กล่องว่างขึ้น "-" หนึ่งบรรทัด · ว่างทั้งคู่ไม่มีกรอบ */
    const a = symLines(d.complaints), f = symLines(d.findings);
    if (!a.length && !f.length) sym = -SYM_BOX_MM;
    else {
      const box = (xs: string[]) => (xs.length ? xs.reduce((n, x) => n + kv(`1. ${x}`), 0) : 1);
      lines += Math.max(box(a), box(f)) - 3;
    }
  }
  const buy = kind === 'PO' || kind === 'EX';
  return lines * KV_LINE_MM + sym + (!buy && d.vehicleOther ? 5.3 : 0);
}

/* ส่วนท้ายใบ — วัดแล้ว: แถวยอดรวมแถวละ 6.2 มม. · กล่องหมายเหตุ 9.6 มม. + บรรทัดละ 5.1 มม. (ความกว้าง 406px)
   แถบบัญชีธนาคาร 7.2 มม. · คิวอาร์พร้อมเพย์ (แทนแถบบัญชี) 26.4 มม. ปัดเป็น 27 เผื่อบรรทัดยอดหัก ณ ที่จ่าย/ชำระแล้ว */
const TOTAL_ROW_MM = 6.2;
const BOX_MM = 9.6;
const BOX_LINE_MM = 5.1;
const NOTE_PX = 406;
export const FOOT_MM = { none: 0, bank: 7.2, qr: 27 } as const;

export type Tail = {
  vat: boolean;           // มีแถวมูลค่าก่อนภาษี + ภาษีมูลค่าเพิ่ม
  wht: boolean;           // ใบเสร็จที่มีแถวหัก ณ ที่จ่าย
  note: string;
  warranty: string | null; // ใบเสร็จมีกล่องการรับประกัน · อื่น ๆ null
  foot: keyof typeof FOOT_MM;
};

/** ความสูงส่วนยอดรวม/หมายเหตุ — สองคอลัมน์ข้างกัน สูงเท่าคอลัมน์ที่สูงกว่า */
export function tailMm(kind: string, t: Tail): number {
  const rows = 3 + (t.vat ? 2 : 0) + (kind === 'RC' ? 2 + (t.wht ? 1 : 0) : 0);
  const totals = rows * TOTAL_ROW_MM + 0.4;
  const box = (text: string, min: number) => BOX_MM + Math.max(min, paraLines(text, NOTE_PX, 14)) * BOX_LINE_MM;
  const notes = box(t.note || '-', 1) + (t.warranty === null ? 0 : 1.6 + box(t.warranty, 0));
  return Math.max(totals, notes);
}

export function pageBudget(kind: string, t: Tail, head?: Head): Budget {
  const group = kind === 'QT' ? 'QT' : kind === 'PO' || kind === 'EX' ? 'buy' : 'sale';
  const h = HEAD[group];
  const extra = head ? headExtraMm(kind, head) : 0;
  const end = tailMm(kind, t) + FOOT_MM[t.foot];
  return {
    one: h.one - extra - end,
    first: h.first - extra - SIGN_MM,
    mid: MID_MM - SIGN_MM,
    last: LAST_MM - end,
  };
}

/* ---- ประเมินจำนวนบรรทัดของข้อความ ---- */

/* ความกว้างตัวอักษรที่ 15px (ฟอนต์ของแอป) — ปัดขึ้นจากที่วัดได้ 422 ชื่อสินค้า (มัธยฐาน 8.0 · สูงสุด 9.5 px/ตัว)
   ตัวกว้างพิเศษ (W M ฒ ฬ …) แยกไว้ · สระบน/ล่างและวรรณยุกต์ไม่กินความกว้าง */
const MARKS = /[ัิ-ฺ็-๎]/;
export function textPx(s: string, fontPx = 15): number {
  let w = 0;
  for (const ch of s) {
    if (MARKS.test(ch)) continue;
    if (ch === ' ') w += 4.5;
    else if (/[WMwmฒฬฌญฑฯ]/.test(ch)) w += 15;
    else if (/[A-Z]/.test(ch)) w += 11;
    else if (/[฀-๿]/.test(ch)) w += 9.5;
    else if (/[0-9a-z]/.test(ch)) w += 9;
    else w += 7;
  }
  return (w * fontPx) / 15;
}

/**
 * บรรทัดที่ข้อความใช้ในช่องกว้าง px — จำลองการตัดบรรทัดของเบราว์เซอร์ทีละคำ
 * ตัดได้หลังช่องว่าง ขีด (-) และทับ (/) · คำที่ยาวกว่าบรรทัด (คำไทยติดกันยาว ๆ) ตัดกลางคำ
 * และเผื่อ 10% เพราะคำไทยตัดได้เฉพาะระหว่างคำ บรรทัดจึงเต็มไม่สุด
 * เดิมหารความยาวรวมด้วยความกว้างตรง ๆ — "LAB-CLUTCH-0001" ในช่องรหัสได้ 2 แต่จริง 3 บรรทัด แผ่นล้น (e2e จับได้)
 *
 * ข้อความไทยที่ไม่ได้เคาะวรรค (14 ธ.ค. 2569 · อู่ส่งคลิปใบเสร็จ 9 รายการ หน้าแรกเหลือบรรทัดว่างเยอะแต่รายการที่ 9 ตกไปหน้าสอง)
 *   เบราว์เซอร์ตัดคำไทยด้วยพจนานุกรม จึงต่อท้ายบรรทัดเดิมได้เลย ไม่ได้ขึ้นบรรทัดใหม่ทั้งก้อนแบบคำอังกฤษ
 *   เดิมนับแบบคำอังกฤษ — "ค่าแรงถอดรื้อตู้แอร์…ส่วนประกอบ-เปลี่ยนโอริง…" ได้ 4 บรรทัด จริง 3 ·
 *   รวมกับส่วนอื่นแล้วเกินที่ว่างของหน้าเดียวไปนิดเดียว ยอดรวมจึงหลุดไปหน้าสอง
 *   ตอนนี้ก้อนที่มีอักษรไทยไหลต่อจากบรรทัดเดิม (ยังเผื่อ 10% ที่ตัดได้เฉพาะระหว่างคำ)
 */
const THAI = /[฀-๿]/;
export function paraLines(text: string, px: number, fontPx: number): number {
  const fit = px * 0.97;
  const long = px * 0.9;
  return text.split('\n').reduce((total, para) => {
    let lines = 1;
    let used = 0;
    for (const [, space, w] of para.matchAll(/(\s*)([^\s\-/]*[-/]|[^\s\-/]+)/g)) {
      const wpx = textPx(w, fontPx);
      const gap = used > 0 && space ? textPx(' ', fontPx) : 0;
      if (THAI.test(w) && used + gap + wpx > fit) {
        /* ไทย: เติมบรรทัดนี้ต่อจนเต็ม ส่วนที่เหลือขึ้นบรรทัดถัดไป */
        const end = used + gap + wpx;
        const n = Math.ceil(end / long);
        lines += n - 1;
        used = end - (n - 1) * long;
      } else if (wpx > long) {
        /* คำเดียวยาวเกินบรรทัด: ขึ้นบรรทัดใหม่ (ถ้าบรรทัดนี้มีของแล้ว) แล้วกินหลายบรรทัด เศษอยู่บรรทัดสุดท้าย */
        if (used > 0) lines++;
        const n = Math.ceil(wpx / long);
        lines += n - 1;
        used = wpx - (n - 1) * long;
      } else if (used + gap + wpx > fit) {
        lines++;
        used = wpx;
      } else {
        used += gap + wpx;
      }
    }
    return total + lines;
  }, 0);
}

/* ช่องรายการกว้างเท่าที่เหลือจากช่องอื่น (doc-paper.tsx: 46 · 96 · 88 · 80 · [54] · 90 px · table-layout: fixed) บนเนื้อกระดาษ 190 มม. = 718px
   หักช่องว่างในช่อง 12px */
const TABLE_PX = 718;
const PAD_PX = 12;

export function rowLines(it: { name: string; code: string }, hasDisc: boolean): number {
  const nameCol = TABLE_PX - (46 + 96 + 88 + 80 + 90 + (hasDisc ? 54 : 0));
  return Math.max(paraLines(it.name, nameCol - PAD_PX, 15), paraLines(it.code, 96 - PAD_PX, 15));
}

export const rowMm = (lines: number) => ROW_MM + (lines - 1) * LINE_MM;

/**
 * ตัดรายการเป็นหน้า — หน้าสุดท้ายมีรายการอย่างน้อยหนึ่งบรรทัดเสมอ (ไม่มีหน้าที่มีแค่ยอดรวมลอย ๆ)
 * แต่ละหน้าได้อย่างน้อยหนึ่งรายการแม้รายการเดียวสูงเกินที่ว่าง (ชื่อยาวมาก) — กันวนไม่จบ
 */
export function splitPages<T>(items: T[], height: (it: T) => number, budget: Budget): T[][] {
  const h = items.map(height);
  const sum = (a: number, b: number) => a + b;
  if (h.reduce(sum, 0) <= budget.one) return [items];

  const pages: T[][] = [];
  let k = 0;
  let room = budget.first;
  for (;;) {
    if (pages.length > 0 && (k >= items.length - 1 || h.slice(k).reduce(sum, 0) <= budget.last)) {
      pages.push(items.slice(k));
      return pages;
    }
    let used = 0;
    let end = k;
    /* หน้านี้ยังไม่ใช่หน้าสุดท้าย — กันไว้อย่างน้อยหนึ่งรายการให้หน้าถัดไป */
    while (end < items.length - 1 && (end === k || used + h[end] <= room)) used += h[end++];
    pages.push(items.slice(k, end));
    k = end;
    room = budget.mid;
  }
}
