'use client';

import { useEffect } from 'react';

/**
 * ถามยืนยันเลขไมล์ก่อนเปิดแผงบันทึก (12 ธ.ค. 2569) — "ใช้เลขไมล์เดิมถูกต้องหรือไม่" [ยืนยัน] [แก้ไข]
 *
 * ขึ้นเมื่อเลขไมล์เท่ากับครั้งก่อนของรถคันนี้ หรือยังไม่ได้กรอกทั้งที่รถเคยเข้ามาแล้ว (lib/mileage-core.ts)
 * ยืนยัน = ไปแผงยืนยันการบันทึกตามปกติ · แก้ไข = ปิดแล้วพาไปช่องเลขไมล์ · Esc หรือกดฉากหลัง = แก้ไข
 */
export function MileageAsk({ ask, onConfirm, onEdit }: {
  ask: { title: string; detail: string } | null;
  onConfirm: () => void;
  onEdit: () => void;
}) {
  useEffect(() => {
    if (!ask) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onEdit(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ask, onEdit]);

  if (!ask) return null;
  return (
    <>
      <button className="scrim" type="button" aria-label="ปิดแล้วแก้ไขเลขไมล์" onClick={onEdit} />
      <div className="km-ask" role="alertdialog" aria-modal="true" aria-labelledby="km-ask-title" aria-describedby="km-ask-detail">
        <b id="km-ask-title">{ask.title}</b>
        <p id="km-ask-detail">{ask.detail}</p>
        <div className="km-ask-btns">
          <button className="btn amber" type="button" onClick={onEdit}>แก้ไข</button>
          {/* eslint-disable-next-line jsx-a11y/no-autofocus */}
          <button className="btn primary" type="button" autoFocus onClick={onConfirm}>ยืนยัน</button>
        </div>
      </div>
    </>
  );
}
