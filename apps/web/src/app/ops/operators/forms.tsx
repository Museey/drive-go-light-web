'use client';

import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { useRouter } from 'next/navigation';
import {
  addOperatorAction, startLineLinkAction, toggleOperatorAction, unlinkLineAction,
  type LineLinkResult, type LinkResult,
} from '../actions';
import { LinkBox } from '../link-box';

function Submit({ label, busy }: { label: string; busy: string }) {
  const { pending } = useFormStatus();
  return <button className="btn primary" type="submit" disabled={pending}>
    {pending ? busy : label}
  </button>;
}

export function AddOperator() {
  const [state, action] = useActionState<LinkResult, FormData>(addOperatorAction, {});

  return (
    <form autoComplete="off" action={action}>
      {state.error ? <div className="err">{state.error}</div> : null}
      {state.ok && state.link ? (
        <LinkBox link={state.link} note={`เพิ่มบัญชี ${state.email} แล้ว — ส่งลิงก์นี้ให้เขาตั้งรหัสผ่าน`} />
      ) : null}

      <div className="tag-row">
        <input className="in" name="email" type="email" placeholder="อีเมล" required
               style={{ minWidth: 240 }} />
        <input className="in" name="name" placeholder="ชื่อ (ไม่บังคับ)" style={{ minWidth: 180 }} />
        <Submit label="เพิ่มบัญชี" busy="กำลังเพิ่ม…" />
      </div>
    </form>
  );
}

export function ToggleOperator({ id, active }: { id: string; active: boolean }) {
  return (
    <form autoComplete="off" action={async () => { await toggleOperatorAction(id, !active); }}>
      <button className={active ? 'btn danger sm' : 'btn sm'} type="submit">
        {active ? 'ปิดบัญชี' : 'เปิดบัญชี'}
      </button>
    </form>
  );
}

/**
 * เชื่อม LINE ของตัวเองกับบัญชีผู้ให้บริการ (045)
 *
 * รหัสแสดงครั้งเดียว ใช้ได้ 10 นาที — ส่งเข้าแชตของบัญชีทางการแล้วระบบผูก LINE ที่ส่งมากับบัญชีนี้
 * หน้าจอนี้ไม่รู้เองว่าส่งรหัสแล้วหรือยัง (LINE แจ้งเซิร์ฟเวอร์ ไม่ได้แจ้งเบราว์เซอร์) จึงมีปุ่มให้กดตรวจ
 */
export function MyLine({ linkedAt, configured }: { linkedAt: string | null; configured: boolean }) {
  const router = useRouter();
  const [state, action] = useActionState<LineLinkResult, FormData>(startLineLinkAction, {});
  const [asking, setAsking] = useState(false);

  if (linkedAt !== null) {
    return (
      <div data-testid="line-linked">
        <div style={{ marginBottom: 10 }}>
          <span className="chip ok">เชื่อมแล้ว</span>{' '}
          {linkedAt ? `เมื่อ ${linkedAt}` : null} — ใบสมัครใหม่จะแจ้งที่ LINE ของคุณพร้อมปุ่มอนุมัติ
        </div>
        {asking ? (
          <form autoComplete="off" action={async () => { await unlinkLineAction(); setAsking(false); }}
                className="tag-row">
            <span>ยกเลิกแล้วจะไม่ได้รับแจ้งเตือน และปุ่มที่ได้รับไปแล้วใช้ไม่ได้</span>
            <Submit label="ยืนยันยกเลิกการเชื่อม" busy="กำลังยกเลิก…" />
            <button className="btn" type="button" onClick={() => setAsking(false)}>ไม่ยกเลิก</button>
          </form>
        ) : (
          <button className="btn danger sm" type="button" onClick={() => setAsking(true)}>ยกเลิกการเชื่อม</button>
        )}
      </div>
    );
  }

  return (
    <div>
      {!configured ? (
        <div className="hint" style={{ marginBottom: 10 }}>
          เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า LINE — เชื่อมได้เมื่อตั้ง LINE_CHANNEL_ID กับ LINE_CHANNEL_SECRET แล้ว
        </div>
      ) : null}
      {state.error ? <div className="err">{state.error}</div> : null}
      {state.ok && state.code && state.url ? (
        <div className="ok-msg" style={{ marginBottom: 14 }}>
          <div style={{ marginBottom: 8 }}>
            รหัสเชื่อมของคุณ (ใช้ได้ 10 นาที ครั้งเดียว) — ส่งเข้าแชตของบัญชีทางการจาก LINE ของคุณเอง
          </div>
          <div className="tag-row">
            <b className="mono" data-testid="line-link-code" style={{ fontSize: '1.125rem' }}>{state.code}</b>
            <a className="btn primary" href={state.url} target="_blank" rel="noopener noreferrer">ส่งรหัสทาง LINE</a>
            <button className="btn" type="button" onClick={() => router.refresh()}>ส่งแล้ว ตรวจอีกครั้ง</button>
          </div>
          <div style={{ fontSize: '0.875rem', color: 'var(--ink-3)', marginTop: 8 }}>
            อย่าส่งรหัสนี้ให้คนอื่น — LINE ที่ส่งรหัสนี้จะกดอนุมัติใบสมัครในนามบัญชีของคุณได้
          </div>
        </div>
      ) : null}
      <form autoComplete="off" action={action}>
        <Submit label={state.code ? 'ออกรหัสใหม่' : 'เชื่อม LINE'} busy="กำลังออกรหัส…" />
      </form>
    </div>
  );
}
