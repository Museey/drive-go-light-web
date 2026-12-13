import 'server-only';
import { withoutTenant } from './db';
import {
  computeLicense, isoOf, renewalWindow, todayIso, type LicenseStatus,
} from './license-window';
import type { OperatorSession } from './ops-auth';

/**
 * งานของคอนโซลผู้ให้บริการ
 *
 * ทุกฟังก์ชันส่ง `session.token` ต่อเข้าไปในฐานข้อมูลเสมอ — ฝั่งฐานข้อมูลตรวจเอง
 * ถ้าโทเคนใช้ไม่ได้ ฟังก์ชันจะโยน error ไม่ว่าโค้ดที่นี่จะเรียกอย่างไร
 *
 * สถานะลิขสิทธิ์คำนวณที่นี่ด้วย computeLicense() ตัวเดียวกับที่หน้าอู่ใช้
 * ฐานข้อมูลคืนแค่ข้อเท็จจริงดิบ — ตรรกะช่วงทดลองใช้กับวันหมดอายุจึงมีที่อยู่ที่เดียว
 */

export interface ShopRow {
  tenantId: string;
  name: string;
  createdOn: string;
  userCount: number;
  maxUsers: number | null;
  /** อีเมลเจ้าของอู่ — คอนโซลต้องรู้ว่าลิงก์ตั้งรหัสผ่านจะเข้าบัญชีไหน (ผู้ใช้ขอ) · ไม่มีเจ้าของที่เปิดใช้อยู่ = null */
  ownerEmail: string | null;
  license: LicenseStatus;
  usage: ShopUsage;
}

/** การใช้งาน — เวลาและจำนวนเท่านั้น ไม่มีเนื้อหาเอกสาร (db/037_usage_activity.sql) */
export interface ShopUsage {
  /** เข้าระบบล่าสุดของใครก็ได้ในอู่ (ละเอียดระดับ 5 นาที) */
  lastSeenAt: string | null;
  lastLoginAt: string | null;
  /** สร้างเอกสารใบล่าสุด — ไม่จำกัดช่วง */
  lastDocAt: string | null;
  /** วันที่มีคนเข้า หรือมีเอกสารสร้าง ใน 30 วันรวมวันนี้ */
  activeDays30: number;
  docs30: number;
  /** เอกสารต่อวัน 30 ช่อง เก่าสุด → วันนี้ */
  docsSpark: number[];
}

const iso = (v: unknown): string =>
  v instanceof Date ? isoOf(v) : String(v ?? '').slice(0, 10);

/** timestamp เต็ม — เก็บเวลาไว้ด้วย ต่างจาก iso() ที่ตัดเหลือวันที่ */
const ts = (v: unknown): string | null =>
  v == null ? null : v instanceof Date ? v.toISOString() : String(v);

