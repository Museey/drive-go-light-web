import Link from 'next/link';
import { thDateTime } from '@/lib/format';
import { HANDOFF_LABEL, HELP_LIMITS } from '@/lib/help-core';
import { requireOperator } from '@/lib/ops-auth';
import {
  HELP_FILTERS, helpConfigured, helpSummary, listFaq, listHelpFrequent, listHelpLog, listOpenHandoffs, type HelpFilter,
} from '@/lib/ops-help';
import { OpsShell } from '../ops-shell';
import { AdoptAnswer, CloseHandoff, DeleteFaq, FaqForm } from './forms';

export const dynamic = 'force-dynamic';

/** บาทต่อดอลลาร์ที่ใช้ประมาณค่าใช้จ่าย — ใบแจ้งหนี้จริงดูที่ Anthropic Console */
const THB_PER_USD = 35;

const reasonLabel = (r: string | null): string =>
  r && r in HANDOFF_LABEL ? HANDOFF_LABEL[r as keyof typeof HANDOFF_LABEL] : (r ?? '');

const OUTCOME: Record<string, string> = {
  answer: 'ตอบ', ask: 'ถามกลับ', handoff: 'ส่งต่อทีม', limit: 'เกินเพดาน', error: 'ขัดข้อง', refusal: 'ไม่ตอบ',
};

const modelLabel = (m: string | null): string =>
  m === 'claude-sonnet-5-5' ? 'Sonnet' : m === 'claude-opus-5-5' ? 'Opus' : '—';

