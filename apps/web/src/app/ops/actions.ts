'use server';

import { revalidatePath } from 'next/cache';
import {
  appUrl, newSetupToken, opsSetupUrl, requireOperator, shopSetupUrl,
} from '@/lib/ops-auth';
import { lineSendOpsCodeUrl } from '@/lib/line-team-core';
import { sendToApplicant, startOperatorLineLink, unlinkOperatorLine } from '@/lib/ops-line';
import { lineApprovedText, lineRejectedText } from '@/lib/signup-core';
import { trialDaysOf } from '@/lib/license-window';
import {
  addOperator, approveRenewalRequest, decideRequest, getRequestLine, issueOwnerReset,
  markRequestNotified, openShop, recordRenewal, type RequestLine,
  rejectRenewalRequest, setMaxUsers, setOperatorActive,
} from '@/lib/ops-console';
import type { FormResult } from '@/lib/mutate';
import { PLAN_CHOICES, PLAN_LIGHT } from '@/lib/plan-core';

/**
 * งานทั้งหมดของคอนโซล
 *
 * ทุกตัวเรียก requireOperator() เพื่อพาไปหน้าล็อกอินให้ถูกถ้ายังไม่ได้เข้า
 * แต่**ด่านจริงอยู่ในฐานข้อมูล** — ฟังก์ชัน ops.* ตรวจโทเคนเองทุกตัว
 * ถ้าลืมเรียก requireOperator() ตรงไหน ที่นั่นก็ยังทำอะไรไม่ได้อยู่ดี
 */

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();

/** ลิงก์ที่ออกมาไม่ถูกเก็บไว้ที่ไหน — แสดงครั้งเดียวแล้วหายไป ต้องออกใหม่ถ้าทำหาย */
export interface LinkResult extends FormResult {
  link?: string;
  email?: string;
}

export async function openShopAction(_prev: LinkResult, fd: FormData): Promise<LinkResult> {
  const s = await requireOperator();

  const name = str(fd, 'name');
  const ownerEmail = str(fd, 'ownerEmail');
  if (!name) return { error: 'ต้องกรอกชื่ออู่', field: 'name' };
  if (!ownerEmail) return { error: 'ต้องกรอกอีเมลของเจ้าของอู่', field: 'ownerEmail' };

  const t = newSetupToken();
  try {
    await openShop(s, {
      name, tel: str(fd, 'tel'), ownerEmail, ownerName: str(fd, 'ownerName'),
    }, t.hash, t.expiresAt);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'เปิดอู่ไม่สำเร็จ' };
  }

  revalidatePath('/ops');
  return { ok: true, link: shopSetupUrl(appUrl(), t.token), email: ownerEmail };
}

export async function issueResetAction(_prev: LinkResult, fd: FormData): Promise<LinkResult> {
  const s = await requireOperator();
  const tenantId = str(fd, 'tenantId');
  if (!tenantId) return { error: 'ไม่รู้ว่าเป็นอู่ไหน' };

  const t = newSetupToken();
  try {
    const email = await issueOwnerReset(s, tenantId, t.hash, t.expiresAt);
    return { ok: true, email, link: shopSetupUrl(appUrl(), t.token) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'ออกลิงก์ไม่สำเร็จ' };
  }
}

export async function renewAction(_prev: FormResult, fd: FormData): Promise<FormResult> {
  const s = await requireOperator();
  const tenantId = str(fd, 'tenantId');
  const from = str(fd, 'from');
  const to = str(fd, 'to');
  if (!tenantId || !from || !to) return { error: 'กรอกวันเริ่มและวันหมดอายุให้ครบ' };

  const raw = str(fd, 'amount').replace(/,/g, '');
  const amount = raw === '' ? null : Number(raw);
  if (amount !== null && !Number.isFinite(amount)) return { error: 'ยอดเงินไม่ถูกต้อง' };

  /* รับเฉพาะแพ็กเกจที่รู้จัก — ค่าอื่นจะถูกอ่านเป็น Light เงียบ ๆ (isPlusPlan ดูแค่คำขึ้นต้น) */
  const plan = str(fd, 'plan') || PLAN_LIGHT;
  if (!PLAN_CHOICES.some((c) => c.value === plan)) return { error: 'แพ็กเกจไม่ถูกต้อง — เลือกจากรายการ' };

  try {
    await recordRenewal(s, {
      tenantId, plan, from, to, amount,
      note: str(fd, 'note'),
    });
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'บันทึกไม่สำเร็จ' };
  }
  revalidatePath('/ops');
  revalidatePath(`/ops/shop/${tenantId}`);
  return { ok: true };
}

/**
 * ตัดสินคำขอต่ออายุที่อู่แจ้งชำระเงินมา — `decision` มาจากปุ่มที่กด
 * อนุมัติ = ตรวจยอดโอนกับบัญชีธนาคารแล้ว · ไม่อนุมัติต้องมีเหตุผลให้อู่เห็น
 */
