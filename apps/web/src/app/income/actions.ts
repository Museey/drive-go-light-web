'use server';

import { kitLineName, searchKits } from '@/lib/kits';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  checkDocMileage, productsByIds, saveSalesDoc, scanForDoc, searchCustomers, searchProducts, voidSalesChain, voidSalesDoc,
  type DocScan, type PickedContact, type PickedProduct, type SalesDocInput, openDocsFor, loadDocForCopy, type OpenDoc,
  docHoldsStock } from '@/lib/sales';
import { isUuid } from '@/lib/ids';
import type { MileageCheck } from '@/lib/mileage-core';
import { friendlyDbError, type FormResult } from '@/lib/mutate';
import { safeBack, withSaved } from '@/lib/saved-target';

/**
 * ฟอร์มออกเอกสารเก็บสถานะไว้ฝั่งเบราว์เซอร์ทั้งก้อนแล้วส่งมาเป็น JSON ชุดเดียว
 * ต่างจากฟอร์มอื่นที่ส่งทีละช่อง เพราะตารางรายการเพิ่มลดแถวได้
 * ผลพลอยได้คือบันทึกไม่ผ่านแล้วไม่มีอะไรหาย ของยังอยู่ในหน้าจอครบ
 */
export async function saveDocAction(_prev: FormResult, fd: FormData): Promise<FormResult> {
  let input: SalesDocInput;
  try {
    input = JSON.parse(String(fd.get('payload') ?? ''));
  } catch {
    return { error: 'ข้อมูลที่ส่งมาไม่ถูกต้อง ลองโหลดหน้าใหม่อีกครั้ง' };
  }

  if (!input.partyName?.trim()) {
    return { error: 'ต้องระบุชื่อลูกค้า — เลือกจากทะเบียนหรือพิมพ์เอง', field: 'party' };
  }
  if (!input.items?.length) {
    return { error: 'ต้องมีรายการอย่างน้อยหนึ่งบรรทัด', field: 'items' };
  }
  if (input.items.some((i) => !i.name?.trim())) {
    return { error: 'ทุกบรรทัดต้องมีชื่อรายการ', field: 'items' };
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.docDate ?? '')) {
    return { error: 'วันที่เอกสารไม่ถูกต้อง', field: 'docDate' };
  }
  if (input.kind === 'IVT' && !input.partyTaxId?.replace(/\D/g, '')) {
    return {
      error: 'ใบกำกับภาษีต้องมีเลขประจำตัวผู้เสียภาษีของลูกค้า — ' +
             'ถ้ายังไม่ทราบให้ออกเป็นใบส่งมอบ (ไม่มี VAT) ก่อน',
      field: 'party',
    };
  }

  let saved: { id: string; docNo: string };
  try {
    saved = await saveSalesDoc(input);
  } catch (err) {
    return { error: describe(err, 'บันทึกไม่สำเร็จ') };
  }

  revalidatePath('/income');
  revalidatePath('/stock');
  /* กด "พิมพ์เอกสาร" ในฟอร์ม → บันทึกแล้วไปหน้าพิมพ์ทันที */
  if (fd.get('printAfter') === '1') redirect(`/income/${saved.id}/print?saved=${encodeURIComponent(saved.docNo)}`);
  /* การ์ดบันทึกแล้ว (ผู้ใช้กำหนด): สร้างใหม่ → หน้าฟอร์มที่ส่ง returnTo มา หรือฟอร์มเปล่าชนิดเดิม
     แก้ไข → หน้าที่กดแก้ไขมา (returnTo จาก Referer ของหน้าแก้ไข) ไม่มีก็หน้าเอกสาร */
  const fallback = input.id ? `/income/${saved.id}` : `/income?kind=${input.kind}`;
  redirect(withSaved(safeBack(fd.get('returnTo'), ['/income']) ?? fallback, 'sales', saved.id));
}

/**
 * ยกเลิกเอกสาร — `cascade` มาจากปุ่มในแผงยืนยัน
 * ("ยกเลิกทั้งสาย N ใบ" หรือ "ยกเลิกเฉพาะใบนี้" · ผู้ใช้กำหนด 19 ก.ย. 2569)
 */
export async function voidDocAction(id: string, reason: string, cascade = false): Promise<void> {
  try {
    if (cascade) await voidSalesChain(id, reason);
    else await voidSalesDoc(id, reason);
  } catch (err) {
    redirect(`/income/${id}?error=${encodeURIComponent(describe(err, 'ยกเลิกไม่สำเร็จ'))}`);
  }
  revalidatePath('/income');
  revalidatePath('/stock');
  redirect(`/income/${id}`);
}

