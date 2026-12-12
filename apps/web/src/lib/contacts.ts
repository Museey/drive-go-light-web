import 'server-only';
import { assertCanEdit, query } from './auth';
import { mutate } from './mutate';
import { CONTACT_MONEY_SQL } from './contact-totals';
import { DEBT_PAID_SQL } from './debt-paid';
import { docMileageSql } from './mileage';
import { syncVehiclesWith } from './contact-vehicles';

const n = (v: unknown): number => Number(v ?? 0);

export interface Vehicle {
  id?: string;
  brand: string;
  model: string;
  year: string;
  color: string;
  plateA: string;
  plateB: string;
  plateProvince: string;
  engineNo: string;
  chassisNo: string;
  mileage: string;
  /** อื่นๆ — ชื่อผู้ขับ + เบอร์ (027) */
  other?: string;
}

export interface ContactAddr {
  no?: string; village?: string; moo?: string; soi?: string; road?: string;
  subdistrict?: string; district?: string; province?: string; zip?: string;
}

export interface Contact {
  id: string;
  code: string;
  kind: 'customer' | 'vendor';
  type: 'person' | 'company';
  prefix: string;
  firstName: string;
  lastName: string;
  orgName: string;
  taxId: string;
  addr: ContactAddr;
  addrText: string;
  tel: string;
  tel2: string;
  email: string;
  note: string;
  creditDays: number;
  createdOn: string;
  /** ชื่อที่ใช้แสดง */
  displayName: string;
  vehicleCount: number;
  /** ทะเบียนรถที่ดูแล เช่น "1กก 1234 กรุงเทพมหานคร" เรียงตามที่เพิ่ม — มีเฉพาะรายการจาก listContacts */
  plates: string[];
  /** id ของรถเรียงคู่กับ plates — ไว้ลิงก์ไปหน้าประวัติของรถคันนั้น */
  vehicleIds: string[];
  vehicles?: Vehicle[];
  /**
   * ยอดสะสม — ผลรวมยอดที่ต้องชำระของเอกสารที่ผูกกับผู้ติดต่อรายนี้
   * ผู้ติดต่อที่เป็นทั้งลูกค้าและผู้ขายได้ยอดของทั้งสองฝั่งรวมกัน ตามรุ่น 6.4
   */
  spent: number;
  /** คงค้าง — ผลรวมส่วนที่ยังไม่ได้ชำระ ใบที่จ่ายเกินไม่ทำให้ติดลบ */
  owe: number;
}

/** ชื่อสำหรับแสดง — ตรงกับ custName() ของโปรแกรมเดิม */
/**
 * ที่อยู่แบบมีคำนำหน้าครบ (ผู้ใช้กำหนด): เลขที่ · หมู่บ้าน/อาคาร · หมู่ที่ · ซอย · ถนน · ตำบล/แขวง · อำเภอ/เขต · จังหวัด · รหัสไปรษณีย์
 * กรุงเทพฯ ใช้ แขวง/เขต ที่อื่นใช้ ต./อ. — เว้นช่องที่ไม่ได้กรอก
 */
export function formatAddr(a: ContactAddr | null | undefined): string {
  if (!a) return '';
  const bkk = /กรุงเทพ|กทม/.test(a.province ?? '');
  const parts = [
    a.no ? `เลขที่ ${a.no}` : '', a.village ?? '', a.moo ? `หมู่ที่ ${a.moo}` : '', a.soi ? `ซอย${a.soi.startsWith('ซ') ? ' ' : ' '}${a.soi}` : '',
    a.road ? `ถนน${a.road}` : '', a.subdistrict ? `${bkk ? 'แขวง' : 'ต.'}${a.subdistrict}` : '', a.district ? `${bkk ? 'เขต' : 'อ.'}${a.district}` : '',
    a.province ? (bkk ? a.province : `จ.${a.province}`) : '', a.zip ?? '',
  ];
  return parts.filter(Boolean).join(' ').replace(/\s+/g, ' ').trim();
}

/** ที่อยู่ที่ใช้แสดง/พิมพ์: ถ้าพิมพ์ที่อยู่เต็มเองไว้ใช้อันนั้น ไม่งั้นประกอบจากช่องแยก */
export const addrLineOf = (c: { addr?: ContactAddr | null; addrText?: string | null }): string =>
  (c.addrText ?? '').trim() || formatAddr(c.addr);

