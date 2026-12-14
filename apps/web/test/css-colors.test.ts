/**
 * กติกาสีของธีมสว่าง/มืด (PLAN-dark-theme-2569-12-14.md) — บังคับที่ไฟล์โดยตรง
 *
 * ธีมมืดทำงานด้วยการเปลี่ยนค่าตัวแปรสีชุดเดียว ถ้ามีใครเขียน `background: #fff`
 * ไว้ที่กฎไหนสักกฎ กฎนั้นจะเป็นกล่องขาวโผล่กลางจอมืดโดยไม่มีอะไรเตือน
 * (ก่อนทำธีมมืด globals.css มีสีดิบแบบนี้ราว 320 จุด และไฟล์ .tsx อีกราว 140 จุด)
 *
 * ข้อยกเว้นที่ตั้งใจ — ขาวดำเสมอทั้งสองธีม:
 *   กระดาษเอกสาร (.paper · table.doc · .doc-head · …) · ป้ายทะเบียน (.plate*) · @media print
 * สีโปร่งแสง rgba() ใช้ได้ — เงา ฉากทึบ และพื้นโปร่งบนแถบเขียว เข้ากับพื้นทั้งสองธีม
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { ICON_VAR } from '../src/components/icon';
import { BLANK_FORM, MENU } from '../src/components/menu-map';

const here = dirname(fileURLToPath(import.meta.url));
const src = resolve(here, '../src');
const css = readFileSync(join(src, 'app/globals.css'), 'utf8');
/** ลบคอมเมนต์ก่อนตรวจ — สีในคำอธิบายไม่ใช่กฎที่เบราว์เซอร์อ่าน */
const code = css.replace(/\/\*[\s\S]*?\*\//g, '');

const RAW = /#[0-9a-fA-F]{3,8}\b|\brgb\(|(?<![-\w])(?:white|black)(?![-\w])/;
const PAPER = /^(html\.paper-measure\s+)?(\.printview\s+)?(\.paper|table\.doc|\.doc-head|\.doc-meta|\.sign\b|\.tick\b|\.dotted\b|\.brandfoot\b|\.printhead\b|\.plate)/;
const DARK = ':root[data-theme="dark"]:not(:has(.light-only))';

type Rule = { sel: string; body: string; at: string[] };

/** แยกกฎทั้งไฟล์ พร้อมบอกว่าอยู่ใน @media อะไร */
function rules(text: string): Rule[] {
  const out: Rule[] = [];
  const stack: string[] = [];
  const re = /([^{}]*)\{|\}/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    if (m[0] === '}') { stack.pop(); continue; }
    const head = m[1]!.trim();
    if (head.startsWith('@')) { stack.push(head); continue; }
    const end = text.indexOf('}', re.lastIndex);
    out.push({ sel: head.replace(/\s+/g, ' '), body: text.slice(re.lastIndex, end), at: stack.filter((h) => h.startsWith('@')) });
    stack.push(head);
  }
  return out;
}

const all = rules(code);
const decls = (body: string) =>
  body.split(';').map((d) => d.trim()).filter(Boolean).map((d) => {
    const i = d.indexOf(':');
    return [d.slice(0, i).trim(), d.slice(i + 1).trim()] as const;
  });
const vars = (body: string) => new Map(decls(body).filter(([p]) => p.startsWith('--')));

describe('globals.css ไม่มีสีดิบนอกชุดตัวแปร', () => {
  it('อ่านไฟล์ได้จริง', () => {
    expect(all.length).toBeGreaterThan(500);
  });

  it('ทุกกฎทั่วไปใช้ตัวแปรสี', () => {
    const bad: string[] = [];
    for (const r of all) {
      if (r.at.some((a) => /^@media print\b/.test(a) && !a.includes(','))) continue;
      if (r.sel.split(',').every((s) => PAPER.test(s.trim()))) continue;
      for (const [p, v] of decls(r.body)) {
        if (p.startsWith('--') || p === 'background-image') continue;
        if (RAW.test(v)) bad.push(`${r.sel} { ${p}: ${v} }`);
      }
    }
    expect(bad).toEqual([]);
  });
});

