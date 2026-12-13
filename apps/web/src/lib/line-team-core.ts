import { baht, thDateTime } from './format';
import { REJECT_REASON_LABELS, REJECT_REASONS } from './request-reasons';
import { SIGNUP_CODE_ALPHABET } from './signup-core';
import { VENDOR } from './vendor';

/**
 * ข้อความและปุ่มที่ส่งหาทีมงานทาง LINE — ส่วนที่ไม่ต่อเน็ตและไม่แตะฐานข้อมูล ทดสอบได้ตรง ๆ
 * (ไมเกรชัน 045 · PLAN-line-approve-2569-11-29.md)
 *
 * **ข้อมูลที่ส่งเข้า LINE ต้องน้อยที่สุด** — ชื่อร้าน จังหวัด ประเภท จด VAT ยอดโอน เวลาโอน เท่านั้น
 * ไม่มีเลขผู้เสียภาษี ที่อยู่ เบอร์โทร อีเมล และไม่ส่งรูปสลิป · รายละเอียดเต็มดูใน /ops ซึ่งต้องล็อกอิน
 *
 * เพดานของ LINE ที่ต้องไม่เกิน (นับเป็นหน่วย UTF-16 ซึ่งเข้มกว่าการนับตัวอักษรที่ตาเห็น)
 *   ข้อความในปุ่ม (buttons template ไม่มีหัวเรื่อง)  160
 *   ข้อความในคำถามยืนยัน (confirm template)         240
 *   ป้ายปุ่ม                                          20
 *   altText                                          400
 *   ข้อมูลในปุ่ม (postback data)                      300
 */
export const LINE_LIMIT = { buttons: 160, confirm: 240, label: 20, alt: 400, data: 300 } as const;

/** ตัดให้พอดีเพดาน — ชื่อร้านยาวไม่ควรทำให้ LINE ปฏิเสธทั้งข้อความ */
export function cut(s: string, max: number): string {
  const t = String(s ?? '');
  return t.length <= max ? t : `${t.slice(0, Math.max(0, max - 1))}…`;
}

/* ------------------------------------------------------------------ รหัสเชื่อมบัญชี */

export const OPS_LINK_RE = /^OPS-[A-Z0-9]{8}$/;

/** รหัสเชื่อม LINE ของผู้ให้บริการ จากไบต์สุ่ม 8 ตัว — ชุดตัวอักษรเดียวกับรหัสใบสมัคร (ไม่มีตัวที่อ่านสลับกัน) */
export function opsLinkCodeFrom(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < 8; i++) s += SIGNUP_CODE_ALPHABET[bytes[i]! % 32];
  return `OPS-${s}`;
}

/** หารหัสเชื่อมในข้อความแชต — พิมพ์เล็กหรือมีข้อความอื่นปนก็หาเจอ */
export function findOpsLinkCode(text: string): string | null {
  const m = /(?<![A-Z0-9])OPS-?\s?([A-Z0-9]{8})(?![A-Z0-9])/i.exec(String(text ?? ''));
  return m ? `OPS-${m[1]!.toUpperCase()}` : null;
}

/** ลิงก์เปิด LINE พร้อมข้อความรหัสเชื่อม — ทีมงานกดส่งอย่างเดียว */
export function lineSendOpsCodeUrl(code: string): string {
  const id = encodeURIComponent(VENDOR.lineId);
  return `https://line.me/R/oaMessage/${id}/?${encodeURIComponent(`เชื่อมบัญชีผู้ให้บริการ DriveGoLight! รหัส ${code}`)}`;
}

/* ------------------------------------------------------------------ ข้อมูลในปุ่ม */

/**
 * ข้อมูลในปุ่ม: `dgl1|<ชนิด>|<โทเคน>` — โทเคนคือ 32 ไบต์สุ่มแบบ base64url (43 ตัว)
 *   a      กดอนุมัติ…        (โทเคนของข้อความแจ้งเตือน)
 *   r      กดปฏิเสธ…         (โทเคนของข้อความแจ้งเตือน) → แสดงรายการเหตุผล
 *   q<n>   เลือกเหตุผลข้อ n   (โทเคนของข้อความแจ้งเตือน)
 *   ok     กดยืนยัน           (โทเคนยืนยัน — ฐานข้อมูลรู้เองว่ายืนยันอนุมัติหรือปฏิเสธ)
 *   no     กดยกเลิก           (ไม่มีโทเคน — ไม่ได้ทำอะไรกับใบสมัคร)
 * ชนิดของปุ่มไม่ใช่สิ่งที่ให้สิทธิ์ — ทุกปุ่มถูกตรวจ userId กับโทเคนที่ฐานข้อมูลอีกรอบ
 */
