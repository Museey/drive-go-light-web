import Link from 'next/link';
import { can, hasSessionCookie, requireSession } from '@/lib/auth';
import { canCost, canHomeReport, HIDDEN_COST } from '@/lib/perms';
import { Landing } from '@/components/landing';
import { landingMetadata } from '@/components/landing-meta';
import { Shell } from '@/components/shell';
import { DateRange } from '@/components/date-range';
import { Icon } from '@/components/icon';
import { getHomeSummary, getShop } from '@/lib/queries';
import { getTaxSummary } from '@/lib/reports';
import { listPendingItems } from '@/lib/pending';
import { baht, KIND_SHORT, monthLabel } from '@/lib/format';
import { OwingList, SalesBars } from '@/components/sales-bars';
import { partyKey } from '@/lib/party-groups';
import { query } from '@/lib/auth';
import { DOC_GROUPS, docsIssuedWith, isDocGroup } from '@/lib/docs-issued';
import { DocsIssuedCard } from '@/components/docs-issued-card';

/**
 * การ์ดตัวเลขเล็กของจอแคบ (ต้นแบบ `a.mstat`) — ไม่มีสิทธิ์ไปหน้านั้นก็เป็นการ์ดเฉย ๆ ไม่ใช่ลิงก์
 * `k` ใช้ผูกกับเทสต์ที่ตรวจว่าการ์ดเล็กพาไปที่เดียวกับปุ่มบนการ์ดใหญ่
 */
function MStat({ k, href, lbl, val, unit, sub, tone, wide }: {
  k: string; href?: string | null; lbl: string; val: string; unit?: string; sub?: string;
  tone?: 'ok' | 'warn' | 'due' | ''; wide?: boolean;
}) {
  const body = (
    <>
      <span className="lbl">{lbl}</span>
      <span className={tone ? `val ${tone}` : 'val'}>{val}{unit ? <> <small>{unit}</small></> : null}</span>
      {sub ? <span className="sub">{sub}</span> : null}
    </>
  );
  const cls = wide ? 'mstat wide' : 'mstat';
  return href
    ? <Link className={cls} data-k={k} href={href}>{body}</Link>
    : <div className={cls} data-k={k}>{body}</div>;
}

const PERM_LABEL: Record<string, string> = {
  customer: 'ข้อมูลลูกค้า / ผู้ขาย', income: 'รายรับ', expense: 'รายจ่าย',
  stock: 'สินค้า', finance: 'บัญชี / การเงิน', settings: 'ตั้งค่าร้าน',
};

export const dynamic = 'force-dynamic';

/**
 * แท็กของหน้านี้เขียนไว้สำหรับผู้เข้าชม เพราะนี่คือหน้าที่เครื่องมือค้นหาและตัวอ่านลิงก์เห็น
 * (คนที่ล็อกอินแล้วเห็นหน้าแรกของระบบ ซึ่งไม่มีใครเอาไปแชร์และไม่ถูกจัดทำดัชนีอยู่แล้ว)
 */
export const metadata = landingMetadata;

/**
 * `/` ทำหน้าที่สองอย่าง
 *
 *   ยังไม่เคยเข้าใช้ (ไม่มีคุกกี้เซสชันเลย) → หน้าแนะนำระบบสำหรับผู้เข้าชม
 *   เคยเข้าใช้แล้ว                        → หน้าแรกของระบบเหมือนเดิมทุกประการ
 *
 * ทำแบบนี้เพราะที่อยู่หลักของระบบคือโดเมนเปล่า ๆ ซึ่งคนที่ยังไม่เป็นลูกค้าพิมพ์เข้ามา
 * แล้วเจอแต่ช่องกรอกรหัสผ่าน โดยไม่มีอะไรบอกเลยว่านี่คือโปรแกรมอะไร
 *
 * **พฤติกรรมของคนที่ล็อกอินอยู่ไม่เปลี่ยน** และคุกกี้ที่หมดอายุแล้วยังเด้งไปหน้าล็อกอินเหมือนเดิม
 * (requireSession เป็นคนเด้ง) · ออกจากระบบแล้วก็ยังไปจบที่ `/login` เพราะ /logout พาไปเอง
 */
