/**
 * น้องไลท์ — ฝั่งฐานข้อมูล (ไมเกรชัน 046 · PLAN-help-chat-2569-11-29.md)
 *
 * เว็บฮุกไม่มี session ฟังก์ชันฝั่งบอตจึงต้องแคบ: ทำได้แค่กับแถวของ userId ที่ส่งมา และเพดานต้องอยู่ที่ฐานข้อมูล
 * ปุ่ม "ตอบเสร็จแล้ว" ต้องเป็น LINE ของผู้ให้บริการที่ยังใช้งานอยู่ · หน้าคอนโซลต้องมี session
 * เรียกในนาม role ของแอปจริง (dgl_app) แบบเดียวกับ line-approve-db.test.ts
 *
 *   DATABASE_URL=postgresql://postgres:x@localhost:5433/dgl npm test -w @drivegolight/web
 */
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { freshSchema, grantAppRole } from '../../../tools/test-schema.mjs';

const DB_URL = process.env.DATABASE_URL;
const here = dirname(fileURLToPath(import.meta.url));
const tok = () => createHash('sha256').update(randomBytes(32)).digest();

const U1 = `U${'1'.repeat(32)}`;
const U2 = `U${'2'.repeat(32)}`;
const OP_LINE = `U${'a'.repeat(32)}`;
const OP_OFF_LINE = `U${'b'.repeat(32)}`;

