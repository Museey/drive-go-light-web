'use client';

import Link from 'next/link';
import { useActionState, useState } from 'react';
import { useFormStatus } from 'react-dom';
import { REJECT_REASONS } from '@/lib/request-reasons';
import { decideRequestAction, resendRequestLinkAction, type RequestResult } from '../../actions';
import { LinkBox } from '../../link-box';

function Submit({ label, busy, tone }: { label: string; busy: string; tone: 'primary' | 'danger' }) {
  const { pending } = useFormStatus();
  return <button className={`btn ${tone}`} type="submit" disabled={pending}>{pending ? busy : label}</button>;
}

/** สิ่งที่หน้าจอรู้เกี่ยวกับ LINE ของใบสมัคร — ไม่มี userId (044) */
export interface LineState {
  /** เซิร์ฟเวอร์ตั้งค่า LINE_CHANNEL_SECRET กับ LINE_CHANNEL_ID (หรือ LINE_CHANNEL_ACCESS_TOKEN) แล้ว */
  configured: boolean;
  linked: boolean;
  notifiedAt: string | null;
  notifyError: string | null;
}

const LINE_WHY: Record<Exclude<NonNullable<RequestResult['line']>, 'sent'>, string> = {
  unlinked: 'ผู้สมัครยังไม่ได้ส่งรหัสเข้า LINE',
  unconfigured: 'เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า LINE',
  failed: 'ส่งทาง LINE ไม่สำเร็จ',
};

/** ข้อความชุดเดียวกับที่ระบบส่งทาง LINE — ส่งเองไม่ได้ก็คัดลอกไปวางในแชตหรืออีเมล */
function CopyMessage({ text }: { text: string }) {
  return (
    <label style={{ display: 'block', marginBottom: 14 }}>
      <div style={{ fontSize: '0.875rem', color: 'var(--ink-3)', marginBottom: 4 }}>ข้อความสำหรับคัดลอกส่งเอง</div>
      <textarea className="in" readOnly rows={6} value={text} autoComplete="off"
                onFocus={(e) => e.currentTarget.select()} style={{ width: '100%', fontSize: '0.875rem' }} />
    </label>
  );
}

/** ผลหลังอนุมัติหรือส่งซ้ำ — ลิงก์อยู่บนจอเสมอ ไม่ว่าจะส่ง LINE ได้หรือไม่ */
function LinkOutcome({ state, shopName, ownerEmail, opened }: {
  state: RequestResult; shopName: string; ownerEmail: string; opened: boolean;
}) {
  const to = state.email ?? ownerEmail;
  const head = opened ? `เปิดอู่ ${shopName} แล้ว — ` : 'ออกลิงก์ใหม่แล้ว — ';
  const note = state.line === 'sent'
    ? `${head}ส่งลิงก์ตั้งรหัสผ่านให้ผู้สมัครทาง LINE แล้ว · ลิงก์เดียวกันอยู่ด้านล่างเผื่อต้องส่งทางอื่น`
    : `${head}${state.line ? LINE_WHY[state.line] : 'ยังไม่ได้ส่งทาง LINE'}${state.lineError ? ` (${state.lineError})` : ''}`
      + ` · ส่งลิงก์นี้ให้ ${to} เองเพื่อตั้งรหัสผ่าน (ใช้ได้ครั้งเดียว ภายใน 7 วัน)`;
  return (
    <div data-testid="request-outcome">
      <LinkBox link={state.link!} note={note} />
      {state.line !== 'sent' && state.message ? <CopyMessage text={state.message} /> : null}
    </div>
  );
}

