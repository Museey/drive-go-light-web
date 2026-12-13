import 'server-only';
import { randomBytes } from 'node:crypto';
import { withoutTenant } from './db';
import type { PicMime } from './pics-core';
import { signupCodeFrom, type SignupValue } from './signup-core';

export interface Attached {
  mime: PicMime;
  bytes: Buffer;
}

/**
 * ส่งใบสมัครเข้าฐานข้อมูล — ผ่าน ops.submit_signup เท่านั้น แอปไม่มีสิทธิ์แตะตารางตรง
 * ยอดที่ต้องโอน (amountDue) มาจาก checkSignup() ฝั่งเซิร์ฟเวอร์ ไม่ใช่จากหน้าเว็บ
 */
export async function submitSignup(
  v: SignupValue, slip: Attached | null, whtCert: Attached | null, ip: string | null,
): Promise<{ id: string; code: string }> {
  /* ทดลองใช้ (047) ไม่มีสลิป · ใบที่จ่ายเงินต้องมีเสมอ (ฐานข้อมูลตรวจซ้ำ) */
  if (!v.trial && !slip) throw new Error('ต้องแนบสลิปการโอนเงิน');
  const payload = {
    ctype: v.ctype,
    vat_registered: v.vatRegistered,
    bill_name: v.billName,
    tax_id: v.taxId ?? '',
    branch_no: v.branchNo ?? '',
    bill_addr: v.billAddr,
    bill_addr_text: v.billAddrText,
    bill_email: v.billEmail,
    wht: v.wht,
    shop_name: v.shopName,
    shop_province: v.shopProvince,
    contact_name: v.contactName,
    contact_pos: v.contactPos,
    contact_tel: v.contactTel,
    owner_email: v.ownerEmail,
    trial: v.trial,
    amount_paid: v.amountPaid === null ? null : v.amountPaid.toFixed(2),
    paid_at: v.paidAt,
  };
  /* รหัสใบสมัครสุ่มที่นี่ (044) — ชนกับใบอื่น (ดัชนี unique) ก็สุ่มใหม่ โอกาสชนหนึ่งในล้านล้าน
     วนไว้กันกรณีเดียวที่เป็นไปได้จริงคือตัวสุ่มของเครื่องพัง ซึ่งรอบที่สามก็ยังชนและควรล้มให้เห็น */
  for (let attempt = 0; ; attempt++) {
    const code = signupCodeFrom(randomBytes(8));
    try {
      const id = await withoutTenant(async (c) => {
        const { rows } = await c.query(
          `select ops.submit_signup($1, $2, $3, $4, $5, $6, $7) as id`,
          [JSON.stringify({ ...payload, code }), v.amountDue === null ? null : v.amountDue.toFixed(2),
           v.trial ? null : slip!.mime, v.trial ? null : slip!.bytes,
           v.trial ? null : whtCert?.mime ?? null, v.trial ? null : whtCert?.bytes ?? null, ip],
        );
        return rows[0].id as string;
      });
      return { id, code };
    } catch (err) {
      const dup = err && typeof err === 'object' && 'code' in err && err.code === '23505'
        && 'constraint' in err && err.constraint === 'payment_requests_code';
      if (!dup || attempt >= 2) throw err;
    }
  }
}

/**
 * ผูก userId ของ LINE เข้ากับรหัสใบสมัคร — เว็บฮุกเรียกหลังตรวจลายเซ็นแล้ว
 * null = ไม่พบรหัส · ใบถูกปฏิเสธ · หรือรหัสถูกผูกกับ LINE อื่นไปแล้ว (ฐานข้อมูลไม่บอกว่ากรณีไหน)
 */
export async function linkSignupLine(
  code: string, lineUserId: string,
): Promise<{ shopName: string; status: string } | null> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.link_signup_line($1, $2)`, [code, lineUserId]);
    return rows[0] ? { shopName: String(rows[0].shop_name ?? ''), status: String(rows[0].status) } : null;
  });
}
