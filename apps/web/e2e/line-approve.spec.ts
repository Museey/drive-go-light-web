import { randomBytes } from 'node:crypto';
import { expect, test, type APIRequestContext, type BrowserContext, type Page } from '@playwright/test';
import { db, lineSigned, makeOpsSession, sendSignup } from './signup-kit';

/**
 * ทีมอนุมัติใบสมัครจากใน LINE (ไมเกรชัน 045 · PLAN-line-approve-2569-11-29.md)
 * เชื่อม LINE ของทีมในคอนโซล → ลูกค้าส่งใบสมัคร → ทีมได้ข้อความพร้อมปุ่ม → กดอนุมัติ → ยืนยัน → อู่เปิด ลูกค้าได้ลิงก์
 *
 * การกดปุ่มใน LINE จำลองด้วยการยิงเว็บฮุกที่ลงลายเซ็นถูกต้อง (สิ่งเดียวกับที่ LINE ส่งมาจริง)
 * ข้อความที่ระบบส่งออกอ่านจาก e2e/line-mock.mjs · กติกาทีละข้ออยู่ที่ test/line-approve-db · line-team
 *
 * ต้องรันกับเซิร์ฟเวอร์ที่ตั้ง LINE ไว้ (ดูหัวไฟล์ e2e/signup.spec.ts) — ไม่ตั้งก็ข้ามทั้งไฟล์
 *   node e2e/line-mock.mjs
 *   LINE_API_BASE=http://127.0.0.1:3199 LINE_CHANNEL_SECRET=e2e-secret LINE_CHANNEL_ID=e2e-channel
 */
const lineBase = process.env.LINE_API_BASE;
const secret = process.env.LINE_CHANNEL_SECRET ?? '';

interface Action { type: string; label: string; data?: string; uri?: string }
interface Message { type: string; text?: string; altText?: string; template?: { type: string; text: string; actions: Action[] } }
interface Logged { path: string; body: { to?: string; replyToken?: string; messages: Message[] } | null }

const newLineUser = () => `U${randomBytes(16).toString('hex')}`;

const mockLog = async (request: APIRequestContext): Promise<Logged[]> =>
  (await request.get(`${lineBase}/_log`)).json();

/** ยิงเว็บฮุกหนึ่งเหตุการณ์พร้อมลายเซ็นจริง แล้วคืนข้อความที่ระบบตอบกลับเหตุการณ์นั้น */
async function hook(request: APIRequestContext, event: Record<string, unknown>): Promise<Message[]> {
  const replyToken = `r-${randomBytes(6).toString('hex')}`;
  const body = JSON.stringify({ events: [{ ...event, replyToken }] });
  const res = await request.post('/api/line/webhook', { data: body, headers: lineSigned(secret, body) });
  expect(res.status()).toBe(200);
  const reply = (await mockLog(request)).find((l) => l.path === '/v2/bot/message/reply' && l.body?.replyToken === replyToken);
  return reply?.body?.messages ?? [];
}

const say = (request: APIRequestContext, userId: string, text: string) =>
  hook(request, { type: 'message', source: { type: 'user', userId }, message: { type: 'text', text } });

const press = (request: APIRequestContext, userId: string, data: string) =>
  hook(request, { type: 'postback', source: { type: 'user', userId }, postback: { data } });

const pushesTo = async (request: APIRequestContext, userId: string): Promise<Message[][]> =>
  (await mockLog(request)).filter((l) => l.path === '/v2/bot/message/push' && l.body?.to === userId)
    .map((l) => l.body!.messages);

const bodyOf = (m: Message | undefined): string => m?.template?.text ?? m?.text ?? '';
const dataOf = (m: Message | undefined, label: string): string => {
  const a = m?.template?.actions.find((x) => x.label === label);
  expect(a, `ต้องมีปุ่ม "${label}"`).toBeTruthy();
  return a!.data ?? '';
};

