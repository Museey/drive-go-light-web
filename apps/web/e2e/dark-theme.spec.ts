import { expect, test, type Page } from '@playwright/test';
import { makeSession } from './session';

/**
 * ธีมสว่าง / มืด (PLAN-dark-theme-2569-12-14.md)
 *
 * เทสต์ที่อ่านไฟล์ (test/css-colors.test.ts) บอกได้แค่ว่ากฎใช้ตัวแปร ไม่ได้บอกว่า
 * **บนจอจริงไม่มีกล่องขาวโผล่** — สีจาก style ในหน้า สีจากเบราว์เซอร์ (ช่องกรอก select)
 * และกฎที่ความจำเพาะชนะกันเอง เห็นได้จากเบราว์เซอร์เท่านั้น
 */

let token: string;
test.beforeAll(async () => { token = await makeSession(); });

const แคบ = (page: Page) => (page.viewportSize()?.width ?? 0) < 1280;
const login = (page: Page) =>
  page.context().addCookies([{ name: 'dgl_session', value: token, url: 'http://localhost:3100' }]);
/** ตั้งค่าที่เลือกไว้ก่อนเปิดหน้า — เหมือนผู้ใช้ที่เคยเลือกไว้แล้วกลับมาเปิดใหม่ */
const prefer = (page: Page, p: 'light' | 'dark') =>
  page.addInitScript((v) => { try { localStorage.setItem('dgl-theme', v); } catch { /* */ } }, p);

const theme = (page: Page) => page.evaluate(() => document.documentElement.getAttribute('data-theme'));
/** ความสว่างของพื้น (0 ดำ – 1 ขาว) */
const bgLum = (page: Page, sel: string) => page.locator(sel).first().evaluate((el) => {
  const m = getComputedStyle(el).backgroundColor.match(/[\d.]+/g)!.map(Number);
  return (0.2126 * m[0]! + 0.7152 * m[1]! + 0.0722 * m[2]!) / 255;
});

/** เปิดปุ่มเลือกธีม — แถบเมนูบนที่ 1280 · ลิ้นชักเมนูบนจอแคบ */
async function choose(page: Page, label: 'สว่าง' | 'มืด' | 'ตามระบบ') {
  if (แคบ(page)) {
    await page.locator('.tabbar').getByRole('button', { name: 'เพิ่มเติม' }).click();
    await page.locator('.drawer').getByRole('radiogroup', { name: 'ธีม' }).getByRole('radio', { name: label }).click();
    await page.locator('.drawer .close').click();
  } else {
    await page.locator('.rail').getByRole('button', { name: /^ธีม:/ }).click();
    await page.getByRole('menu', { name: 'ธีม' }).getByRole('menuitemradio', { name: label }).click();
  }
}

