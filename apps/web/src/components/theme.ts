/**
 * ธีมสว่าง / มืด (PLAN-dark-theme-2569-12-14.md)
 *
 * ผู้ใช้เลือกได้สามแบบ: สว่าง · มืด · ตามระบบ (ค่าเริ่มต้น)
 * จำไว้ใน localStorage ของเครื่อง — ไม่แตะฐานข้อมูล เครื่องที่ร้านกับมือถือเจ้าของตั้งต่างกันได้
 *
 * ผลลัพธ์คือ <html data-theme="light|dark"> เสมอ (แปลงค่า "ตามระบบ" เป็นสว่าง/มืดแล้ว)
 * CSS จึงมีทางเดียว — ไม่ต้องเขียนชุดสีซ้ำใน @media (prefers-color-scheme)
 */
export type ThemePref = 'light' | 'dark' | 'system';

export const THEME_KEY = 'dgl-theme';

/** พื้นแถบสถานะ/แถบที่อยู่บนมือถือในโหมดมืด — ธีมสว่างไม่ใส่ (คงหน้าตาเดิมของเบราว์เซอร์) */
export const DARK_THEME_COLOR = '#0E1411';

/**
 * สคริปต์ที่รันใน <head> ก่อนเบราว์เซอร์วาดหน้าแรก — ไม่งั้นเปิดหน้าในโหมดมืดจะเห็นจอขาวกะพริบ
 *
 * เขียนเป็นสตริงเพราะต้องรันก่อน React โหลด (CSP ของเราอนุญาตสคริปต์ในหน้าอยู่แล้ว — next.config.ts)
 * ฝาก window.__dglTheme ไว้ให้ปุ่มสลับธีมเรียกใช้ จะได้มีโค้ดตัดสินธีมที่เดียว
 * ฟังการเปลี่ยนโหมดของเครื่องด้วย — ตั้ง "ตามระบบ" แล้วเครื่องสลับมืดตอนค่ำ หน้าที่เปิดอยู่เปลี่ยนตามทันที
 */
export const THEME_SCRIPT = `(function(){
var K=${JSON.stringify(THEME_KEY)},C=${JSON.stringify(DARK_THEME_COLOR)},d=document.documentElement;
var q=window.matchMedia?window.matchMedia('(prefers-color-scheme: dark)'):null;
function pref(){try{var p=localStorage.getItem(K);return p==='light'||p==='dark'?p:'system';}catch(e){return 'system';}}
function apply(p){
  if(p===undefined)p=pref();
  var t=p==='dark'||(p==='system'&&q&&q.matches)?'dark':'light';
  d.setAttribute('data-theme',t);d.setAttribute('data-theme-pref',p);
  var m=document.querySelector('meta[name="theme-color"]');
  if(t==='dark'){if(!m){m=document.createElement('meta');m.name='theme-color';document.head.appendChild(m);}m.content=C;}
  else if(m)m.parentNode.removeChild(m);
  return t;
}
window.__dglTheme=function(p){try{if(p==='system')localStorage.removeItem(K);else localStorage.setItem(K,p);}catch(e){}return apply(p);};
apply();
if(q){var f=function(){if(pref()==='system')apply('system');};if(q.addEventListener)q.addEventListener('change',f);else if(q.addListener)q.addListener(f);}
})();`;

declare global {
  interface Window { __dglTheme?: (p: ThemePref) => 'light' | 'dark'; }
}

/** ค่าที่ผู้ใช้เลือกไว้ — อ่านจากแอตทริบิวต์ที่สคริปต์ตั้งไว้ (ตรงกับ localStorage เสมอ) */
export function readPref(): ThemePref {
  const p = typeof document === 'undefined' ? null : document.documentElement.getAttribute('data-theme-pref');
  return p === 'light' || p === 'dark' ? p : 'system';
}

export function setPref(p: ThemePref) {
  window.__dglTheme?.(p);
}