/** เชื่อม LINE ตามที่ทีมจะทำจริง: กดปุ่มในคอนโซล → ส่งรหัสเข้าแชต → กดตรวจ */
async function linkOperator(page: Page, context: BrowserContext, request: APIRequestContext, baseURL: string): Promise<string> {
  const opLine = newLineUser();
  await context.addCookies([{ name: 'dgl_ops', value: await makeOpsSession(), url: baseURL }]);
  await page.goto('/ops/operators');
  await page.getByRole('button', { name: 'เชื่อม LINE', exact: true }).click();
  const code = (await page.getByTestId('line-link-code').innerText()).trim();
  expect(code).toMatch(/^OPS-[A-Z0-9]{8}$/);
  const href = await page.getByRole('link', { name: 'ส่งรหัสทาง LINE' }).getAttribute('href');
  expect(href).toContain('https://line.me/R/oaMessage/%40drivego/?');

  const linked = await say(request, opLine, decodeURIComponent(href!.split('?')[1]!));
  expect(bodyOf(linked[0])).toContain('เชื่อม LINE นี้กับบัญชีผู้ให้บริการ e2e-ops-');
  /* รหัสใช้ได้ครั้งเดียว — คนอื่นที่เห็นรหัสบนจอส่งซ้ำไม่ได้ */
  expect(bodyOf((await say(request, newLineUser(), code))[0])).toContain('เชื่อมไม่สำเร็จ');

  await page.getByRole('button', { name: 'ส่งแล้ว ตรวจอีกครั้ง' }).click();
  await expect(page.getByTestId('line-linked')).toBeVisible();
  return opLine;
}

test.beforeEach(async () => {
  test.skip(!lineBase, 'ต้องตั้ง LINE_API_BASE และเปิด e2e/line-mock.mjs');
  /* ผู้ให้บริการทดสอบของรอบก่อน ๆ ยังเชื่อม LINE ค้างอยู่ — แจ้งเตือนส่งได้ไม่เกิน 10 คน
     ปล่อยไว้คนใหม่ของรอบนี้จะตกขบวน */
  await db((c) => c.query(
    `update ops.operators set line_user_id = null, line_linked_at = null where email like 'e2e-ops-%'`));
});

