'use client';

import { useEffect, useState } from 'react';
import type { DocDetail, ShopInfo } from '@/lib/queries';
import { baht, thDate } from '@/lib/format';
import { PrintButton } from '@/app/income/[id]/print/print-button';
import { BackFab } from './back-fab';
import { pageBudget, rowLines, rowMm, splitPages, symLines } from '@/lib/doc-pages';
import { COPY_LABELS, PRINT_TITLE } from '@/lib/doc-print';

/**
 * (client component — วัดแผ่นจริงในเบราว์เซอร์ที่ใช้พิมพ์ แล้วเลื่อนรายการลงหน้าถัดไปถ้าแผ่นล้น ดู useFitPages)
 *
 * หน้าพิมพ์เอกสาร A4 ตามต้นแบบ 14 ก.ย. 2569 22:37 (pagePrint ใน dgl-prototype-2569-09-13.html)
 *
 * ใช้ร่วมกันระหว่างเอกสารขาย (ใบเสนอราคา ใบส่งมอบ ใบกำกับภาษี ใบเสร็จ) และใบซื้อ/ค่าใช้จ่าย
 * เจ้าของกิจการเลือกให้เหมือนต้นแบบทุกอย่าง (15 ก.ย. 2569) — ไม่มีกรอบวิธีชำระเงิน หัก ณ ที่จ่าย
 * ยอดสุทธิ และจำนวนเงินตัวอักษรเหมือนหน้าพิมพ์เดิม · ดู docs/ui-layout-spec.md §13
 * ยกเว้นใบเสร็จ: ต่อท้ายยอดรวมด้วย หัก ณ ที่จ่าย (ถ้ามี) · ชำระแล้ว · คงค้างชำระ (ผู้ใช้ขอเพิ่ม 17 ก.ย. 2569)
 *
 * แบ่งหน้า A4 ด้วย lib/doc-pages.ts — ช่องลายเซ็นทุกหน้า ยอดรวมอยู่หน้าสุดท้าย · ทุกแผ่นสูงเท่า A4 พอดี ตารางยืดถึงท่อนล่าง (แถว tr.fill) ท่อนล่างติดท้ายกระดาษ
 */
export type Brand = { logoUrl: string; ownerName: string; signatureUrl: string; warrantyText: string };

/** คิวอาร์รับเงินของใบนี้ — สร้างที่หน้าพิมพ์ด้วย lib/pay-qr.ts (040) */
export type PayQrView = { dataUri: string; amount: number; promptpayId: string };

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

