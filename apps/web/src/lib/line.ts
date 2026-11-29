import 'server-only';

/**
 * ส่งข้อความผ่าน LINE Messaging API ของบัญชีทางการ (@drivego)
 *
 * ตั้งค่าที่ตัวแปรสภาพแวดล้อม (ไม่ตั้ง = ปิดการส่งอัตโนมัติ คอนโซลจะให้ทีมคัดลอกส่งเอง
 * แบบเดียวกับ Telegram ใน lib/error-alerts.ts — เครื่องนักพัฒนาและชุดทดสอบไม่ยิงออกไปไหน)
 *   LINE_CHANNEL_SECRET        ตรวจลายเซ็นของเว็บฮุก (ต้องมีเสมอ)
 * กับอย่างใดอย่างหนึ่งสำหรับส่งข้อความ
 *   LINE_CHANNEL_ID            ขอโทเคนอายุ 15 นาทีจาก LINE เองทุกครั้งที่จะส่ง (stateless channel access token)
 *   LINE_CHANNEL_ACCESS_TOKEN  โทเคนแบบ long-lived — ตั้งแล้วใช้ตัวนี้ก่อน
 * เว็บฮุกอยู่ที่ /api/line/webhook
 *
 * ทำไมมีทาง LINE_CHANNEL_ID: โทเคน long-lived ออกได้ที่ LINE Developers Console เท่านั้น และต้องมีสิทธิ์
 * Admin ของ channel ซึ่งแอดมินของบัญชีทางการไม่ได้มีเสมอไป (29 พ.ย. 2569 — แอดมิน @drivego เข้า Console
 * แล้วไม่เห็น channel) ส่วน Channel ID กับ Channel secret คัดลอกได้จากหน้า Messaging API ของ OA Manager
 * และไม่มีโทเคนถาวรให้ต้องเก็บหรือเผลอกด Reissue ทับของที่ระบบอื่นใช้อยู่
 *
 * ตัดช่องว่างหัวท้าย — ค่าที่วางในหน้า Environment มักมีขึ้นบรรทัดใหม่ติดมา
 * แล้วลายเซ็นจะไม่ตรงโดยไม่มีอะไรบอกว่าทำไม
 */

export const lineSecret = (): string => process.env.LINE_CHANNEL_SECRET?.trim() ?? '';
const lineToken = (): string => process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim() ?? '';
const lineChannelId = (): string => process.env.LINE_CHANNEL_ID?.trim() ?? '';

/** ส่งได้เมื่อมีโทเคนหรือ Channel ID · ผูกบัญชีได้เมื่อมี secret ด้วย */
export const lineConfigured = (): boolean => !!lineSecret() && (!!lineToken() || !!lineChannelId());

/** ทดสอบเปลี่ยนปลายทางได้ (e2e/line-mock.mjs) — ของจริงไม่ต้องตั้ง */
const apiBase = (): string => process.env.LINE_API_BASE?.trim() || 'https://api.line.me';

const NOT_SET = 'ยังไม่ได้ตั้งค่า LINE_CHANNEL_ID หรือ LINE_CHANNEL_ACCESS_TOKEN';

/* โทเคน stateless ที่ขอมาแล้ว — เก็บในหน่วยความจำของโปรเซสนี้ ใช้ซ้ำจนเหลืออายุ 2 นาที
   (เว็บฮุกหนึ่งครั้งตอบได้หลายข้อความ ไม่ต้องขอใหม่ทุกข้อความ) · ผูกกับ channel และปลายทางที่ขอ
   เปลี่ยนค่าใน Environment แล้วของเก่าไม่ถูกหยิบมาใช้ */
let cached: { key: string; token: string; until: number } | null = null;
const SPARE_MS = 120_000;

/** ลืมโทเคนที่เก็บไว้ — ใช้เมื่อ LINE ตอบ 401 และในชุดทดสอบ */
export function forgetLineToken(): void { cached = null; }