test('เชื่อม LINE → ใบสมัครใหม่แจ้งทีม → อนุมัติ → ยืนยัน → อู่เปิดและลูกค้าได้ลิงก์', async ({ page, context, baseURL, request }) => {
  test.setTimeout(120_000);
  const tag = randomBytes(4).toString('hex');
  const email = `e2e-lineok-${tag}@example.com`;
  const shop = `อู่ไลน์ ${tag}`;
  const custLine = newLineUser();

  /* เว็บฮุกที่ไม่มีลายเซ็นไม่ถูกรับ ไม่ว่าเป็นข้อความหรือการกดปุ่ม */
  const forged = await request.post('/api/line/webhook', {
    data: JSON.stringify({ events: [{ type: 'postback', source: { type: 'user', userId: custLine }, postback: { data: 'dgl1|no|' } }] }),
    headers: { 'content-type': 'application/json' },
  });
  expect(forged.status()).toBe(401);

  const opLine = await linkOperator(page, context, request, baseURL!);

  /* ---- ลูกค้าส่งใบสมัคร แล้วส่งรหัสเข้า LINE ---- */
  const done = await sendSignup(page, { tag, email, shop });
  const code = (await done.getByTestId('signup-code').innerText()).trim();
  await say(request, custLine, `สมัครใช้บริการ DriveGoLight! รหัส ${code}`);
  const id = await db(async (c) => (await c.query(
    'select id from ops.payment_requests where code = $1', [code])).rows[0].id as string);

  /* ---- ทีมได้ข้อความแจ้งเตือน (ส่งหลังตอบลูกค้า จึงต้องรอ) ---- */
  await expect.poll(async () => (await pushesTo(request, opLine)).length, { timeout: 15_000 }).toBe(1);
  const [summary, buttons] = (await pushesTo(request, opLine))[0]!;
  expect(bodyOf(summary)).toContain(`ใบสมัครใหม่ ${code}`);
  expect(bodyOf(summary)).toContain(`${shop} · ขอนแก่น`);
  expect(bodyOf(summary)).toContain('โอน 3,852.00 บาท');
  expect(bodyOf(summary)).toContain('ยอดตรงกับที่ต้องโอน');
  /* ข้อมูลที่แผนห้ามส่งเข้า LINE — เลขผู้เสียภาษี เบอร์โทร อีเมล */
  const sentToTeam = JSON.stringify([summary, buttons]);
  for (const secretish of ['0105536112014', '0812345678', email, `acc-${tag}@example.com`]) {
    expect(sentToTeam).not.toContain(secretish);
  }
  expect(buttons!.template!.actions.find((a) => a.label === 'ดูสลิปใน /ops')!.uri).toMatch(new RegExp(`/ops/requests/${id}$`));
  const approve = dataOf(buttons, 'อนุมัติ…');

  const pending = () => db(async (c) => (await c.query(
    'select status from ops.payment_requests where id = $1', [id])).rows[0].status as string);
  const shops = () => db(async (c) => (await c.query(
    'select count(*)::int as n from tenants where name = $1', [shop])).rows[0].n as number);

  /* ---- คนอื่นได้ปุ่มนี้ไป (เช่นส่งต่อข้อความ) กดไม่ได้ ---- */
  expect(bodyOf((await press(request, newLineUser(), approve))[0])).toContain('ปุ่มนี้ใช้ไม่ได้');
  expect(bodyOf((await press(request, custLine, approve))[0])).toContain('ปุ่มนี้ใช้ไม่ได้');

  /* ---- กดอนุมัติยังไม่เปิดอู่ — ได้คำถามยืนยัน · กดยกเลิกไม่เกิดอะไร ---- */
  const ask1 = (await press(request, opLine, approve))[0];
  expect(ask1!.template!.type).toBe('confirm');
  expect(bodyOf(ask1)).toContain('ตรวจยอด 3,852.00 บาท เข้าบัญชีธนาคารแล้ว');
  expect(bodyOf(ask1)).toContain(shop);
  expect(await pending()).toBe('pending');
  expect(bodyOf((await press(request, opLine, dataOf(ask1, 'ยกเลิก')))[0])).toContain('ยังไม่ได้ตัดสินใบสมัคร');
  expect(await shops()).toBe(0);

  /* ---- กดอนุมัติใหม่ — ปุ่มยืนยันอันเก่าใช้ไม่ได้ อันใหม่ใช้ได้ ---- */
  const ask2 = (await press(request, opLine, approve))[0];
  expect(bodyOf((await press(request, opLine, dataOf(ask1, 'ยืนยันเปิดอู่')))[0])).toContain('ปุ่มนี้ใช้ไม่ได้');
  expect(await shops()).toBe(0);
  /* ปุ่มยืนยันของคนนี้ คนอื่นกดแทนไม่ได้ */
  expect(bodyOf((await press(request, custLine, dataOf(ask2, 'ยืนยันเปิดอู่')))[0])).toContain('ปุ่มนี้ใช้ไม่ได้');
  expect(await shops()).toBe(0);

  const doneMsg = await press(request, opLine, dataOf(ask2, 'ยืนยันเปิดอู่'));
  expect(bodyOf(doneMsg[0])).toBe(`เปิดอู่ "${shop}" แล้ว\nส่งลิงก์ตั้งรหัสผ่านให้ลูกค้าทาง LINE แล้ว`);
  expect(JSON.stringify(doneMsg), 'ลิงก์ตั้งรหัสผ่านต้องไม่ไปโผล่ในแชตของทีม').not.toContain('/setup/');

  /* ---- ผลในระบบ ---- */
  const made = await db(async (c) => (await c.query(
    `select r.status, t.name, s.amount::text as amount, r.notified_at is not null as notified, o.email as by
       from ops.payment_requests r join tenants t on t.id = r.tenant_id
       left join subscriptions s on s.tenant_id = t.id
       left join ops.operators o on o.id = r.decided_by
      where r.id = $1`, [id])).rows);
  expect(made).toHaveLength(1);
  expect(made[0]).toMatchObject({ status: 'approved', name: shop, amount: '3852.00', notified: true });
  expect(made[0].by).toMatch(/^e2e-ops-/);
  expect(await shops()).toBe(1);

  /* ---- ลูกค้าได้ลิงก์ตั้งรหัสผ่านในแชตของตัวเอง ---- */
  const toCustomer = (await pushesTo(request, custLine)).flat().map(bodyOf).join('\n');
  expect(toCustomer).toContain(email);
  const link = /https?:\/\/\S+\/setup\/\S+/.exec(toCustomer)?.[0];
  expect(link, 'ข้อความถึงลูกค้าต้องมีลิงก์ตั้งรหัสผ่าน').toBeTruthy();

  /* ---- กดซ้ำ (หรือ LINE ส่งเว็บฮุกซ้ำ) — ได้อู่เดียว และรู้ว่าตัดสินไปแล้ว ---- */
  expect(bodyOf((await press(request, opLine, dataOf(ask2, 'ยืนยันเปิดอู่')))[0])).toContain('อนุมัติไปแล้ว โดย ผู้ดูแลทดสอบ');
  expect(bodyOf((await press(request, opLine, approve))[0])).toContain('อนุมัติไปแล้ว โดย ผู้ดูแลทดสอบ');
  expect(await shops()).toBe(1);

  /* ---- คอนโซลเห็นผลเดียวกัน และบันทึกการใช้งานบอกว่ากดจากใน LINE ---- */
  await page.goto(`/ops/requests/${id}`);
  await expect(page.getByTestId('request-line')).toContainText('ส่งลิงก์ทาง LINE แล้วเมื่อ');
  await page.goto('/ops/audit');
  await expect(page.locator('tr', { hasText: shop }).filter({ hasText: 'กดจากใน LINE' }).first()).toBeVisible();

  /* ---- ลิงก์ที่ลูกค้าได้ เปิดหน้าตั้งรหัสผ่านได้จริง ---- */
  await context.clearCookies();
  await page.goto(new URL(link!).pathname);
  await expect(page.locator('body')).toContainText(email);
});

