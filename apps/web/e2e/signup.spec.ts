import { createHash, createHmac, randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import pg from 'pg';

/**
 * สมัครใช้บริการ → ได้รหัสใบสมัคร → ส่งรหัสเข้า LINE → ทีมอนุมัติในคอนโซล → ลิงก์ตั้งรหัสผ่าน (ไมเกรชัน 044)
 * ทำตามที่ผู้สมัครและทีมงานจะทำจริง บนเบราว์เซอร์ทั้งสามขนาดจอ
 *
 * ยกโครงมาจากสเปกของทีม (zip 27 พ.ย. 2569) ปรับให้ตรงกับฟอร์มและคอนโซลของเรา (ops.payment_requests)
 * กติกาทีละข้ออยู่ที่ test/signup-core · signup-line · signup-db ที่นี่ตรวจว่าหน้าจอต่อกันครบทั้งสาย
 *
 * **ส่วน LINE ตรวจได้สองแบบ**
 *   ไม่ตั้งอะไร              → ตรวจทางสำรอง: เว็บฮุกปิด (503) ทีมได้ลิงก์กับข้อความไว้คัดลอกส่งเอง
 *   ตั้ง LINE_API_BASE ฯลฯ  → ตรวจทางจริง: เว็บฮุกผูก LINE แล้วอนุมัติส่งข้อความออก (ไปที่ e2e/line-mock.mjs)
 *     node e2e/line-mock.mjs   แล้วรันทั้งเซิร์ฟเวอร์และเทสต์ด้วย
 *     LINE_API_BASE=http://127.0.0.1:3199 LINE_CHANNEL_SECRET=e2e-secret LINE_CHANNEL_ID=e2e-channel
 *     (ทางที่เครื่องจริงใช้ — เซิร์ฟเวอร์ขอโทเคนอายุสั้นเองก่อนส่ง) หรือ LINE_CHANNEL_ACCESS_TOKEN=e2e-token แทน
 *     LINE_CHANNEL_ID เพื่อตรวจทางโทเคน long-lived
 */

/** PNG 8×8 จริง — หน้าเว็บถอดรูปเพื่อย่อก่อนส่ง ไฟล์ปลอมจะถูกปฏิเสธตั้งแต่ที่เบราว์เซอร์ */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAgAAAAICAIAAABLbSncAAAAEUlEQVR4nGOQ64rHihiGlgQAoP9BwYFICHYAAAAASUVORK5CYII=',
  'base64');

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('ต้องตั้ง DATABASE_URL ก่อนรันเทสต์เบราว์เซอร์');
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  try { return await fn(c); } finally { await c.end(); }
}