export async function decideRenewalAction(_prev: FormResult, fd: FormData): Promise<FormResult> {
  const s = await requireOperator();
  const requestId = str(fd, 'requestId');
  const decision = str(fd, 'decision');
  const note = str(fd, 'note').slice(0, 300);
  if (!requestId) return { error: 'ไม่รู้ว่าเป็นคำขอไหน' };

  try {
    if (decision === 'approve') {
      const r = await approveRenewalRequest(s, requestId, note);
      revalidatePath(`/ops/shop/${r.tenantId}`);
    } else if (decision === 'reject') {
      if (!note) return { error: 'ไม่อนุมัติต้องกรอกเหตุผล — อู่จะเห็นข้อความนี้', field: 'note' };
      await rejectRenewalRequest(s, requestId, note);
    } else {
      return { error: 'คำสั่งไม่ถูกต้อง' };
    }
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'บันทึกไม่สำเร็จ' };
  }
  revalidatePath('/ops');
  return { ok: true };
}

export async function setSeatsAction(_prev: FormResult, fd: FormData): Promise<FormResult> {
  const s = await requireOperator();
  const tenantId = str(fd, 'tenantId');
  const raw = str(fd, 'maxUsers');
  const max = raw === '' ? null : Number(raw);
  if (max !== null && (!Number.isInteger(max) || max <= 0)) {
    return { error: 'จำนวนที่นั่งต้องเป็นจำนวนเต็มบวก หรือเว้นว่างถ้าไม่จำกัด' };
  }

  try {
    await setMaxUsers(s, tenantId, max);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'บันทึกไม่สำเร็จ' };
  }
  revalidatePath(`/ops/shop/${tenantId}`);
  return { ok: true };
}

export async function addOperatorAction(_prev: LinkResult, fd: FormData): Promise<LinkResult> {
  const s = await requireOperator();
  const email = str(fd, 'email');
  if (!email) return { error: 'ต้องกรอกอีเมล', field: 'email' };

  const t = newSetupToken();
  try {
    await addOperator(s, email, str(fd, 'name'), t.hash, t.expiresAt);
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    return { error: /duplicate|unique/i.test(msg) ? 'อีเมลนี้มีบัญชีอยู่แล้ว' : (msg || 'เพิ่มไม่สำเร็จ') };
  }
  revalidatePath('/ops/operators');
  return { ok: true, email, link: opsSetupUrl(appUrl(), t.token) };
}

export async function toggleOperatorAction(operatorId: string, active: boolean): Promise<void> {
  const s = await requireOperator();
  await setOperatorActive(s, operatorId, active);
  revalidatePath('/ops/operators');
}

/** รหัสเชื่อม LINE ที่เพิ่งออก — แสดงครั้งเดียว ฐานเก็บแค่ hash (045) */
export interface LineLinkResult extends FormResult {
  code?: string;
  /** ลิงก์เปิดแชต @drivego พร้อมข้อความรหัส */
  url?: string;
  expiresAt?: string;
}

/**
 * ออกรหัสเชื่อม LINE ให้ตัวเอง — ส่งรหัสนี้เข้าแชตของบัญชีทางการภายใน 10 นาที
 * เชื่อมแล้วจะได้แจ้งเตือนใบสมัครใหม่และกดอนุมัติจากใน LINE ได้ · เชื่อมให้คนอื่นไม่ได้
 */
export async function startLineLinkAction(_prev: LineLinkResult, _fd: FormData): Promise<LineLinkResult> {
  const s = await requireOperator();
  try {
    const r = await startOperatorLineLink(s);
    return { ok: true, code: r.code, url: lineSendOpsCodeUrl(r.code), expiresAt: r.expiresAt };
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'ออกรหัสไม่สำเร็จ' };
  }
}

export async function unlinkLineAction(): Promise<void> {
  const s = await requireOperator();
  await unlinkOperatorLine(s);
  revalidatePath('/ops/operators');
}

/** ผลการตัดสินใบสมัคร — ลิงก์ตั้งรหัสผ่าน (เมื่ออนุมัติ) และผลการส่งให้ผู้สมัครทาง LINE (044) */
export interface RequestResult extends LinkResult {
  /** ข้อความเดียวกับที่ส่งทาง LINE — ส่งไม่ได้ก็ให้ทีมคัดลอกไปส่งเอง */
  message?: string;
  /** 'sent' ส่ง LINE แล้ว · อย่างอื่นคือเหตุที่ต้องส่งเอง */
  line?: 'sent' | 'unlinked' | 'unconfigured' | 'failed';
  lineError?: string;
}

/**
 * ส่งข้อความหาผู้สมัครทาง LINE แล้วจดผลไว้ที่ใบสมัคร — ตัวส่งกลางอยู่ที่ lib/ops-line.ts
 * (ทางกดปุ่มใน LINE ใช้ตัวเดียวกัน ต่างกันแค่วิธีจดผล) · ส่งไม่ได้ไม่ถือว่างานล้ม ไม่โยนออก
 */
const notifyApplicant = (
  s: Awaited<ReturnType<typeof requireOperator>>, id: string, line: RequestLine | null, message: string,
): Promise<Pick<RequestResult, 'line' | 'lineError'>> =>
  sendToApplicant(line?.lineUserId ?? null, message, (error) => markRequestNotified(s, id, error));

