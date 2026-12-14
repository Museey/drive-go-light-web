/**
 * ฟอร์มเอกสารขายแบบใหม่ (13 ก.ย. 69) — โครงที่ตกลงกับผู้ใช้ ต้องไม่หลุดไปเงียบ ๆ
 * อ่านโค้ดจริง (ชุดนี้ไม่มีตัวเรนเดอร์ React)
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const src = readFileSync(resolve(here, '../src/app/income/doc-editor.tsx'), 'utf8');
const confirm = readFileSync(resolve(here, '../src/components/confirm-save.tsx'), 'utf8');
const css = readFileSync(resolve(here, '../src/app/globals.css'), 'utf8');

describe('โครงฟอร์ม', () => {
  it('หัวและท้ายเอกสารเป็นสองคอลัมน์ (.docgrid) และมี CSS รองรับ', () => {
    expect((src.match(/className="docgrid"/g) ?? []).length).toBeGreaterThanOrEqual(2);
    expect(css).toMatch(/\.docgrid \{ display: grid/);
  });
  it('ใบเสนอราคายังมี "อาการที่แจ้ง" และ "อาการที่พบ"', () => {
    expect(src).toContain('อาการที่แจ้ง');
    expect(src).toContain('อาการที่พบ');
    expect(src).toMatch(/\(\['complaints', 'findings'\] as const\)/);
  });
  it('ตารางเปิดมามี 5 บรรทัดว่าง และเติมกลับเมื่อลบจนต่ำกว่า', () => {
    expect(src).toContain('const MIN_ROWS = 5;');
    expect(src).toMatch(/removeRow = .*padRows\(/s);
  });
  it('ค้นหาสินค้าในบรรทัด — ผลเป็นแถวใต้บรรทัด ราว 5 แถว ไม่ลอย', () => {
    expect(src).toContain('className="hitrow"');
    expect(src).toMatch(/hitrow[\s\S]*?className="tablewrap hits5"/);
    expect(src).not.toMatch(/position:\s*'?absolute'?/);
  });
  it('มีคอลัมน์ส่วนลด % รายบรรทัด และส่วนลดท้ายบิลสลับ %/บาท', () => {
    expect(src).toContain('ส่วนลด %');
    expect(src).toContain('className="pctswitch"');
    expect(src).toMatch(/set\('discountMode', m\)/);
  });
  it('ยิงบาร์โค้ดได้ทุกชนิดเอกสาร (ScanBox ไม่ถูกจำกัดด้วยชนิด)', () => {
    expect(src).toContain('<ScanBox onScan={onScan} />');
    expect(src).not.toMatch(/\{!isQuote \? \(\s*<ScanBox/);
  });
  it('บรรทัดว่างไม่ถูกส่งไปบันทึก', () => {
    /* stripRowKeys ตัดกุญแจประจำบรรทัดที่มีไว้ให้หน้าจอใช้ออก — ของที่ส่งยังเป็นเฉพาะบรรทัดจริง (lib/row-key.ts) */
    expect(src).toMatch(/JSON\.stringify\(\{ \.\.\.doc, vatMode, items: stripRowKeys\(realItems\), saveAsCustomer: willSaveCust \}\)/);
  });
  it('ส่งโหมดภาษีตัวเดียวกับที่ใช้คิดยอดบนจอ — ไม่ใช่ค่าดิบในฟอร์มที่อาจใช้ไม่ได้แล้ว', () => {
    /* ค่าดิบค้างได้ เช่นเลือกใบต้นทางแล้วเปลี่ยนใบ · ร้านที่ไม่จด VAT เซิร์ฟเวอร์ปฏิเสธค่าที่ใช้ไม่ได้ (sales.ts) */
    expect(src).toMatch(/const vatMode: VatMode = vatOptions\.includes\(doc\.vatMode\) \? doc\.vatMode : vatOptions\[0\]!/);
    expect(src).toMatch(/recTotals\(\s*\{ items: coreItems, discount: effDiscount, vatMode,/);
  });
});

describe('แผงยืนยันบันทึก "ตรวจสอบถูกต้องแล้ว:"', () => {
  it('ปุ่มบันทึกในฟอร์มเป็น type=button เปิดแผง · ปุ่ม submit จริงอยู่ในแผง', () => {
    /* ปุ่มบันทึกเป็น type=button ที่ตรวจเงื่อนไขก่อนแล้วค่อยเปิดแผง (tryConfirm → setConfirm(true)) */
    expect(src).toMatch(/type="button" onClick=\{\(\) => \{ setPrintAfter\(false\); void tryConfirm\(\); \}\}/);
    /* ปุ่มพิมพ์เอกสาร (อำพัน) อยู่ข้างปุ่มบันทึก */
    expect(src).toMatch(/className="btn amber"[^>]*>🖨 พิมพ์เอกสาร/);
    /* ตรวจเงื่อนไข → ตรวจเลขไมล์เทียบประวัติรถ (12 ธ.ค. 2569 · ถามยืนยันถ้าเท่าเดิม) → เปิดแผง */
    expect(src).toMatch(/if \(bad\) return;/);
    expect(src).toMatch(/if \(q\) \{ setKmAsk\(q\); return; \}\s+setConfirm\(true\)/);
    expect(src).toContain('<ConfirmSave');
    expect(confirm).toContain('ตรวจสอบถูกต้องแล้ว:');
    expect(confirm).toMatch(/className="btn ok" type="submit"/);
    expect(confirm).toMatch(/className="btn amber" type="button"/);
  });
  it('Enter ในช่องกรอกไม่ส่งฟอร์มข้ามแผง', () => {
    expect(src).toMatch(/e\.key === 'Enter' && el\.tagName === 'INPUT'\) e\.preventDefault\(\)/);
  });
  it('แผงอยู่ชั้นลิ้นชัก มีฉากหลังกดปิด และสีปุ่มตามที่ขอ (เขียว/อำพัน)', () => {
    expect(css).toMatch(/\.confirm \{[^}]*z-index: var\(--z-drawer\)/);
    expect(confirm).toContain('className="scrim"');
    /* --ok-fill = --ok ในธีมสว่าง · ธีมมืดแยกสีพื้นปุ่มกับสีตัวหนังสือ (PLAN-dark-theme-2569-12-14.md) */
    expect(css).toMatch(/\.btn\.ok \{[^}]*background: var\(--ok-fill\)/);
    expect(css).toMatch(/\.btn\.amber \{[^}]*background: var\(--accent\)/);
  });
});