export async function listShops(s: OperatorSession): Promise<ShopRow[]> {
  /* วันนี้ตามเวลาไทย — ฐานข้อมูลกับแอปตั้งเขตเวลาไว้ตรงกันแล้ว ดู assertClockAgrees() */
  const today = todayIso();
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.list_shops($1)`, [s.token]);
    return rows.map((r) => ({
      tenantId: r.tenant_id,
      name: r.name,
      createdOn: iso(r.created_on),
      userCount: Number(r.user_count),
      maxUsers: r.max_users === null ? null : Number(r.max_users),
      ownerEmail: r.owner_email ? String(r.owner_email) : null,
      license: computeLicense({
        today,
        tenantCreated: iso(r.created_on),
        latestExpiry: r.expires_on ? iso(r.expires_on) : null,
        plan: r.plan ?? null,
      }),
      usage: {
        lastSeenAt: ts(r.last_seen_at),
        lastLoginAt: ts(r.last_login_at),
        lastDocAt: ts(r.last_doc_at),
        activeDays30: Number(r.active_days_30 ?? 0),
        docs30: Number(r.docs_30 ?? 0),
        docsSpark: (r.docs_spark ?? []).map(Number),
      },
    }));
  });
}

export async function getShop(s: OperatorSession, tenantId: string): Promise<ShopRow | null> {
  const all = await listShops(s);
  return all.find((x) => x.tenantId === tenantId) ?? null;
}

export interface ShopActivity {
  firstSeen: string | null;
  firstDoc: string | null;
  docsTotal: number;
  /** 91 วันรวมวันนี้ เก่าสุดก่อน */
  days: { day: string; users: number; docs: number }[];
  /** เอกสาร 30 วันแยกชนิด เช่น { QT: 4, RC: 10 } */
  kinds30: Record<string, number>;
  /** ไม่มีชื่อหรืออีเมล — ฐานข้อมูลไม่ส่งมาให้ตั้งแต่แรก */
  users: {
    role: string;
    active: boolean;
    createdAt: string | null;
    lastLoginAt: string | null;
    lastSeenAt: string | null;
    days30: number;
  }[];
}

export async function getShopActivity(
  s: OperatorSession, tenantId: string,
): Promise<ShopActivity | null> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(
      `select ops.shop_activity($1, $2) as a`, [s.token, tenantId]);
    const a = rows[0]?.a;
    if (!a) return null;
    return {
      firstSeen: a.first_seen ?? null,
      firstDoc: a.first_doc ?? null,
      docsTotal: Number(a.docs_total ?? 0),
      days: (a.days ?? []).map((d: { day: string; users: number; docs: number }) => ({
        day: String(d.day).slice(0, 10), users: Number(d.users), docs: Number(d.docs),
      })),
      kinds30: a.kinds_30 ?? {},
      users: (a.users ?? []).map((u: Record<string, unknown>) => ({
        role: String(u.role),
        active: Boolean(u.active),
        createdAt: ts(u.created_at),
        lastLoginAt: ts(u.last_login_at),
        lastSeenAt: ts(u.last_seen_at),
        days30: Number(u.days_30 ?? 0),
      })),
    };
  });
}

export interface OpenShopInput {
  name: string;
  tel: string;
  ownerEmail: string;
  ownerName: string;
}

export async function openShop(
  s: OperatorSession, input: OpenShopInput, tokenHash: Buffer, expiresAt: Date,
): Promise<string> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(
      `select ops.open_shop($1,$2,$3,$4,$5,$6,$7) as id`,
      [s.token, input.name, input.tel, input.ownerEmail.trim().toLowerCase(),
       input.ownerName, tokenHash, expiresAt],
    );
    return rows[0].id as string;
  });
}

export async function issueOwnerReset(
  s: OperatorSession, tenantId: string, tokenHash: Buffer, expiresAt: Date,
): Promise<string> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(
      `select ops.issue_owner_reset($1,$2,$3,$4) as email`,
      [s.token, tenantId, tokenHash, expiresAt],
    );
    return String(rows[0].email);
  });
}

export async function recordRenewal(
  s: OperatorSession,
  input: { tenantId: string; plan: string; from: string; to: string; amount: number | null; note: string },
): Promise<void> {
  await withoutTenant((c) => c.query(
    `select ops.record_renewal($1,$2,$3,$4,$5,$6,$7)`,
    [s.token, input.tenantId, input.plan, input.from, input.to, input.amount, input.note],
  ));
}

export type RenewalRequestStatus = 'pending' | 'approved' | 'rejected' | 'cancelled';

/** คำขอต่ออายุที่อู่แจ้งชำระเงินมา (db/039_renewal_requests.sql) */
export interface RenewalRequest {
  id: string;
  tenantId: string;
  tenantName: string;
  years: number;
  amount: number;
  paidOn: string;
  note: string;
  status: RenewalRequestStatus;
  createdAt: string;
  decidedAt: string | null;
  decidedNote: string;
}

export async function listRenewalRequests(s: OperatorSession): Promise<RenewalRequest[]> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.list_renewal_requests($1)`, [s.token]);
    return rows.map((r) => ({
      id: r.request_id, tenantId: r.tenant_id, tenantName: r.tenant_name,
      years: Number(r.years), amount: Number(r.amount), paidOn: iso(r.paid_on),
      note: r.note ?? '', status: r.status as RenewalRequestStatus,
      createdAt: new Date(r.created_at).toISOString(),
      decidedAt: ts(r.decided_at), decidedNote: r.decided_note ?? '',
    }));
  });
}

/**
 * อนุมัติคำขอต่ออายุ — เรียกหลังตรวจยอดโอนกับบัญชีธนาคารแล้วเท่านั้น
 *
 * ช่วงวันที่คำนวณด้วย renewalWindow() ตัวเดียวกับที่ใช้มาตลอด (ต่อจากวันหมดอายุเดิมถ้ายังไม่หมด)
 * จำนวนปีอ่านจากคำขอในฐานข้อมูล ไม่รับจากฟอร์ม · ฐานข้อมูลเพิ่มแถว subscriptions
 * และปิดคำขอในคำสั่งเดียว จึงอนุมัติซ้ำสองรอบไม่ได้
 */
