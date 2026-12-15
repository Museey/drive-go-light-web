import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { makeSession } from './session';

/**
 * ใบวางบิลหลายหน้า (14 ธ.ค. 2569)
 * - ผู้ใช้กำหนด: ทุกหน้ามีช่องเซ็น หน้าสุดท้ายมีสรุป + เซ็น
 * - แบบทีม (15 ธ.ค. 2569): ตารางยืดถึงท่อนล่างด้วยแถว tr.fill แถวเดียว ช่องเซ็นท้ายกระดาษทุกหน้า
 * - เดิมแบ่งตายตัว 14/28 ใบ หน้าสุดท้ายเติมบรรทัดว่างจนครบ 28 แล้วต่อยอดรวม สูง 395 มม. พิมพ์เกินแผ่น
 *   ทุกแผ่นต้องสูงเท่า A4 พอดี และหน้า PDF ต้องเท่าจำนวนแผ่น
 * - วัดแผ่นจริง (15 ธ.ค. 2569 · ผู้ใช้ขอ): แผ่นล้นเลื่อนใบลง ที่ว่างพอดึงใบขึ้น เหมือนเอกสารขาย/ซื้อ
 * - ตรวจที่ความกว้างหน้ากระดาษ A4 ตอนพิมพ์ (794px) ไม่ใช่จอ 1280 — เดิมแผ่นสูงเท่า A4 เฉพาะจอ ≥ 1280px
 *   ตอนพิมพ์จริงแผ่นสูงเท่าเนื้อหา ช่องเซ็นลอยกลางกระดาษ แต่เทสต์ที่วัดบนจอ 1280 ไม่เห็น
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
const MM = 25.4 / 96;

/** สร้างใบวางบิลชั่วคราว n ใบ แล้วเรียก fn · ลบคืนทุกครั้ง */
async function withBill(n: number, addr: string, fn: (id: string) => Promise<void>): Promise<void> {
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
  try { await fn(bn); } finally {
    await db(async (c) => {
      await c.query(`delete from billnote_docs where billnote_id = $1`, [bn]);
      await c.query(`delete from billnotes where id = $1`, [bn]);
    });
  }
}

/** เปิดหน้าพิมพ์ รอวัดแผ่นเสร็จ แล้ววัดทุกแผ่นที่ความกว้างหน้ากระดาษ A4 ตอนพิมพ์ */
async function printed(page: Page, id: string) {
  await page.goto(`/income/billing/${id}/print`);
  await expect(page.locator('.printview[data-fit="done"]')).toBeAttached();
  const pdf = await page.pdf({ format: 'A4', preferCSSPageSize: true });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  await page.setViewportSize({ width: 794, height: 1123 });
  await page.emulateMedia({ media: 'print' });
  const sheets = await page.locator('.paper').evaluateAll((els, mm) => els.map((el) => {
    const r = el.getBoundingClientRect();
    return {
      mm: Math.round(r.height * mm * 10) / 10,
      docs: el.querySelectorAll('table.doc tbody tr:not(.fill)').length,
      blank: el.querySelectorAll('td.blank').length,
      fills: el.querySelectorAll('table.doc tr.fill').length,
      fill: el.querySelector('table.doc tr.fill')!.getBoundingClientRect().height * mm,
      row: el.querySelector('table.doc tbody tr')!.getBoundingClientRect().height * mm,
      signToFoot: (r.bottom - el.querySelector('.sign')!.getBoundingClientRect().bottom) * mm,
      sign: el.querySelectorAll('.sign').length,
      total: el.querySelectorAll('table.doc tfoot').length,
    };
  }), MM);
  return { sheets, pages, half: sheets.slice(0, sheets.length / 2) };
}

