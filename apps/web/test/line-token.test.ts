/**
 * โทเคนสำหรับส่งข้อความ LINE — ทางที่ไม่ต้องเข้า LINE Developers Console
 *
 * ตั้งแค่ LINE_CHANNEL_ID + LINE_CHANNEL_SECRET แล้วระบบขอโทเคนอายุ 15 นาทีเอง
 * (POST /oauth2/v3/token · grant_type=client_credentials) ไม่ต่อเน็ตจริง — แทน fetch ทั้งตัว
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/* line.ts กัน server-only ไว้ — ในเทสต์ไม่มี bundler ของ Next ให้แยกฝั่ง */
vi.mock('server-only', () => ({}));

import { forgetLineToken, lineConfigured, pushLine, replyLine } from '../src/lib/line';

interface Call { url: string; auth: string; body: string; type: string }
const calls: Call[] = [];
type Reply = { status: number; json?: unknown; text?: string };
let answer: (c: Call) => Reply;

const ENV = ['LINE_CHANNEL_ID', 'LINE_CHANNEL_SECRET', 'LINE_CHANNEL_ACCESS_TOKEN', 'LINE_API_BASE'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const k of ENV) { saved[k] = process.env[k]; delete process.env[k]; }
  calls.length = 0;
  forgetLineToken();
  answer = (c) => c.url.endsWith('/oauth2/v3/token')
    ? { status: 200, json: { token_type: 'Bearer', access_token: `tok-${calls.filter((x) => x.url.endsWith('/oauth2/v3/token')).length}`, expires_in: 900 } }
    : { status: 200, json: {} };
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    const h = new Headers(init.headers);
    const c: Call = { url: String(url), auth: h.get('authorization') ?? '', body: String(init.body), type: h.get('content-type') ?? '' };
    calls.push(c);
    const r = answer(c);
    return new Response(r.text ?? JSON.stringify(r.json ?? {}), { status: r.status });
  });
});

afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const U = `U${'a'.repeat(32)}`;
const tokenCalls = () => calls.filter((c) => c.url.endsWith('/oauth2/v3/token'));
const pushCalls = () => calls.filter((c) => c.url.endsWith('/v2/bot/message/push'));

describe('ตั้งค่าแค่ไหนถึงนับว่าพร้อมส่ง', () => {
  it('ไม่มี secret = ไม่พร้อม แม้มีโทเคนหรือ Channel ID', () => {
    process.env.LINE_CHANNEL_ID = '2001234567';
    process.env.LINE_CHANNEL_ACCESS_TOKEN = 'long';
    expect(lineConfigured()).toBe(false);
  });

  it('secret + Channel ID พอ ไม่ต้องมีโทเคน long-lived', () => {
    process.env.LINE_CHANNEL_SECRET = 's3cret';
    expect(lineConfigured()).toBe(false);
    process.env.LINE_CHANNEL_ID = ' 2001234567\n';
    expect(lineConfigured()).toBe(true);
  });

  it('ไม่ตั้งอะไรเลย ส่งแล้วได้ข้อความบอกเหตุ ไม่ยิงออกไปไหน', async () => {
    expect(await pushLine(U, 'สวัสดี')).toMatch(/ยังไม่ได้ตั้งค่า LINE_CHANNEL_ID หรือ LINE_CHANNEL_ACCESS_TOKEN/);
    expect(calls).toHaveLength(0);
  });
});

