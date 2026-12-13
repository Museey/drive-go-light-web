import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { db, makeOpsSession, sendSignup } from './signup-kit';

/**
 * สมัครทดลองใช้ 60 วัน ไม่ต้องโอนเงิน (047 · ผู้ใช้ขอ 13 ธ.ค. 2569)
 * ผู้ใช้เลือก: ทีมกดอนุมัติก่อน · กรอกข้อมูลครบเหมือนใบที่จ่ายเงิน · ครบ 60 วันแจ้งชำระที่หน้าลิขสิทธิ์
 *
 * หน้าสมัคร: เลือกทดลองใช้แล้วส่วน "ชำระค่าบริการ" หายไป ส่งได้โดยไม่แนบสลิป
 * คอนโซล: ใบขึ้นว่า "ทดลองใช้ 60 วัน" ไม่มียอดและสลิป · อนุมัติแล้วเปิดอู่โดยไม่บันทึกลิขสิทธิ์
 */

test('ทดลองใช้: เลือกบนหน้าสมัคร → ส่งไม่ต้องแนบสลิป → คอนโซลขึ้นใบทดลองใช้ → อนุมัติแล้วเปิดอู่แบบทดลองใช้', async ({ page, context, baseURL }, info) => {
  test.skip(info.project.name !== 'เดสก์ท็อป', 'เปิดอู่จริง — ตรวจขนาดจอเดียว (หน้าจอแคบตรวจในข้อถัดไป)');
  test.setTimeout(120_000);
  const tag = randomBytes(4).toString('hex');
  const email = `e2e-trial-${tag}@example.com`;
  const shop = `อู่ทดลอง ${tag}`;

  /* ---- หน้าสมัคร: สลับไปมาระหว่างสองแบบ ส่วนชำระเงินขึ้น/หายตาม ---- */
  await page.goto('/signup');
  await expect(page.locator('input[name="mode"][value="paid"]')).toBeChecked();
  await expect(page.getByRole('heading', { name: /ชำระค่าบริการ/ })).toBeVisible();
  await page.locator('input[name="mode"][value="trial"]').check();
  await expect(page.getByRole('heading', { name: /ชำระค่าบริการ/ })).toHaveCount(0);
  await expect(page.locator('#slip-pick')).toHaveCount(0);

  const done = await sendSignup(page, { tag, email, shop, trial: true });
  await expect(done).toContainText('ได้รับใบสมัครทดลองใช้ 60 วันแล้ว');
  await expect(done).toContainText('ใช้งานได้ฟรี 60 วัน');
  await expect(done.getByTestId('signup-code')).toHaveText(/^DGL-[A-Z0-9]{8}$/);

  const row = await db(async (c) => (await c.query(
    'select id, trial, amount_paid, slip_bytes from ops.payment_requests where owner_email = $1', [email])).rows[0]);
  expect(row).toMatchObject({ trial: true, amount_paid: null, slip_bytes: null });

  /* ---- คอนโซล ---- */
  await context.addCookies([{ name: 'dgl_ops', value: await makeOpsSession(), url: baseURL! }]);
  await page.goto('/ops/requests');
  const item = page.locator('tr').filter({ hasText: shop });
  await expect(item).toContainText('ทดลองใช้ 60 วัน');
  await expect(item).toContainText('ไม่โอน');

  await page.goto(`/ops/requests/${row.id}`);
  await expect(page.locator('body')).toContainText('ทดลองใช้ฟรี 60 วัน');
  await expect(page.getByAltText('สลิปการโอน')).toHaveCount(0);
  await page.getByRole('button', { name: 'อนุมัติ…' }).click();
  await expect(page.locator('body')).toContainText('ทดลองใช้ 60 วันนับจากวันนี้ (ไม่บันทึกลิขสิทธิ์)');
  await page.locator('input[name="checked"]').check();
  await page.getByRole('button', { name: 'ยืนยันอนุมัติและเปิดอู่' }).click();
  const outcome = page.getByTestId('request-outcome');
  await expect(outcome).toBeVisible({ timeout: 20_000 });
  /* ข้อความแจ้งผู้สมัคร (คัดลอกส่งเองเมื่อยังไม่ผูก LINE) บอกว่าทดลองใช้ฟรี 60 วัน */
  const message = await outcome.locator('textarea').inputValue().catch(() => '');
  if (message) expect(message).toContain('ทดลองใช้ฟรี 60 วัน');

  const shopRow = await db(async (c) => (await c.query(
    `select t.id, (select count(*) from subscriptions s where s.tenant_id = t.id)::int as subs
       from ops.payment_requests r join tenants t on t.id = r.tenant_id where r.id = $1`, [row.id])).rows[0]);
  expect(shopRow.subs, 'ทดลองใช้ — ไม่มีแถวลิขสิทธิ์ อู่อยู่ในช่วงทดลองใช้').toBe(0);
});

test('หน้าสมัคร: ลิงก์ ?mode=trial เลือกทดลองใช้ไว้ให้ และไม่ล้นจอ', async ({ page }) => {
  await page.goto('/signup?mode=trial');
  await expect(page.locator('input[name="mode"][value="trial"]')).toBeChecked();
  await expect(page.getByRole('button', { name: 'ส่งใบสมัครทดลองใช้ 60 วัน' })).toBeVisible();
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth,
  }));
  expect(scroll, `กว้าง ${scroll} เกินจอ ${client}`).toBeLessThanOrEqual(client);
});