test('ปฏิเสธจากใน LINE (ลูกค้าไม่ได้ส่งรหัส) · ยกเลิกการเชื่อมแล้วไม่ได้รับแจ้งเตือนอีก', async ({ page, context, baseURL, request }) => {
  test.setTimeout(120_000);
  const tag = randomBytes(4).toString('hex');
  const shop = `อู่ไลน์ปฏิเสธ ${tag}`;
  const opLine = await linkOperator(page, context, request, baseURL!);

  const done = await sendSignup(page, { tag, email: `e2e-lineno-${tag}@example.com`, shop });
  const code = (await done.getByTestId('signup-code').innerText()).trim();
  const id = await db(async (c) => (await c.query(
    'select id from ops.payment_requests where code = $1', [code])).rows[0].id as string);
  await expect.poll(async () => (await pushesTo(request, opLine)).length, { timeout: 15_000 }).toBe(1);
  const buttons = (await pushesTo(request, opLine))[0]![1];

  /* ---- กดปฏิเสธ → เลือกเหตุผล → ยืนยัน ---- */
  const reasons = (await press(request, opLine, dataOf(buttons, 'ปฏิเสธ…')))[0];
  expect(reasons!.template!.actions.map((a) => a.label))
    .toEqual(['ยังไม่พบยอดเข้าบัญชี', 'ยอดโอนไม่ครบ', 'สลิปอ่านไม่ออก', 'ข้อมูลใบกำกับไม่ครบ']);
  const ask = (await press(request, opLine, dataOf(reasons, 'ยอดโอนไม่ครบ')))[0];
  expect(ask!.template!.type).toBe('confirm');
  expect(bodyOf(ask)).toContain('ยอดเงินที่โอนไม่ครบ');
  expect(bodyOf(ask)).toContain('ถูกส่งถึงลูกค้า');

  const result = (await press(request, opLine, dataOf(ask, 'ยืนยันปฏิเสธ')))[0];
  expect(bodyOf(result)).toContain(`ปฏิเสธใบสมัคร "${shop}" แล้ว`);
  expect(bodyOf(result)).toContain('ลูกค้ายังไม่ได้ส่งรหัสเข้า LINE');
  expect(result!.template!.actions[0]!.uri).toMatch(new RegExp(`/ops/requests/${id}$`));

  const row = await db(async (c) => (await c.query(
    'select status, reject_reason, tenant_id from ops.payment_requests where id = $1', [id])).rows[0]);
  expect(row).toEqual({ status: 'rejected', reject_reason: 'ยอดเงินที่โอนไม่ครบ', tenant_id: null });
  /* ตัดสินแล้ว ปุ่มอนุมัติของใบเดิมไม่ทำอะไร */
  expect(bodyOf((await press(request, opLine, dataOf(buttons, 'อนุมัติ…')))[0])).toContain('ถูกปฏิเสธไปแล้ว');

  /* ---- ยกเลิกการเชื่อมในคอนโซล → ใบถัดไปไม่แจ้งมาที่ LINE นี้ ---- */
  await page.goto('/ops/operators');
  await page.getByRole('button', { name: 'ยกเลิกการเชื่อม', exact: true }).click();
  await page.getByRole('button', { name: 'ยืนยันยกเลิกการเชื่อม' }).click();
  await expect(page.getByRole('button', { name: 'เชื่อม LINE', exact: true })).toBeVisible();

  const tag2 = randomBytes(4).toString('hex');
  const done2 = await sendSignup(page, { tag: tag2, email: `e2e-lineoff-${tag2}@example.com`, shop: `อู่ไม่แจ้ง ${tag2}` });
  const code2 = (await done2.getByTestId('signup-code').innerText()).trim();
  const noticed = () => db(async (c) => (await c.query(
    'select team_notified_at is not null as yes from ops.payment_requests where code = $1', [code2])).rows[0].yes as boolean);
  await expect.poll(noticed, { timeout: 15_000 }).toBe(true);
  expect(await pushesTo(request, opLine)).toHaveLength(1);

  /* ใบทดสอบที่ค้างรอตรวจ — ลบทิ้ง ไม่งั้นรันซ้ำหลายรอบจะชนเพดานใบรอตรวจ 30 ใบ */
  await db((c) => c.query('delete from ops.payment_requests where code = $1', [code2]));
});