describe('ชุดสีสองธีมครบคู่', () => {
  const light = all.find((r) => r.sel === ':root, .paper');
  const dark = all.find((r) => r.sel === DARK && r.at.length === 1 && r.at[0] === '@media screen');

  it('มีบล็อกสีสว่าง (ใช้กับกระดาษด้วย) และบล็อกสีมืดเฉพาะบนจอ', () => {
    expect(light, 'ไม่มี :root, .paper { … }').toBeTruthy();
    expect(dark, `ไม่มี @media screen { ${DARK} { … } }`).toBeTruthy();
  });

  it('ทุกตัวแปรของธีมสว่างมีค่าในธีมมืด และไม่มีตัวเกิน', () => {
    const l = [...vars(light!.body).keys()].sort();
    const d = [...vars(dark!.body).keys()].sort();
    expect(d).toEqual(l);
  });

  it('สีประจำการ์ดหน้าแรกทุกสีมีค่าในธีมมืด', () => {
    const tones = all.filter((r) => /^\[data-tone='\w+'\]$/.test(r.sel)).map((r) => r.sel);
    expect(tones.length).toBeGreaterThanOrEqual(8);
    for (const t of tones) {
      const lt = all.find((r) => r.sel === t)!;
      const dk = all.find((r) => r.sel === `${DARK} ${t}`);
      expect(dk, `${t} ไม่มีค่าในธีมมืด`).toBeTruthy();
      expect([...vars(dk!.body).keys()].sort()).toEqual([...vars(lt.body).keys()].filter((k) => k !== '--tone').sort());
    }
  });

  it('ตัวแปรสีทุกตัวที่กฎเรียกใช้ประกาศไว้จริง (พิมพ์ชื่อผิดแล้วสีหายเงียบ ๆ)', () => {
    const declared = new Set<string>();
    for (const r of all) for (const k of vars(r.body).keys()) declared.add(k);
    const used = new Set([...code.matchAll(/var\((--[\w-]+)\s*[,)]/g)].map((m) => m[1]!));
    const tsxUsed = new Set<string>();
    for (const f of walk(src)) {
      if (!/\.tsx?$/.test(f)) continue;
      for (const m of readFileSync(f, 'utf8').matchAll(/var\((--[\w-]+)\)/g)) tsxUsed.add(m[1]!);
    }
    for (const v of Object.values(ICON_VAR)) tsxUsed.add(v.slice(4, -1));
    /* ตัวแปรของเฟรมเวิร์ก/หน้าแนะนำระบบประกาศที่อื่น */
    const external = (v: string) => /^--(font-|lp-|tone|bg-2|mono)/.test(v);
    const missing = [...used, ...tsxUsed].filter((v) => !declared.has(v) && !external(v));
    expect([...new Set(missing)]).toEqual([]);
  });
});

/* ---------- ไฟล์ .tsx ---------- */

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/**
 * ไฟล์ที่ตั้งใจใช้สีดิบ — ทั้งหมดอยู่นอกธีม
 *   คอนโซลผู้ให้บริการ (app/ops) · หน้าแนะนำระบบ: ไม่เปลี่ยนตามธีม (.light-only)
 *   หน้าพิมพ์ · กระดาษเอกสาร · ป้ายบาร์โค้ด: ขาวดำเสมอ
 *   global-error: แสดงแทนทั้งหน้าตอน layout พัง ไม่มี globals.css ให้ใช้
 *   sales-bars: สีข้อมูลของกราฟ อ่านได้ทั้งพื้นขาวและพื้นเข้ม · pic-shrink: พื้นของรูปที่ย่อ (canvas)
 *   icon / menu-map: สีตามต้นฉบับ แปลงเป็นตัวแปรที่ ICON_VAR (ตรวจข้างล่าง)
 */
