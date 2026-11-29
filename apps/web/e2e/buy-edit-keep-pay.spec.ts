import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { makeSession } from './session';

/**
 * ข้อบกพร่องสองข้อที่พบตอนเขียนคู่มือของผู้ช่วยตอบคำถาม (29 พ.ย. 2569)
 *   1. เปิดใบรายจ่ายที่จ่ายเงินตอนบันทึกแล้วมาแก้ แล้วกดบันทึก — เงินที่จ่ายหาย ใบกลายเป็นค้างจ่าย
 *   2. ค่าใช้จ่ายที่จ่ายให้บุคคลธรรมดา ไปอยู่ใน ภ.ง.ด.53 และ 50 ทวิ ติ๊กแบบนิติบุคคล — เพราะบันทึกเป็นนิติบุคคลตายตัว
 * ทำตามที่ผู้ใช้ทำจริงบนหน้าจอ แล้วดูผลที่ฐานข้อมูล
 */

let token: string;
test.beforeAll(async () => { token = await makeSession(); });
test.beforeEach(async ({ context }) => {
  await context.addCookies([{ name: 'dgl_session', value: token, url: 'http://localhost:3100' }]);
});

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const t = await c.query(`select id from tenants order by created_at limit 1`);
    await c.query(`select set_config('app.tenant_id', $1, false)`, [t.rows[0].id]);
    return await fn(c);
  } finally { await c.end(); }
}

/** กรอกค่าใช้จ่ายหนึ่งบรรทัด 1,000 บาท แล้วกดบันทึกผ่านแผงยืนยัน — คืนรหัสใบ */
async function saveExpense(page: Page, payee: string, opts: { pay?: string; person?: boolean }): Promise<string> {
  await page.goto('/expense/new?kind=EX');
  await page.locator('.field').filter({ has: page.locator('label', { hasText: /^ชื่อ \*$/ }) }).locator('input').fill(payee);
  if (opts.person) await page.getByRole('radio', { name: 'บุคคลธรรมดา (ภ.ง.ด.3)' }).check();
  const line = page.locator('table.lines tbody tr').first();
  await line.locator('td.c-name input').fill('ค่าเช่าที่ทดสอบ');
  await line.locator('td.c-price input').fill('1000');
  if (opts.pay) await page.getByRole('button', { name: opts.pay }).click();
  await page.getByRole('button', { name: 'บันทึกบันทึกค่าใช้จ่าย' }).click();
  await page.getByRole('dialog', { name: 'ยืนยันการบันทึก' }).getByRole('button', { name: 'บันทึก', exact: true }).click();
  await expect.poll(() => db(async (c) => (await c.query(
    `select count(*)::int as n from documents where party_name = $1`, [payee])).rows[0].n), { timeout: 15_000 }).toBe(1);
  return db(async (c) => (await c.query(`select id from documents where party_name = $1`, [payee])).rows[0].id as string);
}

const state = (id: string) => db(async (c) => (await c.query(
  `select d.payable::text as payable, d.party_type::text as party_type,
          (select coalesce(sum(amount), 0)::text from payments p where p.doc_id = d.id and p.at_issue) as paid_at_issue,
          (select count(*)::int from payments p where p.doc_id = d.id) as pay_rows
     from documents d where d.id = $1`, [id])).rows[0]);

