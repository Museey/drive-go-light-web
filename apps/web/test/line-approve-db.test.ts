/**
 * ทีมอนุมัติใบสมัครจากใน LINE — ฝั่งฐานข้อมูล (ไมเกรชัน 045 · PLAN-line-approve-2569-11-29.md)
 *
 * การกดปุ่มใน LINE มาถึงเราเป็นเว็บฮุก ไม่มี session ของคอนโซล ด่านจึงต้องอยู่ในฐานข้อมูลครบสองชั้น
 * (userId ผูกกับบัญชีที่ใช้งานอยู่ + โทเคนใช้ครั้งเดียวรายคนรายใบ) — เรียกในนาม role ของแอปจริง (dgl_app)
 * แบบเดียวกับ signup-db.test.ts
 *
 *   DATABASE_URL=postgresql://postgres:x@localhost:5433/dgl npm test -w @drivegolight/web
 */
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { freshSchema, grantAppRole } from '../../../tools/test-schema.mjs';

pg.types.setTypeParser(1082, (v) => v);

const DB_URL = process.env.DATABASE_URL;
const sha = (b: Buffer) => createHash('sha256').update(b).digest();
const tok = () => sha(randomBytes(32));

const SLIP = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46, 0x49, 0x46]);

const SIGNUP = (over: Record<string, unknown> = {}) => ({
  ctype: 'juristic',
  vat_registered: true,
  bill_name: 'บริษัท แสงทองแอร์ จำกัด',
  tax_id: '0105550000015',
  branch_no: '00000',
  bill_addr: { no: '12', sub: 'ในเมือง', dist: 'เมืองขอนแก่น', prov: 'ขอนแก่น', zip: '40000' },
  bill_addr_text: 'เลขที่ 12 ตำบลในเมือง อำเภอเมืองขอนแก่น จังหวัดขอนแก่น 40000',
  bill_email: 'acc@saengthong.example',
  wht: true,
  shop_name: 'แสงทองแอร์',
  shop_province: 'ขอนแก่น',
  contact_name: 'สมชาย ใจดี',
  contact_pos: 'เจ้าของร้าน',
  contact_tel: '0812345678',
  owner_email: 'owner@saengthong.example',
  amount_paid: '3744.00',
  paid_at: '2026-11-25T10:12:00+07:00',
  code: 'DGL-ABCD2345',
  ...over,
});

const LINE_A = `U${'a'.repeat(32)}`;   // LINE ของสมศรี
const LINE_B = `U${'b'.repeat(32)}`;   // LINE ของสมชาย
const LINE_X = `U${'f'.repeat(32)}`;   // คนนอก
const LINE_CUSTOMER = `U${'c'.repeat(32)}`;

