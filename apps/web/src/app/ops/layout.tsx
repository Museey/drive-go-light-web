import type { ReactNode } from 'react';

/**
 * คอนโซลผู้ให้บริการใช้ธีมสว่างเสมอ (PLAN-dark-theme-2569-12-14.md — ไม่อยู่ในขอบเขตธีมมืด)
 *
 * .light-only ทำให้กฎธีมมืดใน globals.css ไม่ทำงานทั้งหน้า (:root:not(:has(.light-only)))
 * แม้เครื่องตั้งโหมดมืดไว้ · display: contents — กล่องนี้ไม่มีผลกับผังหน้าเลย
 */
export default function OpsLayout({ children }: { children: ReactNode }) {
  return <div className="light-only" style={{ display: 'contents' }}>{children}</div>;
}
