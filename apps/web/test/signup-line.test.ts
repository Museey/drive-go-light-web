/**
 * ส่งผลการสมัครให้ลูกค้าทาง LINE (ไมเกรชัน 044) — ส่วนที่ไม่ต้องมีฐานข้อมูล
 * รหัสใบสมัคร ข้อความ LINE การตรวจลายเซ็นของเว็บฮุก และด่านของโค้ดฝั่งคอนโซล
 *
 * ยกชุดทดสอบมาจากงานของทีม (test/signups.test.ts ใน zip 27 พ.ย. 2569) ส่วนที่ผูกกับตาราง ops.signups
 * ของทีมไม่ได้ยกมา — ฝั่งฐานข้อมูลของเราทดสอบที่ signup-db.test.ts
 */
import { createHmac } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { lineSignature, lineTextEvents, verifyLineSignature } from '../src/lib/line-core';
import {
  findSignupCode, lineApprovedText, lineLinkedText, lineRejectedText, lineSendCodeUrl,
  lineUnknownCodeText, SIGNUP_CODE_ALPHABET, SIGNUP_CODE_RE, signupCodeFrom,
} from '../src/lib/signup-core';
import { VENDOR } from '../src/lib/vendor';

const here = dirname(fileURLToPath(import.meta.url));
const src = (p: string) => readFileSync(resolve(here, '../src', p), 'utf8');

describe('รหัสใบสมัคร', () => {
  it('รูปแบบ DGL- ตามด้วย 8 ตัว ไม่มีตัวที่อ่านสลับกัน', () => {
    expect(SIGNUP_CODE_ALPHABET).toHaveLength(32);
    expect(SIGNUP_CODE_ALPHABET).not.toMatch(/[01OI]/);
    const code = signupCodeFrom(Uint8Array.from([0, 31, 32, 255, 7, 8, 9, 10]));
    expect(code).toMatch(SIGNUP_CODE_RE);
    expect(code).toBe('DGL-A9A9HJKL');
  });

  it('หารหัสในข้อความที่ผู้สมัครส่งมา', () => {
    expect(findSignupCode('สมัครใช้บริการ DriveGoLight! รหัส DGL-ABCD2345')).toBe('DGL-ABCD2345');
    expect(findSignupCode('dgl-abcd2345 ครับ')).toBe('DGL-ABCD2345');
    expect(findSignupCode('DGL ABCD2345')).toBe('DGL-ABCD2345');
    expect(findSignupCode('สวัสดีครับ สนใจสมัคร DriveGoLight')).toBeNull();
    expect(findSignupCode('DGL-ABC')).toBeNull();
    expect(findSignupCode('DGL-ABCD23456')).toBeNull();
  });

  it('ลิงก์ส่งรหัสเปิดแชตของบัญชีทางการพร้อมข้อความที่ระบบอ่านรหัสออก', () => {
    const url = lineSendCodeUrl('DGL-ABCD2345');
    expect(url.startsWith('https://line.me/R/oaMessage/%40drivego/?')).toBe(true);
    expect(findSignupCode(decodeURIComponent(url.split('?')[1]!))).toBe('DGL-ABCD2345');
  });

  /* เดิมลิงก์ไป @drivego แต่ไอดีที่แสดงเป็นอีกบัญชี (@667zkbhu) — เว็บฮุกผูกกับบัญชีเดียว
     ถ้าสองค่านี้ไม่ตรงกันอีก ลูกค้าที่พิมพ์ไอดีเองจะส่งรหัสไปบัญชีที่ระบบไม่ได้ฟังอยู่ */
  it('ไอดี LINE ที่แสดงกับลิงก์เป็นบัญชีเดียวกัน', () => {
    expect(VENDOR.lineId).toBe('@drivego');
    expect(VENDOR.line).toBe(`https://line.me/R/ti/p/${VENDOR.lineId}`);
  });
});

describe('ข้อความ LINE', () => {
  it('ตอบรับรหัส — ใบที่ยังรอตรวจบอกว่าจะส่งลิงก์ให้เอง ใบที่อนุมัติไปแล้วไม่สัญญาว่าอัตโนมัติ', () => {
    const pending = lineLinkedText('แสงทองแอร์', 'DGL-ABCD2345', 'pending');
    expect(pending).toContain('แสงทองแอร์');
    expect(pending).toContain('DGL-ABCD2345');
    expect(pending).toContain('โดยอัตโนมัติ');
    const approved = lineLinkedText('แสงทองแอร์', 'DGL-ABCD2345', 'approved');
    expect(approved).toContain('อนุมัติแล้ว');
    expect(approved).not.toContain('อัตโนมัติ');
  });

  it('แจ้งอนุมัติมีลิงก์และอีเมลเข้าสู่ระบบ · แจ้งปฏิเสธมีเหตุผล · ใบเก่าที่ไม่มีรหัสก็ส่งได้', () => {
    const ok = lineApprovedText({ shop: 'แสงทองแอร์', email: 'o@example.com', link: 'https://app.example/setup/abc', code: 'DGL-ABCD2345' });
    expect(ok).toContain('https://app.example/setup/abc');
    expect(ok).toContain('o@example.com');
    expect(ok).toContain('DGL-ABCD2345');
    expect(lineApprovedText({ shop: 'ก', email: 'o@example.com', link: 'x', code: null })).not.toContain('รหัส ');

    const no = lineRejectedText({ shop: 'แสงทองแอร์', reason: 'ยังไม่พบยอดเข้าบัญชี', code: 'DGL-ABCD2345' });
    expect(no).toContain('ยังไม่พบยอดเข้าบัญชี');
    expect(no).toContain('แสงทองแอร์');
  });

  it('รหัสที่หาไม่เจอ ตอบข้อความเดียว ไม่บอกว่าถูกผูกไปแล้วหรือถูกปฏิเสธ', () => {
    const t = lineUnknownCodeText('DGL-ABCD2345');
    expect(t).toContain('DGL-ABCD2345');
    expect(t).not.toMatch(/ผูก|ปฏิเสธ/);
  });
});

