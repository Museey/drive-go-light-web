import { createHash, createHmac, randomBytes } from 'node:crypto';
import { expect, type Locator, type Page } from '@playwright/test';
import pg from 'pg';

/**
 * ของที่สเปกเรื่องใบสมัครใช้ร่วมกัน (e2e/signup.spec.ts · e2e/line-approve.spec.ts)
 * กรอกและส่งใบสมัครบนหน้าจริง · เซสชันผู้ให้บริการ · ลายเซ็นเว็บฮุกของ LINE
 */

/** PNG 8×8 จริง — หน้าเว็บถอดรูปเพื่อย่อก่อนส่ง ไฟล์ปลอมจะถูกปฏิเสธตั้งแต่ที่เบราว์เซอร์ */
export const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQ64rHihiGlgQAoP9BwYFICHYAAAAASUVORK5CYII=',
  'base64');

export async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('ต้องตั้ง DATABASE_URL ก่อนรันเทสต์เบราว์เซอร์');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

/** เซสชันผู้ให้บริการตรงในฐานข้อมูล — เหมือน makeSession() ของฝั่งอู่ (e2e/session.ts) */
export async function makeOpsSession(): Promise<string> {
  return db(async (c) => {
    const tag = randomBytes(4).toString('hex');
    const { rows } = await c.query(
      `insert into ops.operators (email, name, password_hash)
       values ($1, 'ผู้ดูแลทดสอบ', 'x') returning id`, [`e2e-ops-${tag}@example.com`]);
    const token = randomBytes(32).toString('base64url');
    await c.query(`select ops.create_session($1, $2, now() + interval '1 day', 'playwright')`,
      [rows[0].id, createHash('sha256').update(token).digest()]);
    return token;
  });
}

/** ลายเซ็นของเว็บฮุก LINE สำหรับเนื้อคำขอนี้ — ใช้ secret เดียวกับที่ตั้งให้เซิร์ฟเวอร์ทดสอบ */
export const lineSigned = (secret: string, body: string): Record<string, string> => ({
  'content-type': 'application/json',
  'x-line-signature': createHmac('sha256', secret).update(body).digest('base64'),
});

/** กรอกใบสมัครครบทุกช่องแล้วกดส่ง — คืนกล่องหน้าจอสำเร็จ (.su-done) */
export async function sendSignup(page: Page, a: { tag: string; email: string; shop: string; trial?: boolean }): Promise<Locator> {
  const { tag, email, shop, trial } = a;
  /* หน้าสมัครจำกัด 5 ใบต่อชั่วโมงต่อไอพี — สามขนาดจอรันซ้ำสองรอบก็ชนแล้ว จึงให้แต่ละรอบเป็นคนละไอพี */
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.${1 + randomBytes(1)[0]! % 250}` });

  /* ทดลองใช้ (047) — ลิงก์ ?mode=trial เลือกไว้ให้ ไม่มีส่วนโอนเงิน */
  await page.goto(trial ? '/signup?mode=trial' : '/signup');
  await page.locator('input[name="ctype"][value="juristic"]').check();
  await page.locator('input[name="vat"][value="yes"]').check();
  await page.locator('#prefix').selectOption('co');
  await page.locator('#name').fill(`ทดสอบสมัคร ${tag}`);
  await page.locator('#taxid').fill('0105536112014');
  await page.locator('input[name="branch"][value="hq"]').check();
  await page.locator('#a_no').fill('12');
  await page.locator('#a_sub').fill('ในเมือง');
  await page.locator('#a_dist').fill('เมืองขอนแก่น');
  await page.locator('#a_prov').selectOption('ขอนแก่น');
  await page.locator('#a_zip').fill('40000');
  await page.locator('#inv_email').fill(`acc-${tag}@example.com`);
  await page.locator('input[name="wht"][value="no"]').check();
  await page.locator('#shop').fill(shop);
  await page.locator('#shop_prov').selectOption('ขอนแก่น');
  await page.locator('#c_name').fill('สมชาย ใจดี');
  await page.locator('#c_tel').fill('0812345678');
  await page.locator('#c_email').fill(email);
  if (!trial) {
    await page.locator('#paid_amount').fill('3852');
    /* 00:00 ของวันนี้ — ไม่มีทางอยู่ในอนาคตไม่ว่าเทสต์รันกี่โมง */
    await page.locator('input[name="paid_time"]').fill('00:00');
    await page.locator('#slip-pick').setInputFiles({ name: 'slip.png', mimeType: 'image/png', buffer: PNG });
    await expect(page.getByAltText('สลิปการโอนเงิน')).toBeVisible();
  }
  await page.locator('input[name="ok1"]').check();
  await page.locator('input[name="ok2"]').check();
  await page.getByRole('button', { name: trial ? /^ส่งใบสมัครทดลองใช้/ : /^ส่งใบสมัคร$/ }).click();

  const done = page.locator('.su-done');
  await expect(done).toBeVisible({ timeout: 20_000 });
  return done;
}
