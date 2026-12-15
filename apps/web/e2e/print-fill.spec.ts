import { expect, test, type Page } from '@playwright/test';
import pg from 'pg';
import { makeSession } from './session';

/**
 * เอกสาร A4 เต็มแผ่นพอดี (10 ธ.ค. 2569 · อู่แจ้งว่าหน้าหนึ่งพิมพ์ได้แค่ 8 บรรทัด)
 *
 * - ทุกแผ่นสูงเท่า A4 พอดี · ตารางยืดถึงท่อนล่างด้วยแถว tr.fill แถวเดียว (15 ธ.ค. 2569 · ผู้ใช้เลือกแบบทีม)
 *   ท่อนล่างติดท้ายกระดาษทุกหน้า: หน้าที่มีต่อ ช่องเซ็น · หน้าสุดท้าย ยอดสรุป + ช่องเซ็น
 * - แบ่งหน้าตามความสูงของรายการ (lib/doc-pages.ts) — รายการชื่อยาว/รหัสยาวไม่ทำให้แผ่นล้นเป็นหน้าเกิน
 * - ใบเสนอราคาหน้าเดียวได้มากกว่า 8 รายการ · หน้าแรกของใบหลายหน้าไม่ได้ตัดที่ 8 อีกแล้ว
 *
 * เทสต์นี้เพิ่มรายการชั่วคราวในใบเสนอราคาใบหนึ่ง แล้วลบคืนทุกครั้ง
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

const NAMES = [
  'ผ้าเบรกหน้า',
  'ค่าแรงเปลี่ยนชุดคลัตช์ พร้อมตั้งระยะฟรีแป้นคลัตช์และไล่ลมระบบไฮดรอลิก',
  'กรองอากาศ',
  'โช้คอัพหลัง MONROE OESpectrum Toyota Hilux Revo 4WD (คู่)',
];
const CODES = ['BRK-01', 'LAB-CLUTCH-0001', 'AF-9', 'SHK-MON-REVO-4WD'];
const UNITS = ['ชุด', 'รายการ', 'ลูก', 'แกลลอน'];

/** ตั้งให้ใบมีรายการ n บรรทัด (บรรทัดแรกของเดิม + รายการทดสอบ) */
async function setItems(docId: string, n: number, mixed: boolean): Promise<void> {
  await db(async (c) => {
    await c.query(`delete from doc_items where doc_id = $1 and line_no > 1`, [docId]);
    const t = (await c.query(`select tenant_id from documents where id = $1`, [docId])).rows[0].tenant_id;
    for (let i = 2; i <= n; i++) {
      const k = i % NAMES.length;
      await c.query(
        `insert into doc_items (tenant_id, doc_id, line_no, code, name, unit, qty, unit_price) values ($1, $2, $3, $4, $5, $6, 1, 100)`,
        [t, docId, i, mixed ? CODES[k] : `E2E-${i}`, mixed ? NAMES[k] : `รายการทดสอบ ${i}`, mixed ? UNITS[k] : 'ชิ้น']);
    }
  });
}

async function setSym(docId: string, complaints: string[], findings: string[]): Promise<void> {
  await db((c) => c.query(`update documents set complaints = $2, findings = $3 where id = $1`, [docId, complaints, findings]));
}

/** ความสูงของทุกแผ่น (มม.) · รายการต่อแผ่น · จำนวนหน้า PDF ที่ออกจากเครื่องพิมพ์จริง */
async function printed(page: Page, docId: string) {
  await page.goto(`/income/${docId}/print`);
  /* หน้าพิมพ์วัดแผ่นจริงบนจอก่อน (doc-sheets.tsx · useFitPages) แล้วผู้ใช้ถึงกดพิมพ์ — รอให้วัดเสร็จเหมือนกัน */
  await expect(page.locator('.printview[data-fit="done"]')).toBeVisible();
  await page.emulateMedia({ media: 'print' });
  const sheets = await page.locator('.paper').evaluateAll((els) => els.map((el) => ({
    mm: Math.round(el.getBoundingClientRect().height * 25.4 / 96 * 10) / 10,
    items: el.querySelectorAll('table.doc tbody tr:not(.fill)').length,
  })));
  const pdf = await page.pdf({ format: 'A4', preferCSSPageSize: true });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length;
  return { sheets, pages };
}