/** ใบที่อนุมัติแล้ว — สถานะการส่ง LINE และปุ่มส่งซ้ำ (ออกลิงก์ใหม่ทุกครั้ง เพราะลิงก์เดิมไม่ถูกเก็บ) */
function ResendLink({ id, shopName, ownerEmail, line }: {
  id: string; shopName: string; ownerEmail: string; line: LineState;
}) {
  const [state, action] = useActionState<RequestResult, FormData>(resendRequestLinkAction, {});
  if (state.ok && state.link) {
    return <div style={{ marginTop: 12 }}><LinkOutcome state={state} shopName={shopName} ownerEmail={ownerEmail} opened={false} /></div>;
  }
  const status = !line.linked ? 'ผู้สมัครยังไม่ได้ส่งรหัสเข้า LINE'
    : line.notifiedAt ? `ส่งลิงก์ทาง LINE แล้วเมื่อ ${line.notifiedAt}`
    : `ผูก LINE แล้ว แต่ยังไม่ได้ส่งลิงก์${line.notifyError ? ` — ${line.notifyError}` : ''}`;
  return (
    <form autoComplete="off" action={action} style={{ marginTop: 12 }}>
      <input type="hidden" name="id" value={id} />
      <div data-testid="request-line" style={{ fontSize: '0.875rem', marginBottom: 8 }}>LINE: {status}</div>
      {state.error ? <div className="err" style={{ marginBottom: 8 }}>{state.error}</div> : null}
      {line.linked ? (
        <>
          <Submit label="ออกลิงก์ใหม่และส่งทาง LINE" busy="กำลังส่ง…" tone="primary" />
          <div className="subtle" style={{ marginTop: 6, fontSize: 12.5 }}>
            ลิงก์ตั้งรหัสผ่านเดิมที่ยังไม่ได้ใช้จะถูกยกเลิก
            {line.configured ? '' : ' · เซิร์ฟเวอร์ยังไม่ได้ตั้งค่า LINE — จะได้ลิงก์ไว้ส่งเอง'}
          </div>
        </>
      ) : null}
    </form>
  );
}

/**
 * อนุมัติ / ปฏิเสธ — ต้องเลือกก่อนว่าจะทำอะไร แล้วยืนยันอีกชั้น (ผู้ใช้เลือก 25 พ.ย. 2569)
 * อนุมัติแล้วเปิดอู่ทันทีและย้อนไม่ได้ ปุ่มสองปุ่มวางติดกันกดพลาดง่ายเกินไป
 */
