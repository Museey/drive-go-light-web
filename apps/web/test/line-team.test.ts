/**
 * ทีมอนุมัติใบสมัครจากใน LINE (ไมเกรชัน 045) — ส่วนที่ไม่ต้องมีฐานข้อมูล
 * รหัสเชื่อมบัญชี ข้อมูลในปุ่ม รูปข้อความ และเพดานตัวอักษรของ LINE
 * ด่านสิทธิ์ทดสอบที่ line-approve-db.test.ts · ทั้งสายบนเบราว์เซอร์ที่ e2e/line-approve.spec.ts
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { linePostbackEvents, lineTextEvents } from '../src/lib/line-core';
import {
  confirmApproveMessage, confirmRejectMessage, findOpsLinkCode, LINE_LIMIT, lineSendOpsCodeUrl, OPS_LINK_RE,
  opsLinkCodeFrom, parseTeamPostback, postbackData, rejectReasonsMessage, requestUrl, TEAM_DENIED_TEXT,
  teamDecidedText, teamDoneMessages, teamNoticeMessages, type LineAction, type LineMessage, type SignupNotice,
} from '../src/lib/line-team-core';
import { REJECT_REASON_LABELS, REJECT_REASONS } from '../src/lib/request-reasons';
import { findSignupCode } from '../src/lib/signup-core';

const here = dirname(fileURLToPath(import.meta.url));
const src = (p: string) => readFileSync(resolve(here, '../src', p), 'utf8');

const TOKEN = 'A'.repeat(21) + '_' + 'b'.repeat(20) + '-';   // 43 ตัว แบบ base64url
const BASE = 'https://app.example.com/';
const ID = '11111111-2222-4333-8444-555555555555';
const LONG = 'อู่ซ่อมรถยนต์และศูนย์บริการแอร์รถยนต์ครบวงจร'.repeat(8);   // ชื่อร้านยาวเกินทุกเพดาน

const NOTICE: SignupNotice = {
  code: 'DGL-ABCD2345', shopName: 'แสงทองแอร์', shopProvince: 'ขอนแก่น', ctype: 'juristic',
  vatRegistered: true, amountDue: 3744, amountPaid: 3744, paidAt: '2026-11-29T03:12:00.000Z',
};

const actionsOf = (m: LineMessage): LineAction[] => (m.type === 'template' ? m.template.actions : []);
const bodyOf = (m: LineMessage): string => (m.type === 'template' ? m.template.text : m.text);

/** ทุกข้อความต้องอยู่ในเพดานของ LINE ไม่งั้น LINE ปฏิเสธทั้งคำขอ (400) และทีมไม่ได้อะไรเลย */
function expectWithinLimits(messages: LineMessage[]) {
  for (const m of messages) {
    if (m.type === 'text') { expect(m.text.length).toBeLessThanOrEqual(5000); continue; }
    expect(m.altText.length).toBeGreaterThan(0);
    expect(m.altText.length).toBeLessThanOrEqual(LINE_LIMIT.alt);
    expect(m.template.text.length).toBeLessThanOrEqual(m.template.type === 'confirm' ? LINE_LIMIT.confirm : LINE_LIMIT.buttons);
    expect(m.template.actions.length).toBeLessThanOrEqual(m.template.type === 'confirm' ? 2 : 4);
    for (const a of m.template.actions) {
      expect(a.label.length).toBeGreaterThan(0);
      expect(a.label.length).toBeLessThanOrEqual(LINE_LIMIT.label);
      if (a.type === 'postback') expect(a.data.length).toBeLessThanOrEqual(LINE_LIMIT.data);
    }
  }
}

