import { randomBytes } from 'node:crypto';
import { expect, test, type APIRequestContext } from '@playwright/test';
import { db, lineSigned, makeOpsSession } from './signup-kit';

/**
 * น้องไลท์ทั้งสาย (ไมเกรชัน 046 · PLAN-help-chat-2569-11-29.md)
 * ลูกค้าถามใน LINE → Sonnet ตอบ → กด "ยังไม่เข้าใจ" → Opus ตอบ → กดอีก → ส่งต่อทีม → ทีมได้แจ้ง → บอตเงียบ → ทีมกดเสร็จ → ตอบได้อีก
 *
 * LINE กับ Claude เป็นของจำลองใน e2e/line-mock.mjs (ไม่เสียเงิน) · การกดปุ่มคือการยิงเว็บฮุกที่ลงลายเซ็นจริง
 * กติกาทีละข้ออยู่ที่ test/help-core.test.ts (ไม่ต่อเน็ต) และ test/help-db.test.ts (ฐานข้อมูล)
 *
 * ต้องรันกับเซิร์ฟเวอร์ที่ตั้ง LINE และ Claude จำลองไว้ (preview "web-prod-line") — ไม่ตั้งก็ข้ามทั้งไฟล์
 *   node e2e/line-mock.mjs
 *   LINE_API_BASE=http://127.0.0.1:3199 LINE_CHANNEL_SECRET=e2e-secret LINE_CHANNEL_ID=e2e-channel
 *   ANTHROPIC_API_KEY=e2e-key ANTHROPIC_BASE_URL=http://127.0.0.1:3199
 */
const lineBase = process.env.LINE_API_BASE;
const claudeBase = process.env.ANTHROPIC_BASE_URL;
const secret = process.env.LINE_CHANNEL_SECRET ?? '';

interface QuickItem { action: { label: string; data: string } }
interface Message {
  type: string; text?: string; altText?: string; quickReply?: { items: QuickItem[] };
  template?: { text: string; actions: { type: string; label: string; data?: string; uri?: string }[] };
}
interface Logged {
  path: string;
  body?: { to?: string; replyToken?: string; chatId?: string; messages?: Message[] } | null;
  model?: string; effort?: string; format?: string; hasImage?: boolean; lastText?: string;
  systemBlocks?: number; cached?: boolean[]; faq?: string;
}

const newLineUser = () => `U${randomBytes(16).toString('hex')}`;
const mockLog = async (request: APIRequestContext): Promise<Logged[]> => (await request.get(`${lineBase}/_log`)).json();

/** ยิงเว็บฮุกหนึ่งเหตุการณ์ · น้องไลท์ตอบหลังเว็บฮุกจบ (after()) จึงรอคำตอบที่ใช้ reply token นี้ */
async function hook(request: APIRequestContext, event: Record<string, unknown>, wait = true): Promise<Message[]> {
  const replyToken = `r-${randomBytes(6).toString('hex')}`;
  const body = JSON.stringify({ events: [{ ...event, replyToken }] });
  const res = await request.post('/api/line/webhook', { data: body, headers: lineSigned(secret, body) });
  expect(res.status()).toBe(200);
  if (!wait) return [];
  let found: Message[] = [];
  await expect.poll(async () => {
    const reply = (await mockLog(request)).find((l) => l.path === '/v2/bot/message/reply' && l.body?.replyToken === replyToken);
    found = reply?.body?.messages ?? [];
    return found.length;
  }, { timeout: 10_000 }).toBeGreaterThan(0);
  return found;
}

const say = (request: APIRequestContext, userId: string, text: string, wait = true) =>
  hook(request, { type: 'message', source: { type: 'user', userId }, message: { type: 'text', id: '1', text } }, wait);
const press = (request: APIRequestContext, userId: string, data: string, wait = true) =>
  hook(request, { type: 'postback', source: { type: 'user', userId }, postback: { data } }, wait);

const claudeCalls = async (request: APIRequestContext, marker: string) =>
  (await mockLog(request)).filter((l) => l.path === '/v1/messages' && (l.lastText ?? '').includes(marker));

const quickOf = (m: Message | undefined) => (m?.quickReply?.items ?? []).map((i) => i.action);
const dataOf = (m: Message | undefined, label: string): string => {
  const a = quickOf(m).find((x) => x.label === label);
  expect(a, `ต้องมีปุ่ม "${label}"`).toBeTruthy();
  return a!.data;
};

