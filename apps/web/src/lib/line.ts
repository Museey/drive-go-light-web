import 'server-only';

/**
 * ส่งข้อความผ่าน LINE Messaging API ของบัญชีทางการ (@drivego)
 *
 * ตั้งค่าที่ตัวแปรสภาพแวดล้อมสองตัว (ไม่ตั้ง = ปิดการส่งอัตโนมัติ คอนโซลจะให้ทีมคัดลอกส่งเอง
 * แบบเดียวกับ Telegram ใน lib/error-alerts.ts — เครื่องนักพัฒนาและชุดทดสอบไม่ยิงออกไปไหน)
 *   LINE_CHANNEL_SECRET        ตรวจลายเซ็นของเว็บฮุก
 *   LINE_CHANNEL_ACCESS_TOKEN  ส่งข้อความ (โทเคนแบบ long-lived)
 * เว็บฮุกอยู่ที่ /api/line/webhook
 *
 * ตัดช่องว่างหัวท้าย — ค่าที่วางในหน้า Environment มักมีขึ้นบรรทัดใหม่ติดมา
 * แล้วลายเซ็นจะไม่ตรงโดยไม่มีอะไรบอกว่าทำไม
 */

export const lineSecret = (): string => process.env.LINE_CHANNEL_SECRET?.trim() ?? '';
const lineToken = (): string => process.env.LINE_CHANNEL_ACCESS_TOKEN?.trim() ?? '';

/** ส่งได้เมื่อมีโทเคน · ผูกบัญชีได้เมื่อมี secret ด้วย */
export const lineConfigured = (): boolean => !!lineToken() && !!lineSecret();

/** ทดสอบเปลี่ยนปลายทางได้ (e2e/line-mock.mjs) — ของจริงไม่ต้องตั้ง */
const apiBase = (): string => process.env.LINE_API_BASE?.trim() || 'https://api.line.me';

async function call(path: string, body: unknown): Promise<string | null> {
  if (!lineToken()) return 'ยังไม่ได้ตั้งค่า LINE_CHANNEL_ACCESS_TOKEN';
  try {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${lineToken()}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8000),
    });
    if (res.ok) return null;
    const t = await res.text().catch(() => '');
    return `LINE ตอบ ${res.status} ${t.slice(0, 200)}`;
  } catch (err) {
    return `ต่อ LINE ไม่ได้: ${err instanceof Error ? err.message : String(err)}`;
  }
}

/** ส่งข้อความหา userId — คืน null เมื่อสำเร็จ หรือข้อความบอกเหตุที่ส่งไม่ได้ (ไม่โยน) · นับโควตา 1 ข้อความ */
export const pushLine = (userId: string, text: string): Promise<string | null> =>
  call('/v2/bot/message/push', { to: userId, messages: [{ type: 'text', text: text.slice(0, 4900) }] });

/** ตอบกลับข้อความที่เพิ่งเข้ามา — ไม่คิดโควตาข้อความ */
export const replyLine = (replyToken: string, text: string): Promise<string | null> =>
  call('/v2/bot/message/reply', { replyToken, messages: [{ type: 'text', text: text.slice(0, 4900) }] });