test('แก้ใบที่จ่ายเงินตอนบันทึกแล้ว — กดบันทึกการแก้ไข เงินที่จ่ายยังอยู่ครบ ไม่กลายเป็นค้างจ่าย', async ({ page }) => {
  test.setTimeout(90_000);
  const payee = `ผู้ให้เช่าทดสอบ ${randomBytes(4).toString('hex')}`;
  const id = await saveExpense(page, payee, { pay: 'จ่ายสดเต็มจำนวน' });
  const before = await state(id);
  expect(Number(before.paid_at_issue)).toBeGreaterThan(0);
  expect(Number(before.paid_at_issue)).toBe(Number(before.payable));

  /* เปิดมาแก้ — ฟอร์มต้องเห็นเงินที่จ่ายไว้ ไม่ใช่ "ค้างชำระ" */
  await page.goto(`/expense/${id}/edit`);
  await expect(page.locator('#bpay-เงินสด')).toHaveValue(/[1-9]/);
  await expect(page.getByText('จ่ายครบแล้ว')).toBeVisible();
  await page.getByPlaceholder('เช่น อ้างอิงใบสั่งซื้อ / เงื่อนไขการส่งมอบ').fill('แก้หมายเหตุอย่างเดียว');
  await page.getByRole('button', { name: 'บันทึกการแก้ไข' }).first().click();
  await page.getByRole('dialog', { name: 'ยืนยันการบันทึก' }).getByRole('button', { name: 'บันทึกการแก้ไข' }).click();
  await expect.poll(() => db(async (c) => (await c.query(
    `select note from documents where id = $1`, [id])).rows[0].note), { timeout: 15_000 }).toBe('แก้หมายเหตุอย่างเดียว');

  const after = await state(id);
  expect(after.paid_at_issue, 'เงินที่จ่ายตอนบันทึกต้องอยู่ครบ').toBe(before.paid_at_issue);
  expect(after.pay_rows, 'ไม่เกิดรายการจ่ายซ้ำ').toBe(before.pay_rows);
});

test('ค่าใช้จ่ายที่หักภาษีไว้: เลือกบุคคลธรรมดา → ภ.ง.ด.3 · ไม่เลือก → นิติบุคคลเหมือนเดิม · แก้ใบแล้วค่ายังอยู่', async ({ page }) => {
  test.setTimeout(90_000);
  const tag = randomBytes(4).toString('hex');
  const person = await saveExpense(page, `เจ้าของที่ดินทดสอบ ${tag}`, { person: true });
  const company = await saveExpense(page, `บริษัททดสอบ ${tag}`, {});
  expect((await state(person)).party_type).toBe('person');
  expect((await state(company)).party_type).toBe('company');

  /* เปิดมาแก้แล้วกดบันทึกเฉย ๆ — ค่าที่เลือกไว้ต้องไม่ถูกเปลี่ยนกลับ */
  await page.goto(`/expense/${person}/edit`);
  await expect(page.getByRole('radio', { name: 'บุคคลธรรมดา (ภ.ง.ด.3)' })).toBeChecked();
  await page.getByRole('button', { name: 'บันทึกการแก้ไข' }).first().click();
  await page.getByRole('dialog', { name: 'ยืนยันการบันทึก' }).getByRole('button', { name: 'บันทึกการแก้ไข' }).click();
  await page.waitForURL((u) => !u.pathname.endsWith('/edit'), { timeout: 15_000 });
  expect((await state(person)).party_type).toBe('person');
});

test('เลือกผู้ขายที่เป็นบุคคลธรรมดาจากทะเบียน — ตั้งเป็นบุคคลธรรมดาให้เอง', async ({ page }) => {
  test.setTimeout(90_000);
  const tag = randomBytes(4).toString('hex');
  const code = `PV${tag.toUpperCase()}`;
  await db((c) => c.query(
    `insert into contacts (tenant_id, kind, type, code, first_name, last_name, tel)
     values (current_tenant_id(), 'vendor', 'person', $1, 'สมหมาย', $2, '0800000000')`, [code, `ทดสอบ${tag}`]));
  try {
    await page.goto('/expense/new?kind=EX');
    await expect(page.getByRole('radio', { name: 'นิติบุคคล (ภ.ง.ด.53)' })).toBeChecked();
    await page.getByPlaceholder('พิมพ์ชื่อ รหัส หรือเบอร์โทร — ผลขึ้นทันที').fill(code);
    await page.locator('tr.pick', { hasText: code }).click();
    await expect(page.getByRole('radio', { name: 'บุคคลธรรมดา (ภ.ง.ด.3)' })).toBeChecked();
  } finally {
    await db((c) => c.query(`delete from contacts where code = $1`, [code]));
  }
});