describe('ขอโทเคนเองจาก Channel ID + secret', () => {
  beforeEach(() => {
    process.env.LINE_CHANNEL_ID = ' 2001234567\n';
    process.env.LINE_CHANNEL_SECRET = ' s3cret ';
  });

  it('ขอที่ /oauth2/v3/token แบบฟอร์ม แล้วส่งข้อความด้วยโทเคนที่ได้', async () => {
    expect(await pushLine(U, 'สวัสดี')).toBeNull();
    expect(calls.map((c) => c.url)).toEqual([
      'https://api.line.me/oauth2/v3/token',
      'https://api.line.me/v2/bot/message/push',
    ]);
    expect(calls[0]!.type).toContain('application/x-www-form-urlencoded');
    /* ค่าที่วางมามีช่องว่าง/ขึ้นบรรทัดใหม่ติดมา ต้องถูกตัดก่อนส่ง */
    expect(Object.fromEntries(new URLSearchParams(calls[0]!.body))).toEqual({
      grant_type: 'client_credentials', client_id: '2001234567', client_secret: 's3cret',
    });
    expect(calls[1]!.auth).toBe('Bearer tok-1');
    expect(JSON.parse(calls[1]!.body)).toEqual({ to: U, messages: [{ type: 'text', text: 'สวัสดี' }] });
  });

  it('ใช้โทเคนเดิมซ้ำจนใกล้หมดอายุ แล้วค่อยขอใหม่', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-29T03:00:00Z'));
    await pushLine(U, '1');
    await replyLine('r', '2');
    vi.setSystemTime(new Date('2026-11-29T03:12:59Z'));   // เหลือ 2 นาที 1 วินาที — ยังใช้ได้
    await pushLine(U, '3');
    expect(tokenCalls()).toHaveLength(1);
    vi.setSystemTime(new Date('2026-11-29T03:13:01Z'));   // เหลือไม่ถึง 2 นาที — ขอใหม่
    await pushLine(U, '4');
    expect(tokenCalls()).toHaveLength(2);
    expect(pushCalls().map((c) => c.auth)).toEqual(['Bearer tok-1', 'Bearer tok-1', 'Bearer tok-2']);
  });

  it('LINE ตอบ 401 กับโทเคนที่เก็บไว้ — ขอใหม่แล้วส่งซ้ำครั้งเดียว', async () => {
    await pushLine(U, 'อุ่นเครื่อง');
    const base = answer;
    let rejected = 0;
    answer = (c) => (c.auth === 'Bearer tok-1' ? (rejected++, { status: 401, text: '{"message":"expired"}' }) : base(c));
    expect(await pushLine(U, 'อีกครั้ง')).toBeNull();
    expect(rejected).toBe(1);
    expect(pushCalls().at(-1)!.auth).toBe('Bearer tok-2');
  });

  it('401 ซ้ำหลังขอใหม่แล้ว — เลิก คืนข้อความบอกเหตุ ไม่วนไม่จบ', async () => {
    const base = answer;
    answer = (c) => (c.url.endsWith('/push') ? { status: 401, text: 'no' } : base(c));
    expect(await pushLine(U, 'x')).toMatch(/LINE ตอบ 401/);
    expect(pushCalls()).toHaveLength(2);
    expect(tokenCalls()).toHaveLength(2);
  });

  it('Channel ID หรือ secret ผิด — บอกให้ตรวจสองค่านั้น และไม่ส่งข้อความ', async () => {
    answer = () => ({ status: 400, text: '{"error":"invalid_client"}' });
    const err = await pushLine(U, 'x');
    expect(err).toMatch(/ขอโทเคนจาก LINE ไม่ได้ \(400\)/);
    expect(err).toMatch(/LINE_CHANNEL_ID กับ LINE_CHANNEL_SECRET/);
    expect(err).not.toContain('s3cret');
    expect(pushCalls()).toHaveLength(0);
  });

  it('คำตอบไม่มี access_token — ไม่เก็บ ไม่ส่ง', async () => {
    answer = () => ({ status: 200, json: {} });
    expect(await pushLine(U, 'x')).toMatch(/ไม่มี access_token/);
    expect(pushCalls()).toHaveLength(0);
  });

  it('ต่อ LINE ไม่ได้ตอนขอโทเคน — คืนข้อความ ไม่โยน', async () => {
    vi.stubGlobal('fetch', async () => { throw new Error('ECONNRESET'); });
    expect(await pushLine(U, 'x')).toMatch(/ต่อ LINE ไม่ได้: ECONNRESET/);
  });

  it('เปลี่ยน Channel ID แล้วไม่หยิบโทเคนของ channel เก่ามาใช้', async () => {
    await pushLine(U, '1');
    process.env.LINE_CHANNEL_ID = '2009999999';
    await pushLine(U, '2');
    expect(tokenCalls()).toHaveLength(2);
    expect(new URLSearchParams(tokenCalls()[1]!.body).get('client_id')).toBe('2009999999');
  });
});

describe('ตั้งโทเคน long-lived ไว้', () => {
  it('ใช้ตัวนั้นตรง ๆ ไม่ขอโทเคนใหม่ แม้มี Channel ID ด้วย', async () => {
    process.env.LINE_CHANNEL_SECRET = 's3cret';
    process.env.LINE_CHANNEL_ID = '2001234567';
    process.env.LINE_CHANNEL_ACCESS_TOKEN = ' long-lived\n';
    expect(await pushLine(U, 'x')).toBeNull();
    expect(calls.map((c) => c.url)).toEqual(['https://api.line.me/v2/bot/message/push']);
    expect(calls[0]!.auth).toBe('Bearer long-lived');
  });

  it('401 ไม่ลองซ้ำ — ขอโทเคนใหม่เองไม่ได้', async () => {
    process.env.LINE_CHANNEL_SECRET = 's3cret';
    process.env.LINE_CHANNEL_ACCESS_TOKEN = 'long-lived';
    answer = () => ({ status: 401, text: 'revoked' });
    expect(await pushLine(U, 'x')).toMatch(/LINE ตอบ 401 revoked/);
    expect(calls).toHaveLength(1);
  });
});