export default async function OpsHelpPage({ searchParams }: { searchParams: Promise<{ f?: string }> }) {
  const session = await requireOperator();
  const f = (await searchParams).f;
  const filter: HelpFilter = HELP_FILTERS.some(([k]) => k === f) ? f as HelpFilter : 'all';

  /* ทีละคำขอ — pool ของฐานข้อมูลเล็ก (DB_POOL_MAX) */
  const sum = await helpSummary(session, 30);
  const handoffs = await listOpenHandoffs(session);
  const frequent = await listHelpFrequent(session, 30);
  const log = await listHelpLog(session, filter, 100);
  const faq = await listFaq(session);
  const on = helpConfigured();

  return (
    <OpsShell
      current="/ops/help"
      email={session.email}
      title="น้องไลท์ — ผู้ช่วยตอบคำถามทาง LINE"
      sub={on ? 'เปิดอยู่ — ตอบทุกข้อความใน @drivego ที่ไม่ใช่รหัส' : 'ปิดอยู่ — ยังไม่ได้ตั้ง ANTHROPIC_API_KEY หรือ LINE ใน Render'}
    >
      <div className="card" style={{ marginBottom: 14 }}>
        <div className="body" style={{ display: 'flex', gap: 24, flexWrap: 'wrap' }}>
          <Stat label="คำถาม 30 วัน" value={sum.questions.toLocaleString('en-US')} />
          <Stat label="ไปถึง Opus" value={sum.opus.toLocaleString('en-US')} />
          <Stat label="ส่งต่อทีม" value={sum.handoffs.toLocaleString('en-US')} />
          <Stat label="ขัดข้อง" value={sum.errors.toLocaleString('en-US')} />
          <Stat label="ค่าใช้จ่ายประมาณ" value={`${Math.round(sum.costUsd * THB_PER_USD).toLocaleString('en-US')} บาท`}
                sub={`$${sum.costUsd.toFixed(2)} · คิดที่ ${THB_PER_USD} บาท/ดอลลาร์`} />
        </div>
      </div>

      <h2 style={{ fontSize: '1rem', margin: '18px 0 8px' }}>เรื่องที่ส่งต่อทีมและยังไม่ปิด</h2>
      <div className="card">
        <div className="body" style={{ padding: 0 }}>
          <div className="tablewrap">
            <table className="tbl">
              <thead><tr><th style={{ width: 160 }}>เมื่อ</th><th style={{ width: 220 }}>เหตุ</th><th>สรุป</th><th style={{ width: 170 }}>บอตเงียบถึง</th><th style={{ width: 120 }} /></tr></thead>
              <tbody>
                {handoffs.length ? handoffs.map((h) => (
                  <tr key={h.id}>
                    <td>{thDateTime(h.at)}</td>
                    <td>{reasonLabel(h.reason)}</td>
                    <td className="wrap" style={{ fontSize: '0.875rem' }}>{h.note || '—'}</td>
                    <td>{h.pausedUntil && Date.parse(h.pausedUntil) > Date.now() ? thDateTime(h.pausedUntil) : <span className="subtle">ตอบได้แล้ว</span>}</td>
                    <td><CloseHandoff id={h.id} /></td>
                  </tr>
                )) : <tr><td colSpan={5} className="empty">ไม่มีเรื่องค้าง</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="note" style={{ marginTop: 8 }}>
        ทีมที่เชื่อม LINE ไว้ (หน้าผู้ให้บริการ) ได้แจ้งเตือนในแชตส่วนตัวกับ @drivego พร้อมชื่อลูกค้าใน LINE · ตอบลูกค้าใน LINE OA Manager ·
        บอตเงียบกับคนนั้น {HELP_LIMITS.pauseHours} ชั่วโมง หรือจนกด "ตอบเสร็จแล้ว" · ลูกค้ากด "ถามน้องไลท์ต่อ" เองก็ได้
      </div>

      <h2 style={{ fontSize: '1rem', margin: '18px 0 8px' }}>คำถามที่ถูกถามซ้ำ (30 วัน)</h2>
      <div className="card">
        <div className="body" style={{ padding: 0 }}>
          <div className="tablewrap">
            <table className="tbl">
              <thead><tr><th>คำถาม</th><th style={{ width: 70 }}>ครั้ง</th><th>คำตอบล่าสุด</th><th style={{ width: 160 }} /></tr></thead>
              <tbody>
                {frequent.length ? frequent.map((q) => (
                  <tr key={q.question}>
                    <td className="wrap">{q.question}</td>
                    <td className="num mono">{q.times}</td>
                    <td className="wrap" style={{ fontSize: '0.875rem', whiteSpace: 'pre-wrap' }}>{q.answer || '—'}</td>
                    <td><AdoptAnswer question={q.question} answer={q.answer} /></td>
                  </tr>
                )) : <tr><td colSpan={4} className="empty">ยังไม่มีคำถามที่ถูกถามซ้ำด้วยคำเดียวกัน</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      <h2 style={{ fontSize: '1rem', margin: '18px 0 8px' }}>คำถามที่ทีมรับรองแล้ว ({faq.length})</h2>
      <div className="note" style={{ marginBottom: 8 }}>
        น้องไลท์อ่านต่อท้ายคู่มือทุกครั้ง และตอบตามนี้เมื่อลูกค้าถามเรื่องเดียวกันแม้จะพิมพ์ต่างกัน · แก้แล้วมีผลทันที ไม่ต้อง deploy ·
        ถ้าเป็นเรื่องที่ทุกคนควรรู้ ควรย้ายเข้าคู่มือ (docs/help) ในรอบถัดไป
      </div>
      <div className="card">
        <div className="body" style={{ display: 'grid', gap: 16 }}>
          {faq.map((q) => (
            <details key={q.id}>
              <summary style={{ cursor: 'pointer' }}>
                <b>{q.question}</b>{' '}
                <span className="subtle" style={{ fontSize: '0.875rem' }}>· {thDateTime(q.updatedAt)}{q.byEmail ? ` · ${q.byEmail}` : ''}</span>
              </summary>
              <div style={{ marginTop: 8, display: 'grid', gap: 8 }}>
                <FaqForm id={q.id} question={q.question} answer={q.answer} label="บันทึกการแก้ไข" />
                <DeleteFaq id={q.id} />
              </div>
            </details>
          ))}
          <details>
            <summary style={{ cursor: 'pointer' }}>+ เพิ่มคำถามที่รับรอง</summary>
            <div style={{ marginTop: 8 }}><FaqForm label="เพิ่ม" /></div>
          </details>
        </div>
      </div>

      <h2 style={{ fontSize: '1rem', margin: '18px 0 8px' }}>คำถามล่าสุด</h2>
      <div className="tag-row" style={{ marginBottom: 8 }}>
        {HELP_FILTERS.map(([k, label]) => (
          <Link key={k} href={k === 'all' ? '/ops/help' : `/ops/help?f=${k}`} className={k === filter ? 'btn primary sm' : 'btn sm'}>{label}</Link>
        ))}
      </div>
      <div className="card">
        <div className="body" style={{ padding: 0 }}>
          <div className="tablewrap">
            <table className="tbl">
              <thead><tr><th style={{ width: 150 }}>เมื่อ</th><th style={{ width: 110 }}>ผล</th><th>คำถาม</th><th>คำตอบ</th><th style={{ width: 160 }} /></tr></thead>
              <tbody>
                {log.length ? log.map((r) => (
                  <tr key={r.id}>
                    <td>{thDateTime(r.at)}</td>
                    <td>
                      <span className="chip">{OUTCOME[r.outcome] ?? r.outcome}</span>
                      <div className="subtle" style={{ fontSize: '0.8125rem' }}>
                        {modelLabel(r.model)}{r.reason === 'escalated' ? ' · ไม่ได้ส่ง (ยกให้ Opus)' : r.reason ? ` · ${reasonLabel(r.reason)}` : ''}
                      </div>
                    </td>
                    <td className="wrap" style={{ fontSize: '0.875rem' }}>{r.hadImage ? '[รูป] ' : ''}{r.question || '—'}</td>
                    <td className="wrap" style={{ fontSize: '0.875rem', whiteSpace: 'pre-wrap' }}>{r.answer || '—'}</td>
                    <td>{r.answer && (r.outcome === 'answer') && r.reason !== 'escalated'
                      ? <AdoptAnswer question={r.question} answer={r.answer} /> : null}</td>
                  </tr>
                )) : <tr><td colSpan={5} className="empty">ยังไม่มีคำถาม</td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      </div>
      <div className="note" style={{ marginTop: 8 }}>
        บันทึกนี้ไม่มีว่าใครถาม และถูกลบหลัง 90 วัน · รูปที่ลูกค้าส่งไม่ถูกเก็บ · ค่าใช้จ่ายคิดจาก token ที่ Claude แจ้งกลับมาจริง
        ด้วยราคาต่อ token ในโค้ด — ยอดเรียกเก็บจริงดูที่ Anthropic Console
      </div>
    </OpsShell>
  );
}

function Stat({ label, value, sub }: { label: string; value: string; sub?: string }) {
  return (
    <div>
      <div className="subtle" style={{ fontSize: '0.8125rem' }}>{label}</div>
      <div style={{ fontSize: '1.25rem', fontWeight: 600 }}>{value}</div>
      {sub ? <div className="subtle" style={{ fontSize: '0.75rem' }}>{sub}</div> : null}
    </div>
  );
}