export const displayName = (c: {
  type: string; orgName: string; prefix: string; firstName: string; lastName: string;
}): string =>
  c.type === 'company'
    ? c.orgName
    : [c.prefix, c.firstName, c.lastName].filter(Boolean).join(' ');

function toContact(r: any): Contact {
  const base = {
    type: r.type, orgName: r.org_name, prefix: r.prefix,
    firstName: r.first_name, lastName: r.last_name,
  };
  return {
    id: r.id,
    code: r.code,
    kind: r.kind,
    type: r.type,
    prefix: r.prefix,
    firstName: r.first_name,
    lastName: r.last_name,
    orgName: r.org_name,
    taxId: r.tax_id ?? '',
    addr: r.addr ?? {},
    addrText: r.addr_text ?? '',
    tel: r.tel,
    tel2: r.tel2,
    email: r.email ?? '',
    note: r.note,
    creditDays: Number(r.credit_days),
    createdOn: r.created_on,
    displayName: displayName(base),
    vehicleCount: Number(r.vehicle_count ?? 0),
    plates: Array.isArray(r.plates) ? r.plates : [],
    vehicleIds: Array.isArray(r.vehicle_ids) ? r.vehicle_ids : [],
    spent: n(r.spent),
    owe: n(r.owe),
  };
}

const PAGE_SIZE = 40;

export async function listContacts(opts: {
  search?: string;
  kind?: string;
  type?: string;
  page?: number;
  /** ขอทุกแถวโดยไม่แบ่งหน้า — ใช้ตอนสั่งพิมพ์รายชื่อ */
  all?: boolean;
  pageSize?: number;
  /** เฉพาะรายที่มียอดค้าง — แถบสรุปบนหน้าทะเบียนกดแล้วมาที่นี่ (26 พ.ย. 2569) */
  oweOnly?: boolean;
}): Promise<{ rows: Contact[]; total: number }> {
  const page = Math.max(1, opts.page ?? 1);
  const search = (opts.search ?? '').trim();

  return query(async (c) => {
    const where: string[] = [];
    const params: unknown[] = [];

    if (opts.kind === 'customer' || opts.kind === 'vendor') {
      params.push(opts.kind);
      where.push(`k.kind = $${params.length}`);
    }
    if (opts.type === 'person' || opts.type === 'company') {
      params.push(opts.type);
      where.push(`k.type = $${params.length}`);
    }
    if (search) {
      params.push(`%${search}%`);
      const i = params.length;
      // ค้นจากชื่อ รหัส เบอร์โทร และทะเบียนรถ — ทะเบียนคือสิ่งที่หน้าเคาน์เตอร์จำได้
      where.push(`(k.code ilike $${i} or k.org_name ilike $${i}
                   or k.first_name ilike $${i} or k.last_name ilike $${i}
                   or k.tel ilike $${i} or k.tel2 ilike $${i}
                   or exists (select 1 from vehicles v
                              where v.contact_id = k.id
                                and (v.plate_b ilike $${i} or v.plate_a ilike $${i})))`);
    }

    /* ยอดค้างใช้นิยามเดียวกับคอลัมน์ "คงค้าง" ในตาราง (CONTACT_MONEY_SQL) — ตัวกรองกับตัวเลขในแถวจึงตรงกันเสมอ */
    if (opts.oweOnly) {
      where.push(`coalesce((select mo.owe from (${CONTACT_MONEY_SQL}) mo where mo.party_id = k.id), 0) > 0.004`);
    }

    const whereSql = where.length ? `where ${where.join(' and ')}` : '';

    const totalRes = await c.query(`select count(*)::int as c from contacts k ${whereSql}`, params);

    const size = opts.pageSize ?? PAGE_SIZE;
    const limitSql = opts.all
      ? ''
      : `limit $${params.length + 1} offset $${params.length + 2}`;
    if (!opts.all) params.push(size, (page - 1) * size);

    const { rows } = await c.query(
      `with money as (${CONTACT_MONEY_SQL})
       select k.*,
              (select count(*) from vehicles v where v.contact_id = k.id) as vehicle_count,
              /* ทะเบียนรถในคำสั่งเดียวกัน — ตารางแสดงทะเบียนจริง (ผู้ใช้แจ้ง) ไม่ยิงถามทีละแถว */
              array(select trim(concat_ws(' ', nullif(v.plate_a, ''), nullif(v.plate_b, ''), nullif(v.plate_province, '')))
                      from vehicles v
                     where v.contact_id = k.id and coalesce(v.plate_a, '') || coalesce(v.plate_b, '') <> ''
                     order by v.created_at) as plates,
              array(select v.id::text from vehicles v
                     where v.contact_id = k.id and coalesce(v.plate_a, '') || coalesce(v.plate_b, '') <> ''
                     order by v.created_at) as vehicle_ids,
              coalesce(m.spent, 0) as spent,
              coalesce(m.owe, 0)   as owe
       from contacts k
       left join money m on m.party_id = k.id
       ${whereSql}
       order by k.code
       ${limitSql}`,
      params,
    );

    return { total: totalRes.rows[0].c, rows: rows.map(toContact) };
  });
}

