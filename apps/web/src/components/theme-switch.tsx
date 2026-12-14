'use client';

import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { readPref, setPref, type ThemePref } from './theme';

const OPTIONS: { key: ThemePref; label: string }[] = [
  { key: 'light', label: 'สว่าง' },
  { key: 'dark', label: 'มืด' },
  { key: 'system', label: 'ตามระบบ' },
];

const LABEL: Record<ThemePref, string> = { light: 'สว่าง', dark: 'มืด', system: 'ตามระบบ' };

/** ไอคอนวาดด้วยเส้นสีตามตัวหนังสือ (currentColor) — เข้ากับทั้งแถบเขียวและพื้นการ์ด */
function ThemeIcon({ pref, size = 18 }: { pref: ThemePref; size?: number }) {
  const common = {
    width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor',
    strokeWidth: 2, strokeLinecap: 'round' as const, strokeLinejoin: 'round' as const, 'aria-hidden': true,
  };
  if (pref === 'light') {
    return (
      <svg {...common}>
        <circle cx="12" cy="12" r="4.2" />
        <path d="M12 2.5v2.2M12 19.3v2.2M2.5 12h2.2M19.3 12h2.2M5.3 5.3l1.6 1.6M17.1 17.1l1.6 1.6M5.3 18.7l1.6-1.6M17.1 6.9l1.6-1.6" />
      </svg>
    );
  }
  if (pref === 'dark') {
    return <svg {...common}><path d="M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.6 8.6 0 1 0 11.1 11.1z" /></svg>;
  }
  return (
    <svg {...common}>
      <circle cx="12" cy="12" r="8.6" />
      <path d="M12 3.4v17.2A8.6 8.6 0 0 0 12 3.4z" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** ค่าที่เลือกไว้ — เริ่มที่ "ตามระบบ" ตอนเรนเดอร์ฝั่งเซิร์ฟเวอร์ แล้วอ่านค่าจริงหลังโหลด (ไม่ให้ hydrate ไม่ตรง) */
function usePref(): [ThemePref, (p: ThemePref) => void] {
  const [pref, set] = useState<ThemePref>('system');
  useEffect(() => { set(readPref()); }, []);
  return [pref, (p) => { setPref(p); set(p); }];
}

/**
 * ปุ่มสลับธีมบนแถบเมนูบน (เดสก์ท็อป) — ไอคอนเดียว กดแล้วเปิดเมนูเล็กให้เลือกสามแบบ
 * ปุ่มกว้างเท่าเป้ากด 44px พอดี แถบเมนูที่ 1280px เหลือที่ไม่มาก (ดูคอมเมนต์ใน menu-bar.tsx)
 *
 * **เมนูเล็ก portal ไปที่ <body>** — แถบเมนูเป็น sticky z-index ชั้น nav ทุกอย่างข้างในจึงอยู่ใต้
 * หัวหน้า (ชั้น header) เสมอ ไม่ว่าจะตั้ง z-index เท่าไร เดิมวางไว้ในแถบแล้วเมนูย่อยในหัวหน้าทับจนกดไม่ได้
 * (e2e dark-theme.spec จับได้) — วางตำแหน่งแบบ fixed ใต้ปุ่ม ปิดเองเมื่อเลื่อนหน้าหรือย่อขยายจอ
 */
export function ThemeMenu() {
  const [pref, choose] = usePref();
  const [at, setAt] = useState<{ top: number; right: number } | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  const open = at !== null;

  const toggle = () => {
    if (open || !btn.current) { setAt(null); return; }
    const r = btn.current.getBoundingClientRect();
    setAt({ top: r.bottom + 6, right: window.innerWidth - r.right });
  };

  useEffect(() => {
    if (!open) return;
    const close = () => setAt(null);
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!pop.current?.contains(t) && !btn.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { close(); btn.current?.focus(); } };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    pop.current?.querySelector<HTMLButtonElement>('[aria-checked="true"]')?.focus();
    return () => {
      document.removeEventListener('pointerdown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  return (
    <div className="theme-menu">
      <button ref={btn} type="button" className="theme-btn" onClick={toggle}
              aria-haspopup="menu" aria-expanded={open}
              title={`ธีม: ${LABEL[pref]}`} aria-label={`ธีม: ${LABEL[pref]}`}>
        <ThemeIcon pref={pref} />
      </button>
      {at ? createPortal(
        <div className="theme-pop" role="menu" aria-label="ธีม" ref={pop} style={{ top: at.top, right: at.right }}>
          {OPTIONS.map((o) => (
            <button key={o.key} type="button" role="menuitemradio" aria-checked={pref === o.key}
                    onClick={() => { choose(o.key); setAt(null); btn.current?.focus(); }}>
              <ThemeIcon pref={o.key} size={16} />
              <span>{o.label}</span>
            </button>
          ))}
        </div>,
        document.body,
      ) : null}
    </div>
  );
}

/** แถบปุ่มสามปุ่มต่อกันในลิ้นชักเมนู (มือถือ/แท็บเล็ต) — แบบเดียวกับแถบช่วงวันที่ */
export function ThemeSeg() {
  const [pref, choose] = usePref();
  return (
    <div className="theme-seg" role="radiogroup" aria-label="ธีม">
      {OPTIONS.map((o) => (
        <button key={o.key} type="button" role="radio" aria-checked={pref === o.key}
                onClick={() => choose(o.key)}>
          <ThemeIcon pref={o.key} size={16} />
          <span>{o.label}</span>
        </button>
      ))}
    </div>
  );
}
