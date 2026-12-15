import { useEffect, useState } from 'react';

/**
 * วัดแผ่น A4 จริงในเบราว์เซอร์แล้วปรับการแบ่งหน้า — ใช้ร่วมกันระหว่างเอกสารขาย/ซื้อ (doc-sheets.tsx)
 * และใบวางบิล (app/income/billing/[id]/print/bill-sheets.tsx · 15 ธ.ค. 2569 ผู้ใช้ขอให้วัดหน้าจริงเหมือนกัน)
 * ตัวประเมิน (lib/doc-pages.ts · lib/billnote-pages.ts) ให้จุดเริ่ม · ตัวนี้แก้ส่วนที่ประเมินพลาด
 */

/* ---- แก้การแบ่งหน้าด้วยการวัดจริง (10 ธ.ค. 2569) ----
   ตัวประเมินใน lib/doc-pages.ts เผื่อไว้แล้ว แต่มีส่วนที่ประเมินไม่ได้ทุกแบบ (หัวร้านยาว · ฟอนต์ของเครื่อง)
   ใบเสนอราคาสิบรายการของอู่ออกมาช่องเซ็นชื่อตกไปอีกหน้า — จึงวัดแผ่นในเบราว์เซอร์ที่จะพิมพ์จริง
   ถ้าแผ่นไหนสูงเกิน A4 ย้ายรายการสุดท้ายของแผ่นนั้นลงหน้าถัดไป แล้ววัดใหม่จนไม่มีแผ่นล้น

   วัดแบบ "แผ่นตอนพิมพ์": ใส่คลาส paper-measure ที่ html ชั่วคราว (globals.css) ให้แผ่นกว้าง 210 มม. ขอบ 16/10/6 มม.
   เท่าตอนพิมพ์ วัดแล้วถอดคลาสออกในจังหวะเดียวกัน หน้าจอไม่กระพริบ
   ทุกขนาดจอ (15 ธ.ค. 2569) — เดิมวัดเฉพาะจอ ≥ 768px เพราะจอแคบกว่านั้นกระดาษบีบตามจอ ผังต่างจากตอนพิมพ์
   มือถือจึงได้แค่ค่าประเมิน ตอนนี้ paper-measure ใส่กฎผังของจอกว้างให้ด้วย (globals.css · กฎคู่ :where(html.paper-measure))
   แผ่นที่วัดบนมือถือเท่าแผ่นตอนพิมพ์ */
const SHEET_PX = (296.5 * 96) / 25.4;

function overflowingSheet(sel: string, count: number): number {
  const html = document.documentElement;
  html.classList.add('paper-measure');
  try {
    const sheets = [...document.querySelectorAll<HTMLElement>(`.printview ${sel}`)].slice(0, count);
    return sheets.findIndex((el) => el.getBoundingClientRect().height > SHEET_PX + 1);
  } finally {
    html.classList.remove('paper-measure');
  }
}

/* ดึงรายการกลับขึ้นหน้าก่อน (14 ธ.ค. 2569 · อู่ส่งคลิป: ใบเสร็จ 9 รายการ หน้าแรกเหลือบรรทัดว่างเกือบครึ่งแผ่น
   แต่รายการที่ 9 กับยอดรวมไปอยู่หน้าสอง) — เดิมการวัดเลื่อนรายการลงได้ทางเดียว ตัวประเมินเผื่อเกินเมื่อไร
   ก็เสียหน้าเปล่า ๆ ตอนนี้พอไม่มีแผ่นล้นแล้ว ลองย้ายรายการแรกของหน้าถัดไปขึ้นมาทีละรายการ
   (หน้าถัดไปหมดก็รวมเป็นหน้าเดียวกัน — ยอดรวม/ลายเซ็นขึ้นมาด้วย) วัดใหม่ ล้นก็คืนค่าเดิมแล้วไปรอยต่อหน้าถัดไป */
type Fit = { sizes: number[]; undo: number[] | null; seam: number; done: boolean };

/** แบ่งหน้าแล้วคืน fitted = วัดเสร็จแล้ว (หน้าพิมพ์ติด data-fit="done" ให้เทสต์รอได้)
 *  sel = แผ่นที่วัด (.paper.doc2 เอกสารขาย/ซื้อ · .paper.bn2 ใบวางบิล) — แผ่นของต้นฉบับมาก่อนสำเนาเสมอ */
export function useFitPages<T>(items: T[], estimate: T[][], sel: string): { pages: T[][]; fitted: boolean } {
  const [fit, setFit] = useState<Fit>(() => ({ sizes: estimate.map((p) => p.length), undo: null, seam: 0, done: false }));
  useEffect(() => {
    if (fit.done) return;
    let live = true;
    void (async () => {
      const { sizes, undo, seam } = fit;
      await document.fonts.ready;
      if (!live) return;
      /* แผ่นของต้นฉบับชุดเดียวพอ — สำเนาเนื้อหาเดียวกัน */
      const i = overflowingSheet(sel, sizes.length);
      if (undo) {
        /* ผลของการลองดึงขึ้น: ล้นก็คืนค่าเดิม แล้วรอยต่อนี้ถือว่าเต็มแล้ว · ไม่ล้นก็ลองดึงอีกรายการ */
        setFit(i >= 0 ? { sizes: undo, undo: null, seam: seam + 1, done: false } : { sizes, undo: null, seam, done: false });
        return;
      }
      if (i >= 0) {
        if (sizes[i] <= 1) { setFit({ ...fit, done: true }); return; }
        const next = [...sizes];
        next[i] -= 1;
        if (i + 1 < next.length) next[i + 1] += 1;
        else next.push(1);
        setFit({ sizes: next, undo: null, seam, done: false });
        return;
      }
      if (seam >= sizes.length - 1) { setFit({ ...fit, done: true }); return; }
      const next = [...sizes];
      next[seam] += 1;
      next[seam + 1] -= 1;
      setFit({ sizes: next.filter((n) => n > 0), undo: sizes, seam, done: false });
    })();
    return () => { live = false; };
  }, [fit]);
  const { sizes, done: fitted } = fit;

  const pages: T[][] = [];
  let k = 0;
  for (const n of sizes) { pages.push(items.slice(k, k + n)); k += n; }
  return { pages, fitted };
}