test.describe.serial('ใบเสนอราคาเต็มแผ่น A4', () => {
  let docId = '';
  test.beforeAll(async () => {
    docId = await db((c) => c.query(
      `select d.id from documents d where d.kind = 'QT' and d.status <> 'void' and d.purged_at is null
          and (select count(*) from doc_items i where i.doc_id = d.id) between 1 and 3
          /* หัวใบขนาดทั่วไป (ที่อยู่ไม่เกินสองบรรทัด · อาการสั้น) — "9 รายการหน้าเดียว" ถามถึงใบแบบนี้ */
          and length(d.party_addr_text) <= 80 and length(array_to_string(d.complaints || d.findings, '')) <= 80
          and coalesce(d.vehicle->>'other', '') = ''
        order by d.doc_no limit 1`)).then((r) => r.rows[0]?.id ?? '');
    if (docId) sym0 = await db((c) => c.query(`select complaints, findings from documents where id = $1`, [docId]))
      .then((r) => [r.rows[0].complaints ?? [], r.rows[0].findings ?? []]);
  });
  let sym0: [string[], string[]] | null = null;
  test.afterAll(async () => {
    if (!docId) return;
    await setItems(docId, 1, false);
    if (sym0) await setSym(docId, ...sym0);
  });

  test('รายการเดียว: แผ่นสูงเท่า A4 พอดี ตารางยืดถึงยอดสรุป · ยอดสรุป + ช่องเซ็นติดท้ายกระดาษ · 2 หน้า', async ({ page }) => {
    test.skip(!docId, 'ไม่มีใบเสนอราคาในฐานทดสอบ');
    await setItems(docId, 1, false);
    const r = await printed(page, docId);
    expect(r.sheets.map((s) => s.mm)).toEqual([296.5, 296.5]);
    expect(r.pages).toBe(2);
    const g = await page.locator('.paper').first().evaluate((el) => {
      const mm = (px: number) => px * 25.4 / 96;
      const box = (q: string) => el.querySelector(q)!.getBoundingClientRect();
      return {
        rows: el.querySelectorAll('table.doc tbody tr:not(.fill)').length,
        fills: el.querySelectorAll('table.doc tr.fill').length,
        tableToTotals: mm(box('.tail2').top - box('table.doc').bottom),
        totalsToSign: mm(box('.sign').top - box('.tail2').bottom),
        signToFoot: mm(box('.brandfoot').top - box('.sign').bottom),
        fill: mm(box('table.doc tr.fill').height),
      };
    });
    expect(g.rows, 'รายการเดียว').toBe(1);
    expect(g.fills, 'แถวยืดแถวเดียว ไม่ใช่บรรทัดว่างหลายบรรทัด').toBe(1);
    expect(g.fill, 'ที่ว่างที่เหลืออยู่ในตาราง').toBeGreaterThan(50);
    expect(g.tableToTotals, 'ตารางยืดลงมาชนยอดสรุป').toBeLessThan(5);
    expect(g.totalsToSign, 'ช่องเซ็นต่อใต้ยอดสรุป').toBeLessThan(10);
    expect(g.signToFoot, 'ยอดสรุป + ช่องเซ็นติดท้ายกระดาษ').toBeLessThan(5);
  });

  test('9 รายการบรรทัดเดียวยังจบในหน้าเดียว (เดิมตัดที่ 8)', async ({ page }) => {
    test.skip(!docId, 'ไม่มีใบเสนอราคาในฐานทดสอบ');
    await setItems(docId, 9, false);
    const r = await printed(page, docId);
    expect(r.sheets).toHaveLength(2);
    expect(r.pages).toBe(2);
  });

  /* อู่ส่งภาพ (10 ธ.ค. 2569): ใบเสนอราคา 10 รายการ ช่องเซ็นชื่อตกไปอีกหน้า — หัวใบสูงกว่าที่ตัวประเมินคิด
     จำลองด้วยการดันหัวกระดาษให้สูงขึ้นที่ตัวประเมินไม่รู้ หน้าพิมพ์ต้องวัดแผ่นจริงแล้วเลื่อนรายการลงหน้าถัดไปเอง */
  for (const extra of ['14mm', '40mm']) {
    test(`หัวใบสูงเกินที่ประเมิน ${extra}: วัดแผ่นจริงแล้วเลื่อนรายการ ลายเซ็นไม่ตกหน้า`, async ({ page }) => {
      test.skip(!docId, 'ไม่มีใบเสนอราคาในฐานทดสอบ');
      await setItems(docId, 9, false);
      await page.addInitScript((x) => {
        document.addEventListener('DOMContentLoaded', () => {
          const s = document.createElement('style');
          s.textContent = `.doc-head { padding-bottom: ${x} !important; }`;
          document.head.appendChild(s);
        });
      }, extra);
      const r = await printed(page, docId);
      expect(r.pages, 'แต่ละแผ่นออกมาหนึ่งหน้าพอดี').toBe(r.sheets.length);
      expect(r.sheets.slice(0, r.sheets.length / 2).reduce((a, s) => a + s.items, 0)).toBe(9);
    });
  }

  /* อู่ส่งคลิป (14 ธ.ค. 2569): ใบเสร็จ 9 รายการ หน้าแรกเหลือบรรทัดว่างเกือบครึ่งแผ่น แต่รายการสุดท้ายกับยอดรวมไปหน้าสอง
     ตัวประเมินเผื่อเกิน แล้วการวัดเดิมเลื่อนรายการลงได้ทางเดียว — จำลองด้วยการซ่อนกรอบรถและกรอบอาการ
     (ที่ว่างจริงมากกว่าที่ตัวประเมินคิด) หน้าพิมพ์ต้องวัดแล้วดึงรายการกลับขึ้นจนจบในหน้าเดียว */
  test('ที่ว่างจริงมากกว่าที่ประเมิน: ดึงรายการกลับขึ้นหน้าแรก ไม่ทิ้งหน้าแรกโล่งแล้วยกยอดรวมไปหน้าสอง', async ({ page }) => {
    test.skip(!docId, 'ไม่มีใบเสนอราคาในฐานทดสอบ');
    await setItems(docId, 13, false);
    const plain = await printed(page, docId);
    expect(plain.sheets.length, 'ผังปกติ 13 รายการต้องเกินหน้าเดียว ไม่งั้นเทสต์นี้ไม่ได้ตรวจอะไร').toBe(4);
    await page.addInitScript(() => {
      document.addEventListener('DOMContentLoaded', () => {
        const s = document.createElement('style');
        s.textContent = '.paper .veh3, .paper .qt-sym { display: none !important; }';
        document.head.appendChild(s);
      });
    });
    const r = await printed(page, docId);
    expect(r.sheets.map((s) => s.items), 'ต้นฉบับหนึ่งแผ่น สำเนาหนึ่งแผ่น ครบ 13 รายการ').toEqual([13, 13]);
    expect(r.pages).toBe(2);
  });

  /* อู่ส่งภาพหน้าต่างพิมพ์ของ Edge (10 ธ.ค. 2569): Scale = "Fit to printable area" — เบราว์เซอร์จัดหน้าในพื้นที่
     ที่เครื่องพิมพ์พิมพ์ได้ (A4 หักขอบเครื่อง) ซึ่งแคบกว่า 768px กฎจอแคบหลุดมา ใบสูงขึ้น ลายเซ็นตกหน้า
     หน้ากระดาษขนาดนั้นต้องได้จำนวนหน้าเท่า A4 เต็มแผ่น (แผ่นกว้าง 210 มม. เสมอ เบราว์เซอร์ย่อลงตามสัดส่วน) */
  for (const [label, w, h] of [['หักขอบเครื่อง 4.2 มม.', '201.6mm', '288.6mm'], ['หักขอบเครื่อง 6.35 มม.', '197.3mm', '284.3mm']]) {
    test(`พอดีพื้นที่ที่พิมพ์ได้ (${label}): 10 รายการยังหน้าเดียว ลายเซ็นไม่ตกหน้า · กล่องอาการวางคู่กัน`, async ({ page }) => {
      test.skip(!docId, 'ไม่มีใบเสนอราคาในฐานทดสอบ');
      await setItems(docId, 10, false);
      await page.goto(`/income/${docId}/print`);
      await expect(page.locator('.printview[data-fit="done"]')).toBeVisible();
      const sheets = await page.locator('.paper').count();
      const pdf = await page.pdf({ width: w, height: h, preferCSSPageSize: false });
      expect((pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) ?? []).length).toBe(sheets);
      await page.setViewportSize({ width: 760, height: 1100 });
      await page.emulateMedia({ media: 'print' });
      const cols = await page.locator('.paper .qt-sym').first().evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
      expect(cols, 'ตอนพิมพ์ใช้ผัง A4 แม้หน้ากระดาษแคบกว่า 768px').toBe(2);
    });
  }

  for (const n of [12, 30, 70]) {
    test(`${n} รายการ ชื่อ/รหัส/หน่วยยาวปนกัน: ทุกแผ่นไม่ล้น A4 · หน้า PDF เท่าจำนวนแผ่น · หน้าแรกเกิน 8 รายการ`, async ({ page }) => {
      test.skip(!docId, 'ไม่มีใบเสนอราคาในฐานทดสอบ');
      await setItems(docId, n, true);
      const r = await printed(page, docId);
      expect(r.pages, 'แต่ละแผ่นออกมาหนึ่งหน้าพอดี').toBe(r.sheets.length);
      for (const s of r.sheets) expect(s.mm).toBe(296.5);
      const half = r.sheets.slice(0, r.sheets.length / 2);
      expect(half.reduce((a, s) => a + s.items, 0)).toBe(n);
      /* หน้าแรกใส่จนเต็ม: แถวยืดท้ายตาราง (tr.fill) เตี้ยกว่ารายการแรกของหน้าถัดไป (เดิมตรวจ "เกิน 8 รายการ" —
         ตั้งแต่มีช่องเซ็นทุกหน้า รายการชื่อสองบรรทัดหน้าแรกได้ 8 พอดี ตัวเลขตายตัวจึงไม่ได้บอกว่าแบ่งหน้าถูก)
         ยกเว้นหน้าถัดไปเป็นหน้าสุดท้ายที่เหลือรายการเดียว — รายการนั้นต้องอยู่กับยอดรวม */
      if (half.length > 1 && half[1].items > 1) {
        const [gap, next] = await page.locator('.paper').evaluateAll((els) => [
          els[0].querySelector('table.doc tr.fill')!.getBoundingClientRect().height,
          els[1].querySelector('table.doc tbody tr')!.getBoundingClientRect().height,
        ]);
        expect(gap, 'หน้าแรกใส่รายการจนเต็ม').toBeLessThan(next);
      }
      /* ผู้ใช้กำหนด 14 ธ.ค. 2569: ทุกหน้ามีช่องเซ็น หน้าสุดท้ายมีสรุป + เซ็น */
      const parts = await page.locator('.paper').evaluateAll((els) => els.map((el) => {
        const sign = el.querySelector('.sign')?.getBoundingClientRect();
        const foot = el.querySelector('.brandfoot')!.getBoundingClientRect();
        return {
          sign: el.querySelectorAll('.sign').length,
          totals: el.querySelectorAll('.totals2').length,
          /* ระยะจากช่องเซ็นถึงท้ายกระดาษ (มม.) */
          signToFoot: sign ? (foot.top - sign.bottom) * 25.4 / 96 : -1,
        };
      }));
      expect(parts.map((p) => p.sign), 'ช่องเซ็นทุกแผ่น').toEqual(parts.map(() => 1));
      parts.forEach((p) => {
        expect(p.signToFoot, 'ช่องเซ็นอยู่ท้ายกระดาษทุกหน้า (หน้าสุดท้ายด้วย)').toBeLessThan(5);
      });
      expect(parts.map((p) => p.totals), 'ยอดรวมเฉพาะหน้าสุดท้ายของแต่ละชุด')
        .toEqual([...half.map((_, i) => (i === half.length - 1 ? 1 : 0)), ...half.map((_, i) => (i === half.length - 1 ? 1 : 0))]);
    });
  }
  /* กรอบอาการแสดงเฉพาะข้อที่กรอก (15 ธ.ค. 2569 · ทีมแจ้ง: กล่องกินสามบรรทัดแม้ไม่ได้กรอก) */
  test('กรอบอาการ: ข้อที่ไม่ได้กรอกไม่กินบรรทัด · ไม่มีอาการเลยไม่มีกรอบ ได้ที่ให้รายการเพิ่ม', async ({ page }) => {
    test.skip(!docId, 'ไม่มีใบเสนอราคาในฐานทดสอบ');
    await setItems(docId, 20, false);
    const firstSheet = async () => (await printed(page, docId)).sheets[0].items;

    await setSym(docId, ['เสียงดังตอนสตาร์ท', 'แอร์ไม่เย็น', 'เบรกสั่น'], ['สายพานแตก', 'ข้อต่อรั่ว', 'จานเบรกคด']);
    const full = await firstSheet();

    await setSym(docId, ['', 'แอร์ไม่เย็น', ''], []);
    const one = await firstSheet();
    const boxes = await page.locator('.paper').first().locator('.qt-sym .box').evaluateAll((els) =>
      els.map((el) => [...el.querySelectorAll('.kv')].map((k) => k.textContent!.trim())));
    expect(boxes, 'ข้อที่กรอกเรียงเลขใหม่ · กล่องที่ว่างขึ้น "-" บรรทัดเดียว').toEqual([['1.แอร์ไม่เย็น'], ['-']]);

    await setSym(docId, ['', ''], ['  ']);
    const none = await firstSheet();
    await expect(page.locator('.paper .qt-sym'), 'ไม่มีอาการ → ไม่มีกรอบอาการ').toHaveCount(0);

    expect(one, 'อาการข้อเดียว หน้าแรกได้รายการมากกว่าตอนกรอกครบ').toBeGreaterThan(full);
    expect(none - full, 'ไม่มีอาการ หน้าแรกได้เพิ่มอย่างน้อยสามรายการ (กรอบสูง 26.5 มม.)').toBeGreaterThanOrEqual(3);
  });

  /* วัดบนมือถือ (15 ธ.ค. 2569) — เดิมวัดเฉพาะจอ ≥ 768px มือถือใช้ค่าประเมินอย่างเดียว แบ่งหน้าต่างจากคอม
     ตอนนี้มือถือต้องแบ่งหน้าเหมือนคอมทุกใบ และพิมพ์/บันทึก PDF จากมือถือแล้วแผ่นไม่ล้น */
  for (const [n, mixed] of [[9, false], [13, false], [30, true]] as const) {
    test(`มือถือแบ่งหน้าเหมือนคอม: ${n} รายการ${mixed ? ' ชื่อ/รหัสยาวปนกัน' : ''} · พิมพ์จากมือถือหน้า PDF เท่าจำนวนแผ่น`, async ({ page, browser }) => {
      test.skip(!docId, 'ไม่มีใบเสนอราคาในฐานทดสอบ');
      await setItems(docId, n, mixed);
      await setSym(docId, ['พวงมาลัยสั่นตอนความเร็วสูง'], ['กรองอากาศอุดตัน']);
      const pc = await printed(page, docId);
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 1 });
      await ctx.addCookies([{ name: 'dgl_session', value: token, url: 'http://localhost:3100' }]);
      try {
        const phone = await ctx.newPage();
        const m = await printed(phone, docId);
        expect(m.sheets.map((s) => s.items), 'รายการต่อแผ่นเท่าบนคอม').toEqual(pc.sheets.map((s) => s.items));
        for (const s of m.sheets) expect(s.mm).toBe(296.5);
        expect(m.pages, 'แต่ละแผ่นออกมาหนึ่งหน้าพอดี').toBe(m.sheets.length);
      } finally { await ctx.close(); }
    });
  }
});
