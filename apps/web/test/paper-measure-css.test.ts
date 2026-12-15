/**
 * วัดแผ่นเอกสารบนมือถือ (15 ธ.ค. 2569) — doc-sheets.tsx · useFitPages ใส่คลาส paper-measure ที่ html ชั่วขณะ
 * แล้ววัดความสูงแผ่น จอแคบกว่า 768 ไม่เข้ากฎ @media … (min-width: 768px) ของกระดาษ ผังจึงต่างจากตอนพิมพ์
 * globals.css จึงมี "กฎคู่" :where(html.paper-measure) <ตัวเลือกเดิม> ต่อท้ายทุกบล็อก ค่าเดียวกันทุกข้อ
 *
 * พังแบบเงียบถ้าใครแก้กฎในบล็อก @media แล้วลืมกฎคู่: บนคอมยังถูก แต่มือถือแบ่งหน้าผิด (ล้นหรือเสียหน้า)
 * เทสต์นี้ตรวจว่ากฎ .paper ทุกข้อในบล็อก 768 มีกฎคู่ค่าตรงกัน วางต่อจากบล็อกทันที
 * (ต่อทันที = ลำดับในไฟล์เท่ากฎต้นทาง · :where ไม่เพิ่มความเจาะจง → ใครทับใครเหมือนจอกว้างทุกข้อ)
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const code = readFileSync(resolve(here, '../src/app/globals.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

const PREFIX = ':where(html.paper-measure) ';
type Rule = { sel: string[]; decl: string };

const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
const sels = (s: string) => norm(s).split(/\s*,\s*/);
const decls = (s: string) => s.split(';').map(norm).filter(Boolean).map((d) => d.replace(/\s*:\s*/, ': ')).sort().join('; ');

/** ตำแหน่งปีกกาปิดที่คู่กับปีกกาเปิดที่ i */
function close(i: number): number {
  let depth = 0;
  for (let k = i; k < code.length; k++) {
    if (code[k] === '{') depth++;
    else if (code[k] === '}' && --depth === 0) return k;
  }
  throw new Error('ปีกกาไม่ครบ');
}

/** กฎธรรมดาที่อยู่ติดกันเริ่มจาก pos (หยุดที่ @ หรือปีกกาปิดของบล็อกแม่) */
function rulesFrom(pos: number, end: number): Rule[] {
  const out: Rule[] = [];
  const re = /\s*([^{}@]+)\{([^{}]*)\}/y;
  re.lastIndex = pos;
  for (let m = re.exec(code); m && re.lastIndex <= end; m = re.exec(code)) out.push({ sel: sels(m[1]), decl: decls(m[2]) });
  return out;
}

const blocks = [...code.matchAll(/@media([^{]*\(min-width:\s*768px\)[^{]*)\{/g)].map((m) => {
  const open = m.index! + m[0].length - 1;
  const end = close(open);
  return {
    params: norm(m[1]),
    inner: rulesFrom(open + 1, end).filter((r) => r.sel.some((s) => s.includes('.paper'))),
    after: rulesFrom(end + 1, code.length).filter((r) => r.sel.every((s) => s.startsWith(PREFIX))),
  };
}).filter((b) => b.inner.length);

describe('กฎคู่สำหรับวัดแผ่นบนมือถือ', () => {
  it('พบบล็อก 768 ที่มีกฎของกระดาษ', () => {
    expect(blocks.length).toBeGreaterThanOrEqual(5);
  });

  it('กฎ .paper ทุกข้อในบล็อก 768 มีกฎคู่ค่าตรงกันต่อท้ายบล็อก', () => {
    const missing: string[] = [];
    for (const b of blocks) {
      for (const r of b.inner) {
        const want = r.sel.map((s) => PREFIX + s).join(', ');
        const twin = b.after.find((a) => a.sel.join(', ') === want);
        if (!twin) missing.push(`@media ${b.params} · ${r.sel.join(', ')} — ไม่มีกฎคู่`);
        else if (twin.decl !== r.decl) missing.push(`@media ${b.params} · ${r.sel.join(', ')} — ค่าไม่ตรง: "${r.decl}" ≠ "${twin.decl}"`);
      }
    }
    expect(missing).toEqual([]);
  });

  it('ไม่มีกฎคู่เกิน (กฎต้นทางถูกลบแล้วแต่กฎคู่ยังอยู่)', () => {
    const extra: string[] = [];
    for (const b of blocks) {
      const want = new Set(b.inner.map((r) => r.sel.map((s) => PREFIX + s).join(', ')));
      for (const a of b.after) if (!want.has(a.sel.join(', '))) extra.push(a.sel.join(', '));
    }
    expect(extra).toEqual([]);
  });

  it('แผ่นที่วัดกว้าง A4 แม้จอแคบ (กฎฐานจอแคบตั้ง max-width: 100%)', () => {
    /* เอกสารขาย/ซื้อ (.doc2) และใบวางบิล (.bn2 · 15 ธ.ค. 2569 วัดแผ่นจริงด้วย) ใช้กฎเดียวกัน */
    for (const sheet of ['doc2', 'bn2']) {
      expect(code).toMatch(new RegExp(`html\\.paper-measure \\.printview \\.paper\\.${sheet}[^{]*\\{[^}]*max-width: none[^}]*min-height: 296\\.5mm`));
    }
  });
});