export async function approveRenewalRequest(
  s: OperatorSession, requestId: string, note: string,
): Promise<{ tenantId: string; expiresOn: string }> {
  const req = (await listRenewalRequests(s)).find((r) => r.id === requestId);
  if (!req) throw new Error('ไม่พบคำขอต่ออายุนี้');
  if (req.status !== 'pending') throw new Error('คำขอนี้ถูกตัดสินหรือยกเลิกไปแล้ว');

  const shop = await getShop(s, req.tenantId);
  if (!shop) throw new Error('ไม่พบอู่ของคำขอนี้');
  const { startedOn, expiresOn } = renewalWindow(shop.license, todayIso(), req.years);

  await withoutTenant((c) => c.query(
    `select ops.approve_renewal_request($1,$2,$3,$4,$5)`,
    [s.token, requestId, startedOn, expiresOn, note],
  ));
  return { tenantId: req.tenantId, expiresOn };
}

export async function rejectRenewalRequest(
  s: OperatorSession, requestId: string, note: string,
): Promise<void> {
  await withoutTenant((c) => c.query(
    `select ops.reject_renewal_request($1,$2,$3)`, [s.token, requestId, note],
  ));
}

export async function setMaxUsers(
  s: OperatorSession, tenantId: string, max: number | null,
): Promise<void> {
  await withoutTenant((c) => c.query(
    `select ops.set_max_users($1,$2,$3)`, [s.token, tenantId, max],
  ));
}

/** ช่วงต่ออายุที่แนะนำ — ต่อจากวันหมดอายุเดิม ไม่ใช่จากวันนี้ */
export const suggestRenewal = (license: LicenseStatus, years = 1) =>
  renewalWindow(license, todayIso(), years);

export interface OperatorRow {
  id: string;
  email: string;
  name: string;
  active: boolean;
  hasPassword: boolean;
  lastLoginAt: string | null;
}

export async function listOperators(s: OperatorSession): Promise<OperatorRow[]> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.list_operators($1)`, [s.token]);
    return rows.map((r) => ({
      id: r.id, email: String(r.email), name: r.name, active: r.active,
      hasPassword: r.has_password,
      lastLoginAt: r.last_login_at ? new Date(r.last_login_at).toISOString() : null,
    }));
  });
}

export async function addOperator(
  s: OperatorSession, email: string, name: string, tokenHash: Buffer, expiresAt: Date,
): Promise<string> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(
      `select ops.add_operator($1,$2,$3,$4,$5) as id`,
      [s.token, email.trim().toLowerCase(), name, tokenHash, expiresAt],
    );
    return rows[0].id as string;
  });
}

export async function setOperatorActive(
  s: OperatorSession, operatorId: string, active: boolean,
): Promise<void> {
  await withoutTenant((c) => c.query(
    `select ops.set_operator_active($1,$2,$3)`, [s.token, operatorId, active],
  ));
}

export interface ErrorRow {
  id: string;
  /** ครั้งแรกที่เจอ */
  at: string;
  /** ครั้งล่าสุดที่เจอ — รายการเรียงตามตัวนี้ ของที่ยังเกิดอยู่จึงลอยขึ้นบนเสมอ */
  lastAt: string;
  /** เจอไปกี่ครั้งแล้ว — ข้อผิดพลาดซ้ำถูกรวมเป็นแถวเดียว (db/035) */
  occurrences: number;
  kind: string; message: string;
  tenantId: string | null; digest: string | null;
}

export async function listErrors(s: OperatorSession, limit = 100): Promise<ErrorRow[]> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.list_errors($1,$2)`, [s.token, limit]);
    return rows.map((r) => ({
      id: String(r.id), at: new Date(r.at).toISOString(),
      lastAt: new Date(r.last_at).toISOString(), occurrences: Number(r.occurrences),
      kind: r.kind, message: r.message, tenantId: r.tenant_id, digest: r.digest,
    }));
  });
}

export interface AuditRow {
  id: string; at: string; operatorEmail: string; action: string;
  tenantId: string | null; detail: Record<string, unknown>;
}

