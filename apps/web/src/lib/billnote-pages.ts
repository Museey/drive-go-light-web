import { paraLines } from './doc-pages';

/**
 * แบ่งหน้าใบวางบิล A4 (app/income/billing/[id]/print)
 *
 * 14 ธ.ค. 2569 · ผู้ใช้กำหนด: "ทุกหน้าต้องมีช่องให้เซ็น ถ้ามากกว่า 1 หน้า ทุกหน้าเซ็นเฉย ๆ แต่หน้าสุดท้ายมีสรุป + เซ็น"
 * เดิมตายตัว หน้าแรก 14 ใบ หน้าต่อไป 28 ใบ ซึ่งล้นกระดาษอยู่แล้ว (วัดตอนแก้ครั้งนี้)
 *   - หน้าสุดท้ายของใบหลายหน้าเติมบรรทัดว่างจนครบ 28 แล้วต่อยอดรวม — สูง 395 มม. พิมพ์ออกมาเกินหนึ่งแผ่น
 *   - หน้ากลาง 28 ใบ สูง 312 มม. ก็เกิน · ใบหน้าเดียว 14 ใบกับที่อยู่สองบรรทัด 297.5 มม. ก็เกิน
 * ตอนนี้คิดเป็นความสูง (มม.) จากหน้าพิมพ์จริง (Chromium · A4 · ขอบ 16/10/6 มม.)
 *
 * ทุกหน้ามีหัวร้าน + กรอบ "วางบิลถึง" + หัวตาราง เท่ากัน
 *   หน้าก่อนหน้าสุดท้าย: + ช่องเซ็น + "ต่อหน้าถัดไป"
 *   หน้าสุดท้าย (หรือหน้าเดียว): + ยอดรวม + ตัวอักษร + แถบบัญชี + หมายเหตุ + กล่องข้อความ + ช่องเซ็น + ท้ายกระดาษ
 */

/** เนื้อกระดาษ: 297 มม. หักขอบล่าง 6 มม. แล้วเผื่อ 1.5 มม. */
const LIMIT_MM = 289.5;
/** ขอบบนกระดาษถึงแถวแรก เมื่อไม่มีที่อยู่ (วัดแล้ว 87.6 มม.) · ที่อยู่บรรทัดละ 5.5 มม. (วัดได้ 5.5 และ 4.9) */
const TOP_MM = 87.6;
const KV_LINE_MM = 5.5;
/** แถวเอกสารหนึ่งใบ (วัดแล้ว 7.3 มม.) — ทุกช่องสั้นบรรทัดเดียว (เลขที่ · วันที่ · ชนิดเอกสาร · ยอด) */
export const BN_ROW_MM = 7.35;
/** หน้าก่อนหน้าสุดท้าย: "ต่อหน้าถัดไป" 7.8 มม. + ช่องเซ็น 18.2 มม. + ระยะห่างบน 3.2 มม. */
const MORE_MM = 7.8 + 18.2 + 3.2;
/** หน้าสุดท้าย: แถวยอดรวม 7.5 มม. + ส่วนท้ายทั้งหมด 83.5 มม. (วัดกับหมายเหตุสองบรรทัด · ไม่มีหมายเหตุก็คิดเท่านี้ เผื่อไว้) */
const END_MM = 7.5 + 83.5;

/* ความกว้างข้อความในกรอบเต็มแผ่น (ตัวอักษร 14px) — ปัดลงจากที่วัด ให้ประเมินบรรทัดเผื่อไว้ */
const BOX_TEXT_PX = 620;

export type BillHead = { addr: string; note: string };

/** จำนวนใบที่ใส่ได้ต่อหน้า: last = หน้าเดียวหรือหน้าสุดท้าย (มียอดรวม) · more = หน้าที่มีต่อ (มีแค่ช่องเซ็น) */
export function billCaps(h: BillHead): { last: number; more: number } {
  const addr = h.addr.trim() ? paraLines(h.addr, BOX_TEXT_PX, 14) : 0;
  const note = h.note.trim() ? paraLines(h.note, BOX_TEXT_PX, 14) : 0;
  const top = TOP_MM + addr * KV_LINE_MM;
  const end = END_MM + Math.max(0, note - 2) * KV_LINE_MM;
  const fit = (mm: number) => Math.max(1, Math.floor((LIMIT_MM - top - mm) / BN_ROW_MM));
  return { last: fit(end), more: fit(MORE_MM) };
}

/** ตัดเป็นหน้า — หน้าสุดท้ายมีอย่างน้อยหนึ่งใบเสมอ (ยอดรวมไม่ลอยอยู่หน้าเปล่า) */
export function splitBill<T>(docs: T[], caps: { last: number; more: number }): T[][] {
  if (docs.length <= caps.last) return [docs];
  const pages: T[][] = [];
  let k = 0;
  while (docs.length - k > caps.last) {
    const take = Math.min(caps.more, docs.length - k - 1);
    pages.push(docs.slice(k, k + take));
    k += take;
  }
  pages.push(docs.slice(k));
  return pages;
}