describe.skipIf(!DB_URL)('น้องไลท์ — ฐานข้อมูล', () => {
  let admin: pg.Client;
  let app: pg.Client;
  let opId: string;
  let session: Buffer;

  const appUrl = () => {
    const url = new URL(DB_URL!);
    url.username = 'dgl_app';
    url.password = 'apppass';
    return url.toString();
  };

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: DB_URL });
    await admin.connect();
    await freshSchema(admin, [
      'db/001_init.sql', 'db/002_auth.sql', 'db/008_ops.sql', 'db/011_ops_console.sql',
      'db/013_ops_grants.sql', 'db/031_ops_owner_scope.sql', 'db/035_error_dedup.sql',
      'db/037_usage_activity.sql', 'db/038_payment_requests.sql',
      'db/043_signup_only_requests.sql', 'db/044_signup_line.sql', 'db/045_line_approve.sql',
      'db/046_help_bot.sql',
    ]);
    await grantAppRole(admin);
    app = new pg.Client({ connectionString: appUrl() });
    await app.connect();
  }, 90_000);

  afterAll(async () => {
    await app?.end();
    await admin?.end();
  });

  beforeEach(async () => {
    for (const t of ['help_chats', 'help_usage', 'help_handoffs', 'help_log', 'help_faq']) await admin.query(`delete from ops.${t}`);
    await admin.query('delete from ops.audit');
    await admin.query('delete from ops.operators');
    const r = await admin.query(
      `insert into ops.operators (email, name, password_hash, line_user_id, line_linked_at)
       values ('somsri@example.com', 'สมศรี', 'x', $1, now()) returning id`, [OP_LINE]);
    opId = r.rows[0].id;
    await admin.query(
      `insert into ops.operators (email, name, password_hash, active, line_user_id, line_linked_at)
       values ('old@example.com', 'คนเก่า', 'x', false, $1, now())`, [OP_OFF_LINE]);
    session = tok();
    await admin.query(`select ops.create_session($1, $2, now() + interval '1 day', null)`, [opId, session]);
  });

  const begin = (u: string, count = true, perUser = 30, overall = 300) =>
    app.query(`select * from ops.help_begin($1, $2, $3, $4)`, [u, perUser, overall, count]).then((r) => r.rows[0]);
  const handoff = (u: string, reason = 'not_in_manual') =>
    app.query(`select * from ops.help_handoff($1, $2, 'สรุป', 12)`, [u, reason]).then((r) => r.rows[0]);
  const record = (question: string, over: { outcome?: string; reason?: string | null; model?: string; level?: number } = {}) =>
    app.query(`select ops.help_record($1, 'คำตอบ', $2, $3, $4, $5, false, $6)`, [
      question, over.model ?? 'claude-sonnet-5-5', over.level ?? 1, over.outcome ?? 'answer', over.reason ?? null,
      JSON.stringify({ input: 100, output: 50, cache_read: 1000, cache_write: 0 }),
    ]);

  it('รันไฟล์ 046 ซ้ำได้ทั้งไฟล์', async () => {
    const sql = readFileSync(resolve(here, '../../../db/046_help_bot.sql'), 'utf8');
    await admin.query('begin');
    await admin.query(sql);
    await admin.query('commit');
    await expect(begin(U1)).resolves.toMatchObject({ status: 'ok' });
  });

  it('แอปอ่านตารางตรง ๆ ไม่ได้ — ต้องผ่านฟังก์ชัน', async () => {
    for (const t of ['help_chats', 'help_usage', 'help_handoffs', 'help_log', 'help_faq']) {
      await expect(app.query(`select * from ops.${t}`)).rejects.toThrow(/permission denied/);
    }
  });

  it('คนใหม่ได้ is_new ครั้งแรกครั้งเดียว · นับคำถามต่อคน', async () => {
    const a = await begin(U1);
    expect(a).toMatchObject({ status: 'ok', is_new: true, used: 1, level: 0 });
    expect(a.turns).toEqual([]);
    const b = await begin(U1);
    expect(b).toMatchObject({ status: 'ok', is_new: false, used: 2 });
    const peek = await begin(U1, false);
    expect(peek.used).toBe(2);
  });

  it('userId ผิดรูปแบบถูกปฏิเสธ', async () => {
    await expect(begin('Uxyz')).rejects.toThrow(/LINE/);
    await expect(handoff('not-a-user')).rejects.toThrow(/LINE/);
  });

  it('เพดานต่อคน: ครบแล้วไม่นับเพิ่ม · คนอื่นยังถามได้', async () => {
    await begin(U1, true, 2);
    await begin(U1, true, 2);
    const third = await begin(U1, true, 2);
    expect(third).toMatchObject({ status: 'user_limit', used: 2 });
    const { rows } = await admin.query(`select n from ops.help_usage where line_user_id = $1`, [U1]);
    expect(rows[0].n).toBe(2);
    await expect(begin(U2, true, 2)).resolves.toMatchObject({ status: 'ok' });
  });

  it('เพดานรวมทั้งระบบ', async () => {
    await begin(U1, true, 30, 2);
    await begin(U2, true, 30, 2);
    await expect(begin(U1, true, 30, 2)).resolves.toMatchObject({ status: 'overall_limit' });
  });

  it('จำบริบทและรอบ · ข้อมูลไม่ใช่รายการถูกปฏิเสธ', async () => {
    await begin(U1);
    const turns = [{ r: 'u', t: 'ถาม' }, { r: 'a', t: 'ตอบ' }];
    await app.query(`select ops.help_save($1, $2, 1::smallint, true)`, [U1, JSON.stringify(turns)]);
    const b = await begin(U1, false);
    expect(b.turns).toEqual(turns);
    expect(b.level).toBe(1);
    expect(b.answered_at).not.toBeNull();
    await expect(app.query(`select ops.help_save($1, '{"a":1}', 1::smallint, true)`, [U1])).rejects.toThrow(/บริบท/);
  });

  it('เงียบเกิน 24 ชั่วโมง = ลืมบริบท เริ่มใหม่เหมือนคนใหม่', async () => {
    await begin(U1);
    await app.query(`select ops.help_save($1, $2, 1::smallint, true)`, [U1, JSON.stringify([{ r: 'u', t: 'เก่า' }])]);
    await admin.query(`update ops.help_chats set updated_at = now() - interval '25 hours'`);
    const b = await begin(U1, false);
    expect(b).toMatchObject({ is_new: true, level: 0 });
    expect(b.turns).toEqual([]);
  });

  it('ส่งต่อทีม: บอตเงียบ ไม่นับคำถาม · แจ้งเฉพาะทีมที่ยังใช้งานอยู่', async () => {
    await begin(U1);
    const h = await handoff(U1);
    expect(h.notify).toBe(true);
    expect(h.operator_lines).toEqual([OP_LINE]);
    const b = await begin(U1);
    expect(b).toMatchObject({ status: 'paused', used: 0 });
    const { rows } = await admin.query(`select n from ops.help_usage where line_user_id = $1`, [U1]);
    expect(rows[0].n).toBe(1);
  });

  it('ส่งต่อซ้ำภายในชั่วโมงไม่แจ้งทีมซ้ำ — กดขอคนรัว ๆ ไม่ถมโควตาข้อความ', async () => {
    expect((await handoff(U1)).notify).toBe(true);
    await app.query(`select ops.help_resume($1)`, [U1]);
    const again = await handoff(U1);
    expect(again.notify).toBe(false);
    expect(again.operator_lines).toEqual([]);
    expect((await handoff(U2)).notify).toBe(true);
  });

  it('ลูกค้ากดถามน้องไลท์ต่อ — เลิกเงียบ และปิดเรื่องที่ค้าง', async () => {
    await handoff(U1);
    const { rows } = await app.query(`select ops.help_resume($1) as was`, [U1]);
    expect(rows[0].was).toBe(true);
    await expect(begin(U1)).resolves.toMatchObject({ status: 'ok' });
    const open = await app.query(`select * from ops.help_open_handoffs($1)`, [session]);
    expect(open.rows).toHaveLength(0);
  });

  it('ปุ่ม "ตอบเสร็จแล้ว": ต้องเป็น LINE ของทีมที่ยังใช้งานอยู่ · กดแล้วบอตตอบต่อ · กดซ้ำ = ปิดไปแล้ว', async () => {
    const h = await handoff(U1);
    const done = (line: string) => app.query(`select ops.help_done($1, $2) as o`, [line, h.handoff_id]).then((r) => r.rows[0].o);
    expect(await done(U2)).toBe('denied');
    expect(await done(OP_OFF_LINE)).toBe('denied');
    expect(await done(OP_LINE)).toBe('done');
    expect(await done(OP_LINE)).toBe('closed');
    await expect(begin(U1)).resolves.toMatchObject({ status: 'ok' });
    const gone = await app.query(`select ops.help_done($1, gen_random_uuid()) as o`, [OP_LINE]);
    expect(gone.rows[0].o).toBe('gone');
    const audit = await admin.query(`select action from ops.audit where action = 'help_done'`);
    expect(audit.rows).toHaveLength(1);
  });

  it('บันทึกคำถามไม่มีช่องเก็บ userId · ลบเมื่อเกิน 90 วัน', async () => {
    const cols = await admin.query(
      `select column_name from information_schema.columns where table_schema = 'ops' and table_name = 'help_log'`);
    expect(cols.rows.map((r) => r.column_name)).not.toContain('line_user_id');
    await record('เก่า');
    await admin.query(`update ops.help_log set created_at = now() - interval '91 days'`);
    await record('ใหม่');
    const { rows } = await admin.query(`select question from ops.help_log`);
    expect(rows.map((r) => r.question)).toEqual(['ใหม่']);
  });

  it('หน้าคอนโซลต้องมี session', async () => {
    const bad = tok();
    for (const q of [
      `select * from ops.help_recent($1, 'all', 10)`, `select * from ops.help_frequent($1, 30, 10)`,
      `select * from ops.help_usage_summary($1, 30)`, `select * from ops.help_open_handoffs($1)`,
      `select * from ops.help_faq_list($1)`,
    ]) await expect(app.query(q, [bad])).rejects.toThrow();
    await expect(app.query(`select ops.help_faq_save($1, null, 'ถาม', 'ตอบ')`, [bad])).rejects.toThrow();
  });

  it('คำถามล่าสุดกรองได้ · คำถามซ้ำรวมเมื่อต่างแค่ช่องว่างและเครื่องหมาย ไม่นับคำตอบที่ยกให้ Opus', async () => {
    await record('ตั้งสิทธิ์ พนักงาน ยังไง?');
    await record('ตั้งสิทธิ์พนักงานยังไง');
    await record('ตั้งสิทธิ์พนักงานยังไง', { reason: 'escalated' });
    await record('ตั้งสิทธิ์พนักงานยังไง', { model: 'claude-opus-5-5', level: 2 });
    await record('ออกใบกำกับ', { outcome: 'handoff', reason: 'not_in_manual' });

    const all = await app.query(`select * from ops.help_recent($1, 'all', 50)`, [session]);
    expect(all.rows).toHaveLength(5);
    const opus = await app.query(`select * from ops.help_recent($1, 'opus', 50)`, [session]);
    expect(opus.rows).toHaveLength(1);
    const un = await app.query(`select * from ops.help_recent($1, 'unanswered', 50)`, [session]);
    expect(un.rows.map((r) => r.question)).toEqual(['ออกใบกำกับ']);

    const f = await app.query(`select * from ops.help_frequent($1, 30, 10)`, [session]);
    expect(f.rows).toHaveLength(1);
    expect(f.rows[0].times).toBe(3);

    const s = await app.query(`select * from ops.help_usage_summary($1, 30)`, [session]);
    const sonnetAnswer = s.rows.find((r) => r.model === 'claude-sonnet-5-5' && r.outcome === 'answer');
    expect(sonnetAnswer).toMatchObject({ n: 3, escalated: 1 });
    expect(Number(sonnetAnswer.cache_read)).toBe(3000);
  });

  it('คำถามที่รับรอง: เพิ่ม แก้ ลบ · น้องไลท์อ่านได้โดยไม่ต้องมี session · จดว่าใครทำ', async () => {
    const id = (await app.query(`select ops.help_faq_save($1, null, ' ลืมรหัสผ่าน ', 'กดลืมรหัสผ่าน')  as id`, [session])).rows[0].id;
    await expect(app.query(`select ops.help_faq_save($1, null, '', 'ตอบ')`, [session])).rejects.toThrow(/คำถาม/);
    await expect(app.query(`select ops.help_faq_save($1, null, 'ถาม', $2)`, [session, 'ก'.repeat(2001)])).rejects.toThrow(/คำตอบ/);
    await app.query(`select ops.help_faq_save($1, $2, 'ลืมรหัสผ่าน', 'ให้เจ้าของร้านตั้งให้')`, [session, id]);
    const pub = await app.query(`select * from ops.help_faq_public()`);
    expect(pub.rows).toEqual([{ question: 'ลืมรหัสผ่าน', answer: 'ให้เจ้าของร้านตั้งให้' }]);
    const list = await app.query(`select * from ops.help_faq_list($1)`, [session]);
    expect(list.rows[0].by_email).toBe('somsri@example.com');
    await app.query(`select ops.help_faq_delete($1, $2)`, [session, id]);
    expect((await app.query(`select * from ops.help_faq_public()`)).rows).toHaveLength(0);
    const audit = await admin.query(`select action from ops.audit where action like 'help_%' order by id`);
    expect(audit.rows.map((r) => r.action)).toEqual(['help_faq_save', 'help_faq_save', 'help_faq_delete']);
  });

  it('ปิดเรื่องจากคอนโซลได้ และบอตตอบต่อ', async () => {
    await handoff(U1, 'money');
    const open = await app.query(`select * from ops.help_open_handoffs($1)`, [session]);
    expect(open.rows).toHaveLength(1);
    expect(open.rows[0]).not.toHaveProperty('line_user_id');
    const { rows } = await app.query(`select ops.help_close_handoff($1, $2) as ok`, [session, open.rows[0].id]);
    expect(rows[0].ok).toBe(true);
    await expect(begin(U1)).resolves.toMatchObject({ status: 'ok' });
  });
});