export async function listAudit(s: OperatorSession, limit = 200): Promise<AuditRow[]> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.list_audit($1,$2)`, [s.token, limit]);
    return rows.map((r) => ({
      id: String(r.id), at: new Date(r.at).toISOString(), operatorEmail: r.operator_email,
      action: r.action, tenantId: r.tenant_id, detail: r.detail ?? {},
    }));
  });
}

export const AUDIT_LABEL: Record<string, string> = {
  signin: 'เข้าสู่ระบบ',
  signin_failed: 'กรอกรหัสผ่านผิด',
  password_set: 'ตั้งรหัสผ่าน',
  open_shop: 'เปิดอู่ใหม่',
  issue_owner_reset: 'ออกลิงก์ตั้งรหัสผ่านให้เจ้าของอู่',
  record_renewal: 'บันทึกการต่ออายุ',
  approve_renewal: 'อนุมัติคำขอต่ออายุ',
  reject_renewal: 'ไม่อนุมัติคำขอต่ออายุ',
  set_max_users: 'ปรับจำนวนที่นั่งพนักงาน',
  add_operator: 'เพิ่มบัญชีผู้ให้บริการ',
  enable_operator: 'เปิดบัญชีผู้ให้บริการ',
  disable_operator: 'ปิดบัญชีผู้ให้บริการ',
  approve_request: 'อนุมัติใบสมัคร / การชำระเงิน',
  reject_request: 'ปฏิเสธใบสมัคร / การชำระเงิน',
  link_line: 'เชื่อม LINE กับบัญชีผู้ให้บริการ',
  unlink_line: 'ยกเลิกการเชื่อม LINE',
  help_done: 'ปิดเรื่องที่น้องไลท์ส่งต่อ',
  help_faq_save: 'บันทึกคำถามที่รับรองของน้องไลท์',
  help_faq_delete: 'ลบคำถามที่รับรองของน้องไลท์',
};

/* ---------------------------------------------------------------------
   คำขอที่แนบสลิป — ใบสมัครใหม่เท่านั้น · db/038_payment_requests.sql
   การต่ออายุของอู่เดิมอยู่อีกชุดหนึ่งด้านบน (listRenewalRequests · db/039_renewal_requests.sql)
   ไมเกรชัน 043 ปิดค่า kind = 'renewal' ของตารางนี้ที่ฐานข้อมูล — การต่ออายุต้องมีคิวเดียว
   ไม่งั้นเงินก้อนเดียวถูกอนุมัติได้สองรอบจากสองหน้า
   --------------------------------------------------------------------- */

export type RequestStatus = 'pending' | 'approved' | 'rejected';

export interface RequestRow {
  id: string;
  at: string;
  kind: 'signup';
  status: RequestStatus;
  shopName: string;
  shopProvince: string;
  ctype: 'juristic' | 'person' | null;
  vatRegistered: boolean | null;
  ownerEmail: string;
  /** สมัครทดลองใช้ (047) — ไม่มียอดและสลิป (amount_paid เป็น null) */
  trial: boolean;
  amountDue: number | null;
  amountPaid: number | null;
  paidAt: string | null;
  decidedAt: string | null;
  decidedBy: string | null;
  tenantId: string | null;
}

const num = (v: unknown) => Number(v ?? 0);

/** การจ่ายเงินของใบสมัคร — ใบทดลองใช้ (047) ไม่มียอดที่โอน · ฟังก์ชันอ่านของ 038 คืนคอลัมน์นี้อยู่แล้ว */
const payOf = (r: Record<string, unknown>) => {
  const trial = r.amount_paid === null || r.amount_paid === undefined;
  return {
    trial,
    amountDue: trial ? null : num(r.amount_due),
    amountPaid: trial ? null : num(r.amount_paid),
    paidAt: trial ? null : ts(r.paid_at as string),
  };
};

export async function listRequests(s: OperatorSession, status: RequestStatus | null): Promise<RequestRow[]> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.list_requests($1, $2)`, [s.token, status]);
    return rows.map((r) => ({
      id: r.id, at: ts(r.at)!, kind: r.kind, status: r.status,
      shopName: r.shop_name ?? '', shopProvince: r.shop_province ?? '',
      ctype: r.ctype, vatRegistered: r.vat_registered, ownerEmail: String(r.owner_email ?? ''),
      ...payOf(r),
      decidedAt: ts(r.decided_at), decidedBy: r.decided_by, tenantId: r.tenant_id,
    }));
  });
}

export interface RequestDetail extends RequestRow {
  billName: string;
  taxId: string | null;
  branchNo: string | null;
  billAddrText: string;
  billEmail: string;
  wht: boolean | null;
  contactName: string;
  contactPos: string;
  contactTel: string;
  consentAt: string | null;
  years: number;
  hasSlip: boolean;
  hasWhtCert: boolean;
  lineUser: boolean;
  rejectReason: string | null;
}