export interface ContactSummary {
  /** จำนวนรายทั้งหมดของชนิดนี้ */
  total: number;
  /** รายที่มียอดค้าง */
  owing: number;
  /** ยอดค้างรวมของทุกราย */
  oweTotal: number;
  /** รถในทะเบียนของลูกค้า — ผู้ขายเป็นศูนย์ */
  vehicles: number;
}

/**
 * ตัวเลขแถบสรุปบนหน้าทะเบียน — ทั้งทะเบียนของชนิดนั้น ไม่ขึ้นกับคำค้นหรือหน้าที่เปิดอยู่
 * ยอดค้างมาจาก CONTACT_MONEY_SQL ตัวเดียวกับคอลัมน์ในตารางและตัวกรอง oweOnly
 */
export async function contactSummary(kind: 'customer' | 'vendor'): Promise<ContactSummary> {
  return query(async (c) => {
    const { rows } = await c.query(
      `with money as (${CONTACT_MONEY_SQL})
       select count(*)::int as total,
              count(*) filter (where coalesce(m.owe, 0) > 0.004)::int as owing,
              coalesce(sum(m.owe), 0) as owe_total,
              (select count(*)::int from vehicles v join contacts kk on kk.id = v.contact_id where kk.kind = $1) as vehicles
         from contacts k left join money m on m.party_id = k.id
        where k.kind = $1`, [kind]);
    const r = rows[0];
    return {
      total: n(r.total), owing: n(r.owing),
      oweTotal: Math.round(n(r.owe_total) * 100) / 100, vehicles: n(r.vehicles),
    };
  });
}

export async function getContact(id: string): Promise<Contact | null> {
  return query(async (c) => {
    const { rows } = await c.query(
      `with money as (${CONTACT_MONEY_SQL})
       select k.*,
              (select count(*) from vehicles v where v.contact_id = k.id) as vehicle_count,
              coalesce(m.spent, 0) as spent,
              coalesce(m.owe, 0)   as owe
       from contacts k
       left join money m on m.party_id = k.id
       where k.id = $1`,
      [id],
    );
    if (!rows[0]) return null;

    const veh = await c.query(
      `select * from vehicles where contact_id = $1 order by created_at`, [id],
    );

    return {
      ...toContact(rows[0]),
      vehicles: veh.rows.map((v) => ({
        id: v.id,
        brand: v.brand, model: v.model, year: v.year, color: v.color,
        plateA: v.plate_a, plateB: v.plate_b, plateProvince: v.plate_province,
        engineNo: v.engine_no, chassisNo: v.chassis_no, mileage: v.mileage, other: v.other ?? '',
      })),
    };
  });
}

/** ประวัติซื้อขายของผู้ติดต่อรายหนึ่ง — ตรงกับ custHistory / vendHistory ของเดิม */
export interface ContactHistory {
  docs: {
    id: string; kind: string; docNo: string; docDate: string;
    payable: number; paid: number; outstanding: number;
    dueDate: string | null; hasReceipt: boolean;
    /** ทะเบียนรถที่ซ่อมในใบนั้น (snapshot ตอนออกใบ) — ใบซื้อ/ค่าใช้จ่ายว่าง */
    vehiclePlate: string;
    /** เลขไมล์ที่กรอกบนใบนั้น (12 ธ.ค. 2569) — null = ไม่ได้กรอก */
    mileage: number | null;
  }[];
  totalAmount: number;
  totalOutstanding: number;
  lastDocDate: string | null;
}

