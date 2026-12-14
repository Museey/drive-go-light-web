import Link from 'next/link';

/**
 * เลือกจำนวนแถวต่อหน้า
 *
 * ทุกรายการที่แบ่งหน้าได้เปิดมาหน้าละ 10 (ผู้ใช้กำหนด 17 ก.ย. 2569) — ทะเบียนลูกค้า/ผู้ขาย
 * และเอกสารขายในหน้ายอดขายเดิมใช้ชุดของรุ่น 3.6 (5 / 20 / 50 ตั้งต้น 20) ตอนนี้ใช้ชุดเดียวกับหน้าประวัติ
 */

export const PAGE_SIZES = [10, 20, 30] as const;
export const DEFAULT_PAGE_SIZE = 10;

/** ทะเบียนสินค้า: หน้าละ 10 เป็นค่าตั้งต้น เลือกได้ 10 / 20 (ผู้ใช้กำหนด) */
export const STOCK_PAGE_SIZES = [10, 20] as const;
export const STOCK_DEFAULT_PAGE_SIZE = 10;
/** ประวัติเอกสาร: 10 / 20 / 30 (ผู้ใช้กำหนด) */
export const HIST_PAGE_SIZES = [10, 20, 30] as const;
export const HIST_DEFAULT_PAGE_SIZE = 10;

/** อ่านค่าจาก query string — ค่านอกรายการถูกปัดกลับเป็นค่าตั้งต้น กัน ?size=100000 */
export function pageSizeOf(v: string | undefined, sizes: readonly number[] = PAGE_SIZES, fallback = DEFAULT_PAGE_SIZE): number {
  const n = Number(v ?? '');
  return sizes.includes(n) ? n : fallback;
}

export function PageSize({
  base, size, keep = {}, sizes = PAGE_SIZES, defaultSize = DEFAULT_PAGE_SIZE,
}: {
  base: string;
  size: number;
  keep?: Record<string, string>;
  sizes?: readonly number[];
  defaultSize?: number;
}) {
  return (
    <div className="tag-row">
      <span className="subtle">แสดงต่อหน้า</span>
      {sizes.map((n) => (
        <Link key={n} className="chip"
              href={{ pathname: base, query: { ...keep, ...(n === defaultSize ? {} : { size: n }) } }}
              style={n === size
                ? { background: 'var(--brand)', color: 'var(--on-brand)', borderColor: 'var(--brand)' }
                : undefined}>
          {n}
        </Link>
      ))}
    </div>
  );
}
