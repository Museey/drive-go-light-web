import { notFound } from 'next/navigation';
import { isUuid } from '@/lib/ids';
import { query, requireTab } from '@/lib/auth';
import { getBillnote } from '@/lib/billnotes';
import { getShop } from '@/lib/queries';
import { BackFab } from '@/components/back-fab';
import { PrintButton } from '../../../[id]/print/print-button';
import { BillSheets } from './bill-sheets';

export const dynamic = 'force-dynamic';

export default async function BillnotePrintPage({ params }: { params: Promise<{ id: string }> }) {
  await requireTab('income', 'billing');
  const { id } = await params;
  /* รหัสที่ไม่ใช่ uuid ส่งไป Postgres แล้วพังเป็น 500 — ต้องเป็น 404 */
  if (!isUuid(id)) notFound();

  const [data, shop] = await Promise.all([
    query((c) => getBillnote(c, id)),
    getShop(),
  ]);
  if (!data) notFound();

  const { note, docs } = data;
  return (
    <>
      <div className="printbar">
        <div className="spacer" />
        <span style={{ color: 'var(--ink-3)', fontSize: '0.875rem' }}>
          เอกสารแจ้งเก็บเงิน ไม่ใช่ใบกำกับภาษี — ยอดคิดจากที่ค้างอยู่ ณ วันที่พิมพ์
        </span>
        <PrintButton />
      </div>

      <BackFab solo fallbackHref={`/income/billing/${id}`} />

      <BillSheets note={note} docs={docs} shop={shop} />
    </>
  );
}
