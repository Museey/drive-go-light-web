import 'server-only';
import Anthropic from '@anthropic-ai/sdk';
import { withoutTenant } from './db';
import {
  afterFirst, BTN, HELP_EFFORT, HELP_LIMITS, HELP_MODELS, HELP_OUTPUT_SCHEMA, HELP_TEXT, helpHandoffMessage,
  helpMessages, helpReplyMessage, helpSystem, helpTeamNotice, levelAfter, nextTurns, NOTE, parseHelpOutput,
  parseHelpPostback, sniffImage, stepForRetry, wantsHuman,
  type ChatState, type FaqItem, type HandoffReason, type HelpImage, type HelpLineMessage, type HelpOutput,
  type HelpTier, type HelpUsage, type SystemHandoff, type Turn,
} from './help-core';
import {
  getLineContent, lineConfigured, lineDisplayName, pushLineMessages, replyLineMessages, startLineLoading,
} from './line';
import type { LineMessageEvent, LinePostbackEvent } from './line-core';
import { recordError } from './ops';

/**
 * น้องไลท์ — ชั้นที่ต่อ Claude · LINE · ฐานข้อมูล (ไมเกรชัน 046 · PLAN-help-chat-2569-11-29.md)
 * กติกาและรูปข้อความอยู่ที่ lib/help-core.ts · ที่นี่แค่เดินตามลำดับ
 *
 * เว็บฮุกตอบ LINE ทันทีแล้วเรียกไฟล์นี้ใน after() — Claude ใช้เวลาหลายวินาที LINE ไม่ควรรอ
 * **ไม่โยนออก** ไม่ว่ากรณีใด: ล้มแล้วบอกลูกค้าว่าส่งเรื่องให้ทีม และจดใน ops.errors (ไม่จดข้อความแชตหรือ userId)
 *
 * ตัวแปรสภาพแวดล้อม
 *   ANTHROPIC_API_KEY      ไม่ตั้ง = น้องไลท์ปิด เว็บฮุกทำงานแบบเดิม · ผู้ใช้ใส่ใน Render เอง
 *   ANTHROPIC_BASE_URL     ชุดทดสอบชี้ไปที่ Claude จำลอง (e2e/line-mock.mjs) — ของจริงไม่ต้องตั้ง
 *   HELP_PER_USER_DAILY    คำถามต่อคนต่อวัน (ค่าตั้งต้น 30)
 *   HELP_DAILY_LIMIT       รวมทั้งระบบต่อวัน (ค่าตั้งต้น 300)
 */

const apiKey = (): string => process.env.ANTHROPIC_API_KEY?.trim() ?? '';

export const helpConfigured = (): boolean => !!apiKey() && lineConfigured();

const intEnv = (name: string, fallback: number): number => {
  const n = Number(process.env[name]?.trim());
  return Number.isInteger(n) && n >= 0 ? n : fallback;
};

const note = (where: string, err: unknown): Promise<unknown> => recordError({
  kind: 'job', path: where,
  message: err instanceof Error ? err.message : String(err),
  stack: err instanceof Error ? err.stack ?? null : null,
}).catch(() => {});

let client: { key: string; c: Anthropic } | null = null;
function claude(): Anthropic {
  const key = `${apiKey()} ${process.env.ANTHROPIC_BASE_URL ?? ''}`;
  if (!client || client.key !== key) {
    client = {
      key,
      c: new Anthropic({
        apiKey: apiKey(),
        baseURL: process.env.ANTHROPIC_BASE_URL?.trim() || undefined,
        /* ลูกค้ารออยู่ — ช้าเกินนี้ส่งต่อทีมดีกว่ารอ · reply token ของ LINE ใช้ได้ราวหนึ่งนาที */
        timeout: 45_000,
        maxRetries: 1,
      }),
    };
  }
  return client.c;
}

/* ------------------------------------------------------------------ คำถามที่ทีมรับรอง */