for (const [label, addr] of Object.entries(ADDRS)) {
  for (const n of [14, 15, 30, 40]) {
    test(`ใบวางบิล ${n} ใบ ${label}: ทุกแผ่นสูงเท่า A4 · ช่องเซ็นท้ายกระดาษทุกหน้า · ยอดรวมหน้าสุดท้าย · หน้าที่มีต่อใส่จนเต็ม`, async ({ page }) => {
      await withBill(n, addr, async (id) => {
        const { sheets, pages, half } = await printed(page, id);
        expect(pages, 'แต่ละแผ่นออกมาหนึ่งหน้าพอดี').toBe(sheets.length);
        expect(sheets.map((s) => s.mm), 'ทุกแผ่นสูงเท่า A4 ตอนพิมพ์จริง').toEqual(sheets.map(() => 296.5));
        expect(half.reduce((a, s) => a + s.docs, 0), 'เอกสารครบทุกใบ').toBe(n);
        expect(sheets.map((s) => s.sign), 'ช่องเซ็นทุกแผ่น').toEqual(sheets.map(() => 1));
        /* แบบทีม: ไม่มีบรรทัดว่างหลายบรรทัด · ตารางยืดถึงท่อนล่างด้วยแถว tr.fill แถวเดียว
           ช่องเซ็นท้ายกระดาษทุกหน้า (ใต้ช่องเซ็นเหลือแค่ขอบล่าง + ข้อความต่อหน้า/แถบท้าย) */
        expect(sheets.map((s) => s.blank), 'ตารางไม่มีบรรทัดว่างหลายบรรทัด').toEqual(sheets.map(() => 0));
        expect(sheets.map((s) => s.fills), 'แถวยืดแถวเดียวทุกแผ่น').toEqual(sheets.map(() => 1));
        for (const s of sheets) expect(s.signToFoot, 'ช่องเซ็นท้ายกระดาษ').toBeLessThan(20);
        const last = half.map((_, i) => (i === half.length - 1 ? 1 : 0));
        expect(sheets.map((s) => s.total), 'ยอดรวมเฉพาะหน้าสุดท้ายของแต่ละชุด').toEqual([...last, ...last]);
        /* หน้าที่มีต่อใส่จนเต็ม: แถวยืดเตี้ยกว่าหนึ่งใบ — ยกเว้นหน้าถัดไปเป็นหน้าสุดท้ายที่เหลือใบเดียว (ใบนั้นต้องอยู่กับยอดรวม) */
        half.slice(0, -1).forEach((s, i) => {
          if (i + 1 < half.length - 1 || half[i + 1].docs > 1) expect(s.fill, `หน้า ${i + 1} ใส่จนเต็ม`).toBeLessThan(s.row);
        });
      });
    });
  }
}

/* วัดแผ่นจริง (15 ธ.ค. 2569) — จำลองหัวใบที่สูง/เตี้ยกว่าที่ตัวประเมิน (lib/billnote-pages.ts) คิด */
const STYLE = (css: string) => (page: Page) => page.addInitScript((x) => {
  document.addEventListener('DOMContentLoaded', () => {
    const s = document.createElement('style');
    s.textContent = x;
    document.head.appendChild(s);
  });
}, css);

test('หัวใบสูงเกินที่ประเมิน: วัดแผ่นจริงแล้วเลื่อนใบลงหน้าถัดไป ไม่มีแผ่นล้น', async ({ page }) => {
  await withBill(40, ADDRS['ที่อยู่บรรทัดเดียว'], async (id) => {
    await STYLE('.paper.bn2 .doc-head { padding-bottom: 30mm !important; }')(page);
    const { sheets, pages, half } = await printed(page, id);
    expect(pages, 'แต่ละแผ่นออกมาหนึ่งหน้าพอดี').toBe(sheets.length);
    expect(sheets.map((s) => s.mm), 'ไม่มีแผ่นล้น A4').toEqual(sheets.map(() => 296.5));
    expect(half.reduce((a, s) => a + s.docs, 0)).toBe(40);
  });
});

test('ที่ว่างจริงมากกว่าที่ประเมิน: ดึงใบกลับขึ้นหน้าแรก', async ({ page }) => {
  await withBill(40, ADDRS['ที่อยู่บรรทัดเดียว'], async (id) => {
    const plain = (await printed(page, id)).half[0].docs;
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.emulateMedia({ media: 'screen' });
    await STYLE('.paper.bn2 > .doc-head + .box { display: none !important; }')(page);
    const { sheets, pages, half } = await printed(page, id);
    expect(half[0].docs, 'ไม่มีกรอบ "วางบิลถึง" หน้าแรกได้ใบมากขึ้น').toBeGreaterThan(plain);
    expect(pages).toBe(sheets.length);
    expect(sheets.map((s) => s.mm)).toEqual(sheets.map(() => 296.5));
  });
});

test('มือถือแบ่งหน้าเหมือนคอม: ใบวางบิล 30 ใบ', async ({ page }) => {
  await withBill(30, ADDRS['ที่อยู่สองบรรทัด'], async (id) => {
    const desk = (await printed(page, id)).half.map((s) => s.docs);
    await page.setViewportSize({ width: 390, height: 844 });
    await page.emulateMedia({ media: 'screen' });
    const phone = await printed(page, id);
    expect(phone.half.map((s) => s.docs), 'ใบต่อแผ่นเท่าบนคอม').toEqual(desk);
    expect(phone.pages).toBe(phone.sheets.length);
  });
});
