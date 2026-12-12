import type pg from 'pg';
import { DOC_KINDS, DOC_OF_VEHICLE } from './vehicles';
import { checkMileage, parseMileage, type MileageCheck, type MileageNeighbour } from './mileage-core';

/**
 * ประวัติเลขไมล์รายครั้งที่เข้ารับบริการ อ่านจากเอกสารของรถคันนั้น (กติกาอยู่ที่ mileage-core.ts)
 *
 * **ไม่มีตารางใหม่** — ทุกใบขายเก็บเลขไมล์ของครั้งนั้นไว้ใน documents.vehicle อยู่แล้วตั้งแต่ต้น
 * อ่านจากเอกสารจึงได้ประวัติย้อนหลังของทุกอู่ทันทีที่ขึ้นเครื่อง ไฟล์สำรองและการกู้คืนก็ไม่ต้องเปลี่ยน
 * และแก้เลขไมล์บนใบเมื่อไร ประวัติก็ตรงตามใบทันที ไม่มีสองที่ให้คลาดกัน
 *
 * หนึ่งครั้ง = หนึ่งสายเอกสาร (รากของสาย: ใบบนสุดที่ไม่มีใบต้นทาง ไล่ขึ้นได้สามชั้น QT → IV → RC)
 * ใบที่ยกเลิกไม่นับ · วันที่ของครั้งนั้น = วันที่ใบแรกของสาย · เลขไมล์ = ใบล่าสุดของสายที่กรอกไว้
 *
 * ไม่มี server-only — ชุดทดสอบเรียกกับฐานจริงได้ (mileage-db.test.ts)
 */

type Client = pg.PoolClient | pg.Client;

/** เลขไมล์ในเอกสารเป็นข้อความที่ผู้ใช้พิมพ์ — เอาเฉพาะตัวเลข (ไม่เกิน 15 หลัก กันล้น bigint) */
const KM_SQL = `nullif(left(regexp_replace(coalesce(d.vehicle->>'mileage', ''), '[^0-9]', '', 'g'), 15), '')::bigint`;

/** เอกสารที่ยังมีผลของรถคันนั้น พร้อมรากของสายเอกสาร */
const DOCS_CTE = `
  docs as (
    select d.id, d.doc_no, d.kind::text as kind, d.doc_date, d.created_at,
           ${KM_SQL} as km,
           nullif(btrim(coalesce(d.warranty_text, '')), '') as warranty,
           coalesce(g3.id, g2.id, g1.id, d.id) as root
      from vehicles v
      join documents d on ${DOC_OF_VEHICLE}
      left join documents g1 on g1.id = d.parent_doc_id
      left join documents g2 on g2.id = g1.parent_doc_id
      left join documents g3 on g3.id = g2.parent_doc_id
     where v.id = $1 and ${DOC_KINDS} and d.purged_at is null and d.status <> 'void'
  ),
  visits as (
    select root,
           min(doc_date) as visit_on,
           min(created_at) as first_at,
           (array_agg(km order by doc_date desc, created_at desc) filter (where km is not null))[1] as km,
           (array_agg(doc_no order by doc_date desc, created_at desc) filter (where km is not null))[1] as km_doc_no,
           string_agg(distinct warranty, ' · ') filter (where kind = 'RC') as warranty,
           json_agg(json_build_object('id', id, 'kind', kind, 'docNo', doc_no) order by doc_date, created_at) as docs
      from docs
     group by root
  )`;

export interface MileageVisit {
  /** ครั้งที่ (1 = ครั้งแรก) นับทุกครั้งที่มีเอกสาร แม้ไม่ได้กรอกเลขไมล์ */
  no: number;
  visitOn: string;
  mileage: number | null;
  /** วิ่งเพิ่มจากครั้งก่อนที่มีเลขไมล์ */
  delta: number | null;
  /** ข้อความรับประกันบนใบเสร็จของครั้งนั้น */
  warranty: string | null;
  docs: { id: string; kind: string; docNo: string }[];
}