test.beforeEach(async ({}, testInfo) => {
  test.skip(!lineBase || !claudeBase, 'ต้องเปิด e2e/line-mock.mjs และตั้ง LINE_API_BASE กับ ANTHROPIC_BASE_URL');
  /* เรียก API ตรง ไม่ขึ้นกับขนาดจอ — รันจอเดียวพอ */
  test.skip(testInfo.project.name !== 'เดสก์ท็อป', 'เว็บฮุกไม่ขึ้นกับขนาดจอ');
});

/** ทีมงานที่เชื่อม LINE ไว้แล้ว (ทางเชื่อมจริงทดสอบที่ line-approve.spec.ts) */
async function linkedOperator(): Promise<{ line: string; done: () => Promise<void> }> {
  const line = newLineUser();
  const tag = randomBytes(4).toString('hex');
  await db((c) => c.query(
    `insert into ops.operators (email, name, password_hash, line_user_id, line_linked_at)
     values ($1, 'ทีมน้องไลท์', 'x', $2, now())`, [`e2e-help-${tag}@example.com`, line]));
  return { line, done: () => db(async (c) => { await c.query(`delete from ops.operators where line_user_id = $1`, [line]); }) };
}

test('ถาม → Sonnet ตอบ → ยังไม่เข้าใจ → Opus → ยังไม่เข้าใจ → ส่งต่อทีม → บอตเงียบ → ทีมกดเสร็จ → ตอบได้อีก', async ({ request }) => {
  test.setTimeout(90_000);
  const op = await linkedOperator();
  const cust = newLineUser();
  const q = `ตั้งสิทธิ์พนักงานยังไง ${randomBytes(3).toString('hex')}`;

  /* ---- รอบ 1: Sonnet ---- */
  const first = await say(request, cust, q);
  expect(first[0]!.text).toContain('คำตอบจำลองจาก claude-sonnet-5-5');
  expect(first[0]!.text).toContain('น้องไลท์เป็น AI');
  expect(quickOf(first[0]).map((a) => a.label)).toEqual(['ยังไม่เข้าใจ', 'คุยกับเจ้าหน้าที่']);

  const [call] = await claudeCalls(request, q);
  expect(call).toMatchObject({ model: 'claude-sonnet-5-5', effort: 'low', format: 'json_schema' });
  /* แคชที่คู่มือ (ชั้นที่ 2) · ชั้นที่ 3 มีเมื่อทีมรับรองคำถามไว้ */
  expect(call!.cached!.slice(0, 2)).toEqual([false, true]);
  const log = await mockLog(request);
  expect(log.some((l) => l.path === '/v2/bot/chat/loading/start' && l.body?.chatId === cust)).toBe(true);

  /* ---- รอบ 2: กด "ยังไม่เข้าใจ" → Opus ---- */
  const second = await press(request, cust, dataOf(first[0], 'ยังไม่เข้าใจ'));
  expect(second[0]!.text).toContain('คำตอบจำลองจาก claude-opus-5-5');
  expect(second[0]!.text).not.toContain('น้องไลท์เป็น AI');
  const opus = (await mockLog(request)).filter((l) => l.path === '/v1/messages' && l.model === 'claude-opus-5-5'
    && (l.lastText ?? '').includes('ลูกค้ากดปุ่ม "ยังไม่เข้าใจ"'));
  expect(opus.length).toBeGreaterThan(0);
  expect(opus.at(-1)!.effort).toBe('medium');

  /* ---- รอบ 3: กดอีก → ส่งต่อทีม ไม่มี AI ตอบ ---- */
  const before = (await mockLog(request)).filter((l) => l.path === '/v1/messages').length;
  const third = await press(request, cust, dataOf(second[0], 'ยังไม่เข้าใจ'));
  expect(third[0]!.text).toContain('ส่งเรื่องให้ทีมแล้ว');
  expect(third[0]!.text).not.toMatch(/\d+\s*(นาที|ชั่วโมง)/);
  expect(quickOf(third[0]).map((a) => a.label)).toEqual(['ถามน้องไลท์ต่อ']);
  expect((await mockLog(request)).filter((l) => l.path === '/v1/messages').length).toBe(before);

  /* ทีมได้แจ้งในแชตส่วนตัว พร้อมชื่อลูกค้าใน LINE และปุ่มตอบเสร็จ */
  let notice: Message[] = [];
  await expect.poll(async () => {
    notice = (await mockLog(request)).find((l) => l.path === '/v2/bot/message/push' && l.body?.to === op.line)?.body?.messages ?? [];
    return notice.length;
  }).toBe(2);
  expect(notice[0]!.text).toContain('ลูกค้าทดสอบ');
  expect(notice[0]!.text).toContain('อธิบายสองรอบแล้วยังไม่เข้าใจ');
  const doneBtn = notice[1]!.template!.actions.find((a) => a.label === 'ตอบเสร็จแล้ว')!;
  expect(doneBtn.data).toMatch(/^h1\|done\|[0-9a-f-]{36}$/);

  /* ---- บอตเงียบ: ข้อความถัดไปไม่ถึง Claude และไม่มีคำตอบ ---- */
  const quiet = `ยังอยู่ไหม ${randomBytes(3).toString('hex')}`;
  await say(request, cust, quiet, false);
  await new Promise((r) => setTimeout(r, 1500));
  expect(await claudeCalls(request, quiet)).toHaveLength(0);

  /* ลูกค้ากดปุ่มของทีมไม่ได้ */
  const denied = await press(request, cust, doneBtn.data!);
  expect(denied[0]!.text).toContain('ใช้ได้เฉพาะ LINE ที่เชื่อมกับบัญชีผู้ให้บริการ');

  /* ---- ทีมกดตอบเสร็จ → น้องไลท์ตอบได้อีก ---- */
  const done = await press(request, op.line, doneBtn.data!);
  expect(done[0]!.text).toContain('ปิดเรื่องแล้ว');
  const back = await say(request, cust, `ถามใหม่ ${randomBytes(3).toString('hex')}`);
  expect(back[0]!.text).toContain('คำตอบจำลองจาก claude-sonnet-5-5');

  /* บันทึกคำถามไม่มีว่าใครถาม */
  const rows = await db((c) => c.query(`select question, model, level, outcome, reason from ops.help_log where question = $1 order by id`, [q]));
  expect(rows.rows.map((r) => [r.model, r.outcome])).toEqual([['claude-sonnet-5-5', 'answer'], ['claude-opus-5-5', 'answer'], [null, 'handoff']]);
  await op.done();
});