/** เซสชันผู้ให้บริการตรงในฐานข้อมูล — เหมือน makeSession() ของฝั่งอู่ (e2e/session.ts) */
async function makeOpsSession(): Promise<string> {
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

test('ส่งใบสมัคร → ได้รหัส → ส่งรหัสเข้า LINE → ทีมอนุมัติ → ลิงก์ตั้งรหัสผ่านถึงผู้สมัคร', async ({ page, context, baseURL, request }) => {
  test.setTimeout(120_000);
  const tag = randomBytes(4).toString('hex');
  const email = `e2e-signup-${tag}@example.com`;
  const shop = `อู่สมัคร ${tag}`;
  const lineBase = process.env.LINE_API_BASE;
  const lineSecret = process.env.LINE_CHANNEL_SECRET ?? '';
  const lineUser = `U${randomBytes(16).toString('hex')}`;

  /* หน้าสมัครจำกัด 5 ใบต่อชั่วโมงต่อไอพี — สามขนาดจอรันซ้ำสองรอบก็ชนแล้ว จึงให้แต่ละรอบเป็นคนละไอพี */
  await page.setExtraHTTPHeaders({ 'x-forwarded-for': `198.51.100.${1 + randomBytes(1)[0]! % 250}` });

  /* ---- ผู้สมัคร ---- */
  await page.goto('/signup');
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
  await page.locator('#paid_amount').fill('3852');
  /* 00:00 ของวันนี้ — ไม่มีทางอยู่ในอนาคตไม่ว่าเทสต์รันกี่โมง */
  await page.locator('input[name="paid_time"]').fill('00:00');
  await page.locator('#slip-pick').setInputFiles({ name: 'slip.png', mimeType: 'image/png', buffer: PNG });
  await expect(page.getByAltText('สลิปการโอนเงิน')).toBeVisible();
  await page.locator('input[name="ok1"]').check();
  await page.locator('input[name="ok2"]').check();
  await page.getByRole('button', { name: 'ส่งใบสมัคร', exact: true }).click();

  const done = page.locator('.su-done');
  await expect(done).toBeVisible({ timeout: 20_000 });
  const code = (await done.getByTestId('signup-code').innerText()).trim();
  expect(code).toMatch(/^DGL-[A-Z0-9]{8}$/);
  const send = done.getByRole('link', { name: /ส่งรหัสทาง LINE/ });
  const lineHref = await send.getAttribute('href');
  expect(lineHref).toContain('https://line.me/R/oaMessage/%40drivego/?');
  expect(decodeURIComponent(lineHref!)).toContain(code);
  /* ไม่ใช้ LINE ก็สมัครได้ — หน้าจอต้องบอกทางสำรองไว้ (ผู้ใช้เลือก 25 พ.ย. 2569) */
  await expect(done).toContainText(email);
  await expect(done).toContainText('ไม่ได้ส่งรหัสทาง LINE ทีมงานจะส่งลิงก์ไปที่อีเมลนี้แทน');
  expect(Math.round((await send.boundingBox())!.height), 'ปุ่มส่งรหัสสูงถึงเป้ากด').toBeGreaterThanOrEqual(44);
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth,
  }));
  expect(scroll, `กว้าง ${scroll} เกินจอ ${client}`).toBeLessThanOrEqual(client);

  /* ---- เว็บฮุก: ไม่มีลายเซ็นหรือลายเซ็นผิดไม่รับ · ลายเซ็นถูกจึงผูก LINE ---- */
  const hookBody = JSON.stringify({ events: [{
    type: 'message', replyToken: `r-${tag}`, source: { type: 'user', userId: lineUser },
    message: { type: 'text', text: decodeURIComponent(lineHref!.split('?')[1]!) },
  }] });
  const json = { 'content-type': 'application/json' };
  const unsigned = await request.post('/api/line/webhook', { data: hookBody, headers: json });
  expect([401, 503]).toContain(unsigned.status());
  if (lineBase) {
    const forged = await request.post('/api/line/webhook', {
      data: hookBody, headers: { ...json, 'x-line-signature': createHmac('sha256', 'wrong').update(hookBody).digest('base64') },
    });
    expect(forged.status()).toBe(401);
    const signed = await request.post('/api/line/webhook', {
      data: hookBody, headers: { ...json, 'x-line-signature': createHmac('sha256', lineSecret).update(hookBody).digest('base64') },
    });
    expect(signed.status()).toBe(200);
    /* ปุ่ม Verify ของ LINE Developers — events ว่างพร้อมลายเซ็นจริง ต้องได้ 200 */
    const empty = JSON.stringify({ destination: 'U0', events: [] });
    const verify = await request.post('/api/line/webhook', {
      data: empty, headers: { ...json, 'x-line-signature': createHmac('sha256', lineSecret).update(empty).digest('base64') },
    });
    expect(verify.status()).toBe(200);
  }

  const row = await db(async (c) => (await c.query(
    'select id, line_user_id from ops.payment_requests where code = $1', [code])).rows[0]);
  expect(row.line_user_id).toBe(lineBase ? lineUser : null);
  const id = row.id as string;

  /* ---- คนที่ไม่ได้เข้าคอนโซล เปิดใบสมัครไม่ได้ ---- */
  await page.goto(`/ops/requests/${id}`);
  await expect(page.locator('body')).not.toContainText(code);

  /* ---- ทีมงานในคอนโซล ---- */
  await context.addCookies([{ name: 'dgl_ops', value: await makeOpsSession(), url: baseURL! }]);
  await page.goto(`/ops/requests/${id}`);
  await expect(page.getByTestId('request-code')).toHaveText(code);
  await expect(page.locator('body')).toContainText(lineBase ? 'ผูก LINE แล้วเมื่อ' : 'ยังไม่ได้ส่งรหัสเข้า LINE');
  await page.getByRole('button', { name: 'อนุมัติ…' }).click();
  if (lineBase) await expect(page.locator('body')).toContainText('ส่งลิงก์ให้ผู้สมัครทาง LINE ทันที');
  await page.locator('input[name="checked"]').check();
  await page.getByRole('button', { name: 'ยืนยันอนุมัติและเปิดอู่' }).click();

  const outcome = page.getByTestId('request-outcome');
  await expect(outcome).toBeVisible({ timeout: 20_000 });
  const link = await outcome.locator('input[readonly]').inputValue();
  expect(link).toMatch(/^https?:\/\/\S+$/);

  if (lineBase) {
    await expect(outcome).toContainText('ส่งลิงก์ตั้งรหัสผ่านให้ผู้สมัครทาง LINE แล้ว');
    const log = await (await request.get(`${lineBase}/_log`)).json() as {
      path: string; auth: string; body: { to?: string; replyToken?: string; messages: { text: string }[] };
    }[];
    const reply = log.find((l) => l.path === '/v2/bot/message/reply' && l.body.replyToken === `r-${tag}`);
    expect(reply, 'ต้องตอบรับในแชตเมื่อผูก LINE สำเร็จ').toBeTruthy();
    expect(reply!.body.messages[0]!.text).toContain(code);
    expect(reply!.body.messages[0]!.text).toContain(shop);
    const push = log.find((l) => l.path === '/v2/bot/message/push' && l.body.to === lineUser);
    expect(push, 'LINE ต้องได้รับข้อความถึงผู้สมัครคนนี้').toBeTruthy();
    const fixedToken = process.env.LINE_CHANNEL_ACCESS_TOKEN;
    expect(push!.auth).toBe(`Bearer ${fixedToken ?? 'mock-stateless-token'}`);
    if (!fixedToken) {
      /* ไม่มีโทเคน long-lived — เซิร์ฟเวอร์ต้องขอโทเคนเองด้วย Channel ID ที่ตั้งไว้ */
      const asked = (log as unknown as { path: string; clientId: string | null }[])
        .filter((l) => l.path === '/oauth2/v3/token');
      expect(asked.length, 'ต้องขอโทเคนจาก LINE ก่อนส่ง').toBeGreaterThan(0);
      expect(asked.every((l) => l.clientId === process.env.LINE_CHANNEL_ID)).toBe(true);
    }
    expect(push!.body.messages[0]!.text).toContain(link);
    expect(push!.body.messages[0]!.text).toContain(email);
  } else {
    await expect(outcome).toContainText('ผู้สมัครยังไม่ได้ส่งรหัสเข้า LINE');
    const message = await outcome.locator('textarea').inputValue();
    expect(message).toContain(link);
    expect(message).toContain(email);
  }

  /* ---- ผลในระบบ: อู่ใหม่ ลิขสิทธิ์ตามยอดที่โอน และลิงก์ที่ส่งไปเปิดหน้าตั้งรหัสผ่านได้ ---- */
  const made = await db(async (c) => (await c.query(
    `select t.name, s.amount::text as amount, r.notified_at is not null as notified
       from ops.payment_requests r join tenants t on t.id = r.tenant_id
       left join subscriptions s on s.tenant_id = t.id
      where r.code = $1`, [code])).rows);
  expect(made).toEqual([{ name: shop, amount: '3852.00', notified: !!lineBase }]);

  /* โหลดหน้าใหม่ — สถานะการส่งต้องอยู่ ไม่ใช่แค่บนจอรอบที่กด */
  await page.reload();
  await expect(page.getByTestId('request-line')).toContainText(
    lineBase ? 'ส่งลิงก์ทาง LINE แล้วเมื่อ' : 'ผู้สมัครยังไม่ได้ส่งรหัสเข้า LINE');

  await context.clearCookies();
  await page.goto(new URL(link).pathname);
  await expect(page.locator('body')).toContainText(email);
});
