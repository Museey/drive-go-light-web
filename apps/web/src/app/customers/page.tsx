import { Plate } from '@/components/plate';
import { addrLineOf } from '@/lib/contacts';
import Link from 'next/link';
import { PrintReport } from '@/components/print-report';
import { RowLink } from '@/components/row-link';
import { query, requireTab } from '@/lib/auth';
import { PageSize, pageSizeOf } from '@/components/page-size';
import { Shell } from '@/components/shell';
import { SubNav } from '@/components/sub-nav';
import { contactSummary, listContacts } from '@/lib/contacts';
import { searchVehiclesWith } from '@/lib/vehicles';
import { baht } from '@/lib/format';
import { ColPicker } from '@/components/col-picker';
import { CUST_COLS, CUST_COLS_FIXED, getCustHiddenCols, type CustCol } from '@/lib/ui-prefs';
import { saveCustColsAction } from './actions';
import { contactCard } from '@/lib/contact-card';
import { SavedNotice } from '@/components/saved-notice';

export const dynamic = 'force-dynamic';

/** ความกว้างคอลัมน์ปุ่ม — วัดจากปุ่มจริงที่ตัวอักษร 14px บวกระยะขอบในช่อง (e2e/cust-table-fit คุมว่าพอดีและไม่ถูกตัด) */
const ACT_W = { customer: 210, vendor: 165 };

const TONES = ['blue', 'green', 'orange', 'violet', 'teal', 'amber'] as const;
/** สีวงกลมของแถว — คิดจากรหัสลูกค้า รายเดิมจึงได้สีเดิมทุกครั้งที่เปิดหน้า */
function toneOf(code: string): string {
  let h = 0;
  for (const ch of code) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return TONES[h % TONES.length]!;
}
/** ตัวย่อในวงกลม — ตัวแรกของสองคำแรก ข้ามคำนำหน้าชื่อและคำว่า บริษัท/ห้าง/ร้าน */
function initialsOf(name: string): string {
  const words = (name || '').trim().split(/\s+/)
    .filter((w) => !/^(นาย|นาง|นางสาว|น\.ส\.|คุณ|บริษัท|บจก\.?|หจก\.?|ห้างหุ้นส่วนจำกัด|ร้าน|ว่าที่|ร\.ต\.)$/.test(w));
  const first = (w: string) => [...w.replace(/^[^\p{L}\p{N}]+/u, '')].find((ch) => /[\p{L}\p{N}]/u.test(ch)) ?? '';
  const out = words.slice(0, 2).map(first).join('');
  return out || '?';
}

const KIND_TABS = [
  { key: '', label: 'ทั้งหมด' },
  { key: 'customer', label: 'ลูกค้า' },
  { key: 'vendor', label: 'ผู้ขาย' },
];
const TYPE_TABS = [
  { key: '', label: 'ทุกรูปแบบ' },
  { key: 'person', label: 'บุคคลธรรมดา' },
  { key: 'company', label: 'นิติบุคคล' },
];