export type TeamPostback =
  | { kind: 'approve' | 'reject' | 'confirm'; token: string }
  | { kind: 'reason'; token: string; reason: number }
  | { kind: 'cancel' };

const TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;

export const postbackData = {
  approve: (token: string) => `dgl1|a|${token}`,
  reject: (token: string) => `dgl1|r|${token}`,
  reason: (n: number, token: string) => `dgl1|q${n}|${token}`,
  confirm: (token: string) => `dgl1|ok|${token}`,
  cancel: () => 'dgl1|no|',
};

/** null = ไม่ใช่ปุ่มของเรา หรือรูปแบบผิด (ปุ่มของ rich menu หรือของระบบอื่นในบัญชีเดียวกันต้องไม่ถูกตีความ) */
export function parseTeamPostback(data: string): TeamPostback | null {
  const p = String(data ?? '').split('|');
  if (p.length !== 3 || p[0] !== 'dgl1') return null;
  const [, kind, token] = p as [string, string, string];
  if (kind === 'no') return token === '' ? { kind: 'cancel' } : null;
  if (!TOKEN_RE.test(token)) return null;
  if (kind === 'a') return { kind: 'approve', token };
  if (kind === 'r') return { kind: 'reject', token };
  if (kind === 'ok') return { kind: 'confirm', token };
  const q = /^q(\d)$/.exec(kind);
  if (q && Number(q[1]) < REJECT_REASONS.length) return { kind: 'reason', token, reason: Number(q[1]) };
  return null;
}

/* ------------------------------------------------------------------ ข้อความ */

/** ข้อความของ LINE เท่าที่เราใช้ — ข้อความตัวอักษร กับ template (ปุ่ม / คำถามยืนยัน) */
export type LineAction =
  | { type: 'postback'; label: string; data: string; displayText: string }
  | { type: 'uri'; label: string; uri: string };
export type LineMessage =
  | { type: 'text'; text: string }
  | { type: 'template'; altText: string; template:
      | { type: 'buttons'; text: string; actions: LineAction[] }
      | { type: 'confirm'; text: string; actions: [LineAction, LineAction] } };

export const text = (t: string): LineMessage => ({ type: 'text', text: t.slice(0, 4900) });

const post = (label: string, data: string): LineAction =>
  ({ type: 'postback', label, data, displayText: label });

export interface SignupNotice {
  code: string | null;
  shopName: string;
  shopProvince: string;
  ctype: string;
  vatRegistered: boolean;
  /** ใบทดลองใช้ (047) — ไม่มียอดและเวลาโอน · ค่าเป็นจำนวนวันทดลองใช้ */
  trialDays?: number | null;
  amountDue: number | null;
  amountPaid: number | null;
  /** ISO timestamp · null = ทดลองใช้ */
  paidAt: string | null;
}

/** หน้าใบสมัครในคอนโซล — ต้องล็อกอิน · รูปสลิปและรายละเอียดเต็มอยู่ที่นี่ที่เดียว */
export const requestUrl = (base: string, id: string): string =>
  `${base.replace(/\/+$/, '')}/ops/requests/${id}`;

/**
 * แจ้งทีมว่ามีใบสมัครใหม่ — ข้อความสรุปหนึ่งก้อน ตามด้วยปุ่มสามปุ่ม (ส่งพร้อมกัน นับโควตา 1)
 * ยอดไม่ตรงบอกให้เห็นทันที เพราะเป็นเหตุที่พบบ่อยที่สุดของการปฏิเสธ
 */
