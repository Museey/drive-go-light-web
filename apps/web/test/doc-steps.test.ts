/** ขั้นตอน A→B→C — ขั้นปัจจุบันสีเข้ม ขั้นถัดไปอำพันกดได้ ผ่านมาแล้วมีเลขที่ (เจ๊ก ข้อ 4, 5, 7) */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { invoiceKind } from '../src/lib/sales-rules';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(resolve(here, '../src/components/doc-steps.tsx'), 'utf8');
const css = readFileSync(resolve(here, '../src/app/globals.css'), 'utf8');
const detail = readFileSync(resolve(here, '../src/app/income/[id]/page.tsx'), 'utf8');
const editor = readFileSync(resolve(here, '../src/app/income/doc-editor.tsx'), 'utf8');

describe('DocSteps', () => {
  it('สามขั้น A/B/C และ B แยก B.1/B.2', () => {
    expect(src).toContain("{ key: 'A', label: 'ใบเสนอราคา'");
    expect(src).toContain("sub: 'B.1 ใบกำกับภาษี · B.2 ใบแจ้งหนี้'");
    expect(src).toContain("{ key: 'C', label: 'ใบเสร็จรับเงิน'");
  });
  it('ขั้นถัดไปเป็นลิงก์ออกใบต่อ (IVT ถ้ายังไม่ส่งมอบ / RC ถ้าส่งมอบแล้ว)', () => {
    expect(src).toMatch(/href = `\/income\/new\?kind=\$\{i === 1 \? invoiceKind\(vatRegistered\) : 'RC'\}&from=\$\{id\}`/);
    expect(invoiceKind(true)).toBe('IVT');
  });
  it('ร้านที่ไม่จด VAT — ขั้น B พาไปใบส่งมอบไม่มี VAT เพราะออกใบกำกับภาษีไม่ได้', () => {
    expect(invoiceKind(false)).toBe('IV');
    expect(src).toContain("i === 1 && !vatRegistered ? 'ใบแจ้งหนี้ (ไม่มี VAT)'");
  });
  it('สีตามที่ตกลง: ปัจจุบันเขียวเข้ม · ถัดไปอำพัน · ผ่านแล้วขอบเขียว · พื้นขาว', () => {
    expect(css).toMatch(/\.step\.current \{ background: var\(--steel-dk\)/);
    expect(css).toMatch(/\.step\.next \{ background: var\(--accent\)/);
    expect(css).toMatch(/\.step\.done \{ border-color: var\(--ok\)/);
    /* พื้นขาวในธีมสว่าง (--card = #FFFFFF) · ธีมมืดเป็นพื้นการ์ดเข้ม (PLAN-dark-theme-2569-12-14.md) */
    expect(css).toMatch(/\.steps \{[^}]*background: var\(--card\)/);
  });
  it('ใช้ทั้งหน้าเอกสาร (รู้แม่/ลูก) และในฟอร์ม', () => {
    expect(detail).toContain('<DocSteps kind={doc.kind} id={id}');
    expect(detail).toContain('childOf(id)');
    expect(editor).toContain('<DocSteps kind={doc.kind} canContinue={false} vatRegistered={vatRegistered} />');
  });
});