type Token = { token: string; stateless: boolean } | { error: string };

async function accessToken(): Promise<Token> {
  const fixed = lineToken();
  if (fixed) return { token: fixed, stateless: false };
  const id = lineChannelId();
  const secret = lineSecret();
  if (!id || !secret) return { error: NOT_SET };
  const key = `${apiBase()} ${id}`;
  if (cached && cached.key === key && Date.now() < cached.until) return { token: cached.token, stateless: true };
  try {
    const res = await fetch(`${apiBase()}/oauth2/v3/token`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'client_credentials', client_id: id, client_secret: secret }),
      signal: AbortSignal.timeout(8000),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      return { error: `ขอโทเคนจาก LINE ไม่ได้ (${res.status}) ตรวจ LINE_CHANNEL_ID กับ LINE_CHANNEL_SECRET ${t.slice(0, 160)}`.trim() };
    }
    const j = await res.json().catch(() => null) as { access_token?: unknown; expires_in?: unknown } | null;
    if (typeof j?.access_token !== 'string' || !j.access_token) return { error: 'ขอโทเคนจาก LINE ไม่ได้ (คำตอบไม่มี access_token)' };
    const ttl = typeof j.expires_in === 'number' && j.expires_in > 0 ? j.expires_in * 1000 : 0;
    cached = { key, token: j.access_token, until: Date.now() + ttl - SPARE_MS };
    return { token: j.access_token, stateless: true };
  } catch (err) {
    return { error: `ต่อ LINE ไม่ได้: ${err instanceof Error ? err.message : String(err)}` };
  }
}

async function post(path: string, token: string, body: unknown): Promise<{ status: number; error: string | null }> {
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return { status: res.status, error: null };
    const t = await res.text().catch(() => '');
    return { status: res.status, error: `LINE ตอบ ${res.status} ${t.slice(0, 200)}` };
  } catch (err) {
    return { status: 0, error: `ต่อ LINE ไม่ได้: ${err instanceof Error ? err.message : String(err)}` };
  }
}

