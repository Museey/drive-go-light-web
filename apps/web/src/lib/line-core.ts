import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * ส่วนของ LINE Messaging API ที่ไม่ต่อเน็ต — ทดสอบได้ตรง ๆ
 *
 * LINE ส่งข้อความหาใครได้ต้องรู้ userId ของคนนั้น ซึ่งได้จากเว็บฮุกเท่านั้น
 * (ไอดี LINE ที่ผู้สมัครพิมพ์ในฟอร์มใช้ส่งข้อความไม่ได้) จึงให้ผู้สมัครส่งรหัสใบสมัครเข้ามาก่อน
 */

/** ลายเซ็นของเว็บฮุก = base64(HMAC-SHA256(channel secret, เนื้อคำขอดิบ)) */
export function lineSignature(secret: string, rawBody: string): string {
  return createHmac('sha256', secret).update(rawBody, 'utf8').digest('base64');
}

/** เทียบแบบเวลาคงที่ — ไม่มี secret หรือไม่มีลายเซ็น = ไม่ผ่านเสมอ */
export function verifyLineSignature(secret: string, rawBody: string, signature: string | null): boolean {
  if (!secret || !signature) return false;
  const want = Buffer.from(lineSignature(secret, rawBody));
  const got = Buffer.from(signature);
  return want.length === got.length && timingSafeEqual(want, got);
}

export interface LineTextEvent { userId: string; replyToken: string; text: string }

/** ดึงเฉพาะข้อความตัวอักษรจากแชตหนึ่งต่อหนึ่ง — ข้อความในกลุ่มไม่รับ เพราะ userId ผูกกับคนเดียว */
export function lineTextEvents(body: unknown): LineTextEvent[] {
  const events = (body as { events?: unknown })?.events;
  if (!Array.isArray(events)) return [];
  const out: LineTextEvent[] = [];
  for (const e of events) {
    const userId = e?.source?.type === 'user' ? e?.source?.userId : null;
    if (e?.type !== 'message' || e?.message?.type !== 'text') continue;
    if (typeof userId !== 'string' || !/^U[0-9a-f]{32}$/.test(userId)) continue;
    out.push({
      userId,
      replyToken: typeof e.replyToken === 'string' ? e.replyToken : '',
      text: String(e.message.text ?? '').slice(0, 1000),
    });
  }
  return out.slice(0, 20);
}

export interface LinePostbackEvent { userId: string; replyToken: string; data: string }

/**
 * การกดปุ่ม (postback) จากแชตหนึ่งต่อหนึ่ง — ปุ่มอนุมัติของทีมงาน (ไมเกรชัน 045)
 * ไม่รับจากกลุ่ม: ด่านตรวจสิทธิ์ผูกกับ userId ของคนกด ซึ่งต้องมาจากแชตของคนนั้นเอง
 */
export function linePostbackEvents(body: unknown): LinePostbackEvent[] {
  const events = (body as { events?: unknown })?.events;
  if (!Array.isArray(events)) return [];
  const out: LinePostbackEvent[] = [];
  for (const e of events) {
    const userId = e?.source?.type === 'user' ? e?.source?.userId : null;
    if (e?.type !== 'postback' || typeof e?.postback?.data !== 'string') continue;
    if (typeof userId !== 'string' || !/^U[0-9a-f]{32}$/.test(userId)) continue;
    if (e.postback.data.length > 300) continue;
    out.push({
      userId,
      replyToken: typeof e.replyToken === 'string' ? e.replyToken : '',
      data: e.postback.data,
    });
  }
  return out.slice(0, 20);
}

/** ชนิดข้อความที่น้องไลท์แยกการตอบ (046) — นอกจากนี้ (เสียง วิดีโอ ไฟล์ ตำแหน่ง) รวมเป็น other */
export type LineMessageKind = 'text' | 'image' | 'sticker' | 'other';

export interface LineMessageEvent {
  userId: string;
  replyToken: string;
  kind: LineMessageKind;
  /** ข้อความที่พิมพ์ (kind = text) — ตัดที่ 1,000 ตัวอักษร */
  text: string;
  /** เลขข้อความของ LINE — ใช้ดึงรูป (kind = image) */
  messageId: string;
}

/**
 * ข้อความทุกชนิดจากแชตหนึ่งต่อหนึ่ง ตามลำดับที่ LINE ส่งมา (046 — น้องไลท์)
 * ข้อความในกลุ่มไม่รับเหตุผลเดียวกับ lineTextEvents
 */
export function lineMessageEvents(body: unknown): LineMessageEvent[] {
  const events = (body as { events?: unknown })?.events;
  if (!Array.isArray(events)) return [];
  const out: LineMessageEvent[] = [];
  for (const e of events) {
    const userId = e?.source?.type === 'user' ? e?.source?.userId : null;
    if (e?.type !== 'message' || typeof e?.message?.type !== 'string') continue;
    if (typeof userId !== 'string' || !/^U[0-9a-f]{32}$/.test(userId)) continue;
    const t = e.message.type;
    const kind: LineMessageKind = t === 'text' || t === 'image' || t === 'sticker' ? t : 'other';
    const id = typeof e.message.id === 'string' && /^\d{1,30}$/.test(e.message.id) ? e.message.id : '';
    if (kind === 'image' && !id) continue;
    out.push({
      userId,
      replyToken: typeof e.replyToken === 'string' ? e.replyToken : '',
      kind,
      text: kind === 'text' ? String(e.message.text ?? '').slice(0, 1000) : '',
      messageId: id,
    });
  }
  return out.slice(0, 20);
}
