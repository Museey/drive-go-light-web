import 'server-only';
import { createHash, randomBytes } from 'node:crypto';
import { withoutTenant } from './db';
import { lineConfigured, pushLine, pushLineMessages, replyLineMessages } from './line';
import type { LinePostbackEvent } from './line-core';
import {
  confirmApproveMessage, confirmRejectMessage, opsLinkCodeFrom, parseTeamPostback, rejectReasonsMessage,
  TEAM_CANCEL_TEXT, TEAM_DENIED_TEXT, TEAM_EXPIRED_TEXT, teamDecidedText, teamDoneMessages, teamFailedText,
  teamNoticeMessages, text, type ApplicantSend, type LineMessage,
} from './line-team-core';
import { recordError } from './ops';
import { appUrl, newSetupToken, shopSetupUrl, type OperatorSession } from './ops-auth';
import { REJECT_REASONS } from './request-reasons';
import { TRIAL_DAYS, trialDaysOf } from './license-window';
import { lineApprovedText, lineRejectedText } from './signup-core';

/**
 * ทีมอนุมัติใบสมัครจากใน LINE (ไมเกรชัน 045 · PLAN-line-approve-2569-11-29.md)
 *
 * ไฟล์นี้คือชั้นที่ต่อฐานข้อมูลกับ LINE — กติกาอยู่ที่ฐานข้อมูล (ops.line_open / ops.line_decide ตรวจ userId กับโทเคนเอง)
 * รูปข้อความอยู่ที่ lib/line-team-core.ts · ที่นี่ไม่ตัดสินสิทธิ์อะไรเอง
 *
 * โทเคนของปุ่ม = 32 ไบต์สุ่มแบบ base64url · ฐานเก็บ sha256 ของข้อความโทเคน (แบบเดียวกับลิงก์ตั้งรหัสผ่าน)
 * ตัวจริงอยู่ในปุ่มของ LINE ที่เดียว
 */
const sha = (s: string): Buffer => createHash('sha256').update(s).digest();
const newToken = (): string => randomBytes(32).toString('base64url');

/** จำนวนผู้รับแจ้งเตือนสูงสุดต่อใบ — ฐานข้อมูลแจกโทเคนให้ไม่เกินจำนวนที่ส่งไป */
const MAX_RECIPIENTS = 10;

const note = (where: string, err: unknown): Promise<unknown> => recordError({
  kind: 'job', path: where,
  message: err instanceof Error ? err.message : String(err),
  stack: err instanceof Error ? err.stack ?? null : null,
}).catch(() => {});

/* ------------------------------------------------------------------ เชื่อมบัญชี */

/** ออกรหัสเชื่อม LINE ให้ผู้ให้บริการที่ล็อกอินอยู่ — รหัสแสดงบนจอครั้งเดียว ฐานเก็บ hash */
export async function startOperatorLineLink(s: OperatorSession): Promise<{ code: string; expiresAt: string }> {
  const code = opsLinkCodeFrom(randomBytes(8));
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select ops.start_line_link($1, $2) as until`, [s.token, sha(code)]);
    return { code, expiresAt: new Date(rows[0].until).toISOString() };
  });
}

export async function unlinkOperatorLine(s: OperatorSession): Promise<void> {
  await withoutTenant((c) => c.query(`select ops.unlink_line($1)`, [s.token]));
}

/** ใครเชื่อม LINE แล้ว — operatorId → เวลาที่เชื่อม */
export async function listOperatorLines(s: OperatorSession): Promise<Record<string, string>> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.operator_lines($1)`, [s.token]);
    return Object.fromEntries(rows.map((r) => [
      r.operator_id as string, r.line_linked_at ? new Date(r.line_linked_at).toISOString() : '',
    ]));
  });
}