/**
 * อ่านจากฐานทุกครั้ง ไม่แคชในหน่วยความจำ — หน้า /ops/help กับเว็บฮุกถูก build เป็นคนละก้อน
 * ตัวแปรระดับโมดูลจึงไม่ใช่ตัวเดียวกัน ล้างแคชจากหน้าคอนโซลแล้วเว็บฮุกไม่รู้ (จับได้จาก e2e 29 พ.ย. 2569)
 * คำขอเดียวเล็กมากเทียบกับเวลาที่รอ Claude
 */
async function faq(): Promise<FaqItem[]> {
  return withoutTenant(async (c) => (await c.query(`select * from ops.help_faq_public()`)).rows
    .map((r) => ({ question: String(r.question), answer: String(r.answer) })));
}

/* ------------------------------------------------------------------ Claude */

type Asked =
  | { kind: 'ok'; out: HelpOutput; model: string; usage: HelpUsage }
  | { kind: 'refusal' | 'error'; model: string; usage: HelpUsage; why: string };

const NO_USAGE: HelpUsage = { input: 0, output: 0, cache_read: 0, cache_write: 0 };

async function ask(tier: HelpTier, turns: Turn[], text: string, notes: string[], image: HelpImage | null): Promise<Asked> {
  const model = HELP_MODELS[tier];
  try {
    const res = await claude().messages.create({
      model,
      max_tokens: 4000,
      system: helpSystem(await faq()),
      messages: helpMessages(turns, text, notes, image),
      output_config: {
        effort: HELP_EFFORT[tier],
        format: { type: 'json_schema', schema: HELP_OUTPUT_SCHEMA as unknown as Record<string, unknown> },
      },
    });
    const u = res.usage;
    const usage: HelpUsage = {
      input: u?.input_tokens ?? 0, output: u?.output_tokens ?? 0,
      cache_read: u?.cache_read_input_tokens ?? 0, cache_write: u?.cache_creation_input_tokens ?? 0,
    };
    if (res.stop_reason === 'refusal') return { kind: 'refusal', model, usage, why: 'refusal' };
    if (res.stop_reason === 'max_tokens') return { kind: 'error', model, usage, why: 'คำตอบยาวเกิน max_tokens' };
    const raw = res.content.map((b) => (b.type === 'text' ? b.text : '')).join('');
    const out = parseHelpOutput(raw);
    return out ? { kind: 'ok', out, model, usage } : { kind: 'error', model, usage, why: 'คำตอบไม่ตรงรูปแบบ' };
  } catch (err) {
    const why = err instanceof Anthropic.APIError ? `Claude ตอบ ${err.status ?? '?'}` : (err instanceof Error ? err.message : String(err));
    return { kind: 'error', model, usage: NO_USAGE, why };
  }
}

/* ------------------------------------------------------------------ ฐานข้อมูล */

interface Begin extends ChatState {
  status: 'ok' | 'paused' | 'user_limit' | 'overall_limit';
  turns: Turn[];
  isNew: boolean;
}