describe('รหัสเชื่อมบัญชีผู้ให้บริการ', () => {
  it('รูปแบบ OPS- ตามด้วย 8 ตัว จากชุดตัวอักษรเดียวกับรหัสใบสมัคร', () => {
    const code = opsLinkCodeFrom(Uint8Array.from([0, 31, 32, 255, 7, 8, 9, 10]));
    expect(code).toMatch(OPS_LINK_RE);
    expect(code).toBe('OPS-A9A9HJKL');
  });

  it('หาเจอในข้อความแชต ไม่ว่าพิมพ์เล็กหรือมีข้อความอื่นปน', () => {
    expect(findOpsLinkCode('เชื่อมบัญชีผู้ให้บริการ DriveGoLight! รหัส OPS-ABCD2345')).toBe('OPS-ABCD2345');
    expect(findOpsLinkCode('ops-abcd2345 ครับ')).toBe('OPS-ABCD2345');
    /* ขีดหายหรือกลายเป็นช่องว่างก็ยังอ่านได้ — แบบเดียวกับรหัสใบสมัคร (คีย์บอร์ดมือถือชอบแก้ให้) */
    expect(findOpsLinkCode('OPS ABCD2345')).toBe('OPS-ABCD2345');
    expect(findOpsLinkCode('OPSABCD2345')).toBe('OPS-ABCD2345');
    expect(findOpsLinkCode('OPS-ABCD23456')).toBeNull();          // ยาวเกิน
    expect(findOpsLinkCode('DROPS-ABCD2345')).toBeNull();         // เป็นส่วนของคำอื่น
    expect(findOpsLinkCode('สวัสดีครับ')).toBeNull();
  });

  it('รหัสสองแบบไม่ถูกอ่านสลับกัน — รหัสเชื่อมไม่ใช่รหัสใบสมัคร และกลับกัน', () => {
    expect(findSignupCode('OPS-ABCD2345')).toBeNull();
    expect(findOpsLinkCode('สมัครใช้บริการ DriveGoLight! รหัส DGL-ABCD2345')).toBeNull();
  });

  it('ลิงก์ส่งรหัสเปิดแชต @drivego พร้อมข้อความที่เว็บฮุกอ่านรหัสได้', () => {
    const url = lineSendOpsCodeUrl('OPS-ABCD2345');
    expect(url).toContain('https://line.me/R/oaMessage/%40drivego/?');
    expect(findOpsLinkCode(decodeURIComponent(url.split('?')[1]!))).toBe('OPS-ABCD2345');
  });
});

describe('ข้อมูลในปุ่ม', () => {
  it('ประกอบแล้วแยกกลับได้ครบทุกชนิด', () => {
    expect(parseTeamPostback(postbackData.approve(TOKEN))).toEqual({ kind: 'approve', token: TOKEN });
    expect(parseTeamPostback(postbackData.reject(TOKEN))).toEqual({ kind: 'reject', token: TOKEN });
    expect(parseTeamPostback(postbackData.confirm(TOKEN))).toEqual({ kind: 'confirm', token: TOKEN });
    expect(parseTeamPostback(postbackData.cancel())).toEqual({ kind: 'cancel' });
    REJECT_REASONS.forEach((_, i) => {
      expect(parseTeamPostback(postbackData.reason(i, TOKEN))).toEqual({ kind: 'reason', token: TOKEN, reason: i });
    });
  });

  it('ปุ่มของระบบอื่น รูปแบบผิด หรือเหตุผลนอกรายการ — ไม่ตีความ', () => {
    for (const bad of [
      '', 'action=buy&itemid=1', 'dgl1|a|', 'dgl1|a|สั้นไป', `dgl2|a|${TOKEN}`, `dgl1|z|${TOKEN}`,
      `dgl1|a|${TOKEN}|เกิน`, `dgl1|a|${TOKEN}x`, `dgl1|q${REJECT_REASONS.length}|${TOKEN}`, `dgl1|q-1|${TOKEN}`,
      `dgl1|no|${TOKEN}`,
    ]) {
      expect(parseTeamPostback(bad), bad).toBeNull();
    }
  });

  it('รับการกดปุ่มจากแชตหนึ่งต่อหนึ่งเท่านั้น — กลุ่ม userId ผิดรูป หรือเหตุการณ์อื่นไม่รับ', () => {
    const U = `U${'a'.repeat(32)}`;
    const ev = (over: Record<string, unknown>) => ({
      type: 'postback', replyToken: 'r1', source: { type: 'user', userId: U }, postback: { data: 'x' }, ...over,
    });
    const got = linePostbackEvents({ events: [
      ev({}),
      ev({ source: { type: 'group', groupId: 'C1', userId: U } }),
      ev({ source: { type: 'user', userId: 'ไม่ใช่' } }),
      ev({ type: 'message', message: { type: 'text', text: 'x' } }),
      ev({ postback: { data: 'y'.repeat(301) } }),
      ev({ postback: {} }),
    ] });
    expect(got).toEqual([{ userId: U, replyToken: 'r1', data: 'x' }]);
    expect(linePostbackEvents(null)).toEqual([]);
    /* การกดปุ่มไม่ถูกนับเป็นข้อความแชต */
    expect(lineTextEvents({ events: [ev({})] })).toEqual([]);
  });
});