export async function getContactHistory(id: string): Promise<ContactHistory> {
  return query(async (c) => {
    const { rows } = await c.query(
      `select d.id, d.kind::text as kind, d.doc_no, d.doc_date, d.payable, d.due_date, d.vehicle_plate,
              ${docMileageSql('d')} as km,
              coalesce(p.paid, 0) as paid,
              exists (select 1 from documents x
                       where x.parent_doc_id = d.id and x.kind = 'RC' and x.status <> 'void') as has_receipt
       from documents d
       left join ${DEBT_PAID_SQL} p
              on p.doc_id = d.id
       where d.party_id = $1 and d.status <> 'void' and d.kind <> 'QT'
       /* ใบที่บันทึกล่าสุดอยู่บนสุด (ผู้ใช้กำหนด 17 ก.ย. 2569) — เวลาเท่ากัน (นำเข้า/กู้คืนทั้งชุด) ค่อยเรียงวันที่ → เลขที่ */
       order by d.created_at desc, d.doc_date desc, d.doc_no desc
       limit 100`,
      [id],
    );

    const docs = rows.map((r) => {
      const payable = n(r.payable);
      const paid = n(r.paid);
      return {
        id: r.id, kind: r.kind, docNo: r.doc_no, docDate: r.doc_date,
        payable, paid, dueDate: r.due_date as string | null, hasReceipt: Boolean(r.has_receipt),
        vehiclePlate: (r.vehicle_plate as string | null) ?? '',
        mileage: r.km === null ? null : Number(r.km),
        outstanding: Math.round((payable - paid) * 100) / 100,
      };
    });

    return {
      docs,
      /* ใบส่งมอบที่มีใบเสร็จออกต่อแล้วไม่นับซ้ำ — หนี้ก้อนเดียวกัน นับที่ใบเสร็จ (debt-paid.ts)
         เดิมบวกทั้งสองใบ ยอดสะสมและยอดค้างของลูกค้าที่ออกครบทั้งสองใบจึงเป็นสองเท่า */
      totalAmount: Math.round(
        docs.filter((d) => !d.hasReceipt).reduce((s, d) => s + d.payable, 0) * 100) / 100,
      totalOutstanding: Math.round(
        docs.filter((d) => !d.hasReceipt && d.outstanding > 0.004)
          .reduce((s, d) => s + d.outstanding, 0) * 100,
      ) / 100,
      lastDocDate: docs[0]?.docDate ?? null,
    };
  });
}

/* =====================================================================
   การเขียนข้อมูล
   ===================================================================== */

export interface ContactInput {
  id?: string;
  code: string;
  kind: 'customer' | 'vendor';
  type: 'person' | 'company';
  prefix: string;
  firstName: string;
  lastName: string;
  orgName: string;
  taxId: string;
  addr: ContactAddr;
  addrText: string;
  tel: string;
  tel2: string;
  email: string;
  note: string;
  creditDays: number;
  vehicles: Vehicle[];
}

/** ออกรหัสถัดไป — CUS-0001 หรือ VEN-0001 ตามชนิด เหมือน nextCustCode() ของเดิม */
export async function nextContactCode(kind: 'customer' | 'vendor'): Promise<string> {
  return query(async (c) => {
    const prefix = kind === 'vendor' ? 'VEN-' : 'CUS-';
    /* นับเฉพาะเลขท้าย 1–9 หลัก — ช่องรหัสพิมพ์อะไรก็ได้ (เบอร์โทร ทะเบียนรถ)
       รหัสอย่าง CUS-100302306445 ทำ ::int ล้นจนเปิดฟอร์มเพิ่มใหม่ไม่ได้ทั้งอู่ (31 ต.ค. 2569)
       และต่อให้ไม่ล้น ลำดับของทั้งอู่ก็จะไปต่อจากเลขนั้น — รหัสที่ไม่ได้มาจากลำดับปกติจึงไม่นับ */
    const { rows } = await c.query(
      `select coalesce(max(substring(code from '[0-9]+$')::int), 0) as last
       from contacts where kind = $1 and code ~ ('^' || $2 || '[0-9]{1,9}$')`,
      [kind, prefix],
    );
    return prefix + String(Number(rows[0].last) + 1).padStart(4, '0');
  });
}