async function begin(userId: string, count: boolean): Promise<Begin> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.help_begin($1, $2, $3, $4)`, [
      userId, intEnv('HELP_PER_USER_DAILY', HELP_LIMITS.perUser), intEnv('HELP_DAILY_LIMIT', HELP_LIMITS.overall), count,
    ]);
    const r = rows[0];
    return {
      status: r.status, turns: Array.isArray(r.turns) ? r.turns : [], level: Number(r.level ?? 0),
      answeredAt: r.answered_at ? new Date(r.answered_at).toISOString() : null, isNew: !!r.is_new,
    };
  });
}

const save = (userId: string, turns: Turn[], level: number, answered: boolean) =>
  withoutTenant((c) => c.query(`select ops.help_save($1, $2, $3, $4)`, [userId, JSON.stringify(turns), level, answered]));

interface LogEntry {
  question: string; answer: string; model: string | null; level: number | null;
  outcome: 'answer' | 'ask' | 'handoff' | 'limit' | 'error' | 'refusal';
  reason: string | null; image: boolean; usage: HelpUsage;
}

const record = (r: LogEntry) => withoutTenant((c) => c.query(
  `select ops.help_record($1, $2, $3, $4, $5, $6, $7, $8)`,
  [r.question, r.answer, r.model, r.level, r.outcome, r.reason, r.image, JSON.stringify(r.usage)],
)).catch((err) => note('/api/line/webhook (น้องไลท์ จดบันทึก)', err));

/* ------------------------------------------------------------------ LINE */

/** ตอบด้วย reply token (ฟรี) · หมดอายุหรือไม่มี ใช้ push (นับโควตา) */
async function send(userId: string, replyToken: string, messages: HelpLineMessage[]): Promise<void> {
  const err = replyToken ? await replyLineMessages(replyToken, messages) : 'ไม่มี reply token';
  if (!err) return;
  const again = await pushLineMessages(userId, messages);
  if (again) await note('/api/line/webhook (น้องไลท์ ส่งคำตอบ)', new Error(`${err} · push: ${again}`));
}

async function handoff(
  userId: string, replyToken: string, reason: HandoffReason | SystemHandoff, teamNote: string, question: string,
): Promise<void> {
  const r = await withoutTenant(async (c) => (await c.query(
    `select * from ops.help_handoff($1, $2, $3, $4)`, [userId, reason, teamNote, HELP_LIMITS.pauseHours])).rows[0]);
  await send(userId, replyToken, [helpHandoffMessage(reason)]);
  if (!r?.notify) return;
  const displayName = await lineDisplayName(userId).catch(() => '');
  const messages = helpTeamNotice({ displayName, reason, note: teamNote, question }, String(r.handoff_id));
  /* ทีละคน — ข้อความเหมือนกัน แต่ multicast ยิงได้เฉพาะคนที่เป็นเพื่อนกับบัญชี ซึ่งก็คือทีมอยู่แล้ว
     ใช้ push ตัวเดียวกับที่ทดสอบไว้ (045) จะได้ไม่มีทางส่งที่สอง */
  for (const line of (r.operator_lines ?? []) as string[]) {
    const err = await pushLineMessages(line, messages);
    if (err) await note('/api/line/webhook (น้องไลท์ แจ้งทีม)', new Error(err));
  }
}

/* ------------------------------------------------------------------ ทางเข้า */

/** ลำดับต่อคน — ลูกค้าส่งรัว ๆ ต้องตอบทีละข้อความ บริบทจะได้ไม่ทับกัน (เซิร์ฟเวอร์เครื่องเดียว) */
const queues = new Map<string, Promise<void>>();
function inOrder(userId: string, job: () => Promise<void>): Promise<void> {
  const prev = queues.get(userId) ?? Promise.resolve();
  const next: Promise<void> = prev.then(job, job).catch(async (err) => { await note('/api/line/webhook (น้องไลท์)', err); });
  queues.set(userId, next);
  void next.finally(() => { if (queues.get(userId) === next) queues.delete(userId); });
  return next;
}

/** ข้อความที่ไม่มีรหัส OPS-/DGL- — เว็บฮุกเรียกหลังตอบ LINE แล้ว */
export function helpMessage(e: LineMessageEvent): Promise<void> {
  return inOrder(e.userId, () => onMessage(e));
}

/** ปุ่ม h1|… — คืน false เมื่อไม่ใช่ปุ่มของน้องไลท์ */
export async function helpPostback(e: LinePostbackEvent): Promise<boolean> {
  const p = parseHelpPostback(e.data);
  if (!p) return false;
  await inOrder(e.userId, async () => {
    if (p.kind === 'done') return teamDone(e, p.id);
    if (p.kind === 'resume') {
      await withoutTenant((c) => c.query(`select ops.help_resume($1)`, [e.userId]));
      return send(e.userId, e.replyToken, [{ type: 'text', text: HELP_TEXT.resumed }]);
    }
    if (p.kind === 'human') {
      const b = await begin(e.userId, false);
      if (b.status === 'paused') return;
      return handoff(e.userId, e.replyToken, 'asked_for_human', 'ลูกค้ากดปุ่มขอคุยกับเจ้าหน้าที่', BTN.human);
    }
    return onRetry(e);
  });
  return true;
}

async function onMessage(e: LineMessageEvent): Promise<void> {
  /* สติกเกอร์ส่วนใหญ่คือขอบคุณ — ไม่ตอบ ไม่นับ */
  if (e.kind === 'sticker') return;
  if (e.kind === 'other') {
    const b = await begin(e.userId, false);
    if (b.status !== 'paused') await send(e.userId, e.replyToken, [{ type: 'text', text: HELP_TEXT.unsupported }]);
    return;
  }

  const text = e.text.trim();
  if (e.kind === 'text' && !text) return;

  if (e.kind === 'text' && wantsHuman(text)) {
    const b = await begin(e.userId, false);
    if (b.status === 'paused') return;
    return handoff(e.userId, e.replyToken, 'asked_for_human', 'ลูกค้าพิมพ์ขอคุยกับเจ้าหน้าที่', text);
  }

  const b = await begin(e.userId, true);
  if (b.status === 'paused') return;
  if (b.status !== 'ok') {
    await record({ question: text, answer: '', model: null, level: null, outcome: 'limit', reason: b.status, image: e.kind === 'image', usage: NO_USAGE });
    return handoff(e.userId, e.replyToken, 'limit', b.status === 'user_limit' ? 'ถามครบเพดานต่อคนของวันนี้' : 'ทั้งระบบถามครบเพดานของวันนี้', text);
  }

  await startLineLoading(e.userId, 30);

  let image: HelpImage | null = null;
  if (e.kind === 'image') {
    const got = await getLineContent(e.messageId, HELP_LIMITS.imageBytes);
    const mime = 'bytes' in got ? sniffImage(got.bytes) : null;
    if (!('bytes' in got) || !mime) {
      await save(e.userId, b.turns, b.level, false);
      return send(e.userId, e.replyToken, [{ type: 'text', text: HELP_TEXT.badImage }]);
    }
    image = { mime, base64: got.bytes.toString('base64') };
  }

  const first = await ask('first', b.turns, text, [], image);
  if (first.kind !== 'ok') return failed(e, b, first, text, !!image);

  const decision = afterFirst(first.out, b, Date.now());
  if (decision === 'handoff') {
    await record({ question: text, answer: first.out.teamNote, model: first.model, level: 1, outcome: 'handoff', reason: first.out.action === 'handoff' ? first.out.handoffReason : 'not_understood', image: !!image, usage: first.usage });
    await save(e.userId, nextTurns(b.turns, text, image ? first.out.imageNote : null, ''), 0, false);
    return handoff(e.userId, e.replyToken, first.out.action === 'handoff' ? first.out.handoffReason : 'not_understood', first.out.teamNote, text);
  }

  if (decision === 'retry') {
    /* คำตอบของ Sonnet ไม่ได้ส่ง — จดไว้แยก ค่าใช้จ่ายจะได้ครบ */
    await record({ question: text, answer: first.out.reply, model: first.model, level: 1, outcome: 'answer', reason: 'escalated', image: !!image, usage: first.usage });
    return answerWith('retry', e.userId, e.replyToken, b, text, [NOTE.sameTopic], image);
  }

  await record({ question: text, answer: first.out.reply, model: first.model, level: 1, outcome: first.out.action, reason: null, image: !!image, usage: first.usage });
  await save(e.userId, nextTurns(b.turns, text, image ? first.out.imageNote : null, first.out.reply), levelAfter('first', first.out), first.out.action === 'answer');
  return send(e.userId, e.replyToken, [helpReplyMessage(first.out, firstReply(b))]);
}

async function onRetry(e: LinePostbackEvent): Promise<void> {
  const b0 = await begin(e.userId, false);
  if (b0.status === 'paused') return;
  const step = stepForRetry(b0);
  if (step === 'nothing') return send(e.userId, e.replyToken, [{ type: 'text', text: HELP_TEXT.nothingToRetry }]);
  if (step === 'handoff') {
    await save(e.userId, nextTurns(b0.turns, BTN.retry, null, ''), 0, false);
    await record({ question: lastQuestion(b0.turns), answer: '', model: null, level: 2, outcome: 'handoff', reason: 'not_understood', image: false, usage: NO_USAGE });
    return handoff(e.userId, e.replyToken, 'not_understood', 'ลูกค้ากด "ยังไม่เข้าใจ" หลังได้คำอธิบายสองรอบ', lastQuestion(b0.turns));
  }
  const b = await begin(e.userId, true);
  if (b.status === 'paused') return;
  if (b.status !== 'ok') return handoff(e.userId, e.replyToken, 'limit', 'ถามครบเพดานของวันนี้', lastQuestion(b.turns));
  await startLineLoading(e.userId, 30);
  return answerWith('retry', e.userId, e.replyToken, b, BTN.retry, [NOTE.retryButton], null);
}

/** Opus ตอบเรื่องเดิมใหม่อีกแบบ */
async function answerWith(
  tier: HelpTier, userId: string, replyToken: string, b: Begin, text: string, notes: string[], image: HelpImage | null,
): Promise<void> {
  const second = await ask(tier, b.turns, text, notes, image);
  const question = text === BTN.retry ? lastQuestion(b.turns) : text;
  if (second.kind !== 'ok') return failed({ userId, replyToken }, b, second, question, !!image);
  if (second.out.action === 'handoff') {
    await record({ question, answer: second.out.teamNote, model: second.model, level: 2, outcome: 'handoff', reason: second.out.handoffReason, image: !!image, usage: second.usage });
    await save(userId, nextTurns(b.turns, text, image ? second.out.imageNote : null, ''), 0, false);
    return handoff(userId, replyToken, second.out.handoffReason, second.out.teamNote, question);
  }
  await record({ question, answer: second.out.reply, model: second.model, level: 2, outcome: second.out.action, reason: null, image: !!image, usage: second.usage });
  await save(userId, nextTurns(b.turns, text, image ? second.out.imageNote : null, second.out.reply), levelAfter(tier, second.out), true);
  return send(userId, replyToken, [helpReplyMessage(second.out, firstReply(b))]);
}

async function failed(
  e: { userId: string; replyToken: string }, b: Begin, a: Extract<Asked, { kind: 'refusal' | 'error' }>, question: string, image: boolean,
): Promise<void> {
  if (a.kind === 'error') await note('/api/line/webhook (น้องไลท์ เรียก Claude)', new Error(`${a.model}: ${a.why}`));
  await record({ question, answer: '', model: a.model, level: null, outcome: a.kind, reason: a.kind === 'error' ? 'error' : 'refusal', image, usage: a.usage });
  await save(e.userId, b.turns, 0, false);
  return handoff(e.userId, e.replyToken, a.kind, a.kind === 'error' ? 'น้องไลท์เรียก Claude ไม่สำเร็จ' : 'Claude ไม่ตอบคำถามนี้', question);
}

/** คำถามจริงล่าสุดของเรื่องนี้ — ข้ามการกดปุ่ม "ยังไม่เข้าใจ" ที่จำไว้เป็นข้อความ */
/** บอกว่าเป็น AI เมื่อยังไม่เคยคุยกันในบริบทนี้ (24 ชั่วโมง) — คนที่เริ่มด้วยการขอคุยกับคนก็ได้เห็นตอนน้องไลท์ตอบครั้งแรก */
const firstReply = (b: Begin): boolean => b.turns.length === 0;

const lastQuestion = (turns: Turn[]): string =>
  [...turns].reverse().find((t) => t.r === 'u' && t.t !== BTN.retry)?.t ?? '';

async function teamDone(e: LinePostbackEvent, id: string): Promise<void> {
  const outcome = await withoutTenant(async (c) => (await c.query(
    `select ops.help_done($1, $2) as outcome`, [e.userId, id])).rows[0]?.outcome);
  const text = outcome === 'done' ? HELP_TEXT.teamDone
    : outcome === 'closed' ? HELP_TEXT.teamClosed
      : outcome === 'gone' ? HELP_TEXT.teamGone : HELP_TEXT.teamDenied;
  if (e.replyToken) await replyLineMessages(e.replyToken, [{ type: 'text', text }]);
}