describe.skipIf(!DB_URL)('ทีมอนุมัติใบสมัครจากใน LINE', () => {
  let admin: pg.Client;
  let app: pg.Client;
  let opA: string;
  let opB: string;
  let sessionA: Buffer;
  let sessionB: Buffer;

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
    ]);
    await grantAppRole(admin);
    app = new pg.Client({ connectionString: appUrl() });
    await app.connect();
  }, 90_000);

  afterAll(async () => {
    await app?.end();
    await admin?.end();
  });

  const newOperator = async (email: string, name: string) => {
    const r = await admin.query(
      `insert into ops.operators (email, name, password_hash) values ($1, $2, 'x') returning id`, [email, name]);
    const session = tok();
    await admin.query(`select ops.create_session($1, $2, now() + interval '1 day', null)`, [r.rows[0].id, session]);
    return { id: r.rows[0].id as string, session };
  };

  beforeEach(async () => {
    await admin.query('delete from ops.payment_requests');
    await admin.query('delete from ops.audit');
    await admin.query('delete from ops.operators');
    await admin.query('delete from tenants');
    ({ id: opA, session: sessionA } = await newOperator('somsri@example.com', 'สมศรี'));
    ({ id: opB, session: sessionB } = await newOperator('somchai@example.com', 'สมชาย'));
  });

  const submit = (over: Record<string, unknown> = {}) =>
    app.query(
      `select ops.submit_signup($1, $2, 'image/jpeg', $3, null, null, '203.0.113.9') as id`,
      [JSON.stringify(SIGNUP(over)), 3744, SLIP],
    ).then((r) => r.rows[0].id as string);

  /** เชื่อม LINE ตามทางจริง: ออกรหัสในคอนโซล → เว็บฮุกได้รหัสจากแชต */
  const connect = async (session: Buffer, lineUser: string) => {
    const code = tok();
    await app.query('select ops.start_line_link($1, $2)', [session, code]);
    return app.query('select * from ops.link_operator_line($1, $2)', [code, lineUser]).then((r) => r.rows);
  };

  /** แจ้งทีม — คืนโทเคนของปุ่มในข้อความแจ้งเตือน แยกตาม userId ของผู้รับ */
  const notice = async (id: string, n = 10) => {
    const hashes = Array.from({ length: n }, tok);
    const { rows } = await app.query('select * from ops.signup_notice($1, $2)', [id, hashes]);
    return { rows, open: Object.fromEntries(rows.map((r) => [r.line_user_id, hashes[r.token_no - 1]!])) as Record<string, Buffer> };
  };

  const open = (lineUser: string, token: Buffer, step: 'peek' | 'approve' | 'reject', reason: string | null = null) => {
    const next = tok();
    return app.query('select * from ops.line_open($1, $2, $3, $4, $5)', [lineUser, token, step, reason, next])
      .then((r) => ({ ...r.rows[0], next }));
  };

  const confirm = (lineUser: string, token: Buffer, c: pg.Client = app) =>
    c.query(`select * from ops.line_decide($1, $2, $3, now() + interval '7 days')`, [lineUser, token, tok()])
      .then((r) => r.rows[0]);

  const count = (sql: string) => admin.query(`select count(*)::int as n from ${sql}`).then((r) => r.rows[0].n as number);

  /* ------------------------------------------------------------------ เชื่อมบัญชี */

  describe('เชื่อม LINE กับบัญชีคอนโซล', () => {
    it('ออกรหัสต้องมี session · ส่งรหัสเข้าแชตแล้วผูก userId กับเจ้าของรหัส', async () => {
      await expect(app.query('select ops.start_line_link($1, $2)', [tok(), tok()]))
        .rejects.toThrow(/ไม่มีสิทธิ์ใช้คอนโซลผู้ให้บริการ/);

      expect(await connect(sessionA, LINE_A)).toEqual([{ email: 'somsri@example.com', name: 'สมศรี' }]);
      const o = await admin.query('select line_user_id, line_linked_at from ops.operators where id = $1', [opA]);
      expect(o.rows[0].line_user_id).toBe(LINE_A);
      expect(o.rows[0].line_linked_at).toBeInstanceOf(Date);

      const audit = await admin.query(`select action, operator_id from ops.audit where action = 'link_line'`);
      expect(audit.rows).toEqual([{ action: 'link_line', operator_id: opA }]);
    });

    it('รหัสใช้ได้ครั้งเดียว · รหัสผิด หมดอายุ หรือรูปแบบ userId ผิด ไม่ผูก', async () => {
      const code = tok();
      await app.query('select ops.start_line_link($1, $2)', [sessionA, code]);
      const link = (c: Buffer, u: string) =>
        app.query('select * from ops.link_operator_line($1, $2)', [c, u]).then((r) => r.rows.length);

      expect(await link(tok(), LINE_A)).toBe(0);
      expect(await link(code, 'Uxyz')).toBe(0);
      expect(await link(code, LINE_A)).toBe(1);
      /* คนอื่นได้รหัสเดิมไปทีหลัง (เช่นเห็นจากจอ) ใช้ซ้ำไม่ได้ */
      expect(await link(code, LINE_X)).toBe(0);

      const late = tok();
      await app.query('select ops.start_line_link($1, $2)', [sessionB, late]);
      await admin.query(`update ops.line_link_codes set expires_at = now() - interval '1 second' where code_hash = $1`, [late]);
      expect(await link(late, LINE_B)).toBe(0);
      expect(await count(`ops.operators where line_user_id is not null`)).toBe(1);
    });

    it('ออกรหัสใหม่แล้วรหัสเก่าที่ยังไม่ใช้ถูกทิ้ง', async () => {
      const first = tok();
      await app.query('select ops.start_line_link($1, $2)', [sessionA, first]);
      const second = tok();
      await app.query('select ops.start_line_link($1, $2)', [sessionA, second]);
      const link = (c: Buffer) =>
        app.query('select * from ops.link_operator_line($1, $2)', [c, LINE_A]).then((r) => r.rows.length);
      expect(await link(first)).toBe(0);
      expect(await link(second)).toBe(1);
    });

    it('LINE เดียวเชื่อมสองบัญชีไม่ได้ · บัญชีที่ถูกปิดเชื่อมไม่ได้', async () => {
      await connect(sessionA, LINE_A);
      expect(await connect(sessionB, LINE_A)).toEqual([]);
      expect(await count(`ops.operators where line_user_id = '${LINE_A}'`)).toBe(1);

      const code = tok();
      await app.query('select ops.start_line_link($1, $2)', [sessionB, code]);
      await admin.query('update ops.operators set active = false where id = $1', [opB]);
      const r = await app.query('select * from ops.link_operator_line($1, $2)', [code, LINE_B]);
      expect(r.rows).toEqual([]);
    });

    it('หน้าบัญชีรู้แค่ว่าใครเชื่อมแล้ว — ไม่ได้ userId และต้องมี session', async () => {
      await connect(sessionA, LINE_A);
      const { rows, fields } = await app.query('select * from ops.operator_lines($1)', [sessionB]);
      expect(rows.map((r) => r.operator_id)).toEqual([opA]);
      expect(fields.map((f) => f.name)).toEqual(['operator_id', 'line_linked_at']);
      await expect(app.query('select * from ops.operator_lines($1)', [tok()]))
        .rejects.toThrow(/ไม่มีสิทธิ์ใช้คอนโซลผู้ให้บริการ/);
    });

    it('ยกเลิกการเชื่อม — ปุ่มที่ได้รับไปแล้วใช้ไม่ได้ทันที', async () => {
      await connect(sessionA, LINE_A);
      const id = await submit();
      const { open: btn } = await notice(id);
      await app.query('select ops.unlink_line($1)', [sessionA]);

      expect((await open(LINE_A, btn[LINE_A]!, 'approve')).outcome).toBe('denied');
      expect(await count(`ops.operators where line_user_id is not null`)).toBe(0);
      expect(await count(`ops.audit where action = 'unlink_line'`)).toBe(1);
    });
  });

  /* ------------------------------------------------------------------ แจ้งทีม */

  describe('แจ้งทีมเมื่อมีใบสมัครใหม่', () => {
    it('ออกปุ่มให้ทุกคนที่เชื่อม LINE และยังใช้งานอยู่ คนละโทเคน พร้อมสรุปใบ', async () => {
      await connect(sessionA, LINE_A);
      await connect(sessionB, LINE_B);
      const id = await submit();
      const { rows } = await notice(id);

      expect(rows.map((r) => r.line_user_id).sort()).toEqual([LINE_A, LINE_B]);
      expect(new Set(rows.map((r) => r.token_no)).size).toBe(2);
      expect(rows[0]).toMatchObject({
        code: 'DGL-ABCD2345', shop_name: 'แสงทองแอร์', shop_province: 'ขอนแก่น',
        ctype: 'juristic', vat_registered: true,
      });
      expect(Number(rows[0].amount_paid)).toBe(3744);
      expect(Number(rows[0].amount_due)).toBe(3744);
      /* สรุปที่ส่งเข้า LINE ต้องไม่มีข้อมูลที่แผนห้าม — เลขผู้เสียภาษี ที่อยู่ เบอร์โทร อีเมล รูป */
      expect(Object.keys(rows[0]).sort()).toEqual([
        'amount_due', 'amount_paid', 'code', 'ctype', 'line_user_id', 'paid_at',
        'shop_name', 'shop_province', 'token_no', 'vat_registered',
      ]);
    });

    it('ใบละครั้งเดียว — เรียกซ้ำไม่ออกปุ่มเพิ่ม ไม่คืนรายชื่อผู้รับอีก', async () => {
      await connect(sessionA, LINE_A);
      const id = await submit();
      expect((await notice(id)).rows).toHaveLength(1);
      expect((await notice(id)).rows).toHaveLength(0);
      expect(await count('ops.line_actions')).toBe(1);
    });

    it('ใบที่ตัดสินแล้วหรือไม่มีอยู่ ไม่ออกปุ่ม · คนที่ถูกปิดบัญชีไม่ได้รับ · จำนวนผู้รับไม่เกินจำนวนโทเคนที่ส่งมา', async () => {
      await connect(sessionA, LINE_A);
      await connect(sessionB, LINE_B);

      const decided = await submit({ owner_email: 'd@example.com', code: 'DGL-DDDD2345' });
      await app.query(`select * from ops.decide_request($1, $2, false, 'ยอดไม่ครบ', null, null)`, [sessionA, decided]);
      expect((await notice(decided)).rows).toHaveLength(0);
      expect((await notice('00000000-0000-4000-8000-000000000000')).rows).toHaveLength(0);

      const capped = await submit({ owner_email: 'c@example.com', code: 'DGL-CCCC2345' });
      expect((await notice(capped, 1)).rows).toHaveLength(1);

      await admin.query('update ops.operators set active = false where id = $1', [opB]);
      const id = await submit();
      expect((await notice(id)).rows.map((r) => r.line_user_id)).toEqual([LINE_A]);
    });

    it('แอปอ่านตารางปุ่มและรหัสเชื่อมตรงไม่ได้ และเรียกตัวกลางตรงไม่ได้', async () => {
      await expect(app.query('select * from ops.line_actions')).rejects.toThrow(/permission denied/);
      await expect(app.query('select * from ops.line_link_codes')).rejects.toThrow(/permission denied/);
      await expect(app.query('select ops.line_operator($1)', [LINE_A])).rejects.toThrow(/permission denied/);
      const id = await submit();
      await expect(app.query(
        `select * from ops.decide_request_core($1, $2, true, null, $3, now() + interval '7 days', 'line')`,
        [opA, id, tok()],
      )).rejects.toThrow(/permission denied/);
      expect(await count('tenants')).toBe(0);
    });
  });

  /* ------------------------------------------------------------------ กดปุ่ม */

  describe('กดปุ่มในข้อความแจ้งเตือน', () => {
    let id: string;
    let btn: Record<string, Buffer>;

    beforeEach(async () => {
      await connect(sessionA, LINE_A);
      await connect(sessionB, LINE_B);
      id = await submit();
      await app.query('select * from ops.link_signup_line($1, $2)', ['DGL-ABCD2345', LINE_CUSTOMER]);
      ({ open: btn } = await notice(id));
    });

    it('คนนอก · โทเคนของคนอื่น · โทเคนมั่ว — ไม่ผ่าน และตอบเหมือนกันหมด', async () => {
      const denied = { outcome: 'denied', request_id: null, shop_name: null, status: null };
      expect(await open(LINE_X, btn[LINE_A]!, 'approve')).toMatchObject(denied);
      expect(await open(LINE_B, btn[LINE_A]!, 'approve')).toMatchObject(denied);
      expect(await open(LINE_A, tok(), 'approve')).toMatchObject(denied);
      expect(await open('ไม่ใช่ userId', btn[LINE_A]!, 'approve')).toMatchObject(denied);
      expect(await count(`ops.line_actions where step <> 'open'`)).toBe(0);
    });

    it('บัญชีถูกปิดหลังได้รับปุ่ม — กดไม่ได้ทั้งปุ่มแรกและปุ่มยืนยัน', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      expect(ask.outcome).toBe('ask');
      await admin.query('update ops.operators set active = false where id = $1', [opA]);

      expect((await open(LINE_A, btn[LINE_A]!, 'approve')).outcome).toBe('denied');
      expect((await confirm(LINE_A, ask.next)).outcome).toBe('denied');
      expect(await count('tenants')).toBe(0);
    });

    it('กดอนุมัติยังไม่เปิดอู่ — ได้คำถามยืนยันพร้อมชื่ออู่และยอด', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      expect(ask).toMatchObject({
        outcome: 'ask', request_id: id, code: 'DGL-ABCD2345', shop_name: 'แสงทองแอร์', status: 'pending',
      });
      expect(Number(ask.amount_paid)).toBe(3744);
      expect(await count('tenants')).toBe(0);
      expect(await count(`ops.payment_requests where status = 'pending'`)).toBe(1);
    });

    it('ถามสถานะเฉย ๆ (peek) ไม่ออกโทเคนยืนยัน', async () => {
      expect((await open(LINE_A, btn[LINE_A]!, 'peek')).outcome).toBe('ask');
      expect(await count(`ops.line_actions where step <> 'open'`)).toBe(0);
    });

    it('ยืนยันแล้วเปิดอู่ — ผลเท่ากับอนุมัติในคอนโซลทุกช่อง และจดว่ามาจาก LINE', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      const done = await confirm(LINE_A, ask.next);
      expect(done).toMatchObject({
        outcome: 'done', approved: true, request_id: id, code: 'DGL-ABCD2345', shop_name: 'แสงทองแอร์',
        owner_email: 'owner@saengthong.example', applicant_line: LINE_CUSTOMER, decided_by: 'สมศรี',
      });

      const shop = await admin.query(
        'select id, name, tel, vat_registered, tax_id, addr_text, owner_name from tenants');
      expect(shop.rows).toHaveLength(1);
      expect(shop.rows[0]).toMatchObject({
        name: 'แสงทองแอร์', tel: '0812345678', vat_registered: true,
        tax_id: '0105550000015', owner_name: 'สมชาย ใจดี',
      });
      const tenantId = shop.rows[0].id as string;

      const sub = await admin.query(
        `select expires_on, amount, expires_on - started_on as days from subscriptions where tenant_id = $1`, [tenantId]);
      expect(sub.rows).toHaveLength(1);
      expect(sub.rows[0].days).toBe(365);
      expect(Number(sub.rows[0].amount)).toBe(3744);
      expect(done.expires_on).toBe(sub.rows[0].expires_on);

      const owner = await admin.query(`select role, email from users where tenant_id = $1`, [tenantId]);
      expect(owner.rows).toEqual([{ role: 'owner', email: 'owner@saengthong.example' }]);

      const req = await app.query('select * from ops.get_request($1, $2)', [sessionB, id]);
      expect(req.rows[0]).toMatchObject({ status: 'approved', tenant_id: tenantId, decided_by: 'สมศรี' });

      const audit = await admin.query(
        `select action, operator_id, detail->>'via' as via from ops.audit
          where action in ('approve_request', 'open_shop') order by action`);
      expect(audit.rows).toEqual([
        { action: 'approve_request', operator_id: opA, via: 'line' },
        { action: 'open_shop', operator_id: opA, via: null },
      ]);
    });

    it('ปุ่มยืนยันใช้ได้ครั้งเดียว — กดซ้ำ (หรือ LINE ส่งเว็บฮุกซ้ำ) ได้อู่เดียว และรู้ว่าตัดสินไปแล้ว', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      expect((await confirm(LINE_A, ask.next)).outcome).toBe('done');
      expect(await confirm(LINE_A, ask.next)).toMatchObject({ outcome: 'decided', approved: true, decided_by: 'สมศรี' });
      expect(await count('tenants')).toBe(1);
    });

    it('โทเคนยืนยันของคนอื่นใช้ไม่ได้ · โทเคนปุ่มแรกใช้ยืนยันไม่ได้', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      expect((await confirm(LINE_B, ask.next)).outcome).toBe('denied');
      expect((await confirm(LINE_X, ask.next)).outcome).toBe('denied');
      /* ข้ามคำถามยืนยันไม่ได้ — ปุ่มในข้อความแจ้งเตือนไม่ใช่ปุ่มยืนยัน */
      expect((await confirm(LINE_A, btn[LINE_A]!)).outcome).toBe('denied');
      expect(await count('tenants')).toBe(0);
    });

    it('ปุ่มยืนยันเกิน 10 นาทีใช้ไม่ได้ — กดจากข้อความแจ้งเตือนใหม่ได้', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      const exp = await admin.query(
        `select extract(epoch from expires_at - created_at)::int as s from ops.line_actions where token_hash = $1`, [ask.next]);
      expect(exp.rows[0].s).toBe(600);

      await admin.query(`update ops.line_actions set expires_at = now() - interval '1 second' where token_hash = $1`, [ask.next]);
      expect((await confirm(LINE_A, ask.next)).outcome).toBe('expired');
      expect(await count('tenants')).toBe(0);

      const again = await open(LINE_A, btn[LINE_A]!, 'approve');
      expect((await confirm(LINE_A, again.next)).outcome).toBe('done');
    });

    it('กดอนุมัติใหม่แล้วปุ่มยืนยันอันเก่าใช้ไม่ได้ — เหลือใช้ได้อันล่าสุดอันเดียว', async () => {
      const first = await open(LINE_A, btn[LINE_A]!, 'approve');
      const second = await open(LINE_A, btn[LINE_A]!, 'reject', 'ยอดไม่ครบ');
      expect((await confirm(LINE_A, first.next)).outcome).toBe('denied');
      expect(await count('tenants')).toBe(0);
      expect((await confirm(LINE_A, second.next)).outcome).toBe('done');
      expect(await count(`ops.payment_requests where status = 'rejected'`)).toBe(1);
    });

    it('สองคนกดยืนยันพร้อมกัน — ได้อู่เดียว อีกคนรู้ว่าใครอนุมัติไปแล้ว', async () => {
      const a = await open(LINE_A, btn[LINE_A]!, 'approve');
      const b = await open(LINE_B, btn[LINE_B]!, 'approve');
      const second = new pg.Client({ connectionString: appUrl() });
      await second.connect();
      try {
        await app.query('begin');
        const first = await confirm(LINE_A, a.next);
        const other = confirm(LINE_B, b.next, second);     // รอแถวที่ถูกล็อก
        await new Promise((res) => setTimeout(res, 300));
        await app.query('commit');
        expect(first.outcome).toBe('done');
        expect(await other).toMatchObject({ outcome: 'decided', approved: true, decided_by: 'สมศรี' });
      } finally {
        await app.query('rollback').catch(() => {});
        await second.end();
      }
      expect(await count('tenants')).toBe(1);
    });

    it('คอนโซลตัดสินไปก่อน — ปุ่มใน LINE บอกว่าใครตัดสิน และไม่ทำอะไรเพิ่ม', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      await app.query(`select * from ops.decide_request($1, $2, false, 'ยอดไม่ครบ', null, null)`, [sessionB, id]);

      expect(await open(LINE_A, btn[LINE_A]!, 'approve'))
        .toMatchObject({ outcome: 'decided', status: 'rejected', decided_by: 'สมชาย' });
      expect(await confirm(LINE_A, ask.next))
        .toMatchObject({ outcome: 'decided', approved: false, decided_by: 'สมชาย' });
      expect(await count('tenants')).toBe(0);
      const audit = await admin.query(`select detail->>'via' as via from ops.audit where action = 'reject_request'`);
      expect(audit.rows).toEqual([{ via: 'console' }]);
    });

    it('LINE ตัดสินไปก่อน — คอนโซลกดซ้ำไม่ได้', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      await confirm(LINE_A, ask.next);
      await expect(app.query(
        `select * from ops.decide_request($1, $2, true, null, $3, now() + interval '7 days')`, [sessionB, id, tok()],
      )).rejects.toThrow(/อนุมัติไปแล้ว/);
      expect(await count('tenants')).toBe(1);
    });

    it('ปฏิเสธต้องมีเหตุผล · ยืนยันแล้วใบถูกปฏิเสธ ไม่เปิดอู่ และจดว่ามาจาก LINE', async () => {
      await expect(open(LINE_A, btn[LINE_A]!, 'reject', '  ')).rejects.toThrow(/ต้องบอกเหตุผล/);
      const ask = await open(LINE_A, btn[LINE_A]!, 'reject', ' ยังไม่พบยอดเข้าบัญชี ');
      expect(ask.outcome).toBe('ask');
      expect(await count(`ops.payment_requests where status = 'pending'`)).toBe(1);

      expect(await confirm(LINE_A, ask.next)).toMatchObject({
        outcome: 'done', approved: false, reason: 'ยังไม่พบยอดเข้าบัญชี',
        applicant_line: LINE_CUSTOMER, shop_name: 'แสงทองแอร์', decided_by: 'สมศรี',
      });
      const req = await app.query('select status, reject_reason, decided_by from ops.get_request($1, $2)', [sessionA, id]);
      expect(req.rows[0]).toEqual({ status: 'rejected', reject_reason: 'ยังไม่พบยอดเข้าบัญชี', decided_by: 'สมศรี' });
      expect(await count('tenants')).toBe(0);
      const audit = await admin.query(
        `select operator_id, detail->>'via' as via, detail->>'reason' as reason from ops.audit where action = 'reject_request'`);
      expect(audit.rows).toEqual([{ operator_id: opA, via: 'line', reason: 'ยังไม่พบยอดเข้าบัญชี' }]);
    });

    it('เปิดอู่ไม่ได้ (อีเมลถูกใช้ไปแล้ว) — โยนข้อผิดพลาด ใบยังรอตรวจ และปุ่มยืนยันยังไม่ถูกใช้', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      const other = await admin.query(`insert into tenants (name) values ('อู่เดิม') returning id`);
      await admin.query(`select auth.create_owner($1, 'owner@saengthong.example', 'เจ้าของเดิม')`, [other.rows[0].id]);

      await expect(confirm(LINE_A, ask.next)).rejects.toThrow(/ถูกใช้กับอู่อื่นอยู่แล้ว/);
      expect(await count(`ops.payment_requests where status = 'pending'`)).toBe(1);
      expect(await count(`ops.line_actions where token_hash is not null and used_at is not null`)).toBe(0);
      expect(await count('tenants')).toBe(1);
    });

    it('จดผลการส่งหาลูกค้าได้เฉพาะคนที่ตัดสินใบนั้นเอง', async () => {
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      await confirm(LINE_A, ask.next);
      const state = () => admin.query(
        'select notified_at is not null as sent, notify_error from ops.payment_requests where id = $1', [id]).then((r) => r.rows[0]);

      await app.query('select ops.line_mark_notified($1, $2, null)', [LINE_B, id]);
      await app.query('select ops.line_mark_notified($1, $2, null)', [LINE_X, id]);
      expect(await state()).toEqual({ sent: false, notify_error: null });

      await app.query('select ops.line_mark_notified($1, $2, $3)', [LINE_A, id, 'LINE ตอบ 429']);
      expect(await state()).toEqual({ sent: false, notify_error: 'LINE ตอบ 429' });
      await app.query('select ops.line_mark_notified($1, $2, null)', [LINE_A, id]);
      expect(await state()).toEqual({ sent: true, notify_error: null });
    });

    it('เก็บกวาด — ปุ่มของใบที่ตัดสินเกิน 7 วัน รหัสเชื่อมและปุ่มยืนยันที่หมดอายุเกิน 1 วัน ถูกลบ · ของใบที่ยังรอตรวจอยู่ครบ', async () => {
      const pendingId = await submit({ owner_email: 'p@example.com', code: 'DGL-PPPP2345' });
      await notice(pendingId);
      await open(LINE_B, btn[LINE_B]!, 'approve');                       // ปุ่มยืนยันค้างของใบแรก
      const ask = await open(LINE_A, btn[LINE_A]!, 'approve');
      await confirm(LINE_A, ask.next);
      await app.query('select ops.start_line_link($1, $2)', [sessionA, tok()]);

      expect(await count('ops.line_actions')).toBe(6);                   // open 2+2 · ยืนยัน 2
      await admin.query(`select ops.prune_requests(90)`);
      expect(await count('ops.line_actions')).toBe(6);                   // ยังไม่ถึงกำหนดสักอัน

      await admin.query(`update ops.payment_requests set decided_at = now() - interval '8 days' where id = $1`, [id]);
      await admin.query(`update ops.line_link_codes set expires_at = now() - interval '2 days'`);
      const { rows } = await admin.query(`select ops.prune_requests(90) as n`);
      expect(rows[0].n).toBe(0);                                         // ค่าที่คืนยังนับเฉพาะใบสมัคร (งานรายเดือนใช้)
      expect(await count('ops.line_link_codes')).toBe(0);
      const left = await admin.query('select distinct request_id from ops.line_actions');
      expect(left.rows).toEqual([{ request_id: pendingId }]);
    });
  });
});