/** เว็บฮุกได้รหัส OPS-… จากแชต — null = เชื่อมไม่ได้ (ฐานข้อมูลไม่บอกว่าเพราะอะไร) */
export async function linkOperatorLine(code: string, lineUserId: string): Promise<{ email: string } | null> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.link_operator_line($1, $2)`, [sha(code), lineUserId]);
    return rows[0] ? { email: String(rows[0].email) } : null;
  });
}

/* ------------------------------------------------------------------ แจ้งทีม */

/**
 * แจ้งทีมที่เชื่อม LINE ไว้ว่ามีใบสมัครใหม่ — เรียกหลังตอบลูกค้าแล้ว (after())
 * **ไม่โยนออก** ไม่ว่าเกิดอะไร: ใบสมัครอยู่ในคอนโซลแล้ว การแจ้งเตือนล้มไม่ควรทำให้อะไรเสีย จดไว้ให้ทีมเห็นแทน
 */
export async function notifyTeamOfSignup(id: string): Promise<void> {
  try {
    if (!lineConfigured()) return;
    const tokens = Array.from({ length: MAX_RECIPIENTS }, newToken);
    const rows = await withoutTenant(async (c) => (await c.query(
      `select * from ops.signup_notice($1, $2)`, [id, tokens.map(sha)])).rows);
    /* ทีละคน — แต่ละคนได้โทเคนของตัวเอง จึงใช้ multicast (ข้อความเดียวกันถึงทุกคน) ไม่ได้ */
    for (const r of rows) {
      const err = await pushLineMessages(r.line_user_id, teamNoticeMessages({
        code: r.code ?? null, shopName: r.shop_name ?? '', shopProvince: r.shop_province ?? '',
        ctype: r.ctype ?? '', vatRegistered: !!r.vat_registered,
        /* ใบทดลองใช้ (047) ไม่มียอดที่โอน — signup_notice ของ 045 คืนคอลัมน์เดิม ค่าเป็น null */
        ...(r.amount_paid === null
          ? { trialDays: TRIAL_DAYS, amountDue: null, amountPaid: null, paidAt: null }
          : { amountDue: Number(r.amount_due), amountPaid: Number(r.amount_paid), paidAt: new Date(r.paid_at).toISOString() }),
      }, id, tokens[r.token_no - 1]!, appUrl()));
      if (err) await note('/signup (แจ้งทีมทาง LINE)', new Error(err));
    }
  } catch (err) {
    await note('/signup (แจ้งทีมทาง LINE)', err);
  }
}

/* ------------------------------------------------------------------ ส่งผลให้ลูกค้า */

/**
 * ส่งข้อความผลการสมัครหาลูกค้า แล้วให้ผู้เรียกจดผลด้วยทางของตัวเอง (คอนโซลจดด้วย session · LINE จดด้วย userId ของคนกด)
 * **ส่งไม่ได้ไม่ถือว่างานล้ม** — ตอนเรียกตัวนี้ใบถูกตัดสินไปแล้วและย้อนไม่ได้ จึงไม่โยนออกไม่ว่ากรณีใด
 */
export async function sendToApplicant(
  lineUserId: string | null, message: string, mark: (error: string | null) => Promise<void>,
): Promise<{ line: ApplicantSend; lineError?: string }> {
  try {
    if (!lineUserId) return { line: 'unlinked' };
    if (!lineConfigured()) {
      await mark('ยังไม่ได้ตั้งค่า LINE บนเซิร์ฟเวอร์');
      return { line: 'unconfigured' };
    }
    const err = await pushLine(lineUserId, message);
    await mark(err);
    return err ? { line: 'failed', lineError: err } : { line: 'sent' };
  } catch (err) {
    return { line: 'failed', lineError: err instanceof Error ? err.message : String(err) };
  }
}

/* ------------------------------------------------------------------ กดปุ่ม */

const reply = (e: LinePostbackEvent, messages: LineMessage[]): Promise<string | null> =>
  e.replyToken ? replyLineMessages(e.replyToken, messages) : Promise.resolve(null);

/** ข้อความของ raise exception ในฐานข้อมูล (P0001) เขียนไว้ให้คนอ่านแล้ว — อย่างอื่นไม่ส่งออกไปที่แชต */
const raised = (err: unknown): string | null =>
  err && typeof err === 'object' && 'code' in err && err.code === 'P0001' && err instanceof Error ? err.message : null;

/**
 * การกดปุ่มหนึ่งครั้งจากแชตของทีมงาน
 * คืน false เมื่อไม่ใช่ปุ่มของเรา (ไม่ตอบอะไร — บัญชี LINE เดียวกันอาจมีปุ่มของ rich menu หรือระบบอื่น)
 */
export async function handleTeamPostback(e: LinePostbackEvent): Promise<boolean> {
  const p = parseTeamPostback(e.data);
  if (!p) return false;
  if (p.kind === 'cancel') {
    await reply(e, [text(TEAM_CANCEL_TEXT)]);
    return true;
  }

  try {
    if (p.kind === 'confirm') {
      await decide(e, p.token);
      return true;
    }

    const next = newToken();
    const step = p.kind === 'approve' ? 'approve' : p.kind === 'reason' ? 'reject' : 'peek';
    const reason = p.kind === 'reason' ? REJECT_REASONS[p.reason]! : null;
    const r = await withoutTenant(async (c) => (await c.query(
      `select * from ops.line_open($1, $2, $3, $4, $5)`,
      [e.userId, sha(p.token), step, reason, step === 'peek' ? null : sha(next)])).rows[0]);

    if (!r || r.outcome === 'denied') {
      await reply(e, [text(TEAM_DENIED_TEXT)]);
    } else if (r.outcome === 'decided') {
      await reply(e, [text(teamDecidedText({
        shop: r.shop_name ?? '', approved: r.status === 'approved', by: r.decided_by ?? null,
        at: r.decided_at ? new Date(r.decided_at).toISOString() : null,
      }))]);
    } else if (p.kind === 'approve') {
      await reply(e, [confirmApproveMessage(r.shop_name ?? '', r.amount_paid === null ? null : Number(r.amount_paid), next, TRIAL_DAYS)]);
    } else if (p.kind === 'reject') {
      await reply(e, [rejectReasonsMessage(r.shop_name ?? '', p.token)]);
    } else {
      await reply(e, [confirmRejectMessage(r.shop_name ?? '', reason!, next)]);
    }
  } catch (err) {
    const why = raised(err);
    if (!why) await note('/api/line/webhook (ปุ่มของทีม)', err);
    await reply(e, [text(teamFailedText(why ?? 'ระบบขัดข้อง ลองใหม่อีกครั้งหรือทำที่คอนโซล'))]).catch(() => {});
  }
  return true;
}

/** กดยืนยัน — ตัดสินใบสมัคร ส่งผลหาลูกค้า แล้วบอกคนกด */
async function decide(e: LinePostbackEvent, token: string): Promise<void> {
  /* โทเคนตั้งรหัสผ่านของเจ้าของอู่ออกไว้ก่อนเสมอ — ถ้าเป็นการยืนยันปฏิเสธ ฐานข้อมูลไม่ได้ใช้และไม่ได้เก็บ */
  const setup = newSetupToken();
  const r = await withoutTenant(async (c) => (await c.query(
    `select * from ops.line_decide($1, $2, $3, $4)`,
    [e.userId, sha(token), setup.hash, setup.expiresAt])).rows[0]);

  if (!r || r.outcome === 'denied') {
    await reply(e, [text(TEAM_DENIED_TEXT)]);
    return;
  }
  if (r.outcome === 'expired') {
    await reply(e, [text(TEAM_EXPIRED_TEXT)]);
    return;
  }
  if (r.outcome === 'decided') {
    await reply(e, [text(teamDecidedText({
      shop: r.shop_name ?? '', approved: !!r.approved, by: r.decided_by ?? null,
      at: r.decided_at ? new Date(r.decided_at).toISOString() : null,
    }))]);
    return;
  }

  /* จากตรงนี้ใบถูกตัดสินแล้ว — อะไรล้มต่อจากนี้ต้องยังบอกคนกดว่าตัดสินสำเร็จ */
  const id = r.request_id as string;
  const shop = String(r.shop_name ?? '');
  const message = r.approved
    ? lineApprovedText({ shop, email: String(r.owner_email ?? ''), link: shopSetupUrl(appUrl(), setup.token), code: r.code ?? null,
                         trialDays: trialDaysOf(r.expires_on) })
    : lineRejectedText({ shop, reason: String(r.reason ?? ''), code: r.code ?? null });
  const sent = await sendToApplicant(r.applicant_line ?? null, message, async (error) => {
    await withoutTenant((c) => c.query(`select ops.line_mark_notified($1, $2, $3)`, [e.userId, id, error]));
  });
  if (sent.line === 'failed') await note('/api/line/webhook (ส่งผลให้ลูกค้า)', new Error(sent.lineError ?? 'ส่งไม่สำเร็จ'));
  await reply(e, teamDoneMessages({ approved: !!r.approved, shop, send: sent.line }, id, appUrl()));
}
