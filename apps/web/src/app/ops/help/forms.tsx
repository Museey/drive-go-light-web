'use client';

import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import type { FormResult } from '@/lib/mutate';
import { closeHandoffAction, deleteFaqAction, saveFaqAction } from './actions';

function Submit({ label, busy }: { label: string; busy: string }) {
  const { pending } = useFormStatus();
  return <button className="btn primary sm" type="submit" disabled={pending}>{pending ? busy : label}</button>;
}

/**
 * เพิ่มหรือแก้คำถามที่รับรอง — มีผลกับน้องไลท์ทันที (ไม่ต้อง deploy)
 * ตั้งค่าจากคำถามจริงของลูกค้าได้ ("ใช้คำตอบนี้") แล้วแก้ก่อนบันทึก
 */
export function FaqForm({ id, question, answer, label }: { id?: string; question?: string; answer?: string; label: string }) {
  const [state, action] = useActionState<FormResult, FormData>(saveFaqAction, {});
  return (
    <form autoComplete="off" action={action} style={{ display: 'grid', gap: 8 }}>
      {state.error ? <div className="err">{state.error}</div> : null}
      {state.ok ? <div className="note">บันทึกแล้ว — น้องไลท์ใช้คำตอบนี้ตั้งแต่ข้อความถัดไป</div> : null}
      {id ? <input type="hidden" name="id" value={id} /> : null}
      <label className="subtle" style={{ fontSize: '0.875rem' }}>
        คำถาม
        <input className="in" name="question" defaultValue={state.values?.question ?? question ?? ''} maxLength={500} required style={{ width: '100%' }} />
      </label>
      <label className="subtle" style={{ fontSize: '0.875rem' }}>
        คำตอบที่ทีมรับรอง (ข้อความเปล่า LINE ไม่แสดงตัวหนา)
        <textarea className="in" name="answer" defaultValue={state.values?.answer ?? answer ?? ''} maxLength={2000} required rows={5}
                  style={{ width: '100%', fontFamily: 'inherit' }} />
      </label>
      <div><Submit label={label} busy="กำลังบันทึก…" /></div>
    </form>
  );
}

/** "ใช้คำตอบนี้" — เปิดฟอร์มที่เติมคำถามและคำตอบเดิมไว้ให้ */
export function AdoptAnswer({ question, answer }: { question: string; answer: string }) {
  const [open, setOpen] = useState(false);
  if (!open) return <button className="btn sm" type="button" onClick={() => setOpen(true)}>ใช้คำตอบนี้…</button>;
  return (
    <div style={{ marginTop: 8 }}>
      <FaqForm question={question} answer={answer} label="บันทึกเป็นคำถามที่รับรอง" />
      <button className="btn sm" type="button" style={{ marginTop: 6 }} onClick={() => setOpen(false)}>ปิด</button>
    </div>
  );
}

export function DeleteFaq({ id }: { id: string }) {
  return (
    <form autoComplete="off" action={async () => {
      if (window.confirm('ลบคำถามนี้? น้องไลท์จะกลับไปตอบจากคู่มืออย่างเดียว')) await deleteFaqAction(id);
    }}>
      <button className="btn danger sm" type="submit">ลบ</button>
    </form>
  );
}

export function CloseHandoff({ id }: { id: string }) {
  return (
    <form autoComplete="off" action={async () => { await closeHandoffAction(id); }}>
      <button className="btn sm" type="submit">ตอบเสร็จแล้ว</button>
    </form>
  );
}