/** ประวัติเลขไมล์ของรถหนึ่งคัน — ครั้งแรกอยู่บนสุด */
export async function mileageVisitsWith(c: Client, vehicleId: string): Promise<MileageVisit[]> {
  const { rows } = await c.query(
    `with ${DOCS_CTE}
     select visit_on::text as visit_on, km, warranty, docs
       from visits
      order by visit_on, first_at`,
    [vehicleId],
  );
  let last: number | null = null;
  return rows.map((r, i) => {
    const mileage = r.km === null ? null : Number(r.km);
    const delta = mileage !== null && last !== null ? mileage - last : null;
    if (mileage !== null) last = mileage;
    return { no: i + 1, visitOn: r.visit_on, mileage, delta, warranty: r.warranty ?? null, docs: r.docs };
  });
}

/** เลขไมล์ของแต่ละใบ (ตามที่กรอกบนใบนั้น) — ใช้แสดงในตารางประวัติรายบิล */
export const docMileageSql = (alias = 'd') =>
  `nullif(left(regexp_replace(coalesce(${alias}.vehicle->>'mileage', ''), '[^0-9]', '', 'g'), 15), '')::bigint`;

/**
 * ครั้งก่อนและครั้งถัดไปของใบที่กำลังบันทึก — ไม่นับสายเอกสารของใบนี้เอง
 *
 * ครั้งก่อน = เลขไมล์สูงสุดของครั้งที่วันที่ไม่หลังใบนี้ · ครั้งถัดไป = เลขไมล์ต่ำสุดของครั้งที่มาทีหลัง
 * (ใช้สูงสุด/ต่ำสุด ไม่ใช่ครั้งที่ใกล้สุด — ข้อมูลเก่าที่เลขไมล์สลับกันอยู่แล้วจะไม่ทำให้กติกาหลวม)
 */
export async function mileageNeighboursWith(
  c: Client,
  opts: { vehicleId: string; docId: string | null; parentDocId: string | null; docDate: string },
): Promise<{ prev: MileageNeighbour | null; next: MileageNeighbour | null }> {
  const start = opts.parentDocId ?? opts.docId;
  const { rows } = await c.query(
    `with recursive up as (
        select id, parent_doc_id from documents where id = $2
        union all
        select p.id, p.parent_doc_id from documents p join up on p.id = up.parent_doc_id
     ),
     mine as (select id from up where parent_doc_id is null),
     ${DOCS_CTE},
     others as (select * from visits where km is not null and root not in (select id from mine))
     select 'prev' as side, visit_on::text as visit_on, km, km_doc_no
       from (select * from others where visit_on <= $3::date order by km desc, visit_on desc limit 1) p
     union all
     select 'next', visit_on::text, km, km_doc_no
       from (select * from others where visit_on > $3::date order by km asc, visit_on asc limit 1) n`,
    [opts.vehicleId, start, opts.docDate],
  );
  const pick = (side: string): MileageNeighbour | null => {
    const r = rows.find((x) => x.side === side);
    return r ? { mileage: Number(r.km), docDate: r.visit_on, docNo: r.km_doc_no } : null;
  };
  return { prev: pick('prev'), next: pick('next') };
}

/** ตรวจเลขไมล์ของใบที่กำลังบันทึก — ไม่มีรถในทะเบียนหรือไม่ใช่ใบขาย = ผ่าน */
export async function checkDocMileageWith(
  c: Client,
  opts: { kind: string; vehicleId: string | null; docId: string | null; parentDocId: string | null;
          docDate: string; mileage: unknown },
): Promise<MileageCheck> {
  if (!opts.vehicleId || !['QT', 'IV', 'IVT', 'RC'].includes(opts.kind)) return { status: 'ok' };
  const { prev, next } = await mileageNeighboursWith(c, {
    vehicleId: opts.vehicleId, docId: opts.docId, parentDocId: opts.parentDocId, docDate: opts.docDate,
  });
  return checkMileage(parseMileage(opts.mileage), prev, next);
}
