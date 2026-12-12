/**
 * ประวัติเลขไมล์รายครั้งที่เข้ารับบริการ กับฐานข้อมูลจริง (12 ธ.ค. 2569 · lib/mileage.ts)
 *
 *   หนึ่งครั้ง = หนึ่งสายเอกสาร (QT → IV → RC) · ใบที่ยกเลิกไม่นับ · ผูกรถได้ทั้ง vehicle_id และทะเบียนบนใบ
 *
 *   DATABASE_URL=postgresql://postgres:x@localhost:5433/dgl npm test -w @drivegolight/web
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { checkDocMileageWith, mileageNeighboursWith, mileageVisitsWith } from '../src/lib/mileage';
import { syncVehicleFromDocWith } from '../src/lib/doc-chain';
import { freshSchema } from '../../../tools/test-schema.mjs';

pg.types.setTypeParser(1082, (v) => v);

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const DB_URL = process.env.DATABASE_URL;

describe.skipIf(!DB_URL)('ประวัติเลขไมล์ของรถ', () => {
  let admin: pg.Client;
  let app: pg.Client;
  let tenantId: string;
  let otherTenant: string;
  let custId: string;
  let veh: string;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: DB_URL });
    await admin.connect();
    await freshSchema(admin, ['db/001_init.sql', 'db/002_auth.sql']);
    await admin.query(`do $$ begin
      if exists (select 1 from pg_roles where rolname = 'dgl_app') then execute 'drop owned by dgl_app'; end if;
    end $$;`);
    await admin.query(readFileSync(resolve(ROOT, 'db/app-role.sql'), 'utf8')
      .replace('เปลี่ยนรหัสนี้ก่อนใช้จริง', 'apppass'));
    const t = await admin.query(`insert into tenants (name) values ('อู่เลขไมล์'), ('อู่ข้างบ้าน') returning id`);
    tenantId = t.rows[0].id;
    otherTenant = t.rows[1].id;
    const u = new URL(DB_URL!);
    u.username = 'dgl_app';
    u.password = 'apppass';
    app = new pg.Client({ connectionString: u.toString() });
    await app.connect();
    await app.query(`select set_config('app.tenant_id', $1, false)`, [tenantId]);
  }, 60_000);

  afterAll(async () => { await app?.end(); await admin?.end(); });

  beforeEach(async () => {
    for (const t of [tenantId, otherTenant]) {
      await admin.query(`delete from documents where tenant_id = $1 and parent_doc_id is not null`, [t]);
      await admin.query(`delete from documents where tenant_id = $1 and parent_doc_id is not null`, [t]);
      await admin.query(`delete from documents where tenant_id = $1`, [t]);
      await admin.query(`delete from vehicles where tenant_id = $1`, [t]);
      await admin.query(`delete from contacts where tenant_id = $1`, [t]);
    }
    custId = (await admin.query(
      `insert into contacts (tenant_id, code, kind, type, prefix, first_name, last_name)
       values ($1,'CUS-1','customer','person','นาย','สมชาย','ใจดี') returning id`, [tenantId])).rows[0].id;
    veh = (await admin.query(
      `insert into vehicles (tenant_id, contact_id, brand, model, plate_a, plate_b, plate_province, mileage)
       values ($1,$2,'Toyota','Revo','กข','5466','กรุงเทพมหานคร','') returning id`, [tenantId, custId])).rows[0].id;
  });

  const doc = async (no: string, date: string, km: string, opts: {
    kind?: string; parent?: string; status?: string; byPlate?: boolean; warranty?: string; tenant?: string;
  } = {}) => (await admin.query(
    `insert into documents (tenant_id, kind, doc_no, doc_date, status, party_id, party_name, vat_mode,
                            vehicle_id, vehicle, vehicle_plate, parent_doc_id, warranty_text,
                            subtotal, net_amount, grand_total, payable, voided_at)
     values ($1,$2,$3,$4,$5::text::doc_status,$6,'นาย สมชาย ใจดี','none',$7,$8,'กข 5466',$9,$10,100,100,100,100,
             case when $5::text = 'void' then now() end) returning id`,
    [opts.tenant ?? tenantId, opts.kind ?? 'RC', no, date, opts.status ?? 'issued', opts.tenant ? null : custId,
     opts.byPlate || opts.tenant ? null : veh, JSON.stringify({ mileage: km }), opts.parent ?? null,
     opts.warranty ?? null])).rows[0].id as string;

  it('นับเป็นครั้งตามสายเอกสาร · เลขไมล์ใบล่าสุดของสาย · ระยะวิ่งเพิ่ม · การรับประกันจากใบเสร็จ', async () => {
    const qt = await doc('QT-1', '2026-01-10', '100,000', { kind: 'QT' });
    const iv = await doc('IV-1', '2026-01-11', '100,000', { kind: 'IV', parent: qt });
    await doc('RC-1', '2026-01-12', '100,050', { parent: iv, warranty: 'ผ้าเบรก 10,000 กม.' });
    await doc('RC-2', '2026-06-01', '112,300 กม.', { warranty: 'แบตเตอรี่ 1 ปี' });
    await doc('RC-3', '2026-09-01', '', {});

    const v = await mileageVisitsWith(app, veh);
    expect(v.map((x) => [x.no, x.visitOn, x.mileage, x.delta])).toEqual([
      [1, '2026-01-10', 100050, null],
      [2, '2026-06-01', 112300, 12250],
      [3, '2026-09-01', null, null],
    ]);
    expect(v[0]!.docs.map((d) => d.docNo)).toEqual(['QT-1', 'IV-1', 'RC-1']);
    expect(v[0]!.warranty).toBe('ผ้าเบรก 10,000 กม.');
    expect(v[1]!.warranty).toBe('แบตเตอรี่ 1 ปี');
  });

  it('ใบที่ยกเลิกไม่นับ · ใบที่นำเข้า (ผูกด้วยทะเบียน) นับ · อู่อื่นมองไม่เห็น', async () => {
    await doc('RC-V', '2026-02-01', '999,999', { status: 'void' });
    await doc('RC-OLD', '2025-12-01', '90,000', { byPlate: true });
    await doc('RC-X', '2026-03-01', '50', { tenant: otherTenant });
    const v = await mileageVisitsWith(app, veh);
    expect(v.map((x) => x.mileage)).toEqual([90000]);
  });

  it('ครั้งก่อน/ครั้งถัดไป ไม่นับสายเอกสารของใบที่กำลังบันทึก', async () => {
    await doc('RC-1', '2026-01-10', '100000');
    const qt = await doc('QT-2', '2026-06-01', '110000', { kind: 'QT' });
    await doc('RC-3', '2026-09-01', '125000');

    /* ออกใบส่งมอบต่อจากใบเสนอราคาครั้งที่ 2 — ครั้งก่อนคือครั้งที่ 1 ไม่ใช่ใบเสนอราคาของตัวเอง */
    const n = await mileageNeighboursWith(app, { vehicleId: veh, docId: null, parentDocId: qt, docDate: '2026-06-02' });
    expect(n.prev).toMatchObject({ mileage: 100000, docNo: 'RC-1' });
    expect(n.next).toMatchObject({ mileage: 125000, docNo: 'RC-3' });

    const at = (km: string, date = '2026-06-02') =>
      checkDocMileageWith(app, { kind: 'IV', vehicleId: veh, docId: null, parentDocId: qt, docDate: date, mileage: km });
    expect((await at('110000')).status).toBe('ok');
    expect((await at('99999')).status).toBe('below');
    expect((await at('100000')).status).toBe('same');
    expect((await at('125001')).status).toBe('above');
    expect((await at('')).status).toBe('blank');
  });

  it('ใบใหม่ไม่ผูกรถในทะเบียน หรือเป็นใบซื้อ = ไม่ตรวจ', async () => {
    await doc('RC-1', '2026-01-10', '100000');
    expect((await checkDocMileageWith(app, {
      kind: 'RC', vehicleId: null, docId: null, parentDocId: null, docDate: '2026-02-01', mileage: '1',
    })).status).toBe('ok');
    expect((await checkDocMileageWith(app, {
      kind: 'PO', vehicleId: veh, docId: null, parentDocId: null, docDate: '2026-02-01', mileage: '1',
    })).status).toBe('ok');
  });

  it('เลขไมล์ในทะเบียนรถขยับขึ้นอย่างเดียว — ออกใบย้อนหลังไม่ดึงถอยกลับ', async () => {
    await syncVehicleFromDocWith(app, { vehicleId: veh, mileage: '120,000', docDate: '2026-06-01' });
    await syncVehicleFromDocWith(app, { vehicleId: veh, mileage: '90,000', docDate: '2026-01-01' });
    let r = (await app.query(`select mileage from vehicles where id = $1`, [veh])).rows[0];
    expect(r.mileage).toBe('120,000');
    await syncVehicleFromDocWith(app, { vehicleId: veh, mileage: '130500', docDate: '2026-09-01' });
    r = (await app.query(`select mileage from vehicles where id = $1`, [veh])).rows[0];
    expect(r.mileage).toBe('130500');
  });
});