test('ถามเรื่องเดิมซ้ำโดยไม่กดปุ่ม → คำตอบของ Sonnet ถูกทิ้ง Opus ตอบแทน', async ({ request }) => {
  const cust = newLineUser();
  await say(request, cust, `ออกใบเสร็จยังไง ${randomBytes(3).toString('hex')}`);
  const again = `[mock:same] ยังทำไม่ได้ ${randomBytes(3).toString('hex')}`;
  const r = await say(request, cust, again);
  expect(r[0]!.text).toContain('คำตอบจำลองจาก claude-opus-5-5');
  const calls = await claudeCalls(request, again);
  expect(calls.map((c) => c.model)).toEqual(['claude-sonnet-5-5', 'claude-opus-5-5']);
  const rows = await db((c) => c.query(`select model, reason from ops.help_log where question = $1 order by id`, [again]));
  expect(rows.rows).toEqual([{ model: 'claude-sonnet-5-5', reason: 'escalated' }, { model: 'claude-opus-5-5', reason: null }]);
});

test('รูปหน้าจอ: ดึงจาก LINE ส่งให้ Claude แล้วไม่เก็บ · รูปที่ดึงไม่ได้ไม่ถึง Claude', async ({ request }) => {
  const cust = newLineUser();
  const img = (id: string) => hook(request, { type: 'message', source: { type: 'user', userId: cust }, message: { type: 'image', id } });

  const r = await img('123');
  expect(r[0]!.text).toContain('(เห็นรูป)');
  const log = await mockLog(request);
  expect(log.some((l) => l.path === '/v2/bot/message/123/content' && (l as { auth?: string }).auth === 'Bearer mock-stateless-token')).toBe(true);
  expect(log.filter((l) => l.path === '/v1/messages' && l.hasImage).length).toBeGreaterThan(0);

  const turns = await db((c) => c.query(`select turns from ops.help_chats where line_user_id = $1`, [cust]));
  expect(JSON.stringify(turns.rows[0].turns)).toContain('[ส่งรูป: หน้าจอจำลอง]');
  expect(JSON.stringify(turns.rows[0].turns)).not.toContain('iVBOR');

  const before = log.filter((l) => l.path === '/v1/messages').length;
  const bad = await img('999');
  expect(bad[0]!.text).toContain('เปิดรูปนี้ไม่ได้');
  expect((await mockLog(request)).filter((l) => l.path === '/v1/messages').length).toBe(before);
});