export default async function CustomersPage({
  searchParams,
}: {
  searchParams: Promise<{ q?: string; kind?: string; type?: string; page?: string; size?: string; saved?: string; savedId?: string; owe?: string }>;
}) {
  await requireTab('customer', 'customer');
  const sp = await searchParams;
  const page = Number(sp.page ?? '1') || 1;

  const pageSize = pageSizeOf(sp.size);
  const oweOnly = sp.owe === '1';
  const kpiKind = sp.kind === 'vendor' ? 'vendor' : sp.kind === 'customer' ? 'customer' : null;
  const [hidden, { rows, total }, plateHits, kpi] = await Promise.all([
    getCustHiddenCols(),
    listContacts({ search: sp.q, kind: sp.kind, type: sp.type, page, pageSize, oweOnly }),
    /* ค้นด้วยทะเบียนรถ (4 ตัวท้ายเป็นท่าที่ใช้บ่อยที่สุดหน้าเคาน์เตอร์ · ผู้ใช้กำหนด 19 ก.ย. 2569)
       ลูกค้าคันเดียวกันกลับมาซ่อมซ้ำ สิ่งที่อยากเห็นคือประวัติของรถคันนั้น ไม่ใช่รายชื่อลูกค้า */
    sp.q ? query((c) => searchVehiclesWith(c, sp.q!)) : Promise.resolve([]),
    kpiKind ? contactSummary(kpiKind) : Promise.resolve(null),
  ]);
  const show = (k: CustCol) => !hidden.includes(k);
  /* คอลัมน์ที่ได้พื้นที่ที่เหลือ: ที่อยู่ถ้าเปิด · ไม่งั้นทะเบียนรถ · ปิดทั้งคู่ให้ชื่อ
     **ชื่อไม่รับที่ว่าง** — ผู้ใช้สั่งไว้ว่าคอลัมน์ชื่อพอดีข้อมูล ไม่ขยายตามจอ (ยืนยันซ้ำ 18 ก.ย. 2569)
     คุมด้วย e2e/more-ui.spec.ts "คอลัมน์ชื่อไม่กว้างเกินข้อมูล" */
  const flex: CustCol = show('addr') ? 'addr' : show('plate') ? 'plate' : 'name';
  const w = (k: CustCol, px: number) => (flex === k ? undefined : { width: px });
  const lastPage = Math.max(1, Math.ceil(total / pageSize));

  const q = (patch: Record<string, string | number>) => ({
    pathname: '/customers',
    query: {
      ...(sp.q ? { q: sp.q } : {}),
      ...(sp.kind ? { kind: sp.kind } : {}),
      ...(sp.type ? { type: sp.type } : {}),
      ...(sp.size ? { size: sp.size } : {}),
      ...(oweOnly ? { owe: '1' } : {}),
      ...patch,
    },
  });

  /* ตัวกรองที่ไม่รวมจำนวนแถว — ใช้ทั้งกับปุ่มเลือกจำนวนแถวและลิงก์พิมพ์ */
  const filters: Record<string, string> = {
    ...(sp.q ? { q: sp.q } : {}),
    ...(sp.kind ? { kind: sp.kind } : {}),
    ...(sp.type ? { type: sp.type } : {}),
    ...(oweOnly ? { owe: '1' } : {}),
  };
  const printQuery = new URLSearchParams(filters).toString();

  const chipStyle = (on: boolean) =>
    on ? { background: 'var(--brand)', color: 'var(--on-brand)', borderColor: 'var(--brand)' } : undefined;

  return (
    <Shell
      current="/customers"
      title="ข้อมูลลูกค้า / ผู้ขาย"
      sub={`${total.toLocaleString('en-US')} ราย`}
      tools={<>
        <PrintReport />
        {/* จอแคบซ่อนแถบเมนูย่อย — การ์ดเครื่องมือ 02.4 ไม่ได้อยู่ในลิ้นชักมาแต่เดิม (ลิ้นชักมีแค่เมนูย่อย)
            จึงมาไว้ใต้ "เครื่องมือของหน้านี้" · narrow-only: เดสก์ท็อปมีการ์ด 02.4 ในแถบเมนูย่อยอยู่แล้ว */}
        <Link className="btn narrow-only" href="/settings/import#contacts">นำเข้า / ส่งออก CSV</Link>
      </>}
    >
      {/* จอแคบแบบเรียบ (ผู้ใช้ส่งภาพ 16 ก.ย. 2569): "เหลือ search bar กับ ปุ่ม + เพิ่มพอ อย่างอื่น hide"
          ซ่อนไทล์เมนูย่อย · ชิปประเภท · แถวแสดงต่อหน้า — เดสก์ท็อปเหมือนเดิม */}
      <SubNav menu="customer" current={sp.kind === 'vendor' ? 'vendor' : 'customer'} hideNarrow>
      {/* แก้ไขผู้ติดต่อจากทะเบียน บันทึกแล้วกลับมาที่นี่พร้อมการ์ด */}
      <SavedNotice saved={sp.saved} savedId={sp.savedId} />

      {/* จอต่ำกว่า 1280: ช่องค้นหายาว + ปุ่มเพิ่มสั้น (ต้นแบบ `.mcbar`)
          Enter ส่งฟอร์มเอง — ไม่มีปุ่มค้นหา ช่องค้นหาจะได้กว้างเต็มที่ */}
      <form autoComplete="off" action="/customers" method="get" className="mcbar" data-enter="own">
        {sp.kind ? <input type="hidden" name="kind" value={sp.kind} /> : null}
        {sp.type ? <input type="hidden" name="type" value={sp.type} /> : null}
        <input className="in search" type="search" name="q" defaultValue={sp.q ?? ''}
               placeholder="ค้นหา — ชื่อ รหัส เบอร์ หรือทะเบียนรถ" aria-label="ค้นหาผู้ติดต่อ" />
        <Link className="mc-add" href={`/customers/new?kind=${sp.kind === 'vendor' ? 'vendor' : 'customer'}`}>＋ เพิ่ม</Link>
      </form>

      {plateHits.length ? (
        <div className="card" style={{ marginBottom: 14 }}>
          <header>
            <h2>รถที่ตรงกับ “{sp.q}”</h2>
            <div className="spacer" />
            <span className="subtle">กดการ์ดเพื่อดูประวัติของรถคันนั้น</span>
          </header>
          <div className="body vcards">
            {plateHits.map((v) => (
              <Link key={v.id} className="vcard" href={`/vehicles/${v.id}`}>
                <Plate value={v.plate} size="lg" />
                <span className="spec">{[v.brand, v.model, v.color].filter(Boolean).join(' · ') || 'ไม่ระบุรุ่น'}</span>
                <span className="owner">{v.ownerName}</span>
                <span className="foot">
                  <span>{v.docCount} ใบ</span>
                  {v.outstanding > 0.004 ? <span className="due-text">ค้าง {baht(v.outstanding)}</span> : null}
                </span>
              </Link>
            ))}
          </div>
        </div>
      ) : null}

      {/* แถบสรุปของทะเบียน (26 พ.ย. 2569) — ตัวเลขทั้งทะเบียนของชนิดนั้น ไม่ขึ้นกับคำค้น
          สองใบแรกกดกรองได้ · สองใบหลังเป็นตัวเลขให้ดูอย่างเดียว · จอแคบซ่อน (ผู้ใช้เลือกให้จอแคบเหลือช่องค้นหากับปุ่มเพิ่ม) */}
      {kpi && kpiKind ? (
        <nav className="kpi-strip desk-only-grid" aria-label="สรุปทะเบียน">
          <Link className="kpi" data-tone="blue" data-k="all" aria-current={!oweOnly ? 'true' : undefined}
                href={{ pathname: '/customers', query: { kind: kpiKind } }}>
            <span className="lbl">{kpiKind === 'vendor' ? 'ผู้ขายทั้งหมด' : 'ลูกค้าทั้งหมด'}</span>
            <b>{kpi.total.toLocaleString('en-US')} <small>ราย</small></b>
          </Link>
          <Link className="kpi" data-tone="amber" data-k="owing" aria-current={oweOnly ? 'true' : undefined}
                href={{ pathname: '/customers', query: { kind: kpiKind, owe: '1' } }}>
            <span className="lbl">{kpiKind === 'vendor' ? 'มียอดค้างจ่าย' : 'มียอดค้างชำระ'}</span>
            <b>{kpi.owing.toLocaleString('en-US')} <small>ราย</small></b>
          </Link>
          <div className="kpi" data-tone="red" data-k="owe">
            <span className="lbl">ยอดค้างรวม</span>
            <b>{baht(kpi.oweTotal)} <small>บาท</small></b>
          </div>
          {kpiKind === 'customer' ? (
            <div className="kpi" data-tone="teal" data-k="vehicles">
              <span className="lbl">รถในทะเบียน</span>
              <b>{kpi.vehicles.toLocaleString('en-US')} <small>คัน</small></b>
            </div>
          ) : null}
        </nav>
      ) : null}

      <div className="card cust-list">
        <div className="toolbar cust-toolbar">
          {/* ชิปกลุ่มเดียวกันต้องอยู่ใน .tag-row — ลูกตรงของ .toolbar บนมือถือยืดเต็มจอเรียงลงทีละปุ่ม */}
          <div className="tag-row">
            <span style={{ color: 'var(--line)' }}>|</span>
            {TYPE_TABS.map((t) => (
              <Link key={t.key || 'all'} className="chip"
                    href={{ pathname: '/customers', query: { ...(sp.q ? { q: sp.q } : {}), ...(sp.kind ? { kind: sp.kind } : {}), ...(oweOnly ? { owe: '1' } : {}), ...(t.key ? { type: t.key } : {}) } }}
                    style={chipStyle((sp.type ?? '') === t.key)}>
                {t.label}
              </Link>
            ))}
          </div>

          <div className="spacer" />

          {/* data-enter="own": กติกาทั้งระบบคือ Enter = ไปช่องถัดไป ช่องค้นหาต้องขอยกเว้นเอง
              ไม่งั้นพิมพ์แล้วกด Enter จะเด้งไปช่องอื่นแทนที่จะค้นหา (ผู้ใช้แจ้ง 19 ก.ย. 2569) */}
          <form autoComplete="off" action="/customers" method="get" className="desk-only" data-enter="own" style={{ gap: 6 }}>
            {sp.kind ? <input type="hidden" name="kind" value={sp.kind} /> : null}
            {sp.type ? <input type="hidden" name="type" value={sp.type} /> : null}
            {oweOnly ? <input type="hidden" name="owe" value="1" /> : null}
            <input className="in search" type="search" name="q" defaultValue={sp.q ?? ''}
                   placeholder="กรอกคำค้นหา — ชื่อ รหัส เบอร์โทร หรือทะเบียนรถ" style={{ width: 250 }} />
            <button className="btn" type="submit">ค้นหา</button>
          </form>
          {/* จอแคบไม่มีตารางให้ตั้งค่าคอลัมน์ */}
          <span className="desk-only">
          <ColPicker cols={CUST_COLS} hidden={hidden} fixed={CUST_COLS_FIXED} action={saveCustColsAction}
                     title="ตั้งค่าการแสดงผลทะเบียนลูกค้า / ผู้ขาย" basicHint="พื้นฐาน: ซ่อน ที่อยู่ · เครดิต · ยอดสะสม" />
          </span>
        </div>

        {rows.length === 0 ? (
          <div className="empty">ไม่พบผู้ติดต่อที่ตรงกับเงื่อนไข</div>
        ) : (
          <>
          <div className="list-head">
            <h2>{sp.q ? 'ผลการค้นหา' : sp.kind === 'vendor' ? 'ผู้ขายทั้งหมด' : sp.kind === 'customer' ? 'ลูกค้าทั้งหมด' : 'ผู้ติดต่อทั้งหมด'}</h2>
            <span className="cnt">{total.toLocaleString('en-US')} ราย{lastPage > 1 ? ` · หน้า ${page}/${lastPage}` : ''}</span>
          </div>

          {/* จอต่ำกว่า 1280: การ์ดใบละคน ปิดท้ายด้วยลูกศรอย่างเดียว (ผู้ใช้เลือก · ต้นแบบ a.mparty)
              1280 ขึ้นไปและตอนพิมพ์ยังเป็นตารางเดิม */}
          <div className="contact-cards">
            {rows.map((row) => {
              const c = contactCard(row);
              return (
                <Link key={row.id} href={c.href} className="mparty">
                  <span className="who">
                    <b className="nm">{c.name}</b>
                    <span className="meta">
                      <span className={c.kind.tone === 'plain' ? 'chip' : `chip ${c.kind.tone}`}>{c.kind.label}</span>
                      {' '}{c.meta.join(' · ')}
                    </span>
                  </span>
                  <span className="chev" aria-hidden="true">›</span>
                </Link>
              );
            })}
          </div>

          <div className="tablewrap contact-table">
            {/* ตารางพอดีหน้า ตัวอักษร 14px (ผู้ใช้กำหนด): รหัส · ชื่อ(ที่เหลือ) · โทร · ทะเบียนรถ/เลขภาษี · เครดิต · ยอดสะสม · คงค้าง · ปุ่ม */}
            <table className="tbl hist fit cust">
              {/* คอลัมน์ตามการ์ดตั้งค่าการแสดงผล (ผู้ใช้กำหนด: ปกติซ่อน ที่อยู่ · เครดิต · ยอดสะสม) — ชื่อ 260px พอดีข้อมูลที่ 16px ยาวกว่าตัดบรรทัดในช่อง */}
              <colgroup>
                <col style={{ width: 92 }} />
                <col style={w('name', 260)} />
                {show('tel') ? <col style={{ width: 128 }} /> : null}
                {show('plate') ? <col style={w('plate', 230)} /> : null}
                {show('addr') ? <col /> : null}
                {show('credit') ? <col style={{ width: 64 }} /> : null}
                {show('spent') ? <col className="opt" style={{ width: 104 }} /> : null}
                {show('owe') ? <col style={{ width: 104 }} /> : null}
                {/* คอลัมน์ปุ่มกว้างเท่าปุ่มจริง (2×2 ชิดขวา) — ปุ่มแรกคนละคำระหว่างลูกค้ากับผู้ขาย
                    ลูกค้า "ใบเสนอราคา" 81 + ช่องไฟ 4 + "แก้ไข" 43 = 128 · ผู้ขาย "ใบซื้อ" 43 + 4 + 43 = 90
                    บวกระยะขอบในช่อง 12 แล้วเผื่ออีกเล็กน้อยกันฟอนต์เรนเดอร์ต่างเครื่องแล้วปุ่มโดนตัด */}
                {/* 26 พ.ย. 2569: ปุ่มเรียงแถวเดียว สามปุ่ม (ตัด "เปิด" ซึ่งไปหน้าเดียวกับ "แก้ไข" และกดทั้งแถวก็เปิดได้อยู่แล้ว)
                    ลูกค้า "ใบเสนอราคา" + "แก้ไข" + "พิมพ์" · ผู้ขาย "ใบซื้อ" + "แก้ไข" + "พิมพ์" */}
                <col style={{ width: sp.kind === 'vendor' ? ACT_W.vendor : ACT_W.customer }} />
              </colgroup>
              <thead>
                <tr>
                  <th>รหัส</th><th>ชื่อ</th>
                  {show('tel') ? <th>โทรศัพท์</th> : null}
                  {show('plate') ? <th>{sp.kind === 'vendor' ? 'เลขผู้เสียภาษี' : 'ทะเบียนรถ / ภาษี'}</th> : null}
                  {show('addr') ? <th>ที่อยู่</th> : null}
                  {show('credit') ? <th className="num">เครดิต</th> : null}
                  {show('spent') ? <th className="num opt">ยอดสะสม</th> : null}
                  {show('owe') ? <th className="num">คงค้าง</th> : null}
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <RowLink key={c.id} href={`/customers/${c.id}`}>
                    <td className="mono"><b>{c.code}</b></td>
                    <td className="wrap c-name">
                      <span className="who-row">
                        <span className="av" data-tone={toneOf(c.code)} aria-hidden="true">{initialsOf(c.displayName)}</span>
                        <span className="who-text">
                          <b>{c.displayName || <span style={{ color: 'var(--ink-3)' }}>ไม่ระบุชื่อ</span>}</b>
                          <div className="subtle fs-12">
                            {c.type === 'company' ? 'นิติบุคคล' : 'บุคคลธรรมดา'}{c.email ? ` · ${c.email}` : ''}
                          </div>
                        </span>
                      </span>
                    </td>
                    {show('tel') ? <td className="mono">{c.tel || '-'}</td> : null}
                    {show('plate') ? (
                      /* ทะเบียนจริง (ผู้ใช้แจ้ง: หัวว่าทะเบียนแต่เดิมขึ้น "รถ n คัน") — 2 คันแรกบรรทัดเดียว ที่เหลือบอกจำนวน
                         ไม่ใช่ td.wrap และไม่ซ้อนคันละบรรทัด: จอ < 1280 ช่อง wrap ตัดบรรทัดที่ 160px รถ 3 คันแถวสูง 147px
                         (เกณฑ์ 140) — บรรทัดเดียวแล้วเลื่อนซ้ายขวาในกรอบตารางแบบคอลัมน์อื่น · ≥ 1280 ทุกช่องตัดบรรทัดตามกว้างคอลัมน์อยู่แล้ว */
                      <td className="mono" style={{ color: 'var(--ink-2)' }}>
                        {c.kind === 'customer' ? (
                          <>
                            <div>
                              {/* กดทะเบียนแล้วไปประวัติของรถคันนั้น (ผู้ใช้กำหนด 19 ก.ย. 2569)
                                  ใบที่ไม่มี id ของรถ (ข้อมูลเก่าก่อนมีทะเบียนรถ) ยังเป็นข้อความเฉย ๆ */}
                              {c.plates.length ? c.plates.slice(0, 2).map((p, i) => (
                                <span key={p}>
                                  {i > 0 ? ' ' : ''}
                                  {/* RowLink ปล่อยให้ลิงก์ในแถวทำงานเองอยู่แล้ว ไม่ต้องกันคลิกซ้อน */}
                                  {c.vehicleIds?.[i]
                                    ? <Plate value={p} href={`/vehicles/${c.vehicleIds[i]}`} />
                                    : <Plate value={p} />}
                                </span>
                              )) : '-'}
                              {c.plates.length > 2 ? <span className="chip plate-more" title={c.plates.slice(2).join(' · ')}>+{c.plates.length - 2} คัน</span> : null}
                            </div>
                            {c.taxId ? <div className="subtle fs-12">{c.taxId}</div> : null}
                          </>
                        ) : (c.taxId || '-')}
                      </td>
                    ) : null}
                    {show('addr') ? <td className="wrap subtle">{addrLineOf(c) || '-'}</td> : null}
                    {show('credit') ? <td className="num">{c.creditDays ? `${c.creditDays} วัน` : '-'}</td> : null}
                    {show('spent') ? <td className="num mono opt">{c.spent > 0.004 ? baht(c.spent) : '-'}</td> : null}
                    {show('owe') ? (
                      <td className={c.owe > 0.004 ? 'num mono due-text' : 'num mono muted-text'}>
                        {c.owe > 0.004 ? baht(c.owe) : '-'}
                      </td>
                    ) : null}
                    <td>
                      {/* ปุ่มสองบรรทัดแบบเดียวกับประวัติ: เปิดใบ(เขียว) แก้ไข(แดงอ่อน) / พิมพ์(เทา) เปิด(เทา) */}
                      <span className="row-acts line">
                        {c.kind === 'customer'
                          ? <Link className="btn sm act-pay" href={`/income/new?kind=QT&party=${c.id}`}>ใบเสนอราคา</Link>
                          : <Link className="btn sm act-pay" href={`/expense/new?kind=PO&party=${c.id}`}>ใบซื้อ</Link>}
                        <Link className="btn sm act-edit" href={`/customers/${c.id}`}>แก้ไข</Link>
                        <Link className="btn sm act-print" href={`/customers/print?q=${encodeURIComponent(c.code)}`}>พิมพ์</Link>
                      </span>
                    </td>
                  </RowLink>
                ))}
              </tbody>
            </table>
          </div>
          </>
        )}

        {/* จอแคบเหลือเฉพาะ "แสดงต่อหน้า" — เลขหน้าและก่อนหน้า/ถัดไปอยู่ที่ปุ่มลอยข้างล่าง */}
        <div className="pager narrow-hide">
          <span className="desk-only">หน้า {page} จาก {lastPage}</span>
          <PageSize base="/customers" size={pageSize} keep={filters} />
          <div className="spacer" />
          {page > 1 ? <Link className="btn desk-only" href={q({ page: page - 1 })}>ก่อนหน้า</Link> : null}
          {page < lastPage ? <Link className="btn desk-only" href={q({ page: page + 1 })}>ถัดไป</Link> : null}
        </div>

        {/* ปุ่มแบ่งหน้าแบบลอย (ของเฟส 3) + ตัวเว้นท้ายรายการกันบังการ์ดใบสุดท้าย */}
        {lastPage > 1 ? (
          <>
            <nav className="mpager narrow-only" aria-label="เลื่อนหน้า">
              {page > 1
                ? <Link className="mpg" href={q({ page: page - 1 })}>‹ ก่อนหน้า</Link>
                : <span className="mpg off" aria-disabled="true">‹ ก่อนหน้า</span>}
              <span className="mpg-info">{page} / {lastPage}</span>
              {page < lastPage
                ? <Link className="mpg" href={q({ page: page + 1 })}>ถัดไป ›</Link>
                : <span className="mpg off" aria-disabled="true">ถัดไป ›</span>}
            </nav>
            <div className="mpager-sp narrow-only" />
          </>
        ) : null}
      </div>
      </SubNav>
    </Shell>
  );
}