/** GET ที่ต้องใช้โทเคน — ดึงรูปและชื่อโปรไฟล์ (046) · ลองซ้ำเมื่อ 401 แบบเดียวกับ call() */
async function getWithToken(url: string, timeoutMs: number): Promise<Response | string> {
  const once = async (token: string): Promise<Response | string> => {
    try {
      return await fetch(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      return `ต่อ LINE ไม่ได้: ${err instanceof Error ? err.message : String(err)}`;
    }
  };
  const t = await accessToken();
  if ('error' in t) return t.error;
  const first = await once(t.token);
  if (typeof first === 'string' || first.status !== 401 || !t.stateless) return first;
  forgetLineToken();
  const again = await accessToken();
  if ('error' in again) return again.error;
  return once(again.token);
}

async function call(path: string, body: unknown): Promise<string | null> {
  const t = await accessToken();
  if ('error' in t) return t.error;
  const first = await post(path, t.token, body);
  /* 401 กับโทเคนที่เราเก็บไว้ = หมดอายุก่อนที่คิด (นาฬิกาเครื่องเพี้ยน) — ขอใหม่แล้วลองอีกครั้งเดียว
     โทเคน long-lived ที่ตั้งมาเองไม่ลองซ้ำ เพราะขอใหม่เองไม่ได้ */
  if (first.status !== 401 || !t.stateless) return first.error;
  forgetLineToken();
  const again = await accessToken();
  if ('error' in again) return again.error;
  return (await post(path, again.token, body)).error;
}

/** ข้อความของ LINE แบบใดก็ได้ (ตัวอักษร · ปุ่ม · คำถามยืนยัน) — รูปร่างดูที่ lib/line-team-core.ts */
type Message = { type: string } & Record<string, unknown>;
const plain = (text: string): Message[] => [{ type: 'text', text: text.slice(0, 4900) }];

/**
 * ส่งข้อความหา userId — คืน null เมื่อสำเร็จ หรือข้อความบอกเหตุที่ส่งไม่ได้ (ไม่โยน)
 * นับโควตา 1 ข้อความต่อผู้รับ ไม่ว่าในคำขอเดียวจะมีกี่ก้อน (LINE รับได้สูงสุด 5 ก้อนต่อครั้ง)
 */
export const pushLineMessages = (userId: string, messages: Message[]): Promise<string | null> =>
  call('/v2/bot/message/push', { to: userId, messages: messages.slice(0, 5) });

/** ตอบกลับเหตุการณ์ที่เพิ่งเข้ามา (ข้อความหรือการกดปุ่ม) — ไม่คิดโควตาข้อความ · reply token ใช้ได้ครั้งเดียวภายในราวหนึ่งนาที */
export const replyLineMessages = (replyToken: string, messages: Message[]): Promise<string | null> =>
  call('/v2/bot/message/reply', { replyToken, messages: messages.slice(0, 5) });

export const pushLine = (userId: string, text: string): Promise<string | null> =>
  pushLineMessages(userId, plain(text));

export const replyLine = (replyToken: string, text: string): Promise<string | null> =>
  replyLineMessages(replyToken, plain(text));

/* ------------------------------------------------------------------ น้องไลท์ (046) */

/** รูปและไฟล์ที่ลูกค้าส่งมาอยู่อีกโดเมนหนึ่งของ LINE · ทดสอบใช้ปลายทางเดียวกับ LINE_API_BASE */
const dataBase = (): string =>
  process.env.LINE_DATA_API_BASE?.trim() || process.env.LINE_API_BASE?.trim() || 'https://api-data.line.me';

/** จุด "กำลังพิมพ์…" ในแชตของคนนั้น (5–60 วินาที ทีละ 5) — หายเองเมื่อบอตตอบ · ไม่นับโควตา */
export const startLineLoading = (userId: string, seconds = 30): Promise<string | null> =>
  call('/v2/bot/chat/loading/start', { chatId: userId, loadingSeconds: Math.min(60, Math.max(5, Math.round(seconds / 5) * 5)) });

/** ดึงรูปที่ลูกค้าส่งมา — คืนไบต์ หรือข้อความบอกเหตุ (ไม่โยน) · ใหญ่เกิน maxBytes ไม่อ่านทั้งก้อน */
export async function getLineContent(messageId: string, maxBytes: number): Promise<{ bytes: Buffer } | { error: string }> {
  if (!/^\d{1,30}$/.test(messageId)) return { error: 'เลขข้อความไม่ถูกต้อง' };
  const res = await getWithToken(`${dataBase()}/v2/bot/message/${messageId}/content`, 15_000);
  if (typeof res === 'string') return { error: res };
  if (!res.ok) return { error: `LINE ตอบ ${res.status}` };
  const size = Number(res.headers.get('content-length') ?? 0);
  if (size > maxBytes) return { error: 'รูปใหญ่เกินไป' };
  const bytes = Buffer.from(await res.arrayBuffer());
  return bytes.length > maxBytes ? { error: 'รูปใหญ่เกินไป' } : { bytes };
}

/** ชื่อที่แสดงใน LINE ของลูกค้า — ให้ทีมหาแชตใน OA Manager เจอ · ไม่ได้ = '' · ไม่เก็บที่ไหน */
export async function lineDisplayName(userId: string): Promise<string> {
  if (!/^U[0-9a-f]{32}$/.test(userId)) return '';
  const res = await getWithToken(`${apiBase()}/v2/bot/profile/${userId}`, 8000);
  if (typeof res === 'string' || !res.ok) return '';
  const j = await res.json().catch(() => null) as { displayName?: unknown } | null;
  return typeof j?.displayName === 'string' ? j.displayName.slice(0, 60) : '';
}