test.describe('เลือกและจำธีม', () => {
  test('ค่าเริ่มต้นตามระบบ — เครื่องสว่างได้สว่าง เครื่องมืดได้มืด และเปลี่ยนตามทันที', async ({ page }) => {
    await login(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/');
    expect(await theme(page)).toBe('light');

    await page.emulateMedia({ colorScheme: 'dark' });
    await expect.poll(() => theme(page), 'เครื่องสลับเป็นมืดขณะเปิดหน้าอยู่').toBe('dark');
    expect(await bgLum(page, 'body')).toBeLessThan(0.15);

    await page.emulateMedia({ colorScheme: 'light' });
    await expect.poll(() => theme(page)).toBe('light');
  });

  test('ปุ่มสลับธีมมีทั้งแถบเมนูบนและลิ้นชัก · เลือก "มืด" แล้วจำไว้หลังโหลดใหม่', async ({ page }) => {
    await login(page);
    await page.emulateMedia({ colorScheme: 'light' });
    await page.goto('/customers');
    await choose(page, 'มืด');
    expect(await theme(page)).toBe('dark');
    expect(await bgLum(page, 'body')).toBeLessThan(0.15);

    await page.reload();
    expect(await theme(page), 'จำค่าไว้ในเครื่อง').toBe('dark');

    /* ค่าที่เลือกเองชนะค่าของระบบ */
    await choose(page, 'สว่าง');
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.reload();
    expect(await theme(page)).toBe('light');

    await choose(page, 'ตามระบบ');
    expect(await theme(page)).toBe('dark');
  });

  test('ตั้งธีมก่อนวาดหน้าแรก — ไม่ต้องรอ React (ไม่กะพริบขาว)', async ({ page }) => {
    await login(page);
    await prefer(page, 'dark');
    /* ตัดสคริปต์ของแอปทิ้งทั้งหมด เหลือแค่สคริปต์ใน <head> — ถ้าธีมมาจาก React หน้านี้จะขาว */
    await page.route('**/_next/static/chunks/**', (r) => r.abort());
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    expect(await theme(page)).toBe('dark');
    expect(await bgLum(page, 'body')).toBeLessThan(0.15);
  });
});

/** หน้าหลักที่ผู้ใช้เปิดทุกวัน — ทั้งรายการ ฟอร์ม และหน้าดูเอกสาร */
const PAGES = [
  '/', '/customers', '/income?kind=QT&hist=1', '/income/new?kind=QT', '/expense', '/expense/new',
  '/stock', '/stock/count', '/finance/ar', '/finance/sales', '/settings', '/settings/users',
];

test.describe('โหมดมืด: ไม่มีกล่องพื้นขาวโผล่', () => {
  for (const path of PAGES) {
    test(`${path}`, async ({ page }) => {
      await login(page);
      await prefer(page, 'dark');
      await page.goto(path);
      expect(await theme(page)).toBe('dark');

      /* กล่องที่มองเห็น ใหญ่กว่า 40×40 px พื้นทึบขาวหรือเทาอ่อน — ยกเว้นกระดาษเอกสาร ป้ายทะเบียน และรูป */
      const white = await page.evaluate(() => {
        const out: string[] = [];
        for (const el of document.querySelectorAll<HTMLElement>('body *')) {
          if (el.closest('.paper, .plate-badge, img, svg, canvas, video')) continue;
          const r = el.getBoundingClientRect();
          if (r.width < 40 || r.height < 40) continue;
          const cs = getComputedStyle(el);
          if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
          const m = cs.backgroundColor.match(/[\d.]+/g)?.map(Number);
          if (!m || (m.length > 3 && m[3]! < 0.5)) continue;
          /* ขาว/เทาอ่อน = ทุกช่องสีสว่าง — ปุ่มสีอำพัน (ปุ่มสร้าง · ย้อนกลับ) สว่างแต่ตั้งใจ จึงไม่นับ */
          if (Math.min(m[0]!, m[1]!, m[2]!) > 200) {
            const name = el.tagName.toLowerCase() + (el.className && typeof el.className === 'string' ? `.${el.className.trim().split(/\s+/).join('.')}` : '');
            out.push(`${name} ${cs.backgroundColor} ${Math.round(r.width)}×${Math.round(r.height)}`);
          }
        }
        return out;
      });
      expect(white).toEqual([]);
    });
  }
});

test.describe('เอกสารพิมพ์ขาวดำเสมอ', () => {
  test('ตัวอย่างเอกสารในโหมดมืดยังเป็นพื้นขาวตัวดำ', async ({ page }) => {
    await login(page);
    await prefer(page, 'dark');
    await page.goto('/income?kind=RC&hist=1');
    const href = await page.locator('a[href^="/income/"][href$="/print"], a[href*="/income/"]').evaluateAll((as) =>
      as.map((a) => a.getAttribute('href')!).find((h) => /^\/income\/[0-9a-f-]{36}$/.test(h)));
    expect(href, 'มีใบเสร็จในข้อมูลตัวอย่าง').toBeTruthy();
    await page.goto(`${href}/print`);
    expect(await theme(page)).toBe('dark');

    const paper = page.locator('.paper').first();
    await expect(paper).toBeVisible();
    expect(await bgLum(page, '.paper')).toBeGreaterThan(0.99);
    expect(await paper.evaluate((el) => getComputedStyle(el).color)).toBe('rgb(0, 0, 0)');
    /* ข้อความรองข้างในใช้ตัวแปรสี — ต้องได้ค่าของธีมสว่าง ไม่ใช่ตัวหนังสือสว่างบนกระดาษขาว */
    expect(await paper.evaluate((el) => getComputedStyle(el).getPropertyValue('--ink').trim())).toBe('#16202B');
  });

  test('สั่งพิมพ์จากโหมดมืดได้สีของธีมสว่าง', async ({ page }) => {
    await login(page);
    await prefer(page, 'dark');
    await page.goto('/finance/ar');
    expect(await theme(page)).toBe('dark');
    await page.emulateMedia({ media: 'print' });
    expect(await bgLum(page, 'body')).toBeGreaterThan(0.99);
    expect(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--ink').trim())).toBe('#16202B');
    expect(await page.locator('table.tbl td').first().evaluate((el) => getComputedStyle(el).color)).toBe('rgb(22, 32, 43)');
  });
});

test.describe('หน้าที่สว่างอย่างเดียว', () => {
  for (const path of ['/welcome', '/ops/login']) {
    test(`${path} ไม่เปลี่ยนตามธีมมืด`, async ({ page }) => {
      await prefer(page, 'dark');
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.goto(path);
      expect(await bgLum(page, 'body')).toBeGreaterThan(0.9);
    });
  }

  test('หน้าเข้าสู่ระบบเปลี่ยนตามธีม', async ({ page }) => {
    await prefer(page, 'dark');
    await page.goto('/login');
    expect(await bgLum(page, 'body')).toBeLessThan(0.15);
  });
});

test('ธีมสว่างยังเป็นสีเดิม', async ({ page }) => {
  await login(page);
  await prefer(page, 'light');
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/customers');
  expect(await theme(page)).toBe('light');
  const css = (sel: string, p: string) => page.locator(sel).first().evaluate((el, q) => getComputedStyle(el).getPropertyValue(q), p);
  expect(await css('body', 'background-color')).toBe('rgb(243, 247, 245)');
  expect(await css('body', 'color')).toBe('rgb(22, 32, 43)');
  expect(await css('.topbar', 'background-color')).toBe('rgb(255, 255, 255)');
  expect(await css('.btn', 'background-color')).toBe('rgb(255, 255, 255)');
  expect(await page.evaluate(() => document.querySelector('meta[name="theme-color"]')), 'ธีมสว่างไม่ใส่สีแถบสถานะ').toBeNull();
});