/**
 * อนุมัติหรือปฏิเสธคำขอที่แนบสลิป — ฐานข้อมูลล็อกแถวและตรวจสถานะเอง กดซ้ำสองคนพร้อมกันได้อู่เดียว
 * อนุมัติต้องติ๊กว่าตรวจยอดในบัญชีธนาคารแล้ว · ลิงก์ตั้งรหัสผ่านแสดงครั้งเดียวแบบเดียวกับเปิดอู่ใหม่
 * ผู้สมัครที่ส่งรหัสใบสมัครเข้า LINE ไว้ จะได้ผลทางแชตนั้นด้วย (044)
 */
export async function decideRequestAction(_prev: RequestResult, fd: FormData): Promise<RequestResult> {
  const s = await requireOperator();
  const id = str(fd, 'id');
  const approve = str(fd, 'decision') === 'approve';
  if (!id) return { error: 'ไม่รู้ว่าเป็นคำขอไหน' };

  if (!approve) {
    const reason = str(fd, 'reason') === 'other' ? str(fd, 'reasonText') : str(fd, 'reason');
    if (!reason) return { error: 'เลือกหรือพิมพ์เหตุผลที่ปฏิเสธ', field: 'reason' };
    try {
      await decideRequest(s, id, { approve: false, reason });
    } catch (err) {
      return { error: err instanceof Error ? err.message : 'ปฏิเสธไม่สำเร็จ' };
    }
    const line = await getRequestLine(s, id).catch(() => null);
    const message = lineRejectedText({ shop: line?.shopName ?? '', reason, code: line?.code ?? null });
    const sent = await notifyApplicant(s, id, line, message);
    revalidatePath('/ops/requests');
    return { ok: true, message, ...sent };
  }

  if (fd.get('checked') !== 'on') {
    return { error: 'ติ๊กยืนยันก่อน — ใบที่จ่ายเงิน: ตรวจยอดเข้าบัญชีธนาคารแล้ว (สลิปอย่างเดียวปลอมได้) · ใบทดลองใช้: ตรวจข้อมูลผู้สมัครแล้ว', field: 'checked' };
  }
  const t = newSetupToken();
  let ownerEmail: string | undefined;
  let trialDays: number | null = null;
  try {
    const r = await decideRequest(s, id, { approve: true, tokenHash: t.hash, expiresAt: t.expiresAt });
    ownerEmail = r?.ownerEmail;
    trialDays = trialDaysOf(r?.expiresOn);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'อนุมัติไม่สำเร็จ' };
  }
  /* จากตรงนี้อู่เปิดแล้ว — อะไรล้มต่อจากนี้ต้องยังคืนลิงก์ให้ทีม ไม่งั้นลิงก์ที่แสดงได้ครั้งเดียวหายไปเลย */
  const link = shopSetupUrl(appUrl(), t.token);
  const line = await getRequestLine(s, id).catch(() => null);
  const message = lineApprovedText({
    shop: line?.shopName ?? '', email: ownerEmail ?? line?.ownerEmail ?? '', link, code: line?.code ?? null, trialDays,
  });
  const sent = await notifyApplicant(s, id, line, message);
  revalidatePath('/ops/requests');
  revalidatePath('/ops');
  return { ok: true, link, email: ownerEmail, message, ...sent };
}

/**
 * ส่งลิงก์ตั้งรหัสผ่านทาง LINE อีกรอบ — สำหรับใบที่อนุมัติแล้ว
 * ใช้เมื่อผู้สมัครส่งรหัสเข้า LINE หลังทีมอนุมัติไปแล้ว หรือรอบแรกส่งไม่ผ่าน
 * ลิงก์เดิมดูย้อนหลังไม่ได้ จึงออกลิงก์ใหม่ (ลิงก์เก่าที่ยังไม่ใช้ถูกยกเลิก — กลไกเดียวกับ "ออกลิงก์ใหม่" ที่หน้าอู่)
 */
export async function resendRequestLinkAction(_prev: RequestResult, fd: FormData): Promise<RequestResult> {
  const s = await requireOperator();
  const id = str(fd, 'id');
  const line = id ? await getRequestLine(s, id) : null;
  if (!line || line.status !== 'approved' || !line.tenantId) return { error: 'ไม่พบใบสมัครที่อนุมัติแล้ว' };

  const t = newSetupToken();
  let email: string;
  try {
    email = await issueOwnerReset(s, line.tenantId, t.hash, t.expiresAt);
  } catch (err) {
    return { error: err instanceof Error ? err.message : 'ออกลิงก์ไม่สำเร็จ' };
  }
  const link = shopSetupUrl(appUrl(), t.token);
  const message = lineApprovedText({ shop: line.shopName, email, link, code: line.code });
  const sent = await notifyApplicant(s, id, line, message);
  revalidatePath(`/ops/requests/${id}`);
  return { ok: true, link, email, message, ...sent };
}
