'use server';

import { revalidatePath } from 'next/cache';
import { requireOperator } from '@/lib/ops-auth';
import { closeHandoff, deleteFaq, saveFaq } from '@/lib/ops-help';
import type { FormResult } from '@/lib/mutate';

/** งานของหน้า /ops/help — ด่านจริงอยู่ในฐานข้อมูล (ops.help_* ตรวจ session เอง) แบบเดียวกับ ../actions.ts */

const str = (fd: FormData, k: string) => String(fd.get(k) ?? '').trim();

/** raise exception ของเราเอง (P0001) เขียนไว้ให้คนอ่านแล้ว */
const raised = (err: unknown): string | null =>
  err && typeof err === 'object' && 'code' in err && err.code === 'P0001' && err instanceof Error ? err.message : null;

export async function saveFaqAction(_prev: FormResult, fd: FormData): Promise<FormResult> {
  const s = await requireOperator();
  const id = str(fd, 'id') || null;
  const question = str(fd, 'question');
  const answer = str(fd, 'answer');
  /* ฟอร์มของ React 19 ล้างช่องหลังส่ง — ส่งค่าเดิมกลับเมื่อไม่ผ่าน ไม่งั้นคำตอบยาว ๆ หายหมด */
  const values = { question, answer };
  if (!question) return { error: 'ต้องกรอกคำถาม', field: 'question', values };
  if (!answer) return { error: 'ต้องกรอกคำตอบ', field: 'answer', values };
  try {
    await saveFaq(s, id, question, answer);
  } catch (err) {
    const why = raised(err);
    if (why) return { error: why, values };
    throw err;
  }
  revalidatePath('/ops/help');
  return { ok: true };
}

export async function deleteFaqAction(id: string): Promise<void> {
  const s = await requireOperator();
  await deleteFaq(s, id);
  revalidatePath('/ops/help');
}

export async function closeHandoffAction(id: string): Promise<void> {
  const s = await requireOperator();
  await closeHandoff(s, id);
  revalidatePath('/ops/help');
}
