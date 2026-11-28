import { lineTextEvents, verifyLineSignature } from '@/lib/line-core';
import { lineSecret, replyLine } from '@/lib/line';
import { recordError } from '@/lib/ops';
import { findSignupCode, lineLinkedText, lineUnknownCodeText } from '@/lib/signup-core';
import { linkSignupLine } from '@/lib/signup';

/**
 * เว็บฮุกของ LINE Official Account @drivego (ไมเกรชัน 044)
 *
 * งานเดียว: ผู้สมัครส่งรหัสใบสมัคร (DGL-XXXXXXXX) เข้ามา → จำ userId ของ LINE คู่กับใบสมัคร
 * เพื่อให้ตอนทีมกดอนุมัติ ระบบส่งลิงก์ตั้งรหัสผ่านกลับไปหาคนนั้นได้
 *
 * **ไม่เชื่อคำขอที่ไม่มีลายเซ็นถูกต้อง** — ใครก็ยิง URL นี้ได้ ลายเซ็นจาก channel secret
 * คือสิ่งเดียวที่บอกว่ามาจาก LINE จริง · ตรวจกับเนื้อคำขอดิบก่อนแปลง JSON เสมอ
 *
 * ข้อความที่ไม่มีรหัสไม่ตอบและไม่เก็บ — ทีมยังคุยกับลูกค้าในแชตของ LINE ตามปกติ
 * ปุ่ม Verify ในหน้า LINE Developers ส่ง events ว่างพร้อมลายเซ็นจริงมา → ตอบ 200
 */
export const dynamic = 'force-dynamic';

export async function POST(request: Request) {
  const secret = lineSecret();
  if (!secret) return new Response('LINE ยังไม่ได้ตั้งค่า', { status: 503 });

  const raw = await request.text();
  if (raw.length > 200_000 || !verifyLineSignature(secret, raw, request.headers.get('x-line-signature'))) {
    return new Response('ลายเซ็นไม่ถูกต้อง', { status: 401 });
  }

  let body: unknown;
  try { body = JSON.parse(raw); } catch { return new Response('ok'); }

  for (const e of lineTextEvents(body)) {
    const code = findSignupCode(e.text);
    if (!code) continue;
    try {
      const linked = await linkSignupLine(code, e.userId);
      if (e.replyToken) {
        await replyLine(e.replyToken, linked
          ? lineLinkedText(linked.shopName, code, linked.status)
          : lineUnknownCodeText(code));
      }
    } catch (err) {
      /* ตอบ 200 เสมอ ไม่งั้น LINE จะส่งซ้ำและปิดเว็บฮุกเมื่อพลาดบ่อย — จดไว้ให้ทีมเห็นในคอนโซลแทน
         ไม่จดข้อความแชตหรือ userId ของลูกค้า */
      await recordError({
        kind: 'job', path: '/api/line/webhook',
        message: err instanceof Error ? err.message : String(err),
        stack: err instanceof Error ? err.stack ?? null : null,
      }).catch(() => {});
    }
  }
  return new Response('ok');
}