export function teamNoticeMessages(n: SignupNotice, id: string, token: string, base: string): LineMessage[] {
  const who = n.ctype === 'juristic' ? 'นิติบุคคล' : 'บุคคลธรรมดา';
  const trial = n.amountPaid === null;
  const match = trial ? 'ไม่มีการโอนเงิน — ตรวจข้อมูลผู้สมัครแล้วอนุมัติได้'
    : Math.abs(n.amountPaid! - n.amountDue!) < 0.005
      ? 'ยอดตรงกับที่ต้องโอน'
      : `ยอดไม่ตรง — ควรได้ ${baht(n.amountDue!)} บาท`;
  const head = `${trial ? `ใบสมัครทดลองใช้ ${n.trialDays ?? ''} วัน`.replace('  ', ' ') : 'ใบสมัครใหม่'}${n.code ? ` ${n.code}` : ''}`;
  const summary = [
    head,
    `${n.shopName} · ${n.shopProvince}`,
    `${who} · ${n.vatRegistered ? 'จด VAT' : 'ไม่จด VAT'}`,
    trial ? 'ทดลองใช้ฟรี ไม่โอนเงิน' : `โอน ${baht(n.amountPaid!)} บาท · ${thDateTime(n.paidAt!)}`,
    match,
  ].join('\n');
  return [
    text(summary),
    {
      type: 'template',
      altText: cut(`${head} · ${n.shopName} — เปิด LINE บนมือถือเพื่ออนุมัติ`, LINE_LIMIT.alt),
      template: {
        type: 'buttons',
        text: cut(trial
          ? `${n.shopName} · ทดลองใช้ ${n.trialDays ?? ''} วัน\nตรวจข้อมูลผู้สมัครก่อนอนุมัติ`
          : `${n.shopName} · โอน ${baht(n.amountPaid!)} บาท\nตรวจยอดในบัญชีธนาคารก่อนอนุมัติ`, LINE_LIMIT.buttons),
        actions: [
          post('อนุมัติ…', postbackData.approve(token)),
          post('ปฏิเสธ…', postbackData.reject(token)),
          { type: 'uri', label: trial ? 'ดูใบสมัครใน /ops' : 'ดูสลิปใน /ops', uri: requestUrl(base, id) },
        ],
      },
    },
  ];
}

const yesNo = (question: string, yes: string, token: string): LineMessage => ({
  type: 'template',
  altText: cut(question, LINE_LIMIT.alt),
  template: {
    type: 'confirm',
    text: cut(question, LINE_LIMIT.confirm),
    actions: [post(yes, postbackData.confirm(token)), post('ยกเลิก', postbackData.cancel())],
  },
});

/**
 * ถามยืนยันก่อนเปิดอู่ — ถามว่า "ตรวจยอดเข้าบัญชีแล้ว?" ไม่ใช่ "สลิปถูกต้อง?"
 * สลิปแก้ด้วยแอปแต่งรูปได้ สิ่งเดียวที่เชื่อได้คือยอดในบัญชีธนาคาร
 */
export const confirmApproveMessage = (shop: string, amountPaid: number | null, token: string, trialDays?: number | null): LineMessage =>
  yesNo((amountPaid === null
    /* ใบทดลองใช้ (047) — ไม่มียอดให้ตรวจ */
    ? `ยืนยันเปิดอู่ "${cut(shop, 80)}" ให้ทดลองใช้ฟรี ${trialDays ?? ''} วัน?\n`
    : `ตรวจยอด ${baht(amountPaid)} บาท เข้าบัญชีธนาคารแล้ว และยืนยันเปิดอู่ "${cut(shop, 80)}"?\n`)
    + 'ยืนยันแล้วอู่ถูกเปิดทันที ย้อนไม่ได้', 'ยืนยันเปิดอู่', token);

/** รายการเหตุผลที่ปฏิเสธ — ปุ่มละเหตุผล · เหตุผลอื่นต้องพิมพ์เอง ซึ่งทำที่คอนโซล */
export function rejectReasonsMessage(shop: string, token: string): LineMessage {
  const q = `ปฏิเสธใบสมัคร "${cut(shop, 60)}" เพราะอะไร?\nเหตุผลอื่นให้ทำที่หน้าใบสมัครใน /ops`;
  return {
    type: 'template',
    altText: cut(q, LINE_LIMIT.alt),
    template: {
      type: 'buttons',
      text: cut(q, LINE_LIMIT.buttons),
      actions: REJECT_REASON_LABELS.map((label, i) => post(label, postbackData.reason(i, token))),
    },
  };
}

export const confirmRejectMessage = (shop: string, reason: string, token: string): LineMessage =>
  yesNo(`ปฏิเสธใบสมัคร "${cut(shop, 60)}"\nเหตุผล: ${cut(reason, 80)}\nข้อความนี้ถูกส่งถึงลูกค้า ยืนยัน?`, 'ยืนยันปฏิเสธ', token);

/** ผลการส่งให้ลูกค้า — ชุดเดียวกับที่หน้าใบสมัครของคอนโซลใช้ */
export type ApplicantSend = 'sent' | 'unlinked' | 'unconfigured' | 'failed';