const EXEMPT = [
  /^app\/ops\//, /\/print\//, /^components\/landing/, /^app\/global-error\.tsx$/, /^app\/manifest\.ts$/,
  /^app\/forms\/(blank-forms|intake-form)\.tsx$/, /^app\/stock\/(barcodes|sheet|\[id\]\/barcode)\//,
  /^components\/(list-paper|bank-line|sales-bars|pic-shrink|icon|menu-map)\.tsx?$/,
  /^lib\/usage\.ts$/,   /* ใช้เฉพาะคอนโซลผู้ให้บริการ */
  /^components\/theme\.ts$/, /* สีแถบสถานะมือถือในโหมดมืด (meta theme-color) — ตรงกับ --bg ของธีมมืด */
];

describe('ไฟล์ .tsx ไม่มีสีดิบ', () => {
  const files = walk(src).filter((f) => /\.tsx?$/.test(f));

  it('อ่านไฟล์ได้จริง', () => {
    expect(files.length).toBeGreaterThan(100);
  });

  it('สีในหน้าแอปใช้ตัวแปรทั้งหมด (สีไอคอนต้องมีในตาราง ICON_VAR)', () => {
    const bad: string[] = [];
    for (const f of files) {
      const rel = relative(src, f).replace(/\\/g, '/');
      if (EXEMPT.some((e) => e.test(rel))) continue;
      const text = readFileSync(f, 'utf8').replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '');
      for (const m of text.matchAll(/(color=\{?)?['"`](#[0-9a-fA-F]{3,8})\b/g)) {
        /* <Icon color="#…"> แปลงเป็นตัวแปรใน Icon เอง — แต่ต้องมีอยู่ในตาราง */
        if (ICON_VAR[m[2]!.toUpperCase()]) continue;
        bad.push(`${rel}: ${m[0]}`);
      }
      if (/\brgb\(/.test(text)) bad.push(`${rel}: rgb()`);
    }
    expect(bad).toEqual([]);
  });

  it('สีทุกตัวในผังเมนูแปลงเป็นตัวแปรได้', () => {
    const colors = [...MENU, BLANK_FORM].flatMap((m) => [m.color, ...(m.subs ?? []).map((s) => s.color)]);
    expect(colors.length).toBeGreaterThan(20);
    expect(colors.filter((c) => !ICON_VAR[c.toUpperCase()])).toEqual([]);
  });
});

/* ---------- ความต่างของสี (contrast) ---------- */

const lum = (hex: string) => {
  let h = hex.replace('#', '');
  if (h.length === 3) h = [...h].map((c) => c + c).join('');
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const ratio = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
};

describe('ตัวหนังสือกับพื้นต่างกันพอให้อ่านได้ (WCAG AA 4.5:1)', () => {
  /* ไม่มีบล็อกก็ให้เทสต์ข้อบนแดง ไม่ใช่ทั้งไฟล์พังตอนโหลด */
  const light = Object.fromEntries(vars(all.find((r) => r.sel === ':root, .paper')?.body ?? ''));
  const dark = { ...light, ...Object.fromEntries(vars(all.find((r) => r.sel === DARK)?.body ?? '')) };
  const get = (p: Record<string, string>, name: string): string => {
    let v = p[`--${name}`];
    for (let i = 0; v?.startsWith('var(') && i < 5; i++) v = p[v.slice(4, -1)];
    if (!v || !/^#[0-9a-fA-F]{3,6}$/.test(v)) throw new Error(`--${name} ไม่ใช่ค่าสี: ${v}`);
    return v;
  };

  /** [ตัวหนังสือ, พื้น] — คู่ที่ใช้จริงในกฎ */
  const PAIRS: [string, string][] = [
    ['ink', 'bg'], ['ink', 'card'], ['ink-2', 'card'], ['ink-3', 'card'], ['ink-3', 'bg'],
    ['ink', 'surface-1'], ['ink', 'surface-3'], ['ink', 'grn-hi'], ['ink', 'steel-soft'], ['ink-2', 'surface-7'],
    ['steel-ink', 'card'], ['steel-ink', 'steel-soft'],
    ['ok', 'card'], ['warn', 'card'], ['due', 'card'], ['due', 'bg'], ['ok', 'ok-bg'], ['due', 'due-bg'], ['warn', 'warn-bg'],
    ['on-brand', 'steel-dk'], ['on-brand', 'steel-dk-2'], ['on-brand', 'ok-fill'], ['on-brand', 'danger'],
    ['on-brand-2', 'steel-dk'], ['on-brand-3', 'steel-dk'], ['on-brand-mute', 'steel-dk-2'], ['on-accent', 'accent'],
    ['due-ink', 'due-bg'], ['ok-ink', 'ok-bg'], ['warn-ink', 'warn-bg'],
    ['amber-ink', 'amber-bg'], ['amber-ink-2', 'amber-bg'], ['amber-ink-3', 'amber-bg-2'], ['amber-ink', 'amber-bg-3'],
    ['warn-ink', 'amber-bg-4'], ['amber-ink-3', 'amber-bg-5'],
    ['red-ink', 'red-bg'], ['red-ink', 'red-bg-2'], ['brown-ink', 'brown-bg'], ['orange-ink', 'orange-bg'],
    ['blue-ink', 'blue-bg'], ['gray-ink', 'gray-bg'], ['violet-ink', 'violet-bg'], ['edit-ink', 'edit-bg'],
    ['ink', 'pend-bg'], ['ink', 'amber-bg'],
  ];

  /**
   * ธีมสว่างมีสี่คู่ที่ต่ำกว่าเกณฑ์มาตั้งแต่ก่อนทำธีมมืด (ตัวหนังสือรอง --ink-3 · --warn · ชื่อร้านบนแถบเมนู)
   * แผนตกลงไว้ว่าไม่เปลี่ยนเฉดของธีมสว่าง จึงตรึงค่าไว้ไม่ให้แย่ลง — แก้เมื่อไรลบออกจากรายการนี้
   */
  const LIGHT_KNOWN: Record<string, number> = {
    'ink-3/card': 3.5, 'ink-3/bg': 3.2, 'warn/card': 3.9, 'warn/warn-bg': 3.6, 'on-brand-mute/steel-dk-2': 3.9,
  };

  it('ธีมมืด: ทุกคู่ผ่าน 4.5:1', () => {
    const bad = PAIRS.map(([f, b]) => [`${f}/${b}`, ratio(get(dark, f), get(dark, b))] as const)
      .filter(([, r]) => r < 4.5).map(([k, r]) => `${k} ${r.toFixed(2)}`);
    expect(bad).toEqual([]);
  });

  it('ธีมสว่าง: ทุกคู่ผ่าน 4.5:1 ยกเว้นคู่เดิมที่ตรึงไว้ (และต้องไม่แย่ลง)', () => {
    const bad = PAIRS.map(([f, b]) => [`${f}/${b}`, ratio(get(light, f), get(light, b))] as const)
      .filter(([k, r]) => r < (k in LIGHT_KNOWN ? LIGHT_KNOWN[k]! : 4.5)).map(([k, r]) => `${k} ${r.toFixed(2)}`);
    expect(bad).toEqual([]);
  });

  it('ธีมมืด: ตัวเลขใหญ่บนการ์ดสีประจำเรื่องผ่าน 4.5:1 ทั้งบนหัวการ์ดและบนพื้นการ์ด', () => {
    const bad: string[] = [];
    for (const r of all.filter((x) => x.sel.startsWith(`${DARK} [data-tone=`))) {
      const v = vars(r.body);
      for (const bg of [v.get('--tone-soft')!, get(dark, 'card')]) {
        const c = ratio(v.get('--tone-ink')!, bg);
        if (c < 4.5) bad.push(`${r.sel} ${c.toFixed(2)}`);
      }
    }
    expect(bad).toEqual([]);
  });

  it('ธีมมืด: ไอคอนเมนูเห็นชัดบนพื้นการ์ดและไทล์ (3:1 ตามเกณฑ์ของกราฟิก)', () => {
    const bad = Object.keys(dark).filter((k) => k.startsWith('--ic-') && k !== '--ic-on-card')
      .flatMap((k) => ['card', 'surface-3'].map((bg) => [k, bg, ratio(get(dark, k.slice(2)), get(dark, bg))] as const))
      .filter(([, , r]) => r < 3).map(([k, bg, r]) => `${k}/${bg} ${r.toFixed(2)}`);
    expect(bad).toEqual([]);
  });
});
