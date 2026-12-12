import 'server-only';
import { checkDocMileageWith } from './mileage';
import { mileageError, parseMileage, type MileageCheck } from './mileage-core';
import { docNoPeriod, formatDocNo } from './doc-no';
import type pg from 'pg';
import { barcodeAliases, lineAmount, recTotals, today, totalsOf, whtBaseOf, type VatMode } from '@drivegolight/core';
import { query } from './auth';
import { canEdit as canEditTab } from './perms';
import { ensureCustomerForDocWith } from './doc-new-customer';
import { isUuid } from './ids';
import {
  openDocsForWith, plateOf, resolveSourceForNewWith, syncVehicleFromDocWith,
  type OpenDoc,
} from './doc-chain';
import { mutate } from './mutate';
import { kitComponents } from './kits';
import { addrLineOf } from './contacts';
import { consumeStock, lockProductsWith, returnDocStock } from './stock-cost';
import { docVersionWith, lockDocForEditWith } from './doc-version';
import { billnoteOfDoc } from './billnotes';
import { docChainWith, voidSalesChainWith, voidSalesDocWith, type DocChainInfo } from './sales-void';
import { activeChildWith, claimParentWith, editRuleWith, markParentBilledWith, type ChildRef } from './doc-lock';
import { REMAINING_LOTS_SQL } from './expiry';
import { findByScanWith, parseScan } from './scan';

const n = (v: unknown): number => Number(v ?? 0);

export { forcedVatMode, nextKinds, WALK_IN_CUSTOMER, type SalesKind } from './sales-rules';
import { newDocVatMode, type SalesKind } from './sales-rules';
import { shopVatRegisteredWith, vatModeForSaveWith } from './sales-vat';
import { cutsStockWith, holdsStockWith, receiptHoldsStockWith } from './sales-stock';

export interface DocItemInput {
  productId: string | null;
  code: string;
  oem: string;
  name: string;
  unit: string;
  qty: number;
  unitPrice: number;
  isService: boolean;
  /** ส่วนลดรายบรรทัด 0–100 (%) — ไม่ส่ง = 0 (ฟิกซ์เจอร์/ผู้เรียกเดิมไม่ต้องแก้) */
  discPct?: number;
  /** บรรทัดชุดอะไหล่ซ่อมบำรุง (029) — ใบเสร็จตัดสต๊อกชิ้นส่วนของชุดที่ผูกทะเบียน */
  kitId?: string | null;
}

export interface PaymentInput {
  method: string;
  amount: number;
  ref: string;
}

export interface SalesDocInput {
  id?: string;
  /**
   * ฉบับของใบตอนเปิดหน้าแก้ไข (doc-version.ts) — ใช้เฉพาะตอนแก้
   * บันทึกแล้วฉบับไม่ตรง = มีคนบันทึกใบนี้ไประหว่างที่เปิดอยู่ → ไม่บันทึกทับ
   */
  baseVersion?: string;
  kind: SalesKind;
  docDate: string;
  parentDocId: string | null;

  partyId: string | null;
  partyType: 'person' | 'company';
  partyName: string;
  partyTaxId: string;
  partyTel: string;
  partyEmail: string;
  partyAddr: Record<string, string>;
  partyAddrText: string;

  vehicleId: string | null;
  vehicle: Record<string, string> | null;
  /** ลูกค้ายังไม่มีในทะเบียน — บันทึกเอกสารแล้วสร้างลูกค้า (และรถ) ลงทะเบียนไปพร้อมกัน (lib/doc-new-customer.ts) */
  saveAsCustomer?: boolean;

  priceTier: 'A' | 'B' | 'C' | null;
  /** ส่วนลดท้ายบิล — ค่าที่ผู้ใช้กรอก (บาท เมื่อ mode='baht') · ตอนบันทึกระบบเก็บบาทที่มีผลจริง */
  discount: number;
  discountMode?: DiscountMode;
  /** ตัวเลข % เมื่อ mode='pct' */
  discountPct?: number;
  vatMode: VatMode;
  whtRate: number;
  creditDays: number;

  complaints: string[];
  findings: string[];
  approver: string;
  proposer: string;

  warrantyText: string;
  receivedBy: string;
  note: string;

  items: DocItemInput[];
  /** การรับชำระ ณ วันออกเอกสาร */
  payments: PaymentInput[];
}

const PREFIX: Record<SalesKind, string> = { QT: 'QT', IV: 'IV', IVT: 'IVT', RC: 'RC' };

export type DiscountMode = 'baht' | 'pct';

/** บีบ % ให้อยู่ 0–100 และเป็นทศนิยม 2 ตำแหน่ง — DB มี check เดียวกัน */
function clampPct(v: number | undefined): number {
  const x = Number(v) || 0;
  return Math.round(Math.min(100, Math.max(0, x)) * 100) / 100;
}

/** ส่วนลดท้ายบิลเป็นบาทที่มีผลจริง: % คิดจากผลรวมบรรทัดหลังส่วนลดรายบรรทัด */
function effectiveDiscount(
  items: { qty: number; price: number; discPct?: number }[],
  input: { discount: number; discountMode?: DiscountMode; discountPct?: number },
): number {
  if (input.discountMode === 'pct') {
    const sub = items.reduce((s, it) => s + lineAmount(it), 0);
    return r2(sub * clampPct(input.discountPct) / 100);
  }
  return r2(Math.max(0, Number(input.discount) || 0));
}