export async function saveContact(input: ContactInput): Promise<string> {
  /* ทะเบียนลูกค้ากับทะเบียนผู้ขายเป็นคนละแท็บ สิทธิ์แก้ไขจึงแยกกัน */
  return mutate('customer', async (c, _userId, session) => {
    let id = input.id;

    if (id) {
      /* ชนิดในฟอร์มมาจากผู้ใช้ — ต้องมีสิทธิ์แก้แท็บของ**แถวเดิม**ด้วย
         ไม่งั้นคนที่แก้ได้แค่ทะเบียนลูกค้า ส่ง kind=customer มากับ id ของผู้ขายแล้วแก้ผู้ขายได้ */
      const before = await c.query(`select kind::text as kind from contacts where id = $1`, [id]);
      if (!before.rows[0]) throw new Error('ไม่พบผู้ติดต่อรายนี้ — อาจถูกลบไปแล้ว');
      if (before.rows[0].kind !== input.kind) assertCanEdit(session, 'customer', before.rows[0].kind);

      await c.query(
        `update contacts set code=$2, kind=$3, type=$4, prefix=$5, first_name=$6, last_name=$7,
                org_name=$8, tax_id=$9, addr=$10, addr_text=$11, tel=$12, tel2=$13,
                email=$14, note=$15, credit_days=$16
         where id=$1`,
        [id, input.code, input.kind, input.type, input.prefix, input.firstName, input.lastName,
         input.orgName, input.taxId || null, JSON.stringify(input.addr), input.addrText,
         input.tel, input.tel2, input.email || null, input.note, input.creditDays],
      );
    } else {
      const { rows } = await c.query(
        `insert into contacts (tenant_id, code, kind, type, prefix, first_name, last_name,
                               org_name, tax_id, addr, addr_text, tel, tel2, email, note, credit_days)
         values (current_tenant_id(),$1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
         returning id`,
        [input.code, input.kind, input.type, input.prefix, input.firstName, input.lastName,
         input.orgName, input.taxId || null, JSON.stringify(input.addr), input.addrText,
         input.tel, input.tel2, input.email || null, input.note, input.creditDays],
      );
      id = rows[0].id;
    }

    /* รถ — ผู้ขายไม่แตะ (ฟอร์มผู้ขายไม่มีส่วนรถ) · ดู syncVehiclesWith */
    await syncVehiclesWith(c, id!, input.kind, input.vehicles);

    return id!;
  }, { sub: input.kind });
}

/**
 * ลบผู้ติดต่อได้เฉพาะที่ยังไม่มีเอกสารอ้างถึง
 *
 * ถ้ามีเอกสารแล้วห้ามลบ เพราะเสียประวัติซื้อขายและลูกหนี้ค้างชำระไปด้วย
 * (ตัวคอลัมน์ตั้งเป็น ON DELETE SET NULL ลบไปเอกสารก็ไม่พังแต่ตามรอยกลับไม่ได้อีก)
 */
export async function deleteContact(
  id: string, kind: 'customer' | 'vendor' = 'customer',
): Promise<{ ok: boolean; reason?: string }> {
  return mutate('customer', async (c, _userId, session) => {
    /* สิทธิ์ดูจากชนิดของแถวจริง ไม่ใช่ค่า kind ที่ผู้เรียกส่งมา */
    const row = await c.query(`select kind::text as kind from contacts where id = $1`, [id]);
    if (!row.rows[0]) return { ok: false, reason: 'ไม่พบผู้ติดต่อรายนี้ — อาจถูกลบไปแล้ว' };
    assertCanEdit(session, 'customer', row.rows[0].kind);

    const { rows } = await c.query(
      `select count(*)::int as c from documents where party_id = $1`, [id],
    );
    if (rows[0].c > 0) {
      return {
        ok: false,
        reason: `ลบไม่ได้เพราะมีเอกสารอ้างถึงอยู่ ${rows[0].c} ฉบับ — ` +
                'ประวัติซื้อขายและยอดค้างชำระจะหายไปด้วย',
      };
    }
    await c.query(`delete from contacts where id = $1`, [id]);
    return { ok: true };
  }, { sub: kind });
}