describe('เว็บฮุกของ LINE', () => {
  const body = JSON.stringify({ events: [] });

  it('ลายเซ็นคือ base64 ของ HMAC-SHA256(channel secret, เนื้อคำขอดิบ) ตามเอกสารของ LINE', () => {
    expect(lineSignature('s3cret', body))
      .toBe(createHmac('sha256', 's3cret').update(body).digest('base64'));
  });

  it('ลายเซ็นถูกผ่าน ผิด/ไม่มี/ไม่มี secret ไม่ผ่าน', () => {
    const sig = lineSignature('s3cret', body);
    expect(verifyLineSignature('s3cret', body, sig)).toBe(true);
    expect(verifyLineSignature('s3cret', `${body} `, sig)).toBe(false);
    expect(verifyLineSignature('other', body, sig)).toBe(false);
    expect(verifyLineSignature('s3cret', body, null)).toBe(false);
    expect(verifyLineSignature('s3cret', body, '')).toBe(false);
    expect(verifyLineSignature('', body, lineSignature('', body))).toBe(false);
  });

  it('รับเฉพาะข้อความตัวอักษรจากแชตหนึ่งต่อหนึ่ง', () => {
    const u = `U${'a'.repeat(32)}`;
    const ev = (over: object) => ({
      type: 'message', replyToken: 'r', source: { type: 'user', userId: u },
      message: { type: 'text', text: 'DGL-ABCD2345' }, ...over,
    });
    expect(lineTextEvents({ events: [ev({})] })).toEqual([{ userId: u, replyToken: 'r', text: 'DGL-ABCD2345' }]);
    expect(lineTextEvents({ events: [ev({ source: { type: 'group', groupId: 'C1', userId: u } })] })).toEqual([]);
    expect(lineTextEvents({ events: [ev({ message: { type: 'image' } })] })).toEqual([]);
    expect(lineTextEvents({ events: [ev({ type: 'follow' })] })).toEqual([]);
    expect(lineTextEvents({ events: [ev({ source: { type: 'user', userId: 'Uxyz' } })] })).toEqual([]);
    expect(lineTextEvents(null)).toEqual([]);
    expect(lineTextEvents({ events: 'x' })).toEqual([]);
    /* ปุ่ม Verify ของ LINE Developers ส่ง events ว่างมา — ต้องไม่ล้ม */
    expect(lineTextEvents({ destination: 'U0', events: [] })).toEqual([]);
  });

  it('เว็บฮุกตรวจลายเซ็นกับเนื้อคำขอดิบ ก่อนแปลง JSON และก่อนแตะฐานข้อมูล', () => {
    const route = src('app/api/line/webhook/route.ts');
    const verify = route.indexOf('verifyLineSignature(');
    expect(verify).toBeGreaterThan(0);
    expect(verify).toBeLessThan(route.indexOf('JSON.parse('));
    expect(verify).toBeLessThan(route.indexOf('linkSignupLine('));
    /* ไม่มี secret = ปิดทั้งทาง ไม่ใช่ปล่อยผ่าน */
    expect(route).toContain("if (!secret) return new Response('LINE ยังไม่ได้ตั้งค่า', { status: 503 })");
  });
});

describe('โค้ดฝั่งคอนโซล', () => {
  it('งานที่ส่ง LINE เรียก requireOperator() ก่อนเสมอ', () => {
    const a = src('app/ops/actions.ts');
    for (const fn of ['decideRequestAction', 'resendRequestLinkAction']) {
      const at = a.indexOf(`export async function ${fn}`);
      expect(at, fn).toBeGreaterThan(0);
      const body = a.slice(at, a.indexOf('\n}\n', at));
      expect(body.indexOf('await requireOperator()'), fn).toBeGreaterThan(0);
      expect(body.indexOf('await requireOperator()'), fn).toBeLessThan(body.indexOf('notifyApplicant('));
    }
  });

  /* userId ของ LINE เป็นตัวระบุตัวบุคคลของลูกค้า — หน้าจอคอนโซลรู้แค่ว่าผูกแล้วหรือยัง */
  it('userId ของ LINE ไม่ถูกส่งไปหน้าจอ', () => {
    expect(src('app/ops/requests/[id]/page.tsx')).not.toContain('lineUserId');
    expect(src('app/ops/requests/[id]/decide-form.tsx')).not.toContain('lineUserId');
  });
});
