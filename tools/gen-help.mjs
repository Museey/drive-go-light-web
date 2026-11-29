#!/usr/bin/env node
/**
 * รวมคู่มือ docs/help/NN-*.md กับบุคลิกของน้องไลท์ (docs/help/persona.md) เป็นโมดูล TypeScript
 *
 * ฝังตอน build แทนการอ่านไฟล์ตอน runtime — เหตุผลเดียวกับ gen-migrations.mjs (cwd และการคัดลอกโฟลเดอร์ตอน deploy
 * ต่างกันไปตามแพลตฟอร์ม) และทำให้คู่มือที่ส่งให้ Claude **เหมือนกันทุกคำขอ** ซึ่งจำเป็นต่อ prompt caching
 * มีเทสต์จับว่าลืมสร้างใหม่หลังแก้คู่มือ (help-core.test.ts)
 *
 *   node tools/gen-help.mjs
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const HELP = resolve(ROOT, 'docs/help');
const OUT = resolve(ROOT, 'apps/web/src/lib/help-knowledge.generated.ts');

/** บรรทัด <!-- ที่มา: … --> เป็นของคนตรวจคู่มือ ไม่ส่งให้ Claude (README ของคู่มือบอกไว้) */
export function manualText(dir = HELP) {
  return readdirSync(dir)
    .filter((f) => /^\d\d-.*\.md$/.test(f))
    .sort()
    .map((f) => readFileSync(resolve(dir, f), 'utf8')
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/[ \t]+$/gm, '')
      .replace(/\n{3,}/g, '\n\n')
      .trim())
    .join('\n\n');
}

/** ส่วนใต้เส้น --- บรรทัดแรกของ persona.md — ส่วนบนเป็นหมายเหตุสำหรับทีม */
export function personaText(dir = HELP) {
  const md = readFileSync(resolve(dir, 'persona.md'), 'utf8');
  const at = md.search(/^---[ \t]*$/m);
  if (at < 0) throw new Error('docs/help/persona.md ต้องมีเส้น --- คั่นหมายเหตุของทีมกับคำสั่งของน้องไลท์');
  return md.slice(at).replace(/^---[ \t]*\n/, '').replace(/[ \t]+$/gm, '').trim();
}

export function generated(dir = HELP) {
  return `/* สร้างอัตโนมัติจาก docs/help — ห้ามแก้ด้วยมือ
   สร้างใหม่ด้วย: node tools/gen-help.mjs
   มีเทสต์ตรวจว่าตรงกับไฟล์จริง (help-core.test.ts) */

export const HELP_PERSONA: string = ${JSON.stringify(personaText(dir))};

export const HELP_MANUAL: string = ${JSON.stringify(manualText(dir))};
`;
}

if (/gen-help\.mjs$/.test(process.argv[1] ?? '')) {
  const text = generated();
  writeFileSync(OUT, text, 'utf8');
  console.log(`เขียน ${OUT}\nบุคลิก ${personaText().length.toLocaleString()} ตัวอักษร · คู่มือ ${manualText().length.toLocaleString()} ตัวอักษร`);
}