describe('เหตุผลที่ปฏิเสธ', () => {
  it('ป้ายปุ่มมีครบทุกเหตุผล ลำดับเดียวกัน และไม่เกิน 4 ปุ่มของ LINE', () => {
    expect(REJECT_REASON_LABELS).toHaveLength(REJECT_REASONS.length);
    expect(REJECT_REASONS.length).toBeLessThanOrEqual(4);
    for (const l of REJECT_REASON_LABELS) expect(l.length).toBeLessThanOrEqual(LINE_LIMIT.label);
  });
});

describe('ข้อความแจ้งทีม', () => {
  it('สรุปใบ + ปุ่มอนุมัติ ปฏิเสธ และลิงก์ไปหน้าใบสมัครซึ่งต้องล็อกอิน', () => {
    const [summary, buttons] = teamNoticeMessages(NOTICE, ID, TOKEN, BASE);
    expect(bodyOf(summary!)).toBe([
      'ใบสมัครใหม่ DGL-ABCD2345',
      'แสงทองแอร์ · ขอนแก่น',
      'นิติบุคคล · จด VAT',
      'โอน 3,744.00 บาท · 29 พ.ย. 2569 10:12 น.',
      'ยอดตรงกับที่ต้องโอน',
    ].join('\n'));
    expect(actionsOf(buttons!)).toEqual([
      { type: 'postback', label: 'อนุมัติ…', data: `dgl1|a|${TOKEN}`, displayText: 'อนุมัติ…' },
      { type: 'postback', label: 'ปฏิเสธ…', data: `dgl1|r|${TOKEN}`, displayText: 'ปฏิเสธ…' },
      { type: 'uri', label: 'ดูสลิปใน /ops', uri: `https://app.example.com/ops/requests/${ID}` },
    ]);
    expect(requestUrl('https://x.example///', ID)).toBe(`https://x.example/ops/requests/${ID}`);
  });

  it('ยอดไม่ตรงบอกยอดที่ควรได้ · บุคคลธรรมดาและไม่จด VAT เขียนตรงตามใบ', () => {
    const [summary] = teamNoticeMessages(
      { ...NOTICE, ctype: 'person', vatRegistered: false, amountDue: 3852, amountPaid: 3744, code: null }, ID, TOKEN, BASE);
    const t = bodyOf(summary!);
    expect(t).toContain('ยอดไม่ตรง — ควรได้ 3,852.00 บาท');
    expect(t).toContain('บุคคลธรรมดา · ไม่จด VAT');
    expect(t.split('\n')[0]).toBe('ใบสมัครใหม่');
  });

  it('ชื่อร้านยาวแค่ไหนก็ไม่เกินเพดานของ LINE — ทุกข้อความ ทุกปุ่ม', () => {
    const long = { ...NOTICE, shopName: LONG };
    expectWithinLimits(teamNoticeMessages(long, ID, TOKEN, BASE));
    expectWithinLimits([confirmApproveMessage(LONG, 3744, TOKEN)]);
    expectWithinLimits([rejectReasonsMessage(LONG, TOKEN)]);
    expectWithinLimits([confirmRejectMessage(LONG, REJECT_REASONS[3]!.repeat(5), TOKEN)]);
    for (const approved of [true, false]) {
      for (const send of ['sent', 'unlinked', 'unconfigured', 'failed'] as const) {
        expectWithinLimits(teamDoneMessages({ approved, shop: LONG, send }, ID, BASE));
      }
    }
    /* ชื่อปกติต้องไม่ถูกตัด */
    expect(bodyOf(confirmApproveMessage('แสงทองแอร์', 3744, TOKEN))).not.toContain('…');
  });

  it('คำถามยืนยันถามว่าตรวจยอดเข้าบัญชีแล้ว ไม่ใช่ถามว่าสลิปถูก · ปุ่มยืนยันใช้โทเคนยืนยัน ปุ่มยกเลิกไม่มีโทเคน', () => {
    const m = confirmApproveMessage('แสงทองแอร์', 3744, TOKEN);
    expect(bodyOf(m)).toContain('ตรวจยอด 3,744.00 บาท เข้าบัญชีธนาคารแล้ว');
    expect(bodyOf(m)).toContain('"แสงทองแอร์"');
    expect(bodyOf(m)).not.toContain('สลิป');
    expect(actionsOf(m).map((a) => (a.type === 'postback' ? a.data : ''))).toEqual([`dgl1|ok|${TOKEN}`, 'dgl1|no|']);
  });

  it('รายการเหตุผลใช้โทเคนของข้อความแจ้งเตือน ปุ่มละเหตุผล · คำถามยืนยันปฏิเสธบอกว่าข้อความถึงลูกค้า', () => {
    const list = rejectReasonsMessage('แสงทองแอร์', TOKEN);
    expect(actionsOf(list).map((a) => (a.type === 'postback' ? a.data : '')))
      .toEqual(REJECT_REASONS.map((_, i) => `dgl1|q${i}|${TOKEN}`));
    expect(bodyOf(list)).toContain('/ops');

    const ask = confirmRejectMessage('แสงทองแอร์', REJECT_REASONS[0]!, TOKEN);
    expect(bodyOf(ask)).toContain(REJECT_REASONS[0]);
    expect(bodyOf(ask)).toContain('ถูกส่งถึงลูกค้า');
  });

  it('ผลการตัดสิน: ส่งถึงลูกค้าแล้วบอกสั้น ๆ · ส่งไม่ได้ให้ปุ่มไปหน้าใบสมัคร และไม่มีลิงก์ตั้งรหัสผ่านในแชตของทีม', () => {
    const sent = teamDoneMessages({ approved: true, shop: 'แสงทองแอร์', send: 'sent' }, ID, BASE);
    expect(sent).toEqual([{ type: 'text', text: 'เปิดอู่ "แสงทองแอร์" แล้ว\nส่งลิงก์ตั้งรหัสผ่านให้ลูกค้าทาง LINE แล้ว' }]);

    const unlinked = teamDoneMessages({ approved: true, shop: 'แสงทองแอร์', send: 'unlinked' }, ID, BASE);
    expect(bodyOf(unlinked[0]!)).toContain('ลูกค้ายังไม่ได้ส่งรหัสเข้า LINE');
    expect(actionsOf(unlinked[0]!)).toEqual([
      { type: 'uri', label: 'เปิดหน้าใบสมัคร', uri: `https://app.example.com/ops/requests/${ID}` },
    ]);
    expect(JSON.stringify(unlinked)).not.toContain('/setup/');

    const rejected = teamDoneMessages({ approved: false, shop: 'แสงทองแอร์', send: 'failed' }, ID, BASE);
    expect(bodyOf(rejected[0]!)).toContain('ปฏิเสธใบสมัคร "แสงทองแอร์" แล้ว');
    expect(bodyOf(rejected[0]!)).toContain('ไม่สำเร็จ');
  });

  it('ใบที่ตัดสินไปแล้วบอกว่าใคร เมื่อไร · ข้อความไม่ผ่านด่านไม่บอกว่าติดด่านไหน', () => {
    expect(teamDecidedText({ shop: 'แสงทองแอร์', approved: true, by: 'สมศรี', at: '2026-11-29T03:42:00.000Z' }))
      .toBe('ใบสมัครของ "แสงทองแอร์" อนุมัติไปแล้ว โดย สมศรี เมื่อ 29 พ.ย. 2569 10:42 น.');
    expect(teamDecidedText({ shop: 'แสงทองแอร์', approved: false, by: null, at: null }))
      .toBe('ใบสมัครของ "แสงทองแอร์" ถูกปฏิเสธไปแล้ว');
    expect(TEAM_DENIED_TEXT).not.toMatch(/โทเคน|หมดอายุ|ถูกปิด/);
  });
});