/**
 * บอกคนกดว่าตัดสินแล้ว และลูกค้าได้ข้อความหรือยัง
 * ลูกค้าที่ไม่ได้ส่งรหัสเข้า LINE: **ไม่ส่งลิงก์ตั้งรหัสผ่านเข้าแชตของทีม** (ผู้ใช้ตัดสิน 29 พ.ย. 2569)
 * ให้ปุ่มไปหน้าใบสมัครเพื่อออกลิงก์ส่งทางอีเมลแทน
 */
export function teamDoneMessages(
  a: { approved: boolean; shop: string; send: ApplicantSend }, id: string, base: string,
): LineMessage[] {
  const head = a.approved ? `เปิดอู่ "${cut(a.shop, 80)}" แล้ว` : `ปฏิเสธใบสมัคร "${cut(a.shop, 80)}" แล้ว`;
  if (a.send === 'sent') {
    return [text(`${head}\n${a.approved ? 'ส่งลิงก์ตั้งรหัสผ่านให้ลูกค้าทาง LINE แล้ว' : 'แจ้งเหตุผลให้ลูกค้าทาง LINE แล้ว'}`)];
  }
  const why = a.send === 'unlinked' ? 'ลูกค้ายังไม่ได้ส่งรหัสเข้า LINE' : 'ส่งข้อความหาลูกค้าทาง LINE ไม่สำเร็จ';
  const next = a.approved ? 'ออกลิงก์ตั้งรหัสผ่านที่หน้าใบสมัครแล้วส่งให้ลูกค้าทางอีเมล' : 'แจ้งลูกค้าเองจากหน้าใบสมัคร';
  const body = `${head}\n${why} — ${next}`;
  return [{
    type: 'template',
    altText: cut(body, LINE_LIMIT.alt),
    template: {
      type: 'buttons',
      text: cut(body, LINE_LIMIT.buttons),
      actions: [{ type: 'uri', label: 'เปิดหน้าใบสมัคร', uri: requestUrl(base, id) }],
    },
  }];
}

export const teamDecidedText = (a: { shop: string; approved: boolean; by: string | null; at: string | null }): string =>
  `ใบสมัครของ "${cut(a.shop, 80)}" ${a.approved ? 'อนุมัติ' : 'ถูกปฏิเสธ'}ไปแล้ว`
  + `${a.by ? ` โดย ${a.by}` : ''}${a.at ? ` เมื่อ ${thDateTime(a.at)}` : ''}`;

/** ข้อความเดียวสำหรับทุกกรณีที่ไม่ผ่านด่าน — ไม่บอกว่าเพราะ LINE ไม่ได้เชื่อม บัญชีถูกปิด หรือโทเคนผิด */
export const TEAM_DENIED_TEXT =
  'ปุ่มนี้ใช้ไม่ได้ — ต้องเป็น LINE ที่เชื่อมกับบัญชีผู้ให้บริการที่ยังใช้งานอยู่ และเป็นปุ่มที่ระบบส่งให้คุณเอง';
export const TEAM_EXPIRED_TEXT =
  'ปุ่มยืนยันนี้หมดอายุหรือถูกใช้ไปแล้ว (ใช้ได้ 10 นาที ครั้งเดียว) — กดอนุมัติหรือปฏิเสธจากข้อความแจ้งเตือนอีกครั้ง';
export const TEAM_CANCEL_TEXT = 'ยกเลิกแล้ว — ยังไม่ได้ตัดสินใบสมัคร';
export const teamFailedText = (why: string): string => `ทำรายการไม่สำเร็จ: ${cut(why, 300)}\nใบสมัครยังรอตรวจ`;

export const teamLinkedText = (email: string): string =>
  `เชื่อม LINE นี้กับบัญชีผู้ให้บริการ ${email} แล้ว\nเมื่อมีใบสมัครใหม่ ระบบจะแจ้งที่แชตนี้พร้อมปุ่มอนุมัติ`;
export const TEAM_LINK_FAILED_TEXT =
  'เชื่อมไม่สำเร็จ — รหัสไม่ถูกต้อง หมดอายุ (ใช้ได้ 10 นาที) หรือ LINE นี้เชื่อมกับบัญชีอื่นอยู่แล้ว\nออกรหัสใหม่ได้ที่หน้าบัญชีผู้ให้บริการในคอนโซล';
