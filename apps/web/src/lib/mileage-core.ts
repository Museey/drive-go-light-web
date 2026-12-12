/**
 * เลขไมล์ของรถรายครั้งที่เข้ารับบริการ (12 ธ.ค. 2569 · ปัญหาใช้งานจริง)
 *
 * รถคันเดียวเข้ามาหลายครั้ง แต่ละครั้งซ่อมและรับประกันต่างกัน และเลขไมล์ต่างกันเพราะรถวิ่งตลอด
 * ประวัติจึงต้องเรียงตามเลขไมล์ได้ — ครั้งใหม่ต้องไม่น้อยกว่าครั้งก่อน
 *
 * **หนึ่งครั้งที่เข้ารับบริการ = หนึ่งสายเอกสาร** (ใบเสนอราคา → ใบส่งมอบ → ใบเสร็จ ที่ออกต่อกัน)
 * ใบในสายเดียวกันใช้เลขไมล์ของครั้งนั้นร่วมกัน — ออกใบส่งมอบต่อจากใบเสนอราคาจึงไม่นับเป็นอีกครั้ง
 *
 * ไฟล์นี้ไม่ต่อฐานข้อมูล ทดสอบได้ตรง ๆ (test/mileage.test.ts) · ส่วนที่อ่านฐานอยู่ใน mileage.ts
 */

/** เลขไมล์ที่ผู้ใช้พิมพ์ ("123,456" · "123456 กม.") → ตัวเลข · ว่างหรือไม่มีตัวเลข = null */
export function parseMileage(text: unknown): number | null {
  const digits = String(text ?? '').replace(/[^0-9]/g, '');
  if (!digits) return null;
  const n = Number(digits);
  return Number.isSafeInteger(n) ? n : null;
}

export const fmtKm = (n: number) => `${n.toLocaleString('en-US')} กม.`;

/** ครั้งก่อน/ครั้งถัดไปของรถคันเดียวกัน (ไม่นับสายเอกสารของใบที่กำลังบันทึก) */
export interface MileageNeighbour {
  mileage: number;
  docDate: string;
  docNo: string;
}

export type MileageCheck =
  | { status: 'ok' }
  /** ไม่ได้กรอกเลขไมล์ทั้งที่รถคันนี้เคยเข้ามาแล้ว */
  | { status: 'blank'; prev: MileageNeighbour }
  /** เท่ากับครั้งก่อน — ถามยืนยัน "ใช้เลขไมล์เดิมถูกต้องหรือไม่" */
  | { status: 'same'; prev: MileageNeighbour }
  /** น้อยกว่าครั้งก่อน — บันทึกไม่ได้ */
  | { status: 'below'; prev: MileageNeighbour }
  /** มากกว่าครั้งที่มาทีหลัง (ออกใบย้อนหลัง) — บันทึกไม่ได้ */
  | { status: 'above'; next: MileageNeighbour };

export function checkMileage(
  value: number | null,
  prev: MileageNeighbour | null,
  next: MileageNeighbour | null,
): MileageCheck {
  if (value === null) return prev ? { status: 'blank', prev } : { status: 'ok' };
  if (prev && value < prev.mileage) return { status: 'below', prev };
  if (next && value > next.mileage) return { status: 'above', next };
  if (prev && value === prev.mileage) return { status: 'same', prev };
  return { status: 'ok' };
}

const thShort = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${d}/${m}/${(y ?? 0) + 543}`;
};

/** ข้อความของผลที่บันทึกไม่ได้ — ใช้ทั้งหน้าเว็บและเซิร์ฟเวอร์ให้ตรงกัน */
export function mileageError(c: MileageCheck): string | null {
  if (c.status === 'below') {
    return `เลขไมล์ต้องไม่น้อยกว่าครั้งก่อน — ${c.prev.docNo} วันที่ ${thShort(c.prev.docDate)} บันทึกไว้ ${fmtKm(c.prev.mileage)}`;
  }
  if (c.status === 'above') {
    return `เลขไมล์มากกว่าครั้งที่เข้ามาทีหลัง — ${c.next.docNo} วันที่ ${thShort(c.next.docDate)} บันทึกไว้ ${fmtKm(c.next.mileage)} ตรวจวันที่เอกสารหรือเลขไมล์อีกครั้ง`;
  }
  return null;
}

/** ข้อความในหน้าต่างถามยืนยัน (สถานะ same / blank) */
export function mileageQuestion(c: MileageCheck): { title: string; detail: string } | null {
  if (c.status === 'same') {
    return {
      title: 'ใช้เลขไมล์เดิมถูกต้องหรือไม่',
      detail: `เลขไมล์ ${fmtKm(c.prev.mileage)} เท่ากับครั้งก่อน (${c.prev.docNo} วันที่ ${thShort(c.prev.docDate)})`,
    };
  }
  if (c.status === 'blank') {
    return {
      title: 'ยังไม่ได้กรอกเลขไมล์ครั้งนี้',
      detail: `ครั้งก่อน ${fmtKm(c.prev.mileage)} (${c.prev.docNo} วันที่ ${thShort(c.prev.docDate)}) — บันทึกโดยไม่มีเลขไมล์ใช่ไหม`,
    };
  }
  return null;
}
