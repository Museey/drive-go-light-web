/* วันที่ตั้งต้นต้องเป็นวันที่ตามเวลาไทย ไม่ใช่ของเครื่องที่รัน — ดู isoInShopTz ใน core */
import { today } from '@drivegolight/core';
import { requireTab } from '@/lib/auth';
import { Shell } from '@/components/shell';
import { getShop } from '@/lib/queries';
import { getDefaultNote, peekDocSeq } from '@/lib/sales';
import type { BuyDocInput, BuyKind } from '@/lib/purchases';
import { pickVendorById } from '@/lib/purchases';
import { BuyEditor } from '../buy-editor';

export const dynamic = 'force-dynamic';

export default async function NewBuyPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; party?: string }>;
}) {
  await requireTab('expense', 'purchase');
  const sp = await searchParams;
  const kind: BuyKind = sp.kind === 'EX' ? 'EX' : 'PO';
  /* เปิดใบซื้อจากแถวทะเบียนผู้ขาย — เติมผู้ขายมาให้เหมือนกดเลือกจากช่องค้นหา */
  const [shop, vendor, noteDefault] = await Promise.all([
    getShop(),
    sp.party ? pickVendorById(sp.party) : Promise.resolve(null),
    getDefaultNote(),
  ]);

  const initial: BuyDocInput = {
    kind,
    docDate: today(),
    partyId: vendor?.id ?? null,
    partyName: vendor?.name ?? '',
    partyTaxId: vendor?.taxId ?? '',
    partyTel: vendor?.tel ?? '',
    partyAddrText: vendor?.addrText ?? '',
    /* ภ.ง.ด.3 หรือ 53 — ตามทะเบียนผู้ขาย · ไม่ได้เปิดจากทะเบียน = นิติบุคคลเหมือนเดิม (purchases.ts) */
    partyType: vendor?.type ?? 'company',
    refDocNo: '',
    discount: 0,
    vatMode: kind === 'PO' ? 'ex' : 'none',
    /* ค่าใช้จ่ายเริ่มที่หมวดอื่น ๆ ซึ่งแนะนำหัก 3% ตามที่โปรแกรมเดิมตั้งไว้ */
    whtRate: kind === 'PO' ? 0 : 3,
    creditDays: vendor?.creditDays ?? 0,
    goodsReceived: kind === 'PO',
    expenseCat: kind === 'EX' ? 'other' : null,
    assetLifeYears: null,
    note: noteDefault,   /* หมายเหตุมาตรฐานของร้าน แก้รายใบได้ */
    items: [],
    payments: [],
  };

  return (
    <Shell doc
      current="/expense"
      title={kind === 'PO' ? 'บันทึกใบซื้อสินค้า' : 'บันทึกค่าใช้จ่าย'}
      sub={vendor ? `เปิดจากทะเบียนผู้ขาย — ${vendor.name}` : undefined}
    >
      {/* key = ชนิด + ผู้ขายที่เปิดมา — เปลี่ยนแค่ query ฟอร์มต้องเริ่มใหม่ (ดู expense/page.tsx) */}
      <BuyEditor key={`${kind}:${vendor?.id ?? ''}`} initial={initial} vatRate={shop.vatRate} mode="new"
                 docNoPreview={{ seq: await peekDocSeq(kind, initial.docDate), month: initial.docDate.slice(0, 7) }} />
    </Shell>
  );
}
