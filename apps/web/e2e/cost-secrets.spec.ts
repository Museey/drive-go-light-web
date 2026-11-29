import { randomBytes } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { makeSession, makeStaffSession } from './session';

/**
 * ความลับของร้าน — พบตอนตรวจคู่มือน้องไลท์เทียบกับโค้ด (29 พ.ย. 2569)
 *   1. ฟอร์มเพิ่มพนักงานใหม่ติ๊ก "เห็นต้นทุน" และ "เงินเดือน 06.5" ไว้ให้ → พนักงานใหม่เห็นเงินเดือนทุกคนถ้าเจ้าของไม่เอาออก
 *   2. ฟอร์มแก้สินค้าแสดง "ราคาซื้อล่าสุด" ให้พนักงานที่ปิดสิทธิ์เห็นต้นทุน (หน้าอื่นซ่อนเป็น •••••)
 *      และค่านั้นถูกส่งถึงเบราว์เซอร์ด้วย ซ่อนแค่ช่องไม่พอ · บันทึกแล้วต้องไม่ทับราคาเดิม
 */

const login = (page: Page, t: string) =>
  page.context().addCookies([{ name: 'dgl_session', value: t, url: 'http://localhost:3100' }]);

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const t = await c.query(`select id from tenants order by created_at limit 1`);
    await c.query(`select set_config('app.tenant_id', $1, false)`, [t.rows[0].id]);
    return await fn(c);
  } finally { await c.end(); }
}

test.beforeEach(async ({}, info) => {
  test.skip(info.project.name !== 'เดสก์ท็อป', 'ตรวจสิทธิ์ ไม่ขึ้นกับขนาดจอ — ตารางพนักงานเต็มรูปแบบมีเฉพาะจอใหญ่');
});

test('เพิ่มพนักงานใหม่: "เห็นต้นทุน" และ "เงินเดือน 06.5" ไม่ถูกติ๊กไว้ให้ · บันทึกแล้วในฐานก็ไม่มีสองสิทธิ์นี้', async ({ page }) => {
  await login(page, await makeSession());
  await page.goto('/settings/users');
  await page.getByRole('button', { name: '+ เพิ่มพนักงาน' }).click();

  await expect(page.locator('input[name="perm_cost"]')).not.toBeChecked();
  const payroll = page.locator('input[name="tab_finance.payroll"]');
  if (await payroll.count()) await expect(payroll).not.toBeChecked();
  /* เมนูอื่นยังติ๊กไว้ให้เหมือนเดิม */
  await expect(page.locator('input[name="tab_income.quote"]')).toBeChecked();

  const tag = randomBytes(3).toString('hex');
  await page.locator('input[name="name"]').fill(`พนักงานใหม่ ${tag}`);
  await page.locator('input[name="email"]').fill(`e2e-secret-${tag}@example.com`);
  await page.getByRole('button', { name: 'เพิ่มพนักงาน', exact: true }).click();
  await expect(page.getByRole('cell', { name: `พนักงานใหม่ ${tag}` })).toBeVisible();

  const perms = await db(async (c) => (await c.query(
    `select perms from users where email = $1`, [`e2e-secret-${tag}@example.com`])).rows[0].perms);
  expect(perms.cost).toBe(false);
  expect(perms.tabs?.['finance.payroll']).not.toBe(true);
  await db((c) => c.query(`delete from users where email = $1`, [`e2e-secret-${tag}@example.com`]));
});

test('พนักงานที่ปิดสิทธิ์เห็นต้นทุน: หน้าแก้สินค้าไม่มีราคาซื้อล่าสุด (ทั้งบนจอและในหน้าที่ส่งมา) · บันทึกแล้วราคาเดิมไม่เปลี่ยน', async ({ page }) => {
  const secret = 7314.29;
  const { id, before } = await db(async (c) => {
    const r = await c.query(`select id, last_cost from products where active order by code limit 1`);
    await c.query(`update products set last_cost = $2 where id = $1`, [r.rows[0].id, secret]);
    return { id: r.rows[0].id as string, before: r.rows[0].last_cost };
  });
  try {
    await login(page, await makeStaffSession({ cost: false, menus: { stock: true } }));
    await page.goto(`/stock/${id}`);
    await expect(page.getByText('ซ่อนตามสิทธิ์ "เห็นต้นทุนสินค้า / ราคาซื้อ"')).toBeVisible();
    expect(await page.content()).not.toContain('7314.29');
    expect(await page.content()).not.toContain('7,314.29');

    await page.getByRole('button', { name: 'บันทึกการแก้ไข' }).click();
    await expect.poll(async () => db(async (c) => Number((await c.query(
      `select last_cost from products where id = $1`, [id])).rows[0].last_cost))).toBe(secret);
    /* บันทึกผ่านจริง ไม่ใช่ถูกปฏิเสธ — ชื่อสินค้ายังอยู่และไม่มีข้อความผิดพลาด */
    await expect(page.locator('.err')).toHaveCount(0);

    /* เจ้าของยังเห็นและแก้ได้ */
    await login(page, await makeSession());
    await page.goto(`/stock/${id}`);
    await expect(page.locator('#lastCost')).toHaveValue(/7314\.29/);
  } finally {
    await db((c) => c.query(`update products set last_cost = $2 where id = $1`, [id, before]));
  }
});