export async function getRequest(s: OperatorSession, id: string): Promise<RequestDetail | null> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.get_request($1, $2)`, [s.token, id]);
    const r = rows[0];
    if (!r) return null;
    return {
      id: r.id, at: ts(r.at)!, kind: r.kind, status: r.status,
      shopName: r.shop_name ?? '', shopProvince: r.shop_province ?? '',
      ctype: r.ctype, vatRegistered: r.vat_registered, ownerEmail: String(r.owner_email ?? ''),
      ...payOf(r),
      decidedAt: ts(r.decided_at), decidedBy: r.decided_by, tenantId: r.tenant_id,
      billName: r.bill_name ?? '', taxId: r.tax_id, branchNo: r.branch_no,
      billAddrText: r.bill_addr_text ?? '', billEmail: String(r.bill_email ?? ''), wht: r.wht,
      contactName: r.contact_name ?? '', contactPos: r.contact_pos ?? '', contactTel: r.contact_tel ?? '',
      consentAt: ts(r.consent_at), years: Number(r.years), hasSlip: r.has_slip,
      hasWhtCert: r.has_wht_cert, lineUser: r.line_user, rejectReason: r.reject_reason,
    };
  });
}

/**
 * ข้อมูลฝั่ง LINE ของใบสมัคร (044) — แยกจาก getRequest เพราะ ops.get_request ขึ้นเครื่องจริงแล้ว
 * เปลี่ยนคอลัมน์ที่คืนไม่ได้โดยไม่ลบฟังก์ชันทิ้ง
 *
 * `lineUserId` ใช้ยิง Messaging API เท่านั้น **ห้ามส่งไปหน้าจอ** — หน้าจอรู้แค่ว่าผูกแล้วหรือยัง
 */
export interface RequestLine {
  code: string | null;
  status: 'pending' | 'approved' | 'rejected';
  tenantId: string | null;
  ownerEmail: string;
  shopName: string;
  lineUserId: string | null;
  linkedAt: string | null;
  notifiedAt: string | null;
  notifyError: string | null;
}

export async function getRequestLine(s: OperatorSession, id: string): Promise<RequestLine | null> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(`select * from ops.request_line($1, $2)`, [s.token, id]);
    const r = rows[0];
    if (!r) return null;
    return {
      code: r.code ?? null, status: r.status, tenantId: r.tenant_id ?? null,
      ownerEmail: String(r.owner_email ?? ''), shopName: r.shop_name ?? '',
      lineUserId: r.line_user_id ?? null, linkedAt: ts(r.line_linked_at),
      notifiedAt: ts(r.notified_at), notifyError: r.notify_error ?? null,
    };
  });
}

/** จดผลการส่ง LINE ของใบสมัคร — error ว่าง = ส่งสำเร็จ */
export async function markRequestNotified(s: OperatorSession, id: string, error: string | null): Promise<void> {
  await withoutTenant((c) => c.query(`select ops.mark_request_notified($1, $2, $3)`, [s.token, id, error]));
}

/** รูปสลิปหรือ 50 ทวิ — ไม่มีรูป (ถูกเก็บกวาดแล้ว หรือไม่ได้แนบ) = null */
export async function getRequestFile(
  s: OperatorSession, id: string, which: 'slip' | 'wht',
): Promise<{ mime: string; bytes: Buffer } | null> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(
      `select * from ops.get_request_file($1, $2, $3)`, [s.token, id, which]);
    const r = rows[0];
    return r?.bytes && r.mime ? { mime: r.mime, bytes: r.bytes } : null;
  });
}

export async function decideRequest(
  s: OperatorSession, id: string,
  d: { approve: true; tokenHash: Buffer; expiresAt: Date } | { approve: false; reason: string },
): Promise<{ tenantId: string; ownerEmail: string; expiresOn: string } | null> {
  return withoutTenant(async (c) => {
    const { rows } = await c.query(
      `select * from ops.decide_request($1, $2, $3, $4, $5, $6)`,
      d.approve
        ? [s.token, id, true, null, d.tokenHash, d.expiresAt]
        : [s.token, id, false, d.reason, null, null],
    );
    const r = rows[0];
    return r ? { tenantId: r.tenant_id, ownerEmail: String(r.owner_email), expiresOn: iso(r.expires_on) } : null;
  });
}
