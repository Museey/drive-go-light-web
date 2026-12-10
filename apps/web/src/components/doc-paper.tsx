import type { DocDetail, ShopInfo } from '@/lib/queries';
import { DocSheets, type Brand, type PayQrView } from './doc-sheets';

/** หน้าพิมพ์เอกสาร A4 — ตัวกระดาษอยู่ใน doc-sheets.tsx (client: วัดแผ่นจริงแล้วแก้การแบ่งหน้า) */
export { COPY_LABELS, PRINT_TITLE } from '@/lib/doc-print';

export function DocPrint(props: { doc: DocDetail; shop: ShopInfo; brand: Brand; payQr?: PayQrView | null }) {
  return <DocSheets {...props} />;
}
