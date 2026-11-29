import { after } from 'next/server';
import { helpConfigured, helpMessage, helpPostback } from '@/lib/help';
import { lineMessageEvents, linePostbackEvents, verifyLineSignature, type LineMessageEvent, type LinePostbackEvent } from '@/lib/line-core';
import { lineSecret, replyLine } from '@/lib/line';
import { findOpsLinkCode, TEAM_LINK_FAILED_TEXT, teamLinkedText } from '@/lib/line-team-core';
import { recordError } from '@/lib/ops';
import { handleTeamPostback, linkOperatorLine } from '@/lib/ops-line';
import { findSignupCode, lineLinkedText, lineUnknownCodeText } from '@/lib/signup-core';
import { linkSignupLine } from '@/lib/signup';

/**
 * เว็บฮุกของ LINE Official Account @drivego (ไมเกรชัน 044)
 *
 * สี่งาน
 *   1. ผู้สมัครส่งรหัสใบสมัคร (DGL-XXXXXXXX) → จำ userId ของ LINE คู่กับใบสมัคร
 *      เพื่อให้ตอนทีมกดอนุมัติ ระบบส่งลิงก์ตั้งรหัสผ่านกลับไปหาคนนั้นได้ (044)
 *   2. ทีมงานส่งรหัสเชื่อม (OPS-XXXXXXXX) ที่ออกในคอนโซล → ผูก LINE กับบัญชีผู้ให้บริการ (045)
 *   3. ทีมงานกดปุ่มอนุมัติ/ปฏิเสธในข้อความแจ้งเตือน → lib/ops-line.ts (045)
 *      สิทธิ์ของข้อ 3 ตรวจที่ฐานข้อมูลจาก userId กับโทเคนในปุ่ม — ที่นี่แค่ส่งต่อ
 *   4. ข้อความอื่นทั้งหมด → น้องไลท์ตอบจากคู่มือ (046 · lib/help.ts) เมื่อตั้ง ANTHROPIC_API_KEY แล้ว
 *      ทำหลังตอบ 200 ให้ LINE (after()) — Claude ใช้เวลาหลายวินาที
 *
 * **ไม่เชื่อคำขอที่ไม่มีลายเซ็นถูกต้อง** — ใครก็ยิง URL นี้ได้ ลายเซ็นจาก channel secret
 * คือสิ่งเดียวที่บอกว่ามาจาก LINE จริง · ตรวจกับเนื้อคำขอดิบก่อนแปลง JSON เสมอ
 *
 * ยังไม่ตั้ง ANTHROPIC_API_KEY: ข้อความที่ไม่มีรหัสไม่ตอบและไม่เก็บ เหมือนก่อน 046
 * ตั้งแล้ว: ทีมยังคุยกับลูกค้าใน LINE OA Manager ได้ — เรื่องที่น้องไลท์ส่งต่อ บอตจะเงียบกับคนนั้นให้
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

  /* ตอบ 200 เสมอ ไม่งั้น LINE จะส่งซ้ำและปิดเว็บฮุกเมื่อพลาดบ่อย — จดไว้ให้ทีมเห็นในคอนโซลแทน
     ไม่จดข้อความแชตหรือ userId */
  const failed = (err: unknown) => recordError({
    kind: 'job', path: '/api/line/webhook',
    message: err instanceof Error ? err.message : String(err),
    stack: err instanceof Error ? err.stack ?? null : null,
  }).catch(() => {});

  const help: LineMessageEvent[] = [];
  const helpButtons: LinePostbackEvent[] = [];
  const helpOn = helpConfigured();

  for (const e of lineMessageEvents(body)) {
    if (e.kind !== 'text') {
      if (helpOn) help.push(e);
      continue;
    }
    /* รหัสเชื่อมของทีมงานมาก่อน — ข้อความเดียวมีได้รหัสเดียว และรหัสสองแบบขึ้นต้นต่างกัน */
    const opsCode = findOpsLinkCode(e.text);
    if (opsCode) {
      try {
        const linked = await linkOperatorLine(opsCode, e.userId);
        if (e.replyToken) await replyLine(e.replyToken, linked ? teamLinkedText(linked.email) : TEAM_LINK_FAILED_TEXT);
      } catch (err) {
        await failed(err);
      }
      continue;
    }
    const code = findSignupCode(e.text);
    if (!code) {
      if (helpOn) help.push(e);
      continue;
    }
    try {
      const linked = await linkSignupLine(code, e.userId);
      if (e.replyToken) {
        await replyLine(e.replyToken, linked
          ? lineLinkedText(linked.shopName, code, linked.status)
          : lineUnknownCodeText(code));
      }
    } catch (err) {
      await failed(err);
    }
  }

  for (const e of linePostbackEvents(body)) {
    /* handleTeamPostback ไม่โยนออกเอง — กันไว้อีกชั้นเผื่อฐานข้อมูลต่อไม่ได้ */
    const team = await handleTeamPostback(e).catch(async (err) => { await failed(err); return true; });
    if (!team) helpButtons.push(e);
  }

  /* น้องไลท์ — หลังตอบ LINE แล้ว · ปุ่มของน้องไลท์ใช้ได้แม้เพิ่งปิด key (ปุ่ม "ตอบเสร็จแล้ว" ของทีมไม่ต้องใช้ Claude) */
  if (help.length || helpButtons.length) {
    after(async () => {
      for (const e of help) await helpMessage(e).catch(failed);
      for (const e of helpButtons) await helpPostback(e).catch(failed);
    });
  }
  return new Response('ok');
}