export function DecideForm({ id, shopName, amount, trialDays, ownerEmail, decided, line }: {
  /** amount null + trialDays = ใบทดลองใช้ (047) — ไม่มีการโอนให้ตรวจ */
  id: string; shopName: string; amount: string | null; trialDays?: number | null; ownerEmail: string; line: LineState;
  /** null = ยังรอตรวจ */
  decided: { approved: boolean; by: string; at: string; reason: string | null; tenantId: string | null } | null;
}) {
  const [mode, setMode] = useState<'' | 'approve' | 'reject'>('');
  const [reason, setReason] = useState('');
  const [state, action] = useActionState<RequestResult, FormData>(decideRequestAction, {});

  if (state.ok) {
    if (state.link) return <LinkOutcome state={state} shopName={shopName} ownerEmail={ownerEmail} opened />;
    return (
      <div data-testid="request-outcome">
        <div className="ok-msg" style={{ marginBottom: 14 }}>
          {state.line === 'sent'
            ? 'ปฏิเสธแล้ว — แจ้งผู้สมัครพร้อมเหตุผลทาง LINE แล้ว · โอนเงินคืนถ้ามีการโอนเข้ามา'
            : 'ปฏิเสธแล้ว — แจ้งลูกค้าพร้อมเหตุผล และโอนเงินคืนถ้ามีการโอนเข้ามา'}
          {state.line && state.line !== 'sent' && state.line !== 'unlinked'
            ? <div style={{ marginTop: 6 }}>{LINE_WHY[state.line]}{state.lineError ? ` (${state.lineError})` : ''}</div>
            : null}
        </div>
        {state.line !== 'sent' && state.message ? <CopyMessage text={state.message} /> : null}
      </div>
    );
  }

  if (decided) {
    return (
      <div>
        <b style={{ color: decided.approved ? 'var(--ok)' : 'var(--due)' }}>
          {decided.approved ? 'อนุมัติแล้ว' : 'ปฏิเสธแล้ว'}
        </b>
        {' '}โดย {decided.by} เมื่อ {decided.at}
        {decided.reason ? <div style={{ marginTop: 6 }}>เหตุผล: {decided.reason}</div> : null}
        {decided.approved && decided.tenantId ? (
          <div style={{ marginTop: 10 }}>
            <Link className="btn" href={`/ops/shop/${decided.tenantId}`}>เปิดหน้าอู่</Link>
            <div className="subtle" style={{ marginTop: 6, fontSize: 12.5 }}>
              ลิงก์ตั้งรหัสผ่านแสดงได้ครั้งเดียวตอนอนุมัติ — ถ้าหาย ออกใหม่ได้ที่หน้าอู่
            </div>
            <ResendLink id={id} shopName={shopName} ownerEmail={ownerEmail} line={line} />
          </div>
        ) : null}
      </div>
    );
  }

  return (
    <form autoComplete="off" action={action}>
      <input type="hidden" name="id" value={id} />
      <input type="hidden" name="decision" value={mode} />
      {state.error ? <div className="err" style={{ marginBottom: 10 }}>{state.error}</div> : null}

      {mode === '' ? (
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" className="btn primary" onClick={() => setMode('approve')}>อนุมัติ…</button>
          <button type="button" className="btn danger" onClick={() => setMode('reject')}>ปฏิเสธ…</button>
        </div>
      ) : null}

      {mode === 'approve' ? (
        <div>
          <label style={{ display: 'flex', gap: 8, alignItems: 'flex-start', marginBottom: 12 }}>
            <input type="checkbox" name="checked" style={{ marginTop: 4 }} />
            {amount === null
              ? <span>ตรวจข้อมูลผู้สมัครแล้ว (ชื่อร้าน ผู้ติดต่อ เบอร์โทร) ยืนยันเปิดให้<b>ทดลองใช้ฟรี {trialDays} วัน</b></span>
              : <span>ตรวจแล้วว่ายอด <b>{amount} บาท</b> เข้าบัญชีธนาคารจริง (ดูในแอปธนาคาร ไม่ใช่ดูจากสลิป)</span>}
          </label>
          <div className="note" style={{ marginBottom: 12 }}>
            กดแล้วจะ <b>เปิดอู่ {shopName}</b> · ตั้งค่าร้านตามใบสมัคร ·{' '}
            {amount === null ? <>ทดลองใช้ {trialDays} วันนับจากวันนี้ (ไม่บันทึกลิขสิทธิ์) ·</> : <>บันทึกลิขสิทธิ์ 1 ปี ·</>}
            ออกลิงก์ตั้งรหัสผ่านให้ {ownerEmail}
            {line.linked && line.configured ? <> · <b>ส่งลิงก์ให้ผู้สมัครทาง LINE ทันที</b></> : null}
            {' '}— ทั้งหมดย้อนกลับไม่ได้
          </div>
          <div style={{ display: 'flex', gap: 8 }}>
            <Submit label="ยืนยันอนุมัติและเปิดอู่" busy="กำลังเปิดอู่…" tone="primary" />
            <button type="button" className="btn" onClick={() => setMode('')}>ยกเลิก</button>
          </div>
        </div>
      ) : null}

      {mode === 'reject' ? (
        <div>
          <div style={{ fontSize: 13, color: 'var(--ink-3)', marginBottom: 6 }}>
            เหตุผล — ข้อความนี้แจ้งถึงลูกค้า{line.linked && line.configured ? ' (ระบบส่งทาง LINE ให้ทันทีที่กดยืนยัน)' : ''}
          </div>
          {REJECT_REASONS.map((r) => (
            <label key={r} style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
              <input type="radio" name="reason" value={r} checked={reason === r} onChange={() => setReason(r)} />
              <span>{r}</span>
            </label>
          ))}
          <label style={{ display: 'flex', gap: 8, marginBottom: 6 }}>
            <input type="radio" name="reason" value="other" checked={reason === 'other'} onChange={() => setReason('other')} />
            <span>อื่น ๆ</span>
          </label>
          {reason === 'other' ? (
            <input className="in" name="reasonText" maxLength={200} autoComplete="off" style={{ width: '100%', marginBottom: 10 }}
                   placeholder="พิมพ์เหตุผล" aria-label="เหตุผลอื่น" />
          ) : null}
          <div style={{ display: 'flex', gap: 8, marginTop: 6 }}>
            <Submit label="ยืนยันปฏิเสธ" busy="กำลังบันทึก…" tone="danger" />
            <button type="button" className="btn" onClick={() => setMode('')}>ยกเลิก</button>
          </div>
        </div>
      ) : null}
    </form>
  );
}