/**
 * บันทึกเอกสารขาย — สร้างใหม่หรือแก้ของเดิม
 *
 * ทุกอย่างอยู่ในทรานแซกชันเดียว: ออกเลขที่ เขียนเอกสาร รายการ การชำระเงิน และตัดสต๊อก
 * ถ้าล้มกลางทางจะไม่มีเลขที่ถูกใช้ทิ้งและไม่มีสต๊อกที่ตัดค้าง
 */
export async function saveSalesDoc(raw: SalesDocInput): Promise<{ id: string; docNo: string }> {
  return mutate('income', async (c, userId, session) => {
    let input = raw;
    let id = input.id;
    let docNo = '';

    /* ลูกค้าใหม่จากหน้าออกเอกสาร — สร้างในทรานแซกชันเดียวกับใบ ใบบันทึกไม่ผ่านลูกค้าก็ไม่ค้างในทะเบียน
       ต้องมีสิทธิ์แก้ทะเบียนลูกค้าเหมือนเพิ่มที่เมนู 02 — ช่องทางนี้ต้องไม่เป็นทางอ้อมข้ามสิทธิ์
       ใบที่เลือกลูกค้าจากทะเบียนอยู่แล้ว (มี partyId) ไม่เข้าทางนี้ */
    if (input.saveAsCustomer && !input.partyId && input.partyName.trim()) {
      if (!canEditTab(session, 'customer', 'customer')) {
        throw new Error('บัญชีของคุณไม่มีสิทธิ์เพิ่มลูกค้าในทะเบียน — เอาติ๊ก "บันทึกเป็นลูกค้าใหม่ในทะเบียน" ออกแล้วบันทึกอีกครั้ง');
      }
      const made = await ensureCustomerForDocWith(c, input);
      input = { ...input, partyId: made.contactId, vehicleId: input.vehicleId ?? made.vehicleId };
    }

    if (id) {
      /* ล็อกแถวก่อนตรวจทุกอย่าง — อีกเครื่องที่ยกเลิก รับเงิน หรือแก้ใบเดียวกันอยู่ ต้องรอกันคนละรอบ
         แล้วตรวจกับสถานะหลังรอ ไม่ใช่สถานะตอนเปิดหน้า (doc-version.ts)
         ต้องมาก่อนคำนวณยอด — โหมดภาษีของร้านที่ไม่จด VAT อ่านจากค่าที่บันทึกไว้ในแถวนี้ (vatModeForSaveWith) */
      ({ docNo } = await lockDocForEditWith(c, id, input.baseVersion));

      /* กติกาเดียวกับที่หน้าแก้ไขตรวจตอนเปิด (ใบเสร็จ · รับเงินแล้ว แก้ไม่ได้) ตรวจซ้ำใต้ล็อก
         เปิดฟอร์มค้างไว้ระหว่างที่อีกเครื่องรับเงินใบนี้ — การรับเงินไม่เปลี่ยนฉบับของใบ
         ถ้าไม่ตรวจตรงนี้ ใบที่รับเงินแล้วจะถูกแก้ยอดทับได้ */
      const rule = await editRuleWith(c, id);
      if (!rule.ok) throw new Error(rule.reason ?? 'แก้ไขไม่ได้');
    }

    const shop = await c.query(
      `select vat_rate, warranty_text, wht_base from tenants where id = current_tenant_id()`,
    );
    const vatRate = n(shop.rows[0].vat_rate);
    /* ฐานหัก ณ ที่จ่ายอ่านจากค่าของร้านในฐานเสมอ ไม่เชื่อค่าที่หน้าเว็บส่งมา (041) */
    const whtBase = shop.rows[0].wht_base === 'all' ? 'all' as const : 'labour' as const;
    /* ร้านจด / ไม่จด VAT — ตัดสินจากค่าในฐานใต้ล็อก (sales-vat.ts · กติกาอยู่ที่ vatChoices) */
    const vatMode = await vatModeForSaveWith(c, input, await shopVatRegisteredWith(c));

    /* เลขไมล์ต้องไม่น้อยกว่าครั้งก่อนของรถคันนี้ และไม่มากกว่าครั้งที่มาทีหลัง (mileage.ts · 12 ธ.ค. 2569)
       ตรวจเฉพาะใบใหม่ หรือใบเดิมที่เปลี่ยนเลขไมล์/รถ — ใบเก่าที่เลขไมล์สลับกันมาก่อนมีกติกานี้ยังแก้ช่องอื่นได้
       เท่ากับครั้งก่อนบันทึกได้ — หน้าเว็บถามยืนยัน "ใช้เลขไมล์เดิมถูกต้องหรือไม่" ไปแล้ว */
    const before = id
      ? (await c.query(`select vehicle_id, vehicle->>'mileage' as km from documents where id = $1`, [id])).rows[0]
      : null;
    const kmChanged = !before
      || before.vehicle_id !== input.vehicleId
      || parseMileage(before.km) !== parseMileage(input.vehicle?.mileage);
    if (kmChanged) {
      const bad = mileageError(await checkDocMileageWith(c, {
        kind: input.kind, vehicleId: input.vehicleId, docId: id ?? null,
        parentDocId: input.parentDocId ?? null, docDate: input.docDate, mileage: input.vehicle?.mileage,
      }));
      if (bad) throw new Error(bad);
    }

    /* ยอดคำนวณฝั่งเซิร์ฟเวอร์เสมอ ไม่เชื่อค่าที่หน้าเว็บส่งมา
       ใช้สูตรชุดเดียวกับที่หน้าเว็บใช้แสดงผล ตัวเลขจึงตรงกันอยู่แล้ว */
    const items = input.items.map((i) => ({
      qty: i.qty, price: i.unitPrice, svc: i.isService, discPct: i.discPct ?? 0,
    }));
    /* ส่วนลดท้ายบิลเป็นบาทที่มีผลจริง — % คิดจากยอดรวมหลังส่วนลดรายบรรทัด
       คำนวณฝั่งเซิร์ฟเวอร์เท่านั้น documents.discount จึงเป็นบาทเสมอ รายงานเดิมไม่ต้องแก้ */
    const discount = effectiveDiscount(items, input);
    const doc = {
      items,
      discount,
      vatMode,
      whtRate: input.kind === 'QT' ? 0 : input.whtRate,
      date: input.docDate,
    };
    const t = recTotals(doc, { vatRate, whtBase });

    const dueDate = input.creditDays > 0 ? addDays(input.docDate, input.creditDays) : input.docDate;

    if (id) {
      await c.query(
        `update documents set doc_date=$2, party_id=$3, party_type=$4, party_name=$5,
                party_tax_id=$6, party_tel=$7, party_email=$8, party_addr=$9, party_addr_text=$10,
                vehicle_id=$11, vehicle=$12, vehicle_plate=$13,
                price_tier=$14, discount=$15, vat_mode=$16, vat_rate=$17, wht_rate=$18,
                subtotal=$19, net_amount=$20, vat_amount=$21, wht_amount=$22,
                grand_total=$23, payable=$24, credit_days=$25, due_date=$26,
                complaints=$27, findings=$28, approver=$29, proposer=$30,
                warranty_text=$31, received_by=$32, note=$33,
                discount_mode=$34, discount_pct=$35
         where id=$1`,
        updateParams(id, input, vatMode, vatRate, t, dueDate, discount),
      );

      await c.query(`delete from doc_items where doc_id = $1`, [id]);
      await c.query(`delete from payments where doc_id = $1 and at_issue`, [id]);

      /* สต๊อกไม่ลบทิ้งแล้วลงใหม่ — ลงรายการคืนแล้วค่อยตัดใหม่ข้างล่าง
         บัญชีที่ลบย้อนหลังได้ก็ไม่ใช่บัญชี ต้นทุนของใบที่ขายหลังจากนี้
         จะอ้างล็อตที่ไม่มีอยู่จริง และประวัติการแก้ก็หายไปด้วย */
      await returnDocStock(c, id, {
        movedOn: input.docDate,
        note: 'คืนสต๊อกเพราะแก้ไขเอกสาร',
        userId,
      });
    } else {
      /* ใบต้นทางต้องยังไม่มีใบต่อ — ล็อกแถวต้นทางก่อน กันสองเครื่องออกใบต่อพร้อมกัน (doc-lock.ts) */
      if (input.parentDocId) await claimParentWith(c, input.parentDocId);

      const seq = await c.query(
        `select next_doc_no(current_tenant_id(), $1, $2) as no`,
        [input.kind, docNoPeriod(input.docDate)],
      );
      docNo = formatDocNo(PREFIX[input.kind], input.docDate, Number(seq.rows[0].no));

      const { rows } = await c.query(
        `insert into documents (tenant_id, kind, doc_no, doc_date, status, parent_doc_id,
                party_id, party_type, party_name, party_tax_id, party_tel, party_email,
                party_addr, party_addr_text, vehicle_id, vehicle, vehicle_plate,
                price_tier, discount, vat_mode, vat_rate, wht_rate,
                subtotal, net_amount, vat_amount, wht_amount, grand_total, payable,
                credit_days, due_date, complaints, findings, approver, proposer,
                warranty_text, received_by, note, created_by,
                discount_mode, discount_pct)
         values (current_tenant_id(),$1,$2,$3,'issued',$4,
                 $5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,
                 $16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,
                 $27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38)
         returning id`,
        [
          input.kind, docNo, input.docDate, input.parentDocId,
          input.partyId, input.partyType, input.partyName, digits(input.partyTaxId),
          input.partyTel, input.partyEmail, JSON.stringify(input.partyAddr), input.partyAddrText,
          input.vehicleId, input.vehicle ? JSON.stringify(input.vehicle) : null, plateOf(input.vehicle),
          input.priceTier,
          money(discount), vatMode, vatRate, input.kind === 'QT' ? 0 : input.whtRate,
          money(t.sub), money(t.net), money(t.vat), money(t.wht), money(t.grand), money(t.payable),
          input.creditDays, dueDate,
          input.kind === 'QT' ? input.complaints : null,
          input.kind === 'QT' ? input.findings : null,
          input.kind === 'QT' ? input.approver : '',
          input.kind === 'QT' ? input.proposer : '',
          input.warrantyText || null, input.receivedBy, input.note, userId,
          input.discountMode ?? 'baht', money(input.discountMode === 'pct' ? (input.discountPct ?? 0) : 0),
        ],
      );
      id = rows[0].id;
    }

    /* ---------- รายการ ---------- */
    for (const [i, it] of input.items.entries()) {
      await c.query(
        `insert into doc_items (tenant_id, doc_id, line_no, product_id, code, oem, name, unit,
                                qty, unit_price, is_service, disc_pct, kit_id)
         values (current_tenant_id(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [id, i + 1, it.productId, it.code, it.oem, it.name || '(ไม่ระบุชื่อรายการ)',
         it.unit, it.qty, money(it.unitPrice), it.isService, clampPct(it.discPct), it.kitId ?? null],
      );
    }

    /* ---------- การรับชำระ ณ วันออกเอกสาร ---------- */
    for (const p of input.payments) {
      if (p.amount <= 0.004) continue;
      await c.query(
        `insert into payments (tenant_id, doc_id, paid_on, amount, method, ref, at_issue, created_by)
         values (current_tenant_id(),$1,$2,$3,$4,$5,true,$6)`,
        [id, input.docDate, money(p.amount), p.method, p.ref, userId],
      );
    }

    /* ---------- ตัดสต๊อก ----------
       ตัดตั้งแต่บันทึกใบส่งมอบ เพราะของออกจากร้านไปแล้ว (ผู้ใช้กำหนด 4 ต.ค. 2569 · ตรงกับรุ่น 6.4)
       ใบเสร็จที่ออกต่อจากใบส่งมอบนั้นไม่ตัดซ้ำ · ใบเสร็จที่ไม่มีใบส่งมอบนำหน้ายังตัดตอนบันทึก
       ใบส่งมอบที่ออกก่อนเปลี่ยนกติกาไม่ได้ตัด ใบเสร็จต่อของมันจึงยังตัดเหมือนเดิม — กติกาอยู่ที่ sales-stock.ts */
    if (await cutsStockWith(c, { id: input.id, kind: input.kind, parentDocId: input.parentDocId })) {
      const cuts: { productId: string; qty: number; note?: string }[] = [];
      for (const it of input.items) {
        /* บรรทัดชุดอะไหล่: ตัดสต๊อกชิ้นส่วนที่ผูกทะเบียน (จำนวนในชุด × จำนวนชุด) */
        if (it.kitId && it.qty > 0) {
          for (const comp of await kitComponents(c, it.kitId)) {
            cuts.push({ productId: comp.productId, qty: comp.qty * it.qty, note: 'ชุดอะไหล่ซ่อมบำรุง' });
          }
          continue;
        }
        if (!it.productId || it.qty === 0) continue;
        cuts.push({ productId: it.productId, qty: it.qty });
      }

      /* ล็อกสินค้าทุกตัวของใบนี้พร้อมกันทีเดียวเรียงตามรหัส ก่อนตัดตัวแรก
         consumeStock ล็อกทีละตัวเองอยู่แล้ว แต่ถ้าปล่อยให้ล็อกตามลำดับบรรทัด
         ใบหนึ่งมี ก ข อีกใบมี ข ก กดพร้อมกันแล้วต่างคนต่างรอกัน (stock-cost.ts) */
      await lockProductsWith(c, cuts.map((x) => x.productId));

      for (const x of cuts) {
        /* ต้นทุนคิดแบบเข้าก่อนออกก่อนแล้วตรึงลงแถวนั้นเลย
           งบกำไรขาดทุนอ่านค่านี้ ไม่ได้คำนวณใหม่ตอนเปิดรายงาน */
        await consumeStock(c, {
          productId: x.productId,
          qty: x.qty,
          movedOn: input.docDate,
          reason: 'sale',
          docId: id,
          userId,
          ...(x.note ? { note: x.note } : {}),
        });
      }
    }

    /* เลขไมล์กลับเข้าทะเบียนรถ — กติกาอยู่ที่ doc-chain.ts เพื่อให้ทดสอบได้ */
    await syncVehicleFromDocWith(c, {
      vehicleId: input.vehicleId,
      mileage: String(input.vehicle?.mileage ?? ''),
      docDate: input.docDate,
    });

    /* ใบเสนอราคาที่ถูกนำไปออกเอกสารต่อ ให้ทำเครื่องหมายว่าออกบิลแล้ว */
    if (input.parentDocId && input.kind !== 'QT') {
      await markParentBilledWith(c, input.parentDocId);
    }

    return { id: id!, docNo };
  }, { sub: 'receipt' });
}

function updateParams(
  id: string, input: SalesDocInput, vatMode: VatMode, vatRate: number,
  t: { sub: number; net: number; vat: number; wht: number; grand: number; payable: number },
  dueDate: string,
  discount: number,
): unknown[] {
  return [
    id, input.docDate, input.partyId, input.partyType, input.partyName,
    digits(input.partyTaxId), input.partyTel, input.partyEmail,
    JSON.stringify(input.partyAddr), input.partyAddrText,
    input.vehicleId, input.vehicle ? JSON.stringify(input.vehicle) : null, plateOf(input.vehicle),
    input.priceTier,
    money(discount), vatMode, vatRate, input.kind === 'QT' ? 0 : input.whtRate,
    money(t.sub), money(t.net), money(t.vat), money(t.wht), money(t.grand), money(t.payable),
    input.creditDays, dueDate,
    input.kind === 'QT' ? input.complaints : null,
    input.kind === 'QT' ? input.findings : null,
    input.kind === 'QT' ? input.approver : '',
    input.kind === 'QT' ? input.proposer : '',
    input.warrantyText || null, input.receivedBy, input.note,
    input.discountMode ?? 'baht', money(input.discountMode === 'pct' ? (input.discountPct ?? 0) : 0),
  ];
}

const money = (v: number) => (Math.round(v * 100) / 100).toFixed(2);
/** ปัดสองตำแหน่งเป็นตัวเลข (money() คืน string สำหรับพารามิเตอร์ SQL) */
const r2 = (v: number) => Math.round(v * 100) / 100;
const digits = (v: string) => String(v ?? '').replace(/\D/g, '');
function addDays(dateIso: string, days: number): string {
  const d = new Date(dateIso + 'T00:00:00');
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/**
 * ยกเลิกเอกสาร — ไม่ลบ เพราะเอกสารภาษีที่ออกแล้วลบไม่ได้ตามกฎหมาย
 * สต๊อกที่ตัดไปต้องคืนกลับด้วย ไม่งั้นของหายจากบัญชีทั้งที่ยังอยู่ในร้าน
 */
export async function voidSalesDoc(id: string, reason: string): Promise<void> {
  return mutate('income', (c, userId) => voidSalesDocWith(c, id, reason, userId), { sub: 'receipt' });
}

/**
 * ยกเลิกทั้งสายเอกสาร — ลูกค้ายกเลิกงาน ใบที่เกิดจากงานนั้นต้องขึ้นยกเลิกให้ครบ
 * (ผู้ใช้กำหนด 19 ก.ย. 2569 · ถามก่อนทุกครั้งผ่านแผงยืนยัน)
 */
export async function voidSalesChain(id: string, reason: string): Promise<void> {
  return mutate('income', async (c, userId) => {
    const chain = await docChainWith(c, id);
    await voidSalesChainWith(c, [chain.self.id, ...chain.related.map((d) => d.id)], reason, userId);
  }, { sub: 'receipt' });
}

/** ใบทั้งสายของเอกสารใบหนึ่ง — ไว้ให้แผงยืนยันบอกว่าจะยกเลิกอะไรบ้าง */
export async function docChainOf(id: string): Promise<DocChainInfo> {
  return query((c) => docChainWith(c, id));
}


/* =====================================================================
   ตัวช่วยสำหรับหน้าจอออกเอกสาร
   ===================================================================== */

export interface PickedProduct {
  /** ชุดอะไหล่ซ่อมบำรุง: id ของชุด (แถวค้นหาที่เป็นชุด) — สินค้าปกติไม่มี */
  kitId?: string;
  id: string;
  code: string;
  oem: string;
  name: string;
  unit: string;
  priceA: number;
  priceB: number;
  priceC: number;
  qtyOnHand: number;
  /** อายุการเก็บ ใช้เติมวันหมดอายุให้ตอนรับของเข้าใบซื้อ — ว่าง = ไม่มีวันหมดอายุ */
  shelfLifeMonths: number | null;
  /** วันหมดอายุของล็อตที่จะถูกตัดก่อน — ว่าง = ไม่มีของที่หมดอายุได้ */
  nearestExpiry: string | null;
}

/**
 * วันหมดอายุที่ใกล้ที่สุดของอะไหล่ที่อยู่บนเอกสาร — ใช้เตือนตอนออกเอกสาร
 *
 * ตอบเป็นวันของล็อตที่**จะถูกตัดก่อน** ไม่ใช่ของทั้งกอง เพราะบรรทัดนั้นจะกินล็อตนั้นก่อน
 * บรรทัดที่ไม่ได้ผูกกับทะเบียนสินค้า (ค่าแรง บรรทัดพิมพ์เอง) ไม่มีล็อตให้ตัด จึงไม่ต้องถาม
 */
export async function lotExpiryOf(ids: (string | null)[]): Promise<Record<string, string>> {
  const want = [...new Set(ids.filter((i): i is string => Boolean(i)))];
  if (want.length === 0) return {};
  return query(async (c) => {
    const { nearestExpiryWith } = await import('./expiry');
    return Object.fromEntries(await nearestExpiryWith(c, want));
  });
}

/** ชุดคอลัมน์ของอะไหล่ที่หน้าออกเอกสารต้องใช้ — ที่เดียว ใช้ทั้งการค้นและการยิง */
const PICK_SELECT = `
  ${REMAINING_LOTS_SQL}
  select p.id, p.code, p.oem, p.name, p.unit, p.price_a, p.price_b, p.price_c,
         p.shelf_life_months, s.qty_on_hand,
         x.nearest_expiry::text as nearest_expiry
    from products p join product_stock s on s.product_id = p.id
    left join (select product_id, min(expires_on) as nearest_expiry
                 from remaining group by product_id) x on x.product_id = p.id`;

const toPickedProduct = (r: any): PickedProduct => ({
  id: r.id, code: r.code, oem: r.oem, name: r.name, unit: r.unit,
  priceA: n(r.price_a), priceB: n(r.price_b), priceC: n(r.price_c),
  qtyOnHand: n(r.qty_on_hand),
  shelfLifeMonths: r.shelf_life_months ?? null,
  nearestExpiry: r.nearest_expiry ?? null,
});

/**
 * ค้นอะไหล่สำหรับหน้าออกเอกสาร — **ค้นบาร์โค้ดด้วย**
 *
 * ปืนยิงบาร์โค้ดทำงานเหมือนคีย์บอร์ดที่พิมพ์เร็วแล้วกด Enter ช่องนี้จึงรับการยิงได้
 * โดยไม่ต้องมีอะไรพิเศษ ขอแค่ค้นบาร์โค้ดเจอ (เดิมค้นแค่รหัส ชื่อ และ OEM)
 */
export async function searchProducts(q: string, limit = 15): Promise<PickedProduct[]> {
  const term = q.trim();
  return query(async (c) => {
    const { rows } = await c.query(
      `${PICK_SELECT}
       where p.active and ($1 = '' or upper(p.barcode) = any($4) or p.barcode ilike $2 or p.code ilike $2
                        or p.name ilike $2 or p.oem ilike $2)
       /* ตัวที่ตรงเป๊ะมาก่อนเสมอ — ยิงบาร์โค้ดแล้วต้องได้ตัวนั้นเป็นตัวแรก
          ไม่ใช่ตัวที่บังเอิญมีเลขนั้นอยู่กลางชื่อ · รูปแบบเทียบเท่า (UPC-A ↔ EAN-13 นำ 0) นับว่าตรงเป๊ะด้วย */
       order by case when upper(p.barcode) = any($4) then 0
                     when upper(p.code) = upper($1) then 1
                     when upper(p.oem) = upper($1) then 2 else 3 end,
                p.code
       limit $3`,
      [term, `%${term}%`, limit, barcodeAliases(term).map((a) => a.toUpperCase())],
    );
    return rows.map(toPickedProduct);
  });
}

/**
 * อะไหล่หลายตัวตามรหัสภายใน — ใช้ตอนเปลี่ยนระดับราคาแล้วต้องปรับราคาทุกบรรทัดที่ผูกทะเบียนไว้
 *
 * เดิมหน้าจอเอารหัสของทุกบรรทัดมาต่อกันด้วยเว้นวรรคแล้วส่งเข้า searchProducts() ซึ่งค้นทั้งก้อน
 * เป็นคำเดียว — ใบที่มีสองบรรทัดขึ้นไปจึงไม่เจออะไรเลย ราคาไม่เปลี่ยนสักบรรทัดทั้งที่กดตกลงไปแล้ว
 * ที่นี่ไม่กรอง active: ของที่ปิดใช้งานไปแล้วแต่ยังอยู่บนใบ ก็ต้องปรับราคาตามระดับได้
 */
export async function productsByIds(ids: string[]): Promise<PickedProduct[]> {
  const list = [...new Set(ids)].filter(isUuid).slice(0, 500);
  if (list.length === 0) return [];
  return query(async (c) => {
    const { rows } = await c.query(`${PICK_SELECT} where p.id = any($1::uuid[])`, [list]);
    return rows.map(toPickedProduct);
  });
}

/** อะไหล่ตามรหัสภายใน — ใช้ต่อจากการยิงที่รู้ตัวแล้วว่าเป็นตัวไหน */
async function pickedById(
  c: pg.PoolClient | pg.Client, id: string,
): Promise<PickedProduct | null> {
  const { rows } = await c.query(`${PICK_SELECT} where p.id = $1`, [id]);
  return rows[0] ? toPickedProduct(rows[0]) : null;
}

export type DocScan =
  | { kind: 'one'; qty: number; product: PickedProduct }
  | { kind: 'inactive'; code: string; name: string }
  | { kind: 'many'; term: string; count: number }
  | { kind: 'none'; term: string };

/**
 * ยิงบาร์โค้ดเข้าหน้าออกเอกสาร
 *
 * คืนตัวสินค้าพร้อมราคาให้ฝั่งหน้าจอเอาไปใส่เป็นบรรทัดเอง — ไม่ได้เขียนลงเอกสารที่นี่
 * เพราะเอกสารยังเป็นร่างอยู่ในหน้าจอ ยังไม่มีตัวตนในฐานข้อมูลจนกว่าจะกดบันทึก
 *
 * กติกาการค้นใช้ชุดเดียวกับใบตรวจนับ (scan.ts) และจำนวนนำหน้าแบบ `40*ABC123`
 */
export async function scanForDoc(raw: string): Promise<DocScan> {
  const { qty, term } = parseScan(raw);
  if (!term) return { kind: 'none', term };

  return query(async (c) => {
    const hit = await findByScanWith(c, term);
    if (hit.kind === 'none') return { kind: 'none', term };
    if (hit.kind === 'many') return { kind: 'many', term, count: hit.count };
    if (hit.kind === 'inactive') {
      return { kind: 'inactive', code: hit.code, name: hit.name };
    }

    const product = await pickedById(c, hit.productId);
    return product ? { kind: 'one', qty, product } : { kind: 'none', term };
  });
}

export interface PickedContact {
  id: string;
  code: string;
  name: string;
  type: 'person' | 'company';
  taxId: string;
  tel: string;
  email: string;
  addr: Record<string, string>;
  addrText: string;
  creditDays: number;
  vehicles: { id: string; label: string; data: Record<string, string> }[];
}

/**
 * ดึงผู้ติดต่อรายเดียวมาในรูปแบบเดียวกับที่ช่องค้นหาคืนให้
 *
 * ใช้ตอนเปิดใบซ่อมจากแถวทะเบียนลูกค้า — ต้องได้ผลเหมือนกดเลือกด้วยมือทุกช่อง
 * รวมถึงรถในทะเบียน ไม่ใช่แค่ชื่อกับเบอร์โทร
 */
export async function pickContactById(id: string): Promise<PickedContact | null> {
  return query(async (c) => {
    const { rows } = await c.query(`select k.* from contacts k where k.id = $1`, [id]);
    if (!rows[0]) return null;
    return (await toPicked(c, rows))[0] ?? null;
  });
}

export async function searchCustomers(q: string, limit = 15): Promise<PickedContact[]> {
  const term = q.trim();
  return query(async (c) => {
    const { rows } = await c.query(
      `select k.* from contacts k
       where k.kind = 'customer'
         and ($1 = '' or k.code ilike $2 or k.org_name ilike $2
              or k.first_name ilike $2 or k.last_name ilike $2 or k.tel ilike $2
              or exists (select 1 from vehicles v where v.contact_id = k.id
                         and (v.plate_b ilike $2 or v.plate_a ilike $2)))
       order by k.code limit $3`,
      [term, `%${term}%`, limit],
    );
    return toPicked(c, rows);
  });
}

/** แปลงแถว contacts เป็น PickedContact พร้อมรถในทะเบียน — ที่เดียวเพื่อให้ทุกทางเข้าได้ผลเท่ากัน */
async function toPicked(
  c: pg.PoolClient | pg.Client,
  /* แถวดิบจาก pg — addr เป็น jsonb จึงไม่ใช่สตริงทั้งก้อน */
  rows: Record<string, any>[],
): Promise<PickedContact[]> {
  {

    const ids = rows.map((r) => r.id);
    const veh = ids.length
      ? (await c.query(`select * from vehicles where contact_id = any($1) order by created_at`, [ids])).rows
      : [];

    return rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.type === 'company'
        ? r.org_name
        : [r.prefix, r.first_name, r.last_name].filter(Boolean).join(' '),
      type: r.type as 'person' | 'company',
      taxId: r.tax_id ?? '',
      tel: r.tel,
      email: r.email ?? '',
      addr: r.addr ?? {},
      addrText: addrLineOf({ addr: r.addr ?? {}, addrText: r.addr_text ?? '' }),
      creditDays: Number(r.credit_days),
      vehicles: (veh as Record<string, string>[])
        .filter((v) => v.contact_id === r.id)
        .map((v) => ({
          id: v.id,
          label: [[v.brand, v.model].filter(Boolean).join(' '),
                  [v.plate_a, v.plate_b].filter(Boolean).join(' ')].filter(Boolean).join(' · ') || 'ไม่ระบุ',
          data: {
            brand: v.brand, model: v.model, year: v.year, color: v.color,
            plateA: v.plate_a, plateB: v.plate_b, plateProv: v.plate_province,
            engineNo: v.engine_no, chassisNo: v.chassis_no, mileage: v.mileage,
          },
        })),
    }));
  }
}

/** โหลดเอกสารต้นทางมาตั้งต้นเอกสารใหม่ในสายเดียวกัน */
/** ตัวห่อของ resolveSourceForNewWith — กติกาอยู่ที่ doc-chain.ts เพื่อให้ทดสอบได้ */
export async function resolveSourceForNew(
  fromId: string,
  kind: SalesKind,
): Promise<{ sourceId: string; movedTo: { id: string; docNo: string } | null }> {
  return query((c) => resolveSourceForNewWith(c, fromId, kind));
}

/**
 * @param allowVoid ยอมให้คัดลอกจากเอกสารที่ถูกยกเลิกแล้ว — ใช้ตอนกด "คัดลอกใบใหม่"
 *   ซึ่งเป็นทางออกเดียวที่เหลือของใบที่ยกเลิกไปแล้ว ตัวใบเดิมไม่ถูกแตะต้อง
 */
/**
 * เลขที่ "ถัดไป" ของเดือนสำหรับโชว์ทันทีในฟอร์ม (ผู้ใช้ขอเห็นเลขก่อนบันทึก)
 * ไม่จองเลข — เลขจริงออกใน saveSalesDoc ตอนบันทึก ถ้ามีคนบันทึกแทรก เลขจริงจะขยับไป 1
 * คืน seq ให้ฝั่งเว็บประกอบเองตามวันที่ที่ผู้ใช้เปลี่ยนได้
 */
export async function peekDocSeq(kind: string, iso: string): Promise<number> {
  return query(async (c) => {
    const { rows } = await c.query(
      `select last_no from doc_sequences
       where tenant_id = current_tenant_id() and kind = $1::doc_kind and period = $2`,
      [kind, docNoPeriod(iso)],
    );
    return (rows[0] ? Number(rows[0].last_no) : 0) + 1;
  });
}

/** ใบที่ออกต่อจากใบนี้ (ไม่นับที่ยกเลิก) — ไว้วาดขั้นตอน A→B→C */
export async function childOf(id: string): Promise<ChildRef | null> {
  return query((c) => activeChildWith(c, id));
}

/**
 * ใบเปล่าตามชนิด — ใช้ทั้งหน้าออกเอกสารและหน้าขายหน้าร้าน
 * `vatRegistered: false` = ร้านไม่จด VAT ใบใหม่เริ่มที่ไม่คิดภาษี (newDocVatMode)
 */
export function blankSalesDoc(kind: SalesKind, warranty: string, whtRate: number, vatRegistered = true): SalesDocInput {
  return {
    kind,
    docDate: today(),
    parentDocId: null,
    partyId: null, partyType: 'person', partyName: '', partyTaxId: '',
    partyTel: '', partyEmail: '', partyAddr: {}, partyAddrText: '',
    vehicleId: null, vehicle: null,
    priceTier: 'A',
    discount: 0,
    discountMode: 'baht',
    discountPct: 0,
    vatMode: newDocVatMode(kind, vatRegistered),
    whtRate: kind === 'QT' ? 0 : whtRate,
    creditDays: 0,
    complaints: ['', '', ''], findings: ['', '', ''],
    approver: '', proposer: '',
    warrantyText: kind === 'RC' ? warranty : '',
    receivedBy: '', note: '',
    items: [], payments: [],
  };
}

/** ตรวจเลขไมล์ก่อนเปิดแผงยืนยัน — กติกาเดียวกับตอนบันทึก (mileage.ts) */
export async function checkDocMileage(opts: {
  kind: string; vehicleId: string | null; docId: string | null; parentDocId: string | null;
  docDate: string; mileage: string;
}): Promise<MileageCheck> {
  return query((c) => checkDocMileageWith(c, opts));
}

/** ใบนี้ตัดสต๊อกไปแล้วไหม (ถือสต๊อกอยู่) — ใบเสร็จที่ออกต่อจากใบส่งมอบที่ถือสต๊อกไม่ตัดซ้ำ (sales-stock.ts) */
export async function docHoldsStock(id: string): Promise<boolean> {
  return query((c) => holdsStockWith(c, id));
}

/** ใบเสร็จที่ออกต่อจากใบส่งมอบใบนี้เป็นคนถือสต๊อก (ใบส่งมอบที่ออกก่อนเปลี่ยนกติกา) — แก้ใบส่งมอบแล้วไม่ตัดซ้ำ */
export async function receiptHoldsStockOf(id: string): Promise<boolean> {
  return query((c) => receiptHoldsStockWith(c, id));
}

/**
 * ชนิดของใบต้นทางของใบนี้ — ฟอร์มแก้ไขใช้ตัดสินช่อง VAT ของร้านที่ไม่จด VAT
 * (ใบเสร็จที่ออกต่อจากใบกำกับภาษีต้องคิด VAT ตามใบกำกับ ดู vatChoices)
 */
export async function parentKindOf(id: string): Promise<SalesKind | null> {
  return query(async (c) => {
    const { rows } = await c.query(
      `select p.kind::text as kind
         from documents d join documents p on p.id = d.parent_doc_id
        where d.id = $1`,
      [id],
    );
    return (rows[0]?.kind as SalesKind | undefined) ?? null;
  });
}

/** เลขที่ของเอกสาร — ฟอร์มแก้ไขโชว์ในช่อง "เลขที่เอกสาร" */
export async function docNoOf(id: string): Promise<string | null> {
  return query(async (c) => {
    const { rows } = await c.query(`select doc_no from documents where id = $1`, [id]);
    return (rows[0]?.doc_no as string | undefined) ?? null;
  });
}

export async function loadDocForCopy(
  id: string,
  allowVoid = false,
): Promise<SalesDocInput | null> {
  return query(async (c) => {
    const { rows } = await c.query(
      `select d.*, d.kind::text as kind_text, d.vat_mode::text as vat_mode_text
       from documents d where d.id = $1 ${allowVoid ? '' : "and d.status <> 'void'"}`,
      [id],
    );
    const d = rows[0];
    if (!d) return null;

    const items = await c.query(
      `select * from doc_items where doc_id = $1 order by line_no`, [id],
    );

    return {
      kind: d.kind_text as SalesKind,
      docDate: d.doc_date,
      /* คืน parent จริงของเอกสารนี้ — หน้าที่เอาไปออกใบต่อจะตั้ง parent ใหม่เองทับค่านี้ */
      parentDocId: d.parent_doc_id,
      partyId: d.party_id,
      partyType: d.party_type,
      partyName: d.party_name,
      partyTaxId: d.party_tax_id,
      partyTel: d.party_tel,
      partyEmail: d.party_email,
      partyAddr: d.party_addr ?? {},
      partyAddrText: d.party_addr_text,
      vehicleId: d.vehicle_id,
      vehicle: d.vehicle,
      priceTier: d.price_tier,
      discount: n(d.discount),
      discountMode: (d.discount_mode ?? 'baht') as DiscountMode,
      discountPct: n(d.discount_pct),
      vatMode: d.vat_mode_text as VatMode,
      whtRate: n(d.wht_rate),
      creditDays: Number(d.credit_days),
      complaints: d.complaints ?? [],
      findings: d.findings ?? [],
      approver: d.approver ?? '',
      proposer: d.proposer ?? '',
      warrantyText: d.warranty_text ?? '',
      receivedBy: d.received_by ?? '',
      note: d.note ?? '',
      items: items.rows.map((r) => ({
        productId: r.product_id,
        code: r.code, oem: r.oem, name: r.name, unit: r.unit,
        qty: n(r.qty), unitPrice: n(r.unit_price), isService: r.is_service, kitId: r.kit_id ?? null,
        discPct: n(r.disc_pct),
      })),
      payments: [],
    };
  });
}

/**
 * โหลดใบมาแก้ — ได้รหัสและฉบับของใบติดมาด้วย (doc-version.ts)
 *
 * **อ่านฉบับก่อนอ่านเนื้อหา** ถ้ามีคนบันทึกคั่นกลาง ฟอร์มจะได้เนื้อหาใหม่แต่ถือฉบับเก่า
 * กดบันทึกแล้วโดนเตือนทั้งที่ไม่มีใครทับใคร — เตือนเกินดีกว่าทับเงียบ
 * ถ้าสลับลำดับ ฟอร์มจะได้เนื้อหาเก่าแต่ถือฉบับใหม่ แล้วทับงานของอีกคนได้โดยไม่มีอะไรเตือน
 */
export async function loadDocForEdit(id: string): Promise<SalesDocInput | null> {
  const baseVersion = await query((c) => docVersionWith(c, id));
  if (!baseVersion) return null;
  const doc = await loadDocForCopy(id);
  return doc ? { ...doc, id, baseVersion } : null;
}

/** เอกสารนี้แก้ไขได้ไหม */
/** แก้ในใบเดิมได้ไหม — กติกาตามต้นแบบอยู่ที่ doc-lock.ts */
export async function canEdit(id: string): Promise<{ ok: boolean; reason?: string }> {
  return query((c) => editRuleWith(c, id));
}

/** ข้อความรับประกันตั้งต้นของร้าน */
/** หมายเหตุมาตรฐานของร้าน — เติมให้ตอนสร้างเอกสารใหม่ทุกชนิด (ตั้งที่ 07 ตั้งค่าร้าน) */
export async function getDefaultNote(): Promise<string> {
  return query(async (c) => {
    const { rows } = await c.query(
      `select coalesce(note_default, '') as n from tenants where id = current_tenant_id()`,
    );
    return rows[0].n;
  });
}

export async function getDefaultWarranty(): Promise<string> {
  return query(async (c) => {
    const { rows } = await c.query(
      `select coalesce(warranty_text, '') as w from tenants where id = current_tenant_id()`,
    );
    return rows[0].w;
  });
}

/** ใบที่ยังค้าง ให้เลือกตอนออกเอกสารใหม่จากศูนย์ — กติกาอยู่ที่ doc-chain.ts */
export async function openDocsFor(
  target: 'invoice' | 'receipt',
  search?: string,
): Promise<OpenDoc[]> {
  return query((c) => openDocsForWith(c, target, { search }));
}

export type { OpenDoc };