export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ denied?: string; from?: string; to?: string; dk?: string }>;
}) {
  if (!(await hasSessionCookie())) return <Landing />;

  const session = await requireSession();
  const sp = await searchParams;
  const seesIncome = can(session, 'income');
  const seesFinance = can(session, 'finance');
  const seesStock = can(session, 'stock');
  const seesReport = canHomeReport(session);
  /* ตัวเลขที่คิดจากต้นทุน (เงินจม · ประมาณการเงินที่ต้องสั่ง · มูลค่าล็อตใกล้หมดอายุ) ต้องซ่อนตามสิทธิ์ "เห็นต้นทุน"
     เหมือนหน้าสินค้า — เดิม (ก่อน 29 พ.ย. 2569) หน้าแรกแสดงตัวเลขพวกนี้ให้ทุกคนที่เห็นรายงานสรุป */
  const seesCost = canCost(session);
  const costText = (v: number) => (seesCost ? baht(v) : HIDDEN_COST);

  /* การ์ด "เอกสารที่ออก" — ชนิดที่เลือกอยู่ใน ?dk= ค่าเริ่มต้นคือใบเสนอราคา
     เห็นเฉพาะชนิดของเมนูที่มีสิทธิ์เข้า · ชนิดที่ไม่มีสิทธิ์พิมพ์ใส่ URL เองก็ถอยไปตัวแรกที่มีสิทธิ์ */
  const docGroups = DOC_GROUPS.filter((g) => can(session, g.perm));
  const docGroup = docGroups.find((g) => g.key === sp.dk && isDocGroup(sp.dk)) ?? docGroups[0] ?? null;

  /* **ทีละตัว ไม่ใช่ Promise.all** — แต่ละตัวยืมสายเชื่อมต่อของตัวเอง ยิงพร้อมกันห้าตัว = หน้าแรกครั้งเดียว
     ใช้สายครบทั้ง DB_POOL_MAX (5) คนที่สองที่เปิดหน้าไหนก็ตามต้องรอ และรอเกิน 10 วินาทีก็ล้ม
     (เครื่องจริง 28 พ.ย. 2569 — หน้าแรกเปิดซ้อนกันสองสามครั้งแล้วทั้งระบบขึ้น 502)
     ไม่ได้ช้าลงจริง: ฐานข้อมูลมี CPU ไม่ถึงหนึ่งแกน คิวรีที่ยิงพร้อมกันแค่แย่งเวลากันเอง */
  const shop = await getShop();
  const summary = await getHomeSummary(sp.from, sp.to);
  /* การ์ดภาษีเป็นรายงานสรุปเหมือนการ์ดอื่น — คนที่ถูกปิด "เห็นรายงานสรุปในหน้าแรก" ไม่เห็น
     เดิม (ก่อน 29 พ.ย. 2569) จอกว้างยังแสดงการ์ดนี้ให้คนที่มีเมนูบัญชี เพราะผูกกับสิทธิ์เมนูอย่างเดียว */
  const tax = seesReport && seesFinance ? await getTaxSummary() : null;
  /* รายการค้างทำ = ชื่อที่ขายไปแล้วแต่ยังไม่มีรหัสในทะเบียน (05.2) — หน้าแรกบอกแค่จำนวน */
  const pendingNames = seesStock ? await listPendingItems() : [];
  const issued = seesReport && docGroup
    ? await query((c) => docsIssuedWith(c, docGroup.key, sp.from, sp.to)) : null;
  const pendingLines = pendingNames.reduce((n, p) => n + p.lineCount, 0);

  const ranged = Boolean(sp.from || sp.to);

  return (
    <Shell current="/" title="หน้าแรก"
           sub={`${shop.vatRegistered ? `ภาษีมูลค่าเพิ่ม ${shop.vatRate}%` : 'ไม่จดภาษีมูลค่าเพิ่ม'} · หัก ณ ที่จ่าย ${shop.whtRate}%`}>
      {sp.denied ? (
        <div className="note" style={{ background: 'var(--due-bg)', borderColor: 'var(--due-line)', color: 'var(--due-ink)' }}>
          คุณไม่มีสิทธิ์เข้าเมนู <b>{PERM_LABEL[sp.denied] ?? sp.denied}</b> — ติดต่อเจ้าของกิจการหากต้องใช้งาน
        </div>
      ) : null}

      {seesReport ? (
        <div className="card" style={{ marginBottom: 18 }}>
          <DateRange base="/" from={sp.from} to={sp.to} />
        </div>
      ) : null}

      {/* ---------- จอต่ำกว่า 1280: การ์ดเล็กตามต้นแบบทั้งหมด (ผู้ใช้เลือก · ต้นแบบ mHome) ----------
           ทุกใบพาไปที่เดียวกับปุ่มบนการ์ดใหญ่ และใช้เงื่อนไขสิทธิ์ชุดเดียวกัน
           เรนเดอร์ทั้งสองแบบเสมอแล้วสลับด้วย CSS — เซิร์ฟเวอร์ไม่รู้ความกว้างจอ (สเปก §2) */}
      {seesReport ? (
        <div className="mhome">
          <section className="m-sec">
            <h2>ภาพรวมการเงิน</h2>
            <div className="mstat-grid">
              <MStat k="sales" href={seesIncome ? '/income?kind=RC&hist=1' : null} lbl="📈 ยอดขาย"
                     val={baht(summary.salesTotal)} unit="บาท"
                     sub={`${summary.salesDocCount.toLocaleString('en-US')} ใบ`} tone="ok" />
              <MStat k="spend" href={can(session, 'expense') ? '/expense' : null} lbl="🛒 รายจ่าย"
                     val={baht(summary.spendTotal)} unit="บาท" sub="ซื้อสินค้า + ค่าใช้จ่าย" />
              <MStat k="ar" href={seesFinance ? '/finance/ar' : null} lbl="📥 ลูกหนี้"
                     val={baht(summary.arOutstanding)} unit="บาท" sub={`${summary.ar.count} ใบค้าง`}
                     tone={summary.arOutstanding > 0.004 ? 'warn' : ''} />
              <MStat k="ap" href={seesFinance ? '/finance/ap' : null} lbl="📤 เจ้าหนี้"
                     val={baht(summary.apOutstanding)} unit="บาท" sub={`${summary.ap.count} ใบค้าง`}
                     tone={summary.apOutstanding > 0.004 ? 'due' : ''} />
            </div>
          </section>

          {/* การ์ดเดียวกับจอกว้าง — จอแคบก็ต้องเลือกชนิดเอกสารดูได้ */}
          {issued ? (
            <section className="m-sec">
              <DocsIssuedCard report={issued} from={sp.from} to={sp.to}
                              options={docGroups.map((g) => ({ key: g.key, label: g.label }))}
                              canOpen />
            </section>
          ) : null}

          {([
            { title: 'ลูกหนี้จากการขาย', side: summary.ar, base: '/finance/ar', empty: 'ไม่มีลูกหนี้คงค้าง' },
            { title: 'เจ้าหนี้การค้า', side: summary.ap, base: '/finance/ap', empty: 'ไม่มีเจ้าหนี้คงค้าง' },
          ] as const).map((sec) => (
            <section key={sec.base} className="m-sec">
              <h2>{sec.title}<span className="cnt">รวม {baht(sec.side.total)}</span></h2>
              {sec.side.top.length === 0 ? <div className="m-empty">{sec.empty}</div> : (
                <div className="mcards">
                  {sec.side.top.map((r) => {
                    const body = (
                      <>
                        <span className="who">
                          <b className="nm">{r.name}</b>
                          <span className="meta">{r.count} ใบ</span>
                        </span>
                        <span className="amt"><span className="n">{baht(r.amount)}</span><span className="u">บาท คงค้าง</span></span>
                        <span className="chev" aria-hidden="true">›</span>
                      </>
                    );
                    const key = partyKey({ partyId: r.partyId, partyName: r.name });
                    return seesFinance
                      ? <Link key={key} className="mparty" href={`${sec.base}?party=${encodeURIComponent(key)}`}>{body}</Link>
                      : <div key={key} className="mparty">{body}</div>;
                  })}
                </div>
              )}
            </section>
          ))}

          <section className="m-sec">
            <h2>ค้างดำเนินการ</h2>
            <div className="mstat-grid">
              <MStat k="reorder" href={seesStock ? '/stock?reorder=1' : null} lbl="📦 สินค้าที่ต้องสั่งซื้อ"
                     val={String(summary.reorderCount)} unit="รายการ" sub="ควรสั่งเพิ่ม"
                     tone={summary.reorderCount > 0 ? 'warn' : ''} />
              {seesIncome ? (
                <MStat k="openqt" href="/income?kind=QT&open=1&hist=1" lbl="🚚 งานค้างส่งมอบ"
                       val={String(summary.openQuoteCount)} unit="ใบ" sub="ยังไม่ออกใบต่อ"
                       tone={summary.openQuoteCount > 0 ? 'warn' : ''} />
              ) : null}
              {seesIncome ? (
                <MStat k="norc" href="/income?norc=1&hist=1" lbl="🧾 ใบส่งมอบรอออกใบเสร็จ"
                       val={String(summary.awaitReceiptCount)} unit="ใบ" sub="ตัดสต๊อกแล้ว ยังไม่ออกใบเสร็จ"
                       tone={summary.awaitReceiptCount > 0 ? 'warn' : ''} />
              ) : null}
              {seesStock ? (
                <MStat k="pending" href="/stock/pending" lbl="⏳ รายการค้างทำ"
                       val={String(pendingNames.length)} unit="ชื่อ" sub="ยังไม่ผูกทะเบียน"
                       tone={pendingNames.length > 0 ? 'warn' : ''} />
              ) : null}
              <MStat k="dead" href={seesStock ? '/stock?flag=dead' : null} lbl="🗄 ค้างสต๊อก ≥ 6 เดือน"
                     val={String(summary.deadCount)} unit="รายการ" sub={`เงินจม ${costText(summary.deadValue)}`}
                     tone={summary.deadCount > 0 ? 'warn' : ''} />
              {summary.expiringCount > 0 ? (
                <MStat k="expiring" href={seesStock ? '/stock/expiry' : null} lbl="⌛ ของใกล้หมดอายุ"
                       val={String(summary.expiringCount)} unit="ล็อต"
                       sub={summary.expiredCount > 0 ? `หมดอายุแล้ว ${summary.expiredCount} ล็อต` : undefined}
                       tone={summary.expiredCount > 0 ? 'due' : 'warn'} />
              ) : null}
            </div>
          </section>

          {tax?.latest ? (
            <section className="m-sec">
              <h2>ภาษีงวดล่าสุด<span className="cnt">{monthLabel(tax.latest.key)}</span></h2>
              {/* ร้านที่ไม่จด VAT ไม่มีภาษีขาย–ภาษีซื้อให้นำส่งหรือยกเครดิต (ผู้ใช้เลือก 2 ต.ค. 2569) — เหลือหัก ณ ที่จ่าย */}
              {shop.vatRegistered ? (
              <div className="mtax">
                <div className="mstat"><span className="lbl">ภาษีขาย</span><span className="val">{baht(tax.latest.out)}</span></div>
                <div className="mstat"><span className="lbl">ภาษีซื้อ</span><span className="val">{baht(tax.latest.in)}</span></div>
                <div className="mstat net">
                  <span className="lbl">{tax.latest.payable > 0.004 ? 'ต้องนำส่ง' : 'เครดิตยกไป'}</span>
                  <span className={tax.latest.payable > 0.004 ? 'val due' : 'val ok'}>
                    {baht(tax.latest.payable > 0.004 ? tax.latest.payable : tax.carryForward)}
                  </span>
                </div>
              </div>
              ) : null}
              {/* ต้นแบบไม่มี — แต่เป็นยอดที่ต้องนำส่งจริงตามกฎหมาย จึงไม่ตัดทิ้ง */}
              <div className="mstat-grid" style={{ marginTop: 12 }}>
                <MStat k="wht" href="/finance/sales" lbl="หัก ณ ที่จ่ายที่ต้องนำส่ง" wide
                       val={baht(tax.whtToRemit)} unit="บาท" sub={`ลูกค้าหักจากอู่ไว้ ${baht(tax.whtWithheld)}`} />
              </div>
            </section>
          ) : null}
        </div>
      ) : null}

      {/* ---------- การ์ดสรุป ตามรุ่น 6.4 ----------
           แต่ละใบมีปุ่มพาไปหน้าที่ทำงานต่อได้ ไม่ใช่แค่บอกตัวเลขแล้วปล่อยให้หาเอง

           พนักงานที่ถูกปิดสิทธิ์ "เห็นรายงานสรุปหน้าแรก" จะเหลือแค่การ์ดเมนูใช้งาน
           ไม่เห็นยอดขาย ลูกหนี้ เจ้าหนี้ และภาษี ตามรุ่น 6.4 */}
      {seesReport ? (
      <div className="hgrid" style={{ marginBottom: 16 }}>

        <div className="hcard" data-tone="blue">
          <header>
            <Icon name="sales" size={22} color="#1F5FBF" />
            <h2>สรุปยอดขาย{ranged ? ' (ช่วงที่เลือก)' : ''}</h2>
            {seesIncome ? (
              <Link className="go" href="/income?kind=RC&hist=1">ดูใบเสร็จทั้งหมด<span className="ar">→</span></Link>
            ) : null}
          </header>
          <div className="body">
            {/* ยอดสุทธิรับแบบรุ่น 6.4 — ยอดก่อนภาษีดูได้ที่หน้า 06.1 ซึ่งแยกช่องไว้แล้ว */}
            <div className="big">{baht(summary.salesTotal)} <small>บาท สุทธิรับ</small></div>
            <div className="row"><span>จำนวนใบ</span><b>{summary.salesDocCount.toLocaleString('en-US')}</b></div>
            <div className="row"><span>เฉลี่ยต่อใบ</span><b>{baht(summary.salesAvg)}</b></div>
            <div className="row"><span>รับชำระแล้ว</span><b style={{ color: 'var(--ok)' }}>{baht(summary.salesPaid)}</b></div>
            {/* กราฟไม่ขยับตามช่วงวันที่ที่เลือก — "12 เดือนล่าสุด" ต้องแปลว่า 12 เดือนล่าสุดเสมอ */}
            <SalesBars months={summary.salesBars} />
          </div>
        </div>

        {issued ? (
          <DocsIssuedCard report={issued} from={sp.from} to={sp.to}
                          options={docGroups.map((g) => ({ key: g.key, label: g.label }))}
                          canOpen />
        ) : null}

        <div className="hcard" data-tone="orange">
          <header>
            <Icon name="cart" size={22} color="#C25A18" />
            <h2>รายจ่ายในช่วงเดียวกัน</h2>
            {can(session, 'expense') ? (
              <Link className="go" href="/expense">ดูรายจ่าย<span className="ar">→</span></Link>
            ) : null}
          </header>
          <div className="body">
            <div className="big">{baht(summary.spendTotal)} <small>บาท</small></div>
            <div className="row"><span>ซื้อสินค้า</span><b>{baht(summary.spendBuy)}</b></div>
            <div className="row"><span>ค่าใช้จ่ายกิจการ</span><b>{baht(summary.spendExpense)}</b></div>
          </div>
        </div>

        <div className="hcard" data-tone="green">
          <header>
            <Icon name="ar" size={22} color="#1D7A5F" />
            <h2>สรุปลูกหนี้จากการขาย</h2>
            {seesFinance ? (
              <Link className="go" href="/finance/ar">ไปหน้าตัดชำระ<span className="ar">→</span></Link>
            ) : null}
          </header>
          <div className="body">
            <div className="big" style={{ color: summary.arOutstanding > 0.004 ? 'var(--warn)' : undefined }}>
              {baht(summary.arOutstanding)} <small>บาท</small>
            </div>
            <div className="row"><span>ใบที่ยังค้าง</span><b>{summary.ar.count}</b></div>
            <div className="row">
              <span>เกินกำหนดชำระ</span>
              <b style={summary.ar.overdueCount > 0 ? { color: 'var(--due)' } : undefined}>
                {summary.ar.overdueCount} ใบ · {baht(summary.ar.overdueTotal)}
              </b>
            </div>
            <div className="label" style={{ marginTop: 12 }}>ลูกค้าที่ค้างมากที่สุด</div>
            <OwingList rows={summary.ar.top} empty="ไม่มีลูกหนี้คงค้าง" />
          </div>
        </div>

        <div className="hcard" data-tone="red">
          <header>
            <Icon name="ap" size={22} color="#C25A18" />
            <h2>สรุปเจ้าหนี้การค้า</h2>
            {seesFinance ? (
              <Link className="go" href="/finance/ap">ไปหน้าตัดชำระ<span className="ar">→</span></Link>
            ) : null}
          </header>
          <div className="body">
            <div className="big" style={{ color: summary.apOutstanding > 0.004 ? 'var(--due)' : undefined }}>
              {baht(summary.apOutstanding)} <small>บาท</small>
            </div>
            <div className="row"><span>ใบที่ยังค้าง</span><b>{summary.ap.count}</b></div>
            <div className="row">
              <span>เกินกำหนดชำระ</span>
              <b style={summary.ap.overdueCount > 0 ? { color: 'var(--due)' } : undefined}>
                {summary.ap.overdueCount} ใบ · {baht(summary.ap.overdueTotal)}
              </b>
            </div>
            <div className="label" style={{ marginTop: 12 }}>ผู้ขายที่ต้องจ่ายมากที่สุด</div>
            <OwingList rows={summary.ap.top} empty="ไม่มีเจ้าหนี้คงค้าง" />
          </div>
        </div>

        <div className="hcard" data-tone="amber">
          <header>
            <Icon name="box" size={22} color="#2E8B3D" />
            <h2>สินค้าที่ต้องสั่งซื้อ</h2>
            {seesStock ? (
              <Link className="go" href="/stock?reorder=1">ดูสต๊อกทั้งหมด<span className="ar">→</span></Link>
            ) : null}
          </header>
          <div className="body">
            <div className="big" style={{ color: summary.reorderCount > 0 ? 'var(--warn)' : undefined }}>
              {summary.reorderCount} <small>รายการ</small>
            </div>
            <div className="row">
              <span>ประมาณการเงินที่ต้องใช้</span><b>{costText(summary.reorderCost)}</b>
            </div>
            <div className="row"><span>สินค้าทั้งหมด</span><b>{summary.productCount.toLocaleString('en-US')}</b></div>
          </div>
        </div>

        {/* งานค้างส่งมอบ — ใบเสนอราคาที่ออกแล้วแต่ยังไม่มีใบส่งมอบ/ใบเสร็จออกต่อ
            = รถที่ยังซ่อมไม่เสร็จ (อาจข้ามวัน) กดแล้วไปหน้ารายการที่กรองไว้ให้ */}
        {seesIncome ? (
        <div className="hcard" data-tone="teal">
          <header>
            <Icon name="truck" size={22} color="#0F5C3E" />
            <h2>งานค้างส่งมอบ</h2>
            <Link className="go" href="/income?kind=QT&open=1&hist=1">ดูรายการ<span className="ar">→</span></Link>
          </header>
          <div className="body">
            <div className="big" style={{ color: summary.openQuoteCount > 0 ? 'var(--warn)' : undefined }}>
              {summary.openQuoteCount} <small>ใบ</small>
            </div>
            <div className="row"><span>มูลค่าที่เสนอไว้</span><b>{baht(summary.openQuoteAmount)}</b></div>
            <div className="row">
              <span>ค้างนานสุด</span>
              <b style={{ color: summary.openQuoteOldestDays > 7 ? 'var(--due)' : undefined }}>
                {summary.openQuoteCount > 0 ? `${summary.openQuoteOldestDays} วัน` : '-'}
              </b>
            </div>
          </div>
        </div>
        ) : null}

        {/* ใบส่งมอบรอออกใบเสร็จ — ใบส่งมอบตัดสต๊อกตั้งแต่บันทึก (ของออกจากร้านแล้ว) แต่ยังไม่ได้ออกใบเสร็จ
            เตือนให้ตามเก็บเงินและออกใบเสร็จ กดแล้วไปรายการที่กรองไว้ให้ (ผู้ใช้เลือก 4 ต.ค. 2569) */}
        {seesIncome ? (
        <div className="hcard" data-tone="violet">
          <header>
            <Icon name="receipt" size={22} color="#C25A18" />
            <h2>ใบส่งมอบรอออกใบเสร็จ</h2>
            <Link className="go" href="/income?norc=1&hist=1">ดูรายการ<span className="ar">→</span></Link>
          </header>
          <div className="body">
            <div className="big" style={{ color: summary.awaitReceiptCount > 0 ? 'var(--warn)' : undefined }}>
              {summary.awaitReceiptCount} <small>ใบ</small>
            </div>
            <div className="row"><span>ยอดที่ยังต้องเก็บ</span><b>{baht(summary.awaitReceiptAmount)}</b></div>
            <div className="row">
              <span>ค้างนานสุด</span>
              <b style={{ color: summary.awaitReceiptOldestDays > 30 ? 'var(--due)' : undefined }}>
                {summary.awaitReceiptCount > 0 ? `${summary.awaitReceiptOldestDays} วัน` : '-'}
              </b>
            </div>
          </div>
        </div>
        ) : null}

        {/* รายการค้างทำ — ชื่อสินค้าที่พิมพ์เองบนเอกสารแล้วยังไม่ผูกทะเบียน
            ค้างไว้ = ไม่ตัดสต๊อก ไม่คิดต้นทุน จึงต้องเห็นตั้งแต่หน้าแรกและกดไปเคลียร์ได้เลย */}
        {seesStock ? (
        <div className="hcard" data-tone="amber">
          <header>
            <Icon name="pending" size={22} color="#B4720B" />
            <h2>รายการค้างทำ</h2>
            <Link className="go" href="/stock/pending">ไปจัดการ<span className="ar">→</span></Link>
          </header>
          <div className="body">
            <div className="big" style={{ color: pendingNames.length > 0 ? 'var(--warn)' : undefined }}>
              {pendingNames.length} <small>ชื่อ</small>
            </div>
            <div className="row"><span>บรรทัดในเอกสารที่ยังไม่ผูกทะเบียน</span><b>{pendingLines.toLocaleString('en-US')}</b></div>
            <div className="row"><span>ผลกระทบ</span><b>ยังไม่ตัดสต๊อก · ยังไม่คิดต้นทุน</b></div>
          </div>
        </div>
        ) : null}

        {/* การ์ดของใกล้หมดอายุขึ้นเฉพาะตอนมีของจริง —
            อู่ที่ขายแต่อะไหล่ซึ่งไม่มีวันหมดอายุจะไม่มีการ์ดศูนย์ค้างอยู่ตลอดกาล
            ส่วนอู่ที่กรอกวันหมดอายุไว้ พอมีของใกล้หมดการ์ดจะโผล่ขึ้นมาเอง */}
        {summary.expiringCount > 0 ? (
        <div className="hcard" data-tone="red">
          <header>
            <Icon name="pending" size={22} color={summary.expiredCount > 0 ? '#B3382C' : '#B4720B'} />
            <h2>ของใกล้หมดอายุ</h2>
            {seesStock ? (
              <Link className="go" href="/stock/expiry">ดูรายการ<span className="ar">→</span></Link>
            ) : null}
          </header>
          <div className="body">
            <div className="big" style={{ color: summary.expiredCount > 0 ? 'var(--due)' : 'var(--warn)' }}>
              {summary.expiringCount} <small>ล็อต</small>
            </div>
            <div className="row">
              <span>หมดอายุไปแล้ว</span>
              <b style={summary.expiredCount > 0 ? { color: 'var(--due)' } : undefined}>
                {summary.expiredCount} ล็อต
              </b>
            </div>
            <div className="row"><span>มูลค่าของที่เหลือในล็อตนั้น</span><b>{costText(summary.expiringValue)}</b></div>
          </div>
        </div>
        ) : null}

        <div className="hcard" data-tone="slate">
          <header>
            <Icon name="pending" size={22} color="#B4720B" />
            <h2>สินค้าค้างสต๊อก ≥ 6 เดือน</h2>
            {seesStock ? (
              <Link className="go" href="/stock?flag=dead">ดูรายการ<span className="ar">→</span></Link>
            ) : null}
          </header>
          <div className="body">
            <div className="big" style={{ color: summary.deadCount > 0 ? 'var(--warn)' : undefined }}>
              {summary.deadCount} <small>รายการ</small>
            </div>
            <div className="row"><span>เงินจมในชั้นวาง</span><b>{costText(summary.deadValue)}</b></div>
          </div>
        </div>

      </div>
      ) : null}

      {/* ---------- ของที่ควรสั่งก่อน ---------- */}
      {seesReport && seesStock && summary.reorderTop.length > 0 ? (
        <div className="card mhome-hide">
          <header>
            <h2>สินค้าที่ควรสั่งก่อน</h2>
            <div className="spacer" />
            <Link className="btn" href="/stock?reorder=1">ดูทั้งหมด {summary.reorderCount} รายการ</Link>
          </header>
          <div className="tablewrap">
            <table className="tbl">
              <thead>
                <tr>
                  <th>รหัส</th><th>ชื่อสินค้า</th>
                  <th className="num">คงเหลือ</th><th className="num">จุดสั่ง</th>
                  <th className="num">ควรสั่ง</th><th className="num">เป็นเงิน</th>
                </tr>
              </thead>
              <tbody>
                {summary.reorderTop.map((p) => (
                  <tr key={p.id}>
                    <td className="mono">
                      <Link href={`/stock/${p.id}`} style={{ textDecoration: 'underline' }}>{p.code}</Link>
                    </td>
                    <td className="wrap">{p.name}</td>
                    <td className="num">
                      <span className="chip flag-min">{p.qtyOnHand.toLocaleString('en-US')}</span>
                    </td>
                    <td className="num" style={{ color: 'var(--ink-3)' }}>{p.qtyMin.toLocaleString('en-US')}</td>
                    <td className="num">{p.need.toLocaleString('en-US')} {p.unit}</td>
                    <td className="num">{costText(p.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}

      {/* ---------- สรุปภาษีงวดล่าสุด ---------- */}
      {tax?.latest ? (
        <div className="card mhome-tax-src">
          <header>
            <h2>ภาษีงวดล่าสุด — {monthLabel(tax.latest.key)}</h2>
            <div className="spacer" />
            <Link className="btn" href="/finance/sales">ดูทุกงวด</Link>
          </header>
          <div className="body">
            <div className="grid g4">
              {/* ร้านที่ไม่จด VAT — ซ่อนภาษีขาย/ซื้อ/เครดิตยกไป เหมือนตาราง 06.1 เหลือหัก ณ ที่จ่าย */}
              {shop.vatRegistered ? (
              <>
              <div className="stat">
                <div className="label">ภาษีขาย</div>
                <div className="value" style={{ fontSize: '1.25rem' }}>{baht(tax.latest.out)}</div>
              </div>
              <div className="stat">
                <div className="label">ภาษีซื้อ</div>
                <div className="value" style={{ fontSize: '1.25rem' }}>{baht(tax.latest.in)}</div>
              </div>
              <div className="stat">
                <div className="label">
                  {tax.latest.payable > 0.004 ? 'ภาษีที่ต้องนำส่ง' : 'เครดิตยกไปงวดหน้า'}
                </div>
                <div className={`value${tax.latest.payable > 0.004 ? ' due' : ''}`} style={{ fontSize: '1.25rem' }}>
                  {baht(tax.latest.payable > 0.004 ? tax.latest.payable : tax.carryForward)}
                </div>
              </div>
              </>
              ) : null}
              <div className="stat">
                <div className="label">หัก ณ ที่จ่ายที่ต้องนำส่ง</div>
                <div className="value" style={{ fontSize: '1.25rem' }}>{baht(tax.whtToRemit)}</div>
                <span className="n">ลูกค้าหักจากอู่ไว้ {baht(tax.whtWithheld)}</span>
              </div>
            </div>

            {/* แยกตามอัตรา — รูปเดียวกับที่ต้องกรอกตอนยื่นแบบ ไม่ใช่ยอดรวมก้อนเดียว */}
            {tax.whtRates.length > 0 ? (
              <div style={{ marginTop: 14 }}>
                <div className="label" style={{ marginBottom: 4 }}>
                  ภาษีที่ลูกค้าหักจากอู่ แยกตามอัตรา
                </div>
                {tax.whtRates.map((w) => (
                  <div key={w.rate} className="row">
                    <span>
                      อัตรา {w.rate}%
                      <span className="subtle" style={{ fontSize: '0.875rem' }}>
                        {' '}· {w.count} ใบ · ฐาน {baht(w.base)}
                      </span>
                    </span>
                    <b>{baht(w.amount)}</b>
                  </div>
                ))}
                <div className="subtle" style={{ marginTop: 8, fontSize: '0.875rem' }}>
                  ยอดนี้คือภาษีที่ลูกค้านิติบุคคลหักไว้จากอู่ ใช้เป็นเครดิตภาษีตอนยื่นแบบประจำปี
                  — อย่าลืมขอหนังสือรับรองการหักภาษี ณ ที่จ่ายจากลูกค้าทุกครั้ง
                </div>
              </div>
            ) : null}

            {shop.vatRegistered && tax.latest.carryIn > 0.004 ? (
              <div className="subtle" style={{ marginTop: 12 }}>
                งวดนี้มีเครดิตภาษียกมาจากงวดก่อน {baht(tax.latest.carryIn)} บาท หักออกให้แล้ว
              </div>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="card mhome-hide">
        <header><h2>เอกสารในระบบ</h2></header>
        <div className="tablewrap">
          <table className="tbl">
            <thead>
              <tr><th>ชนิดเอกสาร</th><th className="num">จำนวน</th><th /></tr>
            </thead>
            <tbody>
              {summary.docCounts.map((d) => {
                const sell = ['QT', 'IV', 'IVT', 'RC'].includes(d.kind);
                const canSee = sell ? seesIncome : can(session, 'expense');
                /* hist=1 — เมนู 03/04 เปิดมาเป็นฟอร์มสร้างใหม่เสมอ คนกดจากหน้าแรกตั้งใจดูรายการที่มีอยู่ (ผู้ใช้แจ้ง) */
                const href = sell ? { pathname: '/income', query: { kind: d.kind, hist: '1' } }
                                  : { pathname: '/expense', query: { kind: d.kind, hist: '1' } };
                return (
                  <tr key={d.kind}>
                    <td>{KIND_SHORT[d.kind] ?? d.kind}</td>
                    <td className="num">{d.count.toLocaleString('en-US')}</td>
                    <td>
                      {canSee ? (
                        <Link href={href} style={{ color: 'var(--ink-3)', textDecoration: 'underline' }}>
                          ดูรายการ
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </Shell>
  );
}
