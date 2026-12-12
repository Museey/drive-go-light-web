import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { makeSession } from './session';

/**
 * เลขไมล์รายครั้งที่เข้ารับบริการ (12 ธ.ค. 2569 · ปัญหาใช้งานจริง)
 *
 * - เปิดใบใหม่ของรถที่เคยเข้ามาแล้ว เลขไมล์ตั้งต้นเท่าครั้งก่อน → กดบันทึกแล้วถาม "ใช้เลขไมล์เดิมถูกต้องหรือไม่"
 *   [แก้ไข] พาไปช่องเลขไมล์ · [ยืนยัน] ไปแผงบันทึกตามปกติ
 * - เลขไมล์น้อยกว่าครั้งก่อนบันทึกไม่ได้ · มากกว่าไปแผงบันทึกเลย
 * - หน้ารถ: ประวัติเลขไมล์รายครั้งพร้อมการรับประกัน · หน้าลูกค้า: เลขไมล์ในประวัติรายบิล
 */

let token: string;
test.beforeAll(async () => { token = await makeSession(); });
test.beforeEach(async ({ context }, info) => {
  test.skip(info.project.name !== 'เดสก์ท็อป', 'บันทึกเอกสารจริง — ตรวจขนาดจอเดียว');
  await context.addCookies([{ name: 'dgl_session', value: token, url: 'http://localhost:3100' }]);
});

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const t = await c.query(`select tenant_id from users where role = 'owner' order by created_at limit 1`);
    await c.query(`select set_config('app.tenant_id', $1, false)`, [t.rows[0].tenant_id]);
    return await fn(c);
  } finally { await c.end(); }
}

/** ลูกค้าหนึ่งรายกับรถหนึ่งคัน ที่เคยเข้ามาแล้วหนึ่งครั้งที่ 100,000 กม. */
async function carWithOneVisit(tag: string) {
  return db(async (c) => {
    const k = (await c.query(
      `insert into contacts (tenant_id, code, kind, type, first_name) values (current_tenant_id(), $1, 'customer', 'person', $2) returning id`,
      [`KM${Date.now().toString(36)}`, tag])).rows[0].id as string;
    const tail = String(1000 + Math.floor(Math.random() * 8999));
    const v = (await c.query(
      `insert into vehicles (tenant_id, contact_id, brand, model, plate_a, plate_b, plate_province, mileage)
       values (current_tenant_id(), $1, 'Toyota', 'Revo', 'ขข', $2, 'กรุงเทพมหานคร', '100000') returning id`,
      [k, tail])).rows[0].id as string;
    await c.query(
      `insert into documents (tenant_id, kind, doc_no, doc_date, status, party_id, party_name, vat_mode,
                              vehicle_id, vehicle, vehicle_plate, warranty_text, subtotal, net_amount, grand_total, payable)
       values (current_tenant_id(), 'RC', $1, current_date - 30, 'issued', $2, $3, 'none', $4, $5, $6,
               'ผ้าเบรก 10,000 กม.', 500, 500, 500, 500)`,
      [`KM-${tail}-1`, k, tag, v, JSON.stringify({ mileage: '100000', plateA: 'ขข', plateB: tail }), `ขข ${tail}`]);
    return { contactId: k, vehicleId: v };
  });
}

async function serviceLine(page: Page) {
  const row = page.locator('table.lines tbody tr').first();
  await row.locator('td.c-name input').fill('ค่าแรงตรวจเช็กระยะ');
  await row.locator('td.c-price input').fill('300');
}

test('ใบใหม่ของรถที่เคยเข้ามา: เลขไมล์เดิม → ถามยืนยัน · น้อยกว่า → บันทึกไม่ได้ · มากกว่า → บันทึก · ประวัติขึ้นครั้งที่ 2', async ({ page }) => {
  const tag = `ลูกค้าเลขไมล์ ${Date.now().toString(36)}`;
  const { contactId, vehicleId } = await carWithOneVisit(tag);
  const ask = () => page.getByRole('alertdialog');
  const confirm = () => page.getByRole('dialog', { name: 'ยืนยันการบันทึก' });
  try {
    await page.goto(`/income/new?kind=RC&party=${contactId}`);
    await expect(page.locator('#veh-mileage')).toHaveValue('100000');
    await serviceLine(page);

    /* ไม่แก้เลขไมล์ → ถาม */
    await page.getByRole('button', { name: 'บันทึกใบเสร็จรับเงิน' }).click();
    await expect(ask()).toContainText('ใช้เลขไมล์เดิมถูกต้องหรือไม่');
    await expect(ask()).toContainText('100,000 กม.');
    await ask().getByRole('button', { name: 'แก้ไข' }).click();
    await expect(ask()).toHaveCount(0);
    await expect(page.locator('#veh-mileage')).toBeFocused();

    /* น้อยกว่าครั้งก่อน → บันทึกไม่ได้ ไม่เปิดแผง */
    await page.locator('#veh-mileage').fill('99,000');
    await page.getByRole('button', { name: 'บันทึกใบเสร็จรับเงิน' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'ไม่น้อยกว่าครั้งก่อน' })).toBeVisible();
    await expect(confirm()).toHaveCount(0);

    /* ยืนยันเลขเดิมก็บันทึกได้ — กดยืนยันแล้วไปแผงบันทึก แล้วกดแก้ไขกลับมาเปลี่ยนเป็นค่าที่มากกว่า */
    await page.locator('#veh-mileage').fill('100000');
    await page.getByRole('button', { name: 'บันทึกใบเสร็จรับเงิน' }).click();
    await ask().getByRole('button', { name: 'ยืนยัน' }).click();
    await expect(confirm()).toBeVisible();
    await confirm().getByRole('button', { name: 'แก้ไข' }).click();

    await page.locator('#veh-mileage').fill('112,500');
    await page.getByRole('button', { name: 'บันทึกใบเสร็จรับเงิน' }).click();
    await expect(ask()).toHaveCount(0);
    await confirm().getByRole('button', { name: 'บันทึก', exact: true }).click();
    await expect(page).toHaveURL(/saved=sales/);

    /* หน้ารถ: สองครั้ง ครั้งล่าสุดบนสุด วิ่งเพิ่ม 12,500 · ครั้งแรกมีการรับประกัน */
    await page.goto(`/vehicles/${vehicleId}`);
    const rows = page.locator('#mileage tbody tr');
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0)).toContainText('112,500');
    await expect(rows.nth(0)).toContainText('+12,500');
    await expect(rows.nth(1)).toContainText('100,000');
    await expect(rows.nth(1)).toContainText('ผ้าเบรก 10,000 กม.');
    await expect(page.getByText('เลขไมล์ล่าสุด')).toBeVisible();
    await expect(page.locator('.veh-facts')).toContainText('112,500 กม.');

    /* หน้าลูกค้า: ประวัติรายบิลมีเลขไมล์ */
    await page.goto(`/customers/${contactId}`);
    const table = page.locator('.doc-table table');
    await expect(table.locator('thead')).toContainText('เลขไมล์');
    await expect(table.locator('tbody')).toContainText('112,500');
    await expect(table.locator('tbody')).toContainText('100,000');
  } finally {
    await db(async (c) => {
      await c.query(`delete from payments where doc_id in (select id from documents where party_id = $1)`, [contactId]);
      await c.query(`delete from stock_moves where doc_id in (select id from documents where party_id = $1)`, [contactId]).catch(() => {});
      await c.query(`delete from documents where party_id = $1`, [contactId]);
      await c.query(`delete from vehicles where contact_id = $1`, [contactId]);
      await c.query(`delete from contacts where id = $1`, [contactId]);
    });
  }
});