describe('ด่านของโค้ดฝั่งแอป', () => {
  it('ลิงก์ตั้งรหัสผ่านไปที่ลูกค้าทางเดียว — ข้อความถึงคนกดสร้างจาก teamDoneMessages ซึ่งไม่รับลิงก์', () => {
    const code = src('lib/ops-line.ts');
    /* shopSetupUrl ถูกใช้ครั้งเดียว ในข้อความถึงลูกค้า (lineApprovedText) */
    expect(code.match(/shopSetupUrl\(/g)).toHaveLength(1);
    expect(code).toMatch(/lineApprovedText\(\{[^}]*shopSetupUrl\(/);
    expect(code).toMatch(/reply\(e, teamDoneMessages\(/);
  });

  it('แจ้งทีมหลังตอบลูกค้าแล้ว ไม่รอ LINE — และไม่โยนออกจากตัวแจ้ง', () => {
    expect(src('app/signup/actions.ts')).toMatch(/after\(\(\) => notifyTeamOfSignup\(sent\.id\)\)/);
    const notify = src('lib/ops-line.ts').split('export async function notifyTeamOfSignup')[1]!.split('\n}\n')[0]!;
    expect(notify).toMatch(/^[^]*try \{[^]*\} catch \(err\) \{[^]*\}$/);
  });

  it('เว็บฮุกตรวจลายเซ็นก่อนแตะรหัสเชื่อมหรือปุ่มใด ๆ', () => {
    const route = src('app/api/line/webhook/route.ts');
    const verify = route.indexOf('verifyLineSignature(secret, raw');
    expect(verify).toBeGreaterThan(0);
    for (const call of ['linkOperatorLine(', 'handleTeamPostback(', 'linkSignupLine(']) {
      expect(route.lastIndexOf(call), call).toBeGreaterThan(verify);
    }
  });
});

describe('ใบทดลองใช้ 60 วัน (047) — ไม่มียอดให้ตรวจ', () => {
  const TRIAL: SignupNotice = { ...NOTICE, trialDays: 60, amountDue: null, amountPaid: null, paidAt: null };

  it('แจ้งทีม: บอกว่าเป็นใบทดลองใช้ ไม่มีการโอน · ปุ่มพาไปดูใบสมัคร ไม่ใช่สลิป', () => {
    const [summary, buttons] = teamNoticeMessages(TRIAL, ID, TOKEN, BASE);
    const t = (summary as { text: string }).text;
    expect(t).toContain('ใบสมัครทดลองใช้ 60 วัน');
    expect(t).toContain('ไม่มีการโอนเงิน');
    expect(t).not.toContain('บาท');
    const tpl = (buttons as { template: { text: string; actions: LineAction[] } }).template;
    expect(tpl.text).toContain('ทดลองใช้ 60 วัน');
    expect(tpl.text.length).toBeLessThanOrEqual(LINE_LIMIT.buttons);
    expect(tpl.actions.map((a) => a.label)).toContain('ดูใบสมัครใน /ops');
  });

  it('ถามยืนยัน: เปิดอู่ให้ทดลองใช้ ไม่ถามเรื่องยอดเข้าบัญชี · ไม่เกินเพดานของ LINE', () => {
    const m = confirmApproveMessage('อู่'.repeat(80), null, TOKEN, 60) as { template: { text: string } };
    expect(m.template.text).toContain('ทดลองใช้ฟรี 60 วัน');
    expect(m.template.text).not.toContain('ตรวจยอด');
    expect(m.template.text.length).toBeLessThanOrEqual(LINE_LIMIT.confirm);
  });
});
