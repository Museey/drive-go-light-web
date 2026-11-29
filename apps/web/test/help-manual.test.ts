/**
 * คู่มือของผู้ช่วยตอบคำถาม (docs/help · PLAN-help-chat-2569-11-29.md)
 *
 * ผู้ช่วยตอบได้เท่าที่คู่มือเขียน และตอบผิดตามคู่มือ — เทสต์นี้จับสองอย่างที่ตรวจด้วยเครื่องได้
 *   1. เมนูในผัง (menu-map.ts) ที่คู่มือไม่ได้พูดถึง — เพิ่มเมนูใหม่แล้วลืมเขียนคู่มือ
 *   2. ชื่อปุ่มหรือข้อความในเครื่องหมายคำพูดที่ **ไม่มีอยู่ในโค้ด** — เขียนจากความจำ หรือหน้าจอเปลี่ยนแล้วคู่มือไม่ได้แก้ตาม
 * สิ่งที่เครื่องตรวจไม่ได้ (ลำดับขั้นถูกไหม อธิบายเข้าใจไหม) ต้องให้คนตรวจและชุดคำถามทดสอบ
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { BLANK_FORM, MENU } from '../src/components/menu-map';

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, '../../..');
const helpDir = join(root, 'docs/help');

const files = readdirSync(helpDir).filter((f) => /^\d\d-.*\.md$/.test(f)).sort();
const text = Object.fromEntries(files.map((f) => [f, readFileSync(join(helpDir, f), 'utf8')]));
const all = Object.values(text).join('\n');
/** เนื้อหาที่ผู้ช่วยอ่าน — ไม่รวมบรรทัดที่มา */
const body = all.replace(/<!--[\s\S]*?-->/g, '');

/** ทุกไฟล์ซอร์สที่ข้อความบนจอมาจากได้ */
function sources(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name.startsWith('.')) continue;
    const p = join(dir, name);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (/\.(tsx?|css)$/.test(name) && !/\.test\.ts$/.test(name)) out.push(p);
  }
  return out;
}
const code = [join(root, 'apps/web/src'), join(root, 'packages/core/src')]
  .flatMap((d) => sources(d)).map((p) => readFileSync(p, 'utf8')).join('\n');

describe('คู่มือของผู้ช่วยตอบคำถาม', () => {
  it('มีไฟล์ครบตามรายการใน README', () => {
    const listed = [...readFileSync(join(helpDir, 'README.md'), 'utf8').matchAll(/`(\d\d-[a-z-]+\.md)`/g)].map((m) => m[1]);
    expect(listed.length).toBeGreaterThan(5);
    expect(files).toEqual([...new Set(listed)].sort());
    for (const f of files) expect(text[f]!.trim().length, f).toBeGreaterThan(500);
  });

  it('ทุกเมนู เมนูย่อย และการ์ดสร้างในผัง ถูกพูดถึงในคู่มือด้วยเลขกำกับและชื่อตรงตัว', () => {
    const entries = [...MENU, BLANK_FORM].flatMap((m) => [
      { no: m.no, label: m.label },
      ...(m.subs ?? []).map((s) => ({ no: s.no, label: s.label })),
      ...(m.actions ?? []).map((a) => ({ no: a.no, label: a.label.replace(/^\+\s*/, '') })),
    ]);
    const missing = entries.filter((e) => !body.includes(e.no) || !body.includes(e.label))
      .map((e) => `${e.no} ${e.label}`);
    expect(missing, 'เมนูที่คู่มือยังไม่ได้เขียน หรือเขียนชื่อไม่ตรงกับผัง').toEqual([]);
  });

  it('ไฟล์ในบรรทัดที่มามีอยู่จริง', () => {
    const paths = [...all.matchAll(/<!--\s*ที่มา:([\s\S]*?)-->/g)]
      .flatMap((m) => m[1]!.split(/[·,\n]/).map((s) => s.trim()).filter(Boolean));
    expect(paths.length).toBeGreaterThan(20);
    const gone = [...new Set(paths)].filter((p) => !existsSync(join(root, p)));
    expect(gone, 'ไฟล์ที่อ้างเป็นที่มาแต่ไม่มีใน repo').toEqual([]);
  });

  it('ชื่อปุ่มและข้อความในเครื่องหมายคำพูดมีอยู่ในโค้ดจริง', () => {
    /* ข้อความใน "…" ของคู่มือคือสิ่งที่ผู้ใช้เห็นบนจอ (README ข้อ 1 และ 4) — ต้องหาเจอในซอร์สตรงตัว
       ส่วนที่มี … คือข้อความที่ระบบเติมค่าเข้าไป (ชื่อ จำนวน เลขที่) ตรวจทีละท่อนที่อยู่รอบ ๆ */
    const quoted = [...new Set([...body.matchAll(/"([^"\n]{2,120})"/g)].map((m) => m[1]!))];
    expect(quoted.length).toBeGreaterThan(50);
    const unknown = quoted.filter((q) => {
      const parts = q.split('…').map((s) => s.trim()).filter((s) => s.length >= 2);
      return !parts.every((p) => code.includes(p));
    });
    expect(unknown, 'ข้อความในคู่มือที่หาไม่เจอในโค้ด — แก้คู่มือให้ตรงกับหน้าจอ').toEqual([]);
  });

  it('เนื้อหาไม่มีชื่อไฟล์ เส้นทางของคอนโซลผู้ให้บริการ หรือศัพท์ของโปรแกรมเมอร์', () => {
    for (const bad of [/apps\/web/, /\.tsx?\b/, /\/ops\b/, /\bRLS\b/, /\btenant/i, /security definer/i]) {
      expect(body, String(bad)).not.toMatch(bad);
    }
  });

  it('ขนาดคู่มืออยู่ในงบ — ทุกคำถามจ่ายค่าอ่านคู่มือทั้งเล่ม', () => {
    /* งบ 110,000 ตัวอักษร (ราว 30,000–40,000 token) · เกินแล้วให้ตัดสิ่งที่เห็นได้เองบนจอออกก่อนขยายงบ */
    expect(body.length).toBeLessThan(110_000);
  });
});