test('สติกเกอร์ไม่ตอบ · เสียงตอบว่าอ่านได้เฉพาะข้อความและรูป · พิมพ์ขอคุยกับคนส่งต่อทันทีไม่ถาม Claude', async ({ request }) => {
  const cust = newLineUser();
  const sticker = await hook(request, { type: 'message', source: { type: 'user', userId: cust }, message: { type: 'sticker', id: '5' } }, false);
  expect(sticker).toEqual([]);
  const audio = await hook(request, { type: 'message', source: { type: 'user', userId: cust }, message: { type: 'audio', id: '6' } });
  expect(audio[0]!.text).toContain('อ่านได้เฉพาะข้อความและรูปภาพ');

  const human = `คุยกับเจ้าหน้าที่`;
  const before = (await mockLog(request)).filter((l) => l.path === '/v1/messages').length;
  const r = await say(request, cust, human);
  expect(r[0]!.text).toContain('ส่งเรื่องให้ทีมแล้ว');
  expect((await mockLog(request)).filter((l) => l.path === '/v1/messages').length).toBe(before);

  /* กด "ถามน้องไลท์ต่อ" แล้วถามได้อีก */
  const resumed = await press(request, cust, dataOf(r[0], 'ถามน้องไลท์ต่อ'));
  expect(resumed[0]!.text).toContain('น้องไลท์กลับมาแล้ว');
  expect((await say(request, cust, 'ถามต่อ'))[0]!.text).toContain('คำตอบจำลองจาก');
});

test('Claude ขัดข้องหรือไม่ตอบ → บอกลูกค้าว่าส่งเรื่องให้ทีม · จดข้อผิดพลาดไม่มีข้อความแชต', async ({ request }) => {
  const err = await say(request, newLineUser(), `[mock:error] ${randomBytes(3).toString('hex')}`);
  expect(err[0]!.text).toContain('ตอบเรื่องนี้ไม่ได้ตอนนี้');
  const refusal = await say(request, newLineUser(), `[mock:refusal] ${randomBytes(3).toString('hex')}`);
  expect(refusal[0]!.text).toContain('ตอบเรื่องนี้ไม่ได้ตอนนี้');
  const errors = await db((c) => c.query(`select message from ops.errors where message like '%[mock:%'`));
  expect(errors.rows).toHaveLength(0);
});

test('รหัสใบสมัครยังทำงานแบบเดิม ไม่ถูกส่งให้ Claude', async ({ request }) => {
  const r = await say(request, newLineUser(), 'DGL-ZZZZ9999');
  expect(r[0]!.text).toContain('DGL-ZZZZ9999');
  expect(await claudeCalls(request, 'DGL-ZZZZ9999')).toHaveLength(0);
});

test('/ops/help: ทีมรับรองคำตอบ → น้องไลท์ได้คำตอบนั้นในคำขอถัดไป · ลบแล้วหายไป', async ({ page, context, baseURL, request }) => {
  await context.addCookies([{ name: 'dgl_ops', value: await makeOpsSession(), url: baseURL! }]);
  await page.goto('/ops/help');
  await expect(page.getByRole('heading', { name: 'น้องไลท์ — ผู้ช่วยตอบคำถามทาง LINE' })).toBeVisible();
  await expect(page.getByText('เปิดอยู่ — ตอบทุกข้อความใน @drivego')).toBeVisible();

  const tag = randomBytes(3).toString('hex');
  await page.getByText('+ เพิ่มคำถามที่รับรอง').click();
  const form = page.locator('details[open]').last();
  await form.getByLabel('คำถาม').fill(`ลืมรหัสผ่าน ${tag}`);
  await form.getByLabel(/คำตอบที่ทีมรับรอง/).fill(`ให้เจ้าของร้านตั้งรหัสใหม่ให้ที่ 07.2 ${tag}`);
  await form.getByRole('button', { name: 'เพิ่ม' }).click();
  await expect(page.getByText('บันทึกแล้ว — น้องไลท์ใช้คำตอบนี้')).toBeVisible();

  const q = `ถามหลังรับรอง ${tag}`;
  await say(request, newLineUser(), q);
  const [call] = await claudeCalls(request, q);
  expect(call!.systemBlocks).toBe(3);
  expect(call!.cached).toEqual([false, true, true]);
  expect(call!.faq).toContain(`ลืมรหัสผ่าน ${tag}`);

  await page.reload();
  await page.getByText(`ลืมรหัสผ่าน ${tag}`, { exact: true }).click();
  page.once('dialog', (d) => d.accept());
  await page.locator('details[open]').getByRole('button', { name: 'ลบ' }).click();
  await expect(page.getByText(`ลืมรหัสผ่าน ${tag}`, { exact: true })).toHaveCount(0);
  const q2 = `ถามหลังลบ ${tag}`;
  await say(request, newLineUser(), q2);
  expect((await claudeCalls(request, q2))[0]!.faq ?? '').not.toContain(tag);
});