function overflowingSheet(count: number): number {
  const html = document.documentElement;
  html.classList.add('paper-measure');
  try {
    const sheets = [...document.querySelectorAll<HTMLElement>('.printview .paper.doc2')].slice(0, count);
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

/** แบ่งหน้าแล้วคืน fitted = วัดเสร็จแล้ว (หน้าพิมพ์ติด data-fit="done" ให้เทสต์รอได้) */
function useFitPages<T>(items: T[], estimate: T[][]): { pages: T[][]; fitted: boolean } {
  const [fit, setFit] = useState<Fit>(() => ({ sizes: estimate.map((p) => p.length), undo: null, seam: 0, done: false }));
  useEffect(() => {
    if (fit.done) return;
    let live = true;
    void (async () => {
      const { sizes, undo, seam } = fit;
      await document.fonts.ready;
      if (!live) return;
      /* แผ่นของต้นฉบับชุดเดียวพอ — สำเนาเนื้อหาเดียวกัน */
      const i = overflowingSheet(sizes.length);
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

function Kv({ l, v, mono, bold }: { l: string; v: string | number | null | undefined; mono?: boolean; bold?: boolean }) {
  return (
    <div className="kv">
      <b>{l}:</b>
      <span className={mono ? 'mono' : undefined} style={bold ? { fontWeight: 700 } : undefined}>{v || '-'}</span>
    </div>
  );
}

export function DocSheets({ doc, shop, brand, payQr }: {
  doc: DocDetail; shop: ShopInfo; brand: Brand; payQr?: PayQrView | null;
}) {
  const kind = doc.kind;
  /* ใบซื้อและค่าใช้จ่ายเป็นคู่ค้าฝั่งผู้ขายและไม่มีรถ — ต้นแบบกันเฉพาะ PO ค่าใช้จ่ายจึงได้กรอบรถว่างและหัว "ลูกค้า"
     ซึ่งไม่มีความหมายบนบันทึกค่าใช้จ่าย ทำให้เหมือนใบซื้อ */
  const buy = kind === 'PO' || kind === 'EX';
  const hasDisc = doc.items.some((it) => it.discPct > 0);

  const v = doc.vehicle ?? {};
  const plate = [v.plateA, v.plateB].filter(Boolean).join(' ') || doc.vehiclePlate || '';
  const prov = v.plateProv || v.plateProvince || '';
  const due = doc.creditDays > 0 && doc.dueDate ? thDate(doc.dueDate) : '-';

  /* บัญชีรับโอน — บัญชีที่ใบนี้รับโอนเข้า (อ้างอิงในรายการรับชำระ) ไม่งั้นบัญชีหลัก */
  const banks = shop.bankAccounts ?? [];
  const bank = banks.find((b) => b.no && doc.payments.some((p) => (p.ref ?? '').includes(b.no))) ?? banks[0];
  const showBank = (kind === 'RC' || kind === 'BN' || kind === 'IVT' || kind === 'IV') && !!bank;
  const sym = { complaints: symLines(doc.complaints), findings: symLines(doc.findings) };

  /* แบ่งหน้าตามความสูงของรายการ (lib/doc-pages.ts) — ที่ว่างต่อหน้าวัดจากหน้าพิมพ์จริง
     แล้วหักส่วนของใบนี้ที่ยาวกว่าใบที่วัด (ที่อยู่ ชื่อ อาการ) และส่วนท้าย (ยอดรวม · หมายเหตุ · แถบบัญชีหรือคิวอาร์) */
  const estimate = splitPages(doc.items, (it) => rowMm(rowLines(it, hasDisc)), pageBudget(kind, {
    vat: doc.vatMode !== 'none',
    wht: doc.whtAmount > 0,
    note: doc.note ?? '',
    warranty: kind === 'RC' ? (doc.warrantyText || brand.warrantyText || '') : null,
    foot: payQr ? 'qr' : showBank ? 'bank' : 'none',
  }, {
    name: doc.partyName ?? '',
    addr: doc.partyAddrText ?? '',
    vehicleOther: !!v.other,
    complaints: doc.complaints,
    findings: doc.findings,
  }));
  const { pages, fitted } = useFitPages(doc.items, estimate);
  const N = pages.length;

  /* ต้นฉบับทั้งชุด แล้วสำเนาทั้งชุด (ผู้ใช้กำหนด 19 ก.ย. 2569)
     เอกสารสามหน้าจึงพิมพ์ออกมาหกแผ่น ไม่ใช่สลับต้นฉบับ/สำเนาทีละหน้า */
  const sheets = COPY_LABELS.flatMap((copy) => pages.map((chunk, pi) => ({ copy, chunk, pi })));
  const paid = Math.round(doc.payments.reduce((s, p) => s + p.amount, 0) * 100) / 100;
  const outstanding = Math.max(0, Math.round((doc.payable - paid) * 100) / 100);
  const owner = (kind === 'QT' ? doc.proposer : doc.receivedBy) || brand.ownerName || '..........................';
  /* ตำแหน่งงานใต้ชื่อผู้ลงนาม (ผู้ใช้กำหนด 19 ก.ย. 2569)
     ขึ้นเฉพาะเมื่อชื่อที่พิมพ์เป็นคนเดียวกับคนที่สร้างเอกสาร — ไม่งั้นจะเอาตำแหน่งของคนหนึ่ง
     ไปแปะใต้ชื่ออีกคน (ช่องผู้รับเงินบนใบพิมพ์ชื่อใครก็ได้) */
  const ownerTitle = doc.creatorJobTitle && owner.trim() === doc.creatorName.trim() ? doc.creatorJobTitle : '';

  /* ช่องลายเซ็นทุกหน้า (14 ธ.ค. 2569 · ผู้ใช้ส่งใบกำกับภาษีตัวอย่าง: "ทุกหน้าต้องมีช่องให้เซ็น ถ้ามากกว่า 1 หน้า
     ทุกหน้าเซ็นเฉย ๆ แต่หน้าสุดท้ายมีสรุป + เซ็น") — หน้าก่อนหน้าสุดท้ายมีแค่ช่องเซ็น ยอดรวมอยู่หน้าสุดท้ายหน้าเดียว
     ที่ว่างของหน้าเหล่านี้หักช่องเซ็นไว้แล้วใน lib/doc-pages.ts (SIGN_MM) */
  const signs = (
    <div className="sign">
      <div><div className="line" />ผู้รับสินค้า</div>
      <div>
        {brand.signatureUrl ? (
          /* eslint-disable-next-line @next/next/no-img-element */
          <img src={brand.signatureUrl} alt="" style={{ height: 26, display: 'block', margin: '0 auto -26px', objectFit: 'contain' }} />
        ) : null}
        <div className="line" />
        {kind === 'RC' ? 'ผู้รับเงิน' : kind === 'QT' ? 'ผู้เสนอราคา' : 'ผู้ส่งมอบงาน'}
        <br /><span style={{ fontSize: 11 }}>( {owner} )</span>
        {ownerTitle ? <><br /><span className="sign-title">{ownerTitle}</span></> : null}
      </div>
      <div><div className="line" />{kind === 'QT' ? 'ผู้อนุมัติซ่อม' : 'ผู้มีอำนาจลงนาม'}</div>
    </div>
  );

  return (
    <>
      <div className="printbar">
        <PrintButton label="🖨 พิมพ์ / บันทึก PDF" />
        <span className="subtle">
          กระดาษ A4 · ต้นฉบับ {N} หน้า แล้วสำเนาอีก {N} หน้า
          {N > 1 ? ' (รายการเกินหน้าแรก ระบบขึ้นหน้าใหม่ให้)' : ''}
        </span>
      </div>

      <BackFab solo fallbackHref={buy ? `/expense/${doc.id}` : `/income/${doc.id}`} />

      <div className="printview" data-fit={fitted ? 'done' : 'pending'}>
        {sheets.map(({ copy, chunk, pi }, si) => (
          <div className="paper doc2" key={si}>
            <div className="doc-head">
              {brand.logoUrl ? (
                /* eslint-disable-next-line @next/next/no-img-element */
                <img className="lg" src={brand.logoUrl} alt="" />
              ) : null}
              <div className="co">
                <b>{shop.name}</b>
                <div>{shop.addrText || ''}</div>
                <div>โทร {shop.tel || '-'} · เลขประจำตัวผู้เสียภาษี {shop.taxId || '-'}</div>
              </div>
              <div className="doc-meta">
                <h1>{PRINT_TITLE[kind] ?? kind}</h1>
                <div className="docno-big mono">{doc.docNo}</div>
                <div className="copy-tag">{copy}</div>
                {N > 1 ? <div style={{ fontSize: 11 }}>หน้า {pi + 1} / {N}</div> : null}
              </div>
            </div>

            {pi === 0 ? (
              <>
                <div className="box party2">
                  <div>
                    <h4>{buy ? 'ผู้ขาย' : 'ลูกค้า'}</h4>
                    <Kv l="ชื่อ" v={doc.partyName} />
                    <Kv l="ที่อยู่" v={doc.partyAddrText} />
                    <Kv l="เลขประจำตัวผู้เสียภาษี" v={doc.partyTaxId} mono />
                    <Kv l="โทร" v={doc.partyTel} mono />
                  </div>
                  <div>
                    <h4>ข้อมูลเอกสาร</h4>
                    <Kv l="เลขที่" v={doc.docNo} mono bold />
                    <Kv l="วันที่" v={thDate(doc.docDate)} />
                    <Kv l="อ้างอิง" v={doc.parent?.docNo || doc.refDocNo} mono />
                    {kind === 'QT' ? (
                      <Kv l="ยืนราคา" v="30 วัน" />
                    ) : (
                      <>
                        <Kv l="เงื่อนไขชำระเงิน" v={doc.creditDays > 0 ? `เครดิต ${doc.creditDays} วัน` : 'เงินสด'} />
                        <Kv l="วันครบกำหนดชำระ" v={due} />
                      </>
                    )}
                  </div>
                </div>

                {buy ? null : (
                  <div className="box veh3">
                    <h4>รถยนต์ที่เข้ารับบริการ</h4>
                    <div className="g3">
                      <Kv l="ยี่ห้อ / รุ่น" v={[v.brand, v.model].filter(Boolean).join(' ')} />
                      <Kv l="ปี / สี" v={[v.year, v.color].filter(Boolean).join(' / ')} />
                      <Kv l="ทะเบียน" v={plate ? `${plate}${prov ? ` ${prov}` : ''}` : ''} mono bold />
                      <Kv l="เลขไมล์" v={v.mileage ? `${Number(v.mileage).toLocaleString('en-US')} กม.` : ''} mono />
                      <Kv l="เลขเครื่องยนต์" v={v.engineNo} mono />
                      <Kv l="เลขตัวถัง" v={v.chassisNo} mono />
                      {v.other ? <Kv l="อื่นๆ" v={v.other} /> : null}
                    </div>
                  </div>
                )}

                {/* อาการที่แจ้งกับที่ตรวจพบวางคู่กัน (10 ธ.ค. 2569) — เดิมซ้อนกันสองกล่อง กินที่ราว 50 มม.
                    ใบเสนอราคาจึงเหลือที่ให้รายการแค่ 8 บรรทัดและยังล้นแผ่นบางใบ · คู่กันคืนที่ให้ตารางราว 25 มม. */}
                {/* แสดงเฉพาะข้อที่มีข้อมูล (15 ธ.ค. 2569 · ทีมแจ้ง: กล่องกินสามบรรทัดแม้ไม่ได้กรอก)
                    กล่องหนึ่งว่างอีกกล่องมี → กล่องว่างขึ้น "-" · ว่างทั้งคู่ → ไม่มีกรอบอาการ ที่คืนให้ตาราง */}
                {kind === 'QT' && (sym.complaints.length || sym.findings.length) ? (
                  <div className="qt-sym">
                    {([['อาการที่แจ้ง', sym.complaints], ['อาการที่ตรวจพบ', sym.findings]] as const).map(([t, xs]) => (
                      <div className="box" key={t}>
                        <h4>{t}</h4>
                        {xs.length
                          ? xs.map((x, i) => <div className="kv" key={i}><b>{i + 1}.</b><span>{x}</span></div>)
                          : <div className="kv"><span>-</span></div>}
                      </div>
                    ))}
                  </div>
                ) : null}
              </>
            ) : null}

            <table className="doc">
              <thead>
                <tr>
                  <th style={{ width: 46 }}>ลำดับ</th>
                  <th style={{ width: 96 }}>รหัสสินค้า</th>
                  <th>รายการ</th>
                  <th style={{ width: 88 }}>จำนวน</th>
                  <th style={{ width: 80 }}>ราคา/หน่วย</th>
                  {hasDisc ? <th style={{ width: 54 }}>ส่วนลด</th> : null}
                  <th style={{ width: 90 }}>จำนวนเงิน</th>
                </tr>
              </thead>
              <tbody>
                {chunk.map((it) => (
                  <tr key={it.lineNo}>
                    <td style={{ textAlign: 'center' }}>{it.lineNo}</td>
                    <td>{it.code}</td>
                    <td>{it.name}</td>
                    <td style={{ textAlign: 'right', whiteSpace: 'nowrap' }}>{it.qty.toLocaleString('en-US')}{it.unit ? ` ${it.unit}` : ''}</td>
                    <td style={{ textAlign: 'right' }}>{baht(it.unitPrice)}</td>
                    {hasDisc ? <td style={{ textAlign: 'right' }}>{it.discPct > 0 ? `${it.discPct}%` : ''}</td> : null}
                    <td style={{ textAlign: 'right' }}>{baht(it.lineTotal)}</td>
                  </tr>
                ))}
                {/* แถวยืดท้ายตาราง (15 ธ.ค. 2569 · ผู้ใช้เลือกแบบทีม) — กินที่ที่เหลือของแผ่น เส้นคอลัมน์ลากถึงท่อนล่าง
                    ท่อนล่าง (ช่องเซ็น หรือยอดสรุป + ช่องเซ็น) จึงติดท้ายกระดาษ ไม่มีช่องขาวคั่น · globals.css tr.fill */}
                <tr className="fill" aria-hidden="true">
                  {Array.from({ length: hasDisc ? 7 : 6 }, (_, j) => <td key={j} />)}
                </tr>
              </tbody>
            </table>

            {/* หน้าที่มีต่อ: ช่องเซ็นท้ายกระดาษ · หน้าสุดท้าย: ยอดสรุป + ช่องเซ็นท้ายกระดาษ (ตารางยืดลงมาชน) */}
            {pi < N - 1 ? (
              <>
                {signs}
                <div className="brandfoot"><span>DriveGoLight! · {shop.name}</span><span>{doc.docNo} · ต่อหน้าถัดไป</span></div>
              </>
            ) : (
              <>
                <div className="tail2">
                  <div className="notes">
                    <div className="box"><h4>หมายเหตุ</h4><div style={{ whiteSpace: 'pre-wrap' }}>{doc.note || '-'}</div></div>
                    {kind === 'RC' ? (
                      <div className="box">
                        <h4>การรับประกัน</h4>
                        <div style={{ whiteSpace: 'pre-wrap' }}>{doc.warrantyText || brand.warrantyText || ''}</div>
                      </div>
                    ) : null}
                  </div>
                  <table className="totals2">
                    <tbody>
                      <tr><td>รวมเป็นเงิน</td><td>{baht(doc.subtotal)}</td></tr>
                      <tr>
                        <td>ส่วนลด{doc.discountMode === 'pct' && doc.discountPct > 0 ? ` ${doc.discountPct}%` : ''}</td>
                        <td>{baht(doc.discount)}</td>
                      </tr>
                      {doc.vatMode !== 'none' ? (
                        <>
                          <tr><td>มูลค่าก่อนภาษี</td><td>{baht(doc.netAmount)}</td></tr>
                          <tr><td>ภาษีมูลค่าเพิ่ม {doc.vatRate}%</td><td>{baht(doc.vatAmount)}</td></tr>
                        </>
                      ) : null}
                      <tr><td><b>รวมทั้งสิ้น</b></td><td><b>{baht(doc.grandTotal)}</b></td></tr>
                      {/* ใบเสร็จ: ยอดที่รับแล้วและที่ยังค้าง ณ ตอนพิมพ์ (ผู้ใช้แจ้ง 17 ก.ย. 2569 — ต้นแบบไม่มี)
                          คงค้างคิดจากยอดต้องชำระหลังหัก ณ ที่จ่าย จึงต้องโชว์บรรทัดหักด้วย ไม่งั้นบวกลบไม่ลงกัน */}
                      {kind === 'RC' ? (
                        <>
                          {doc.whtAmount > 0 ? (
                            <tr className="pay-wht"><td>หัก ณ ที่จ่าย {doc.whtRate}%</td><td>−{baht(doc.whtAmount)}</td></tr>
                          ) : null}
                          <tr className="pay-paid"><td>ชำระแล้ว</td><td>{baht(paid)}</td></tr>
                          <tr className="pay-out"><td><b>คงค้างชำระ</b></td><td><b>{baht(outstanding)}</b></td></tr>
                        </>
                      ) : null}
                    </tbody>
                  </table>
                </div>

                {signs}

                {payQr ? (
                  <div className="payqr">
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={payQr.dataUri} alt={`คิวอาร์พร้อมเพย์ ยอด ${baht(payQr.amount)} บาท`} />
                    <div>
                      <b>สแกนจ่ายด้วยแอปธนาคาร (พร้อมเพย์)</b>
                      <div>
                        ยอดชำระ <b className="mono">{baht(payQr.amount)}</b> บาท
                        {/* ยอดในคิวอาร์คือยอดค้าง — ต่างจาก "รวมทั้งสิ้น" เมื่อมีหัก ณ ที่จ่ายหรือจ่ายมาแล้วบางส่วน
                            บอกไว้ให้ลูกค้าไม่สงสัยว่าทำไมตัวเลขสองที่ไม่เท่ากัน */}
                        {Math.abs(payQr.amount - doc.grandTotal) > 0.004 ? (
                          <span className="payqr-bank">
                            {' '}({[
                              doc.whtAmount > 0 ? `หัก ณ ที่จ่าย ${baht(doc.whtAmount)}` : '',
                              paid > 0.004 ? `ชำระแล้ว ${baht(paid)}` : '',
                            ].filter(Boolean).join(' · ') || 'ยอดคงค้าง'})
                          </span>
                        ) : null}
                      </div>
                      <div>พร้อมเพย์ <span className="mono">{payQr.promptpayId}</span></div>
                      {showBank ? (
                        <div className="payqr-bank">
                          หรือโอนเข้าบัญชี ธนาคาร {bank!.bank} · เลขที่ <b className="mono">{bank!.no}</b> · {bank!.name}
                        </div>
                      ) : null}
                    </div>
                  </div>
                ) : showBank ? (
                  <div className="bankline2">
                    <b>ชำระเงินโอนเข้าบัญชี:</b> ธนาคาร {bank!.bank} · เลขที่บัญชี <b className="mono">{bank!.no}</b> · ชื่อบัญชี {bank!.name}
                  </div>
                ) : null}
                <div className="brandfoot"><span>DriveGoLight! · {shop.name}</span><span>{doc.docNo}</span></div>
              </>
            )}
          </div>
        ))}
      </div>
    </>
  );
}