/**
 * ข้อความบอกผู้ใช้ — กฎธุรกิจที่เราโยนเองอ่านรู้เรื่องอยู่แล้ว
 * ส่วน error จาก Postgres (มี code) ต้องแปลงก่อน ไม่งั้นผู้ใช้เจอชื่อ constraint ดิบ ๆ
 */
function describe(err: unknown, fallback: string): string {
  if (err && typeof err === 'object' && 'code' in err) return friendlyDbError(err);
  return err instanceof Error ? err.message : fallback;
}

export async function searchProductsAction(q: string): Promise<PickedProduct[]> {
  /* ชุดอะไหล่ซ่อมบำรุงค้นเจอในช่องเดียวกับสินค้า — ขึ้นก่อน มีป้าย "ชุด" */
  const [kits, products] = await Promise.all([searchKits(q), searchProducts(q)]);
  const kitRows: PickedProduct[] = kits.map((k) => ({
    kitId: k.id, id: `kit:${k.id}`, code: k.code, oem: '', name: kitLineName(k.name, k.items), unit: 'ชุด',
    priceA: k.price, priceB: k.priceB || k.price, priceC: k.priceC || k.price, qtyOnHand: 0, shelfLifeMonths: null, nearestExpiry: null,
  }));
  return [...kitRows, ...products];
}

/** ราคาทุกระดับของอะไหล่ที่อยู่บนใบ — ใช้ตอนเปลี่ยนระดับราคา (ดู productsByIds ใน lib/sales.ts) */
export async function productsByIdsAction(ids: string[]): Promise<PickedProduct[]> {
  if (!Array.isArray(ids)) return [];
  return productsByIds(ids.filter((x): x is string => typeof x === 'string'));
}

/**
 * ยิงบาร์โค้ดเข้าหน้าออกเอกสาร
 *
 * ใช้ร่วมกันทั้งใบขายและใบซื้อ — ทั้งสองหน้าหยิบอะไหล่จากทะเบียนเดียวกัน
 * และต้องได้ของตัวเดียวกันเมื่อยิงบาร์โค้ดเดียวกัน
 */
export async function scanPartAction(term: string): Promise<DocScan> {
  return scanForDoc(term);
}

/** ค้นใบเสนอราคา/ใบส่งมอบที่เปิดค้างอยู่ เพื่อดึงมาออกใบต่อจากในฟอร์ม (ช่อง "อ้างอิงใบเสนอราคา") */
export async function searchOpenSourcesAction(target: 'invoice' | 'receipt', q: string): Promise<OpenDoc[]> {
  return openDocsFor(target, q);
}

/** โหลดเอกสารต้นทางทั้งใบ (ลูกค้า รถ รายการ) มาใส่ฟอร์มใบต่อ */
export async function loadSourceAction(id: string): Promise<SalesDocInput | null> {
  return loadDocForCopy(id);
}

/** ใบต้นทางตัดสต๊อกไปแล้วไหม — ฟอร์มใบเสร็จใช้บอกว่าใบนี้ไม่ตัดซ้ำ (เซิร์ฟเวอร์ตัดสินเองอีกรอบตอนบันทึก) */
/** เลขไมล์ของใบที่กำลังบันทึกเทียบกับประวัติของรถคันนั้น (doc-editor.tsx เรียกก่อนเปิดแผงยืนยัน) */
export async function mileageCheckAction(opts: {
  kind: string; vehicleId: string | null; docId: string | null; parentDocId: string | null;
  docDate: string; mileage: string;
}): Promise<MileageCheck> {
  const ok = (v: string | null) => v === null || isUuid(v);
  if (!ok(opts.vehicleId) || !ok(opts.docId) || !ok(opts.parentDocId) || !/^\d{4}-\d{2}-\d{2}$/.test(opts.docDate)) {
    return { status: 'ok' };
  }
  return checkDocMileage({ ...opts, mileage: String(opts.mileage ?? '') });
}

export async function sourceHoldsStockAction(id: string): Promise<boolean> {
  return isUuid(id) ? docHoldsStock(id) : false;
}

export async function searchCustomersAction(q: string): Promise<PickedContact[]> {
  return searchCustomers(q);
}
