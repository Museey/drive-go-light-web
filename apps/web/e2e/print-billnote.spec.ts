import { expect, test } from '@playwright/test';
import pg from 'pg';
import { makeSession } from './session';

/**
 * ใบวางบิลหลายหน้า (14 ธ.ค. 2569)
 * - ผู้ใช้กำหนด: ทุกหน้ามีช่องเซ็น หน้าสุดท้ายมีสรุป + เซ็น · ตารางไม่มีบรรทัดว่าง (แบบ B)
 * - เดิมแบ่งตายตัว 14/28 ใบ หน้าสุดท้ายเติมบรรทัดว่างจนครบ 28 แล้วต่อยอดรวม สูง 395 มม. พิมพ์เกินแผ่น
 *   ทุกแผ่นต้องไม่เกิน A4 และหน้า PDF ต้องเท่าจำนวนแผ่น
 *
 * เทสต์นี้สร้างใบวางบิลชั่วคราวจากใบแจ้งหนี้ที่มีอยู่ แล้วลบคืนทุกครั้ง
 */

let token: string;
test.beforeAll(async () => { token = await makeSession(); });
test.beforeEach(async ({ context }, info) => {
  test.skip(info.project.name !== 'เดสก์ท็อป', 'หน้ากระดาษ A4 ตรวจที่ขนาดเดียวพอ — เลย์เอาต์พิมพ์ไม่ขึ้นกับจอ');
  await context.addCookies([{ name: 'dgl_session', value: token, url: 'http://localhost:3100' }]);
});

async function db<T>(fn: (c: pg.Client) => Promise<T>): Promise<T> {
  const c = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await c.connect();
  try {
    const t = await c.query(`select tenant_id from users where role = 'owner' order by created_at limit 1`);
    await c.query(`select set_config('app.tenant_id', $1, false)`, [t.rows[0].tenant_id]);
    return await fn(c);
  } finally { await c.end(); }
}

const ADDRS = {
  'ที่อยู่บรรทัดเดียว': 'เลขที่ 30 ซอยกรุงเทพกรีฑา 20 แขวงทับช้าง เขตสะพานสูง กรุงเทพมหานคร 10250',
  'ที่อยู่สองบรรทัด': 'เลขที่ 30 อาคารสาทรธานี ชั้น 12 ห้อง 1205 ซอยกรุงเทพกรีฑา 20 ถนนกรุงเทพกรีฑา แขวงทับช้าง เขตสะพานสูง กรุงเทพมหานคร 10250 (ฝ่ายบัญชีเจ้าหนี้ ติดต่อคุณสมหญิง)',
};

for (const [label, addr] of Object.entries(ADDRS)) {
  for (const n of [14, 15, 40]) {
    test(`ใบวางบิล ${n} ใบ ${label}: ทุกแผ่นไม่เกิน A4 · ช่องเซ็นทุกหน้า · ยอดรวมหน้าสุดท้าย`, async ({ page }) => {
      const docs = await db((c) => c.query(
        `select id from documents d where kind in ('IV','IVT') and status <> 'void' and purged_at is null
            and not exists (select 1 from billnote_docs x where x.doc_id = d.id)
          order by doc_no limit $1`, [n])).then((r) => r.rows.map((x) => x.id as string));
      test.skip(docs.length < n, `ฐานทดสอบมีใบแจ้งหนี้ไม่ถึง ${n} ใบ`);
      const bn = await db(async (c) => {
        const id = (await c.query(
          `insert into billnotes (tenant_id, no, bill_date, due_date, party_name, party_addr_text, party_tax_id, by_whom, note, total_snapshot)
           values (current_tenant_id(), $1, current_date, current_date + 30, 'บริษัท ทดสอบ จำกัด (สำนักงานใหญ่)', $2,
                   '0105533129722', 'ผู้ทดสอบ', E'โปรดชำระภายในวันนัด\\nหากชำระแล้วโปรดแจ้งกลับ', 1000) returning id`,
          [`BNPAGE${Date.now().toString(36)}`, addr])).rows[0].id as string;
        for (const d of docs) {
          await c.query(`insert into billnote_docs (tenant_id, billnote_id, doc_id) values (current_tenant_id(), $1, $2)`, [id, d]);
        }
        return id;
      });

      try {
        await page.goto(`/income/billing/${bn}/print`);
        await page.emulateMedia({ media: 'print' });
        const sheets = await page.locator('.paper').evaluateAll((els) => els.map((el) => ({
          mm: Math.round(el.getBoundingClientRect().height * 25.4 / 96 * 10) / 10,
          docs: el.querySelectorAll('table.doc tbody tr:not(.fill)').length,
          blank: el.querySelectorAll('td.blank').length,
          fills: el.querySelectorAll('table.doc tr.fill').length,
          signToFoot: (el.getBoundingClientRect().bottom - el.querySelector('.sign')!.getBoundingClientRect().bottom) * 25.4 / 96,
          sign: el.querySelectorAll('.sign').length,
          total: el.querySelectorAll('table.doc tfoot').length,
        })));
        const pdf = await page.pdf({ format: 'A4', preferCSSPageSize: true });
        const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;

        expect(pages, 'แต่ละแผ่นออกมาหนึ่งหน้าพอดี').toBe(sheets.length);
        for (const s of sheets) expect(s.mm, 'แผ่นไม่เกิน A4').toBeLessThanOrEqual(297.5);
        const half = sheets.slice(0, sheets.length / 2);
        expect(half.reduce((a, s) => a + s.docs, 0), 'เอกสารครบทุกใบ').toBe(n);
        expect(sheets.map((s) => s.sign), 'ช่องเซ็นทุกแผ่น').toEqual(sheets.map(() => 1));
        /* ผู้ใช้เลือกแบบทีม (15 ธ.ค. 2569): ไม่มีบรรทัดว่างหลายบรรทัด · ตารางยืดถึงท่อนล่างด้วยแถว tr.fill แถวเดียว
           ช่องเซ็นท้ายกระดาษทุกหน้า (ใต้ช่องเซ็นเหลือแค่ข้อความต่อหน้า/แถบท้าย) */
        expect(sheets.map((s) => s.blank), 'ตารางไม่มีบรรทัดว่างหลายบรรทัด').toEqual(sheets.map(() => 0));
        expect(sheets.map((s) => s.fills), 'แถวยืดแถวเดียวทุกแผ่น').toEqual(sheets.map(() => 1));
        for (const s of sheets) expect(s.signToFoot, 'ช่องเซ็นท้ายกระดาษ').toBeLessThan(20);
        const last = half.map((_, i) => (i === half.length - 1 ? 1 : 0));
        expect(sheets.map((s) => s.total), 'ยอดรวมเฉพาะหน้าสุดท้ายของแต่ละชุด').toEqual([...last, ...last]);
      } finally {
        await db(async (c) => {
          await c.query(`delete from billnote_docs where billnote_id = $1`, [bn]);
          await c.query(`delete from billnotes where id = $1`, [bn]);
        });
      }
    });
  }
}
