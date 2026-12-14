import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { consumeSetupToken, peekSetupToken, signOut, startSessionFor } from '@/lib/auth';
import { checkPasswordStrength, hashPassword } from '@/lib/password';

export const dynamic = 'force-dynamic';

export default async function SetupPage({
  params,
  searchParams,
}: {
  params: Promise<{ token: string }>;
  searchParams: Promise<{ error?: string }>;
}) {
  const { token } = await params;
  const sp = await searchParams;
  const info = await peekSetupToken(token);

  if (!info) {
    return (
      <div style={{ maxWidth: 440, margin: '80px auto', padding: '0 20px' }}>
        <div className="card">
          <header><h2>ลิงก์ใช้ไม่ได้แล้ว</h2></header>
          <div className="body">
            <p>ลิงก์ตั้งรหัสผ่านนี้หมดอายุ ถูกใช้ไปแล้ว หรือถูกยกเลิก</p>
            <p style={{ color: 'var(--ink-3)', fontSize: '0.875rem' }}>
              ขอลิงก์ใหม่จากเจ้าของกิจการได้เลย ลิงก์เดิมจะใช้ไม่ได้ทันทีที่ออกลิงก์ใหม่
            </p>
          </div>
        </div>
      </div>
    );
  }

  async function submit(formData: FormData) {
    'use server';
    const { token: t } = await params;
    const password = String(formData.get('password') ?? '');
    const confirm = String(formData.get('confirm') ?? '');

    /* : never — บอก TypeScript ว่าบรรทัดหลัง fail() ไม่มีทางทำงานต่อ ค่าที่ตรวจแล้วจึงไม่เป็น null */
    const fail: (msg: string) => never = (msg) => redirect(`/setup/${t}?error=${encodeURIComponent(msg)}`);

    if (password !== confirm) fail('รหัสผ่านทั้งสองช่องไม่ตรงกัน');

    const weak = checkPasswordStrength(password);
    if (weak) fail(weak);

    // ตรวจ token อีกรอบตอนจะใช้จริง — ระหว่างที่เปิดหน้าค้างไว้ ลิงก์อาจถูกยกเลิกไปแล้ว
    const userId = await consumeSetupToken(t, await hashPassword(password));
    if (!userId) fail('ลิงก์นี้ใช้ไม่ได้แล้ว กรุณาขอลิงก์ใหม่');

    /* ออกจากบัญชีที่ค้างอยู่ในเบราว์เซอร์ก่อน — เพิกถอนในฐานด้วย ไม่ใช่แค่ลบคุกกี้
       ไม่งั้นคนที่ยังล็อกอินอู่เดิมจะถูกพากลับเข้าอู่นั้น (ผู้ใช้แจ้ง 16 ก.ย. 2569)
       แล้วเข้าระบบด้วยบัญชีของลิงก์ให้เลย ผู้ใช้เพิ่งตั้งรหัสเอง ไม่ต้องพิมพ์ซ้ำ (ผู้ใช้กำหนด) */
    await signOut();
    await startSessionFor(userId, (await headers()).get('user-agent') ?? undefined);
    redirect('/');
  }

  return (
    <div style={{ maxWidth: 440, margin: '80px auto', padding: '0 20px' }}>
      <div className="card">
        <header>
          <h2>{info.purpose === 'initial' ? 'ตั้งรหัสผ่านครั้งแรก' : 'ตั้งรหัสผ่านใหม่'}</h2>
        </header>
        <div className="body">
          <dl className="kv" style={{ marginBottom: 16 }}>
            <dt>อู่</dt><dd>{info.tenantName}</dd>
            <dt>ผู้ใช้</dt><dd>{info.name || '-'}</dd>
            <dt>อีเมล</dt><dd className="mono">{info.email}</dd>
          </dl>

          {sp.error ? (
            <div className="note" style={{ background: 'var(--due-bg)', borderColor: 'var(--due-line)', color: 'var(--due-ink)' }}>
              {sp.error}
            </div>
          ) : null}

          <form autoComplete="off" action={submit}>
            <label htmlFor="password" style={{ display: 'block', fontSize: '0.875rem', color: 'var(--ink-3)', marginBottom: 4 }}>
              รหัสผ่านใหม่ (อย่างน้อย 10 ตัวอักษร)
            </label>
            <input className="in" id="password" name="password" type="password"
                   autoComplete="new-password" required minLength={10}
                   style={{ width: '100%', marginBottom: 12 }} />

            <label htmlFor="confirm" style={{ display: 'block', fontSize: '0.875rem', color: 'var(--ink-3)', marginBottom: 4 }}>
              พิมพ์รหัสผ่านอีกครั้ง
            </label>
            <input className="in" id="confirm" name="confirm" type="password"
                   autoComplete="new-password" required minLength={10}
                   style={{ width: '100%', marginBottom: 16 }} />

            <button className="btn primary" type="submit" style={{ width: '100%' }}>
              ตั้งรหัสผ่านและเข้าสู่ระบบ
            </button>
          </form>

          <p style={{ color: 'var(--ink-3)', fontSize: '0.875rem', marginTop: 14, marginBottom: 0 }}>
            ตั้งรหัสผ่านแล้วระบบจะออกจากระบบทุกเครื่องที่เคยเข้าไว้
          </p>
        </div>
      </div>
    </div>
  );
}
