import 'server-only';
import { withoutTenant } from './db';
import { helpConfigured } from './help';
import { usageCost } from './help-core';
import type { OperatorSession } from './ops-auth';

/**
 * หน้า /ops/help — ทีมดูว่าน้องไลท์ตอบอะไรไป และรับรองคำตอบ (ไมเกรชัน 046)
 * ทุกฟังก์ชันส่ง session.token ให้ฐานข้อมูลตรวจเอง แบบเดียวกับ lib/ops-console.ts
 */

export type HelpFilter = 'all' | 'opus' | 'handoff' | 'unanswered';
export const HELP_FILTERS: [HelpFilter, string][] = [
  ['all', 'ทั้งหมด'], ['opus', 'ไปถึง Opus'], ['handoff', 'ส่งต่อทีม'], ['unanswered', 'คู่มือไม่มีคำตอบ'],
];

export interface HelpLogRow {
  id: string; at: string; question: string; answer: string; model: string | null; level: number | null;
  outcome: string; reason: string | null; hadImage: boolean;
}

export async function listHelpLog(s: OperatorSession, filter: HelpFilter, limit = 100): Promise<HelpLogRow[]> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.help_recent($1, $2, $3)`, [s.token, filter, limit]);
    return rows.map((r) => ({
      id: String(r.id), at: new Date(r.at).toISOString(), question: r.question, answer: r.answer,
      model: r.model, level: r.level === null ? null : Number(r.level), outcome: r.outcome, reason: r.reason,
      hadImage: !!r.had_image,
    }));
  });
}

export interface FrequentRow { question: string; times: number; lastAt: string; answer: string }

export async function listHelpFrequent(s: OperatorSession, days = 30): Promise<FrequentRow[]> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.help_frequent($1, $2, $3)`, [s.token, days, 20]);
    return rows.map((r) => ({ question: r.question, times: Number(r.times), lastAt: new Date(r.last_at).toISOString(), answer: r.answer ?? '' }));
  });
}

export interface HelpSummary {
  days: number;
  /** คำถามที่ลูกค้าถาม (ไม่นับคำตอบของ Sonnet ที่ยกให้ Opus) */
  questions: number;
  opus: number;
  handoffs: number;
  errors: number;
  /** ดอลลาร์ — คิดจาก token ที่ Claude บอกมาจริง ด้วยราคาใน help-core.ts */
  costUsd: number;
}

export async function helpSummary(s: OperatorSession, days = 30): Promise<HelpSummary> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.help_usage_summary($1, $2)`, [s.token, days]);
    const sum: HelpSummary = { days, questions: 0, opus: 0, handoffs: 0, errors: 0, costUsd: 0 };
    for (const r of rows) {
      const n = Number(r.n);
      sum.costUsd += usageCost(r.model, {
        input: Number(r.input_tokens), output: Number(r.output_tokens),
        cache_read: Number(r.cache_read), cache_write: Number(r.cache_write),
      });
      sum.questions += n - Number(r.escalated);
      if (r.outcome === 'handoff') sum.handoffs += n;
      if (r.outcome === 'error' || r.outcome === 'refusal') sum.errors += n;
      if (r.model === 'claude-opus-5-5') sum.opus += n;
    }
    return sum;
  });
}

export interface OpenHandoff { id: string; at: string; reason: string; note: string; pausedUntil: string | null }

export async function listOpenHandoffs(s: OperatorSession): Promise<OpenHandoff[]> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.help_open_handoffs($1)`, [s.token]);
    return rows.map((r) => ({
      id: r.id, at: new Date(r.at).toISOString(), reason: r.reason, note: r.note,
      pausedUntil: r.paused_until ? new Date(r.paused_until).toISOString() : null,
    }));
  });
}

export async function closeHandoff(s: OperatorSession, id: string): Promise<boolean> {
  return withoutTenant(async (c) => !!(await c.query(`select ops.help_close_handoff($1, $2) as ok`, [s.token, id])).rows[0]?.ok);
}

export interface FaqRow { id: string; question: string; answer: string; updatedAt: string; byEmail: string }

export async function listFaq(s: OperatorSession): Promise<FaqRow[]> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.help_faq_list($1)`, [s.token]);
    return rows.map((r) => ({ id: r.id, question: r.question, answer: r.answer, updatedAt: new Date(r.updated_at).toISOString(), byEmail: r.by_email }));
  });
}

export async function saveFaq(s: OperatorSession, id: string | null, question: string, answer: string): Promise<string> {
  const saved = await withoutTenant(async (c) => String((await c.query(
    `select ops.help_faq_save($1, $2, $3, $4) as id`, [s.token, id, question, answer])).rows[0].id));
  return saved;
}

export async function deleteFaq(s: OperatorSession, id: string): Promise<void> {
  await withoutTenant((c) => c.query(`select ops.help_faq_delete($1, $2)`, [s.token, id]));
}

export { helpConfigured };
