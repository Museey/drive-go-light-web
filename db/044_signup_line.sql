-- =====================================================================
-- 044 — ส่งผลการสมัครให้ลูกค้าทาง LINE (29 พ.ย. 2569)
--
-- ผู้ใช้ขอ (ข้อ 3 ของงาน 27–28 พ.ย.): เอาส่วนตอบกลับทาง LINE ของทีมมาใช้กับใบสมัครของเรา
-- ทีมทำไว้กับตาราง ops.signups ของเขาเอง ซึ่งไม่เคยขึ้นเครื่องจริง — ใบสมัครจริงอยู่ที่ ops.payment_requests (038)
--
-- LINE ส่งข้อความหาใครได้ต้องรู้ userId ของคนนั้น และ userId ได้จากเว็บฮุกเท่านั้น
-- (ไอดี LINE ที่ลูกค้าพิมพ์เองใช้ส่งไม่ได้) ทางที่ทีมเลือกคือ
--   1. ส่งใบสมัครแล้วได้ "รหัสใบสมัคร" DGL-XXXXXXXX
--   2. ลูกค้ากดปุ่มส่งรหัสนั้นเข้า LINE Official → เว็บฮุกจำ userId คู่กับใบสมัคร (ops.link_signup_line)
--   3. ทีมอนุมัติในคอนโซล → แอปส่งลิงก์ตั้งรหัสผ่านหา userId นั้น แล้วจดผลไว้ (ops.mark_request_notified)
-- ไม่ต้องมี LINE Login channel แบบที่แผน 25 พ.ย. (ขั้น C) วางไว้ — ใช้ Messaging API ตัวเดียว
--
-- **ฟังก์ชันเดิมของ 038 ไม่เปลี่ยนชื่อ ไม่เปลี่ยนชนิดที่คืน** — submit_signup กับ prune_requests
-- ถูกนิยามทับด้วยหน้าตาเดิม (create or replace) สิทธิ์ที่ให้ไว้จึงอยู่ครบ
-- ข้อมูลฝั่ง LINE ของใบสมัครอ่านผ่านฟังก์ชันใหม่ ops.request_line แทนการเพิ่มคอลัมน์ให้ get_request
--
-- ไฟล์นี้อยู่ใน FRESH_FILES (tools/migrate.impl.mjs) — ตารางคำขอไม่มีคู่ใน 001/002 และนิยาม grant_app ใหม่
-- ต้องรันหลัง 038/039/043 · **รันซ้ำได้ทั้งไฟล์**
-- =====================================================================

set local lock_timeout = '5s';

alter table ops.payment_requests
  add column if not exists code           text,
  add column if not exists line_linked_at timestamptz,
  add column if not exists notified_at    timestamptz,
  add column if not exists notify_error   text;

/* รหัสว่างได้ — ใบที่ส่งมาก่อนไฟล์นี้ และช่วงสั้น ๆ ตอน deploy ที่แอปรุ่นเก่ายังรับใบสมัครอยู่ */
alter table ops.payment_requests drop constraint if exists payment_requests_code_check;
alter table ops.payment_requests
  add constraint payment_requests_code_check check (code is null or code ~ '^DGL-[A-Z0-9]{8}$');

alter table ops.payment_requests drop constraint if exists payment_requests_line_user_check;
alter table ops.payment_requests
  add constraint payment_requests_line_user_check
  check (line_user_id is null or line_user_id ~ '^U[0-9a-f]{32}$');

create unique index if not exists payment_requests_code
  on ops.payment_requests (code) where code is not null;

comment on column ops.payment_requests.code is
  'รหัสใบสมัครที่ลูกค้าเห็นและส่งเข้า LINE (DGL-XXXXXXXX) — แอปสุ่มตอนส่งใบ (044)';
comment on column ops.payment_requests.line_user_id is
  'userId ของ LINE ที่ส่งรหัสใบสมัครเข้ามา — ผูกได้ครั้งเดียว ล้างพร้อมรูปสลิป (044)';
comment on column ops.payment_requests.notified_at is
  'เวลาที่ส่งผลให้ลูกค้าทาง LINE สำเร็จครั้งล่าสุด · notify_error = เหตุที่ครั้งล่าสุดส่งไม่ได้ (044)';

/* ---------------------------------------------------------------------
   ส่งใบสมัคร — เหมือน 038 ทุกอย่าง เพิ่มแค่รับรหัสใบสมัครจาก p->>'code'
   รหัสซ้ำ (โอกาส 1 ใน 32^8) ชนดัชนี unique → แอปสุ่มใหม่แล้วส่งอีกรอบ
   --------------------------------------------------------------------- */
create or replace function ops.submit_signup(
  p           jsonb,
  p_amount_due numeric,
  p_slip_mime text,
  p_slip      bytea,
  p_wht_mime  text,
  p_wht       bytea,
  p_ip        inet
)
returns uuid
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_email citext := lower(trim(p->>'owner_email'))::citext;
  v_id    uuid;
begin
  /* เพดานทั้งระบบ — ทางเข้านี้ไม่ต้องล็อกอิน ใครยิงซ้ำก็ถมได้ทั้งดิสก์และโควตาข้อความ LINE
     30 ใบที่ยังไม่มีใครตรวจคือสัญญาณว่ามีอะไรผิดปกติ ไม่ใช่ลูกค้าจริงล้น */
  if (select count(*) from ops.payment_requests where status = 'pending') >= 30 then
    raise exception 'ขณะนี้มีใบสมัครรอตรวจจำนวนมาก กรุณาติดต่อทีมงานทาง LINE';
  end if;

  if coalesce(trim(v_email::text), '') = '' then
    raise exception 'ต้องกรอกอีเมลผู้ดูแลระบบ';
  end if;
  if exists (select 1 from ops.email_taken(v_email)) then
    raise exception 'อีเมล % ถูกใช้เข้าสู่ระบบอยู่แล้ว — ถ้าเป็นอู่เดิมที่จะต่ออายุ ให้เข้าสู่ระบบแล้วไปที่หน้าลิขสิทธิ์', v_email;
  end if;
  if exists (select 1 from ops.payment_requests
              where status = 'pending' and owner_email = v_email) then
    raise exception 'มีใบสมัครของอีเมล % รอตรวจอยู่แล้ว ทีมงานจะติดต่อกลับ', v_email;
  end if;

  insert into ops.payment_requests (
    kind, ctype, vat_registered, bill_name, tax_id, branch_no, bill_addr, bill_addr_text,
    bill_email, wht, shop_name, shop_province, contact_name, contact_pos, contact_tel,
    owner_email, consent_at, years, amount_due, amount_paid, paid_at,
    slip_mime, slip_bytes, wht_cert_mime, wht_cert_bytes, ip, code)
  values (
    'signup', p->>'ctype', (p->>'vat_registered')::boolean, p->>'bill_name',
    nullif(p->>'tax_id', ''), nullif(p->>'branch_no', ''), p->'bill_addr', p->>'bill_addr_text',
    lower(trim(p->>'bill_email')), (p->>'wht')::boolean, p->>'shop_name', p->>'shop_province',
    p->>'contact_name', coalesce(p->>'contact_pos', ''), p->>'contact_tel',
    v_email, now(), 1, p_amount_due, (p->>'amount_paid')::numeric, (p->>'paid_at')::timestamptz,
    p_slip_mime, p_slip, p_wht_mime, p_wht, p_ip, nullif(upper(trim(p->>'code')), ''))
  returning id into v_id;

  return v_id;
end;
$$;

comment on function ops.submit_signup(jsonb, numeric, text, bytea, text, bytea, inet) is
  'ส่งใบสมัครพร้อมสลิป — ไม่ต้องล็อกอิน · เพดาน pending 30 ใบ · อีเมลซ้ำกับผู้ใช้เดิมหรือใบที่รอตรวจไม่ได้ · รหัสใบสมัครมากับ p (038 · 044)';

/* ---------------------------------------------------------------------
   ผูก LINE — เว็บฮุกเรียกหลังตรวจลายเซ็นของ LINE แล้ว ไม่มี session ของใคร
   ผูกได้ครั้งเดียวต่อใบ คนที่ส่งรหัสมาก่อนได้ไป คนอื่นส่งรหัสเดิมมาทีหลังไม่ทับ
   (ลิงก์ตั้งรหัสผ่านจะถูกส่งหาคนที่ผูก — ทับได้ = แย่งบัญชีเจ้าของอู่ได้)
   ไม่คืนแถว = ไม่พบรหัส · ใบถูกปฏิเสธแล้ว · หรือถูกผูกกับคนอื่นไปแล้ว — ตอบเหมือนกันหมด ไม่บอกว่าเป็นกรณีไหน
   --------------------------------------------------------------------- */
create or replace function ops.link_signup_line(p_code text, p_line_user text)
returns table (shop_name text, status text)
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
begin
  if p_line_user is null or p_line_user !~ '^U[0-9a-f]{32}$' then
    return;
  end if;

  return query
    update ops.payment_requests pr
       set line_user_id = p_line_user,
           line_linked_at = coalesce(pr.line_linked_at, now())
     where pr.code = upper(trim(p_code))
       and pr.kind = 'signup'
       and pr.status <> 'rejected'
       and (pr.line_user_id is null or pr.line_user_id = p_line_user)
    returning pr.shop_name, pr.status;
end;
$$;

comment on function ops.link_signup_line(text, text) is
  'ผูก userId ของ LINE เข้ากับรหัสใบสมัคร — เว็บฮุกเรียก ไม่ต้องมี session · ผูกได้ครั้งเดียว (044)';

/* ---------------------------------------------------------------------
   คอนโซล — ข้อมูลฝั่ง LINE ของใบสมัครหนึ่งใบ
   คืน userId ให้แอปเพราะแอปเป็นคนยิง Messaging API · หน้าจอแสดงแค่ว่า "ผูกแล้วหรือยัง"
   --------------------------------------------------------------------- */
create or replace function ops.request_line(p_session bytea, p_id uuid)
returns table (
  code           text,
  status         text,
  tenant_id      uuid,
  owner_email    citext,
  shop_name      text,
  line_user_id   text,
  line_linked_at timestamptz,
  notified_at    timestamptz,
  notify_error   text
)
language plpgsql
security definer
set search_path = ops, public, pg_temp
stable
as $$
begin
  perform ops.require_session(p_session);
  return query
    select r.code, r.status, r.tenant_id, r.owner_email, r.shop_name, r.line_user_id,
           r.line_linked_at, r.notified_at, r.notify_error
      from ops.payment_requests r
     where r.id = p_id;
end;
$$;

/** จดผลการส่ง LINE — p_error ว่าง = ส่งสำเร็จ · มีข้อความ = เหตุที่ส่งไม่ได้ (เวลาที่เคยส่งสำเร็จไม่ถูกล้าง) */
create or replace function ops.mark_request_notified(p_session bytea, p_id uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_err text := nullif(left(trim(coalesce(p_error, '')), 300), '');
begin
  perform ops.require_session(p_session);
  update ops.payment_requests pr
     set notified_at = case when v_err is null then now() else pr.notified_at end,
         notify_error = v_err
   where pr.id = p_id;
end;
$$;

/* ---------------------------------------------------------------------
   เก็บกวาด — เหมือน 038 เพิ่มการล้าง userId ของ LINE พร้อมรูปสลิป
   ส่งลิงก์ไปแล้ว 90 วัน ไม่มีเหตุให้เก็บตัวระบุตัวบุคคลของลูกค้าต่อ
   --------------------------------------------------------------------- */
create or replace function ops.prune_requests(p_days integer)
returns integer
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_gone integer;
  v_pics integer;
begin
  delete from ops.payment_requests
   where status = 'rejected' and decided_at < now() - make_interval(days => p_days);
  get diagnostics v_gone = row_count;

  update ops.payment_requests
     set slip_bytes = null, wht_cert_bytes = null, slip_purged_at = now(), line_user_id = null
   where status = 'approved' and slip_purged_at is null
     and decided_at < now() - make_interval(days => p_days);
  get diagnostics v_pics = row_count;

  return v_gone + v_pics;
end;
$$;

/* ---------------------------------------------------------------------
   สิทธิ์ — ops.grant_app() รุ่นล่าสุดอยู่ใน 039 เพิ่มสามฟังก์ชันข้างบนเข้ารายการ
   นิยามซ้ำทั้งตัว เพราะ 039 ขึ้นเครื่องจริงไปแล้ว แก้ไฟล์เดิมไม่ได้
   --------------------------------------------------------------------- */
create or replace function ops.grant_app(p_role name)
returns void
language plpgsql
as $grant$
declare
  fn text;
  /* ฟังก์ชันที่แอปต้องเรียกได้จริง — ที่เหลือเป็นของภายใน โดยเฉพาะ ops.log
     ซึ่งถ้าเรียกได้จากข้างนอกจะปลอมบันทึกการใช้งานได้ */
  app_fns text[] := array[
    'find_operator_for_signin(citext)',
    'record_failed_signin(uuid)',
    'create_session(uuid, bytea, timestamptz, text)',
    'load_session(bytea)',
    'delete_session(bytea)',
    'peek_setup_token(bytea)',
    'consume_setup_token(bytea, text)',
    'viewing()',
    'list_shops(bytea)',
    'shop_activity(bytea, uuid)',
    'open_shop(bytea, text, text, citext, text, bytea, timestamptz)',
    'issue_owner_reset(bytea, uuid, bytea, timestamptz)',
    'record_renewal(bytea, uuid, text, date, date, numeric, text)',
    'list_renewal_requests(bytea)',
    'approve_renewal_request(bytea, uuid, date, date, text)',
    'reject_renewal_request(bytea, uuid, text)',
    'set_max_users(bytea, uuid, integer)',
    'add_operator(bytea, citext, text, bytea, timestamptz)',
    'list_operators(bytea)',
    'set_operator_active(bytea, uuid, boolean)',
    'list_errors(bytea, integer)',
    'list_audit(bytea, integer)',
    /* ของ 038_payment_requests — ต้องคงไว้ ไม่งั้นรอบถัดไปที่เรียก grant_app หน้าสมัครออนไลน์จะเรียกฟังก์ชันไม่ได้ */
    'submit_signup(jsonb, numeric, text, bytea, text, bytea, inet)',
    'list_requests(bytea, text)',
    'get_request(bytea, uuid)',
    'get_request_file(bytea, uuid, text)',
    'decide_request(bytea, uuid, boolean, text, bytea, timestamptz)',
    /* ของ 044 — ส่วน LINE ของใบสมัคร */
    'link_signup_line(text, text)',
    'request_line(bytea, uuid)',
    'mark_request_notified(bytea, uuid, text)'
  ];
begin
  execute format('grant usage on schema ops to %I', p_role);

  /* สิทธิ์ตาราง — ดูเหตุผลใน 013 · แอปเขียน ops.errors ได้แต่ลบไม่ได้ */
  execute format('grant select, insert, update on ops.errors to %I', p_role);
  execute format('grant usage, select on sequence ops.errors_id_seq to %I', p_role);
  execute format('grant select on ops.migrations to %I', p_role);

  foreach fn in array app_fns loop
    if to_regprocedure('ops.' || fn) is not null then
      execute format('grant execute on function ops.%s to %I', fn, p_role);
    end if;
  end loop;
end
$grant$;

/* ฟังก์ชันใหม่สร้างมาให้ PUBLIC เรียกได้ตามค่าตั้งต้นของ Postgres — ปิดก่อนให้ทีละ role */
revoke execute on function ops.link_signup_line(text, text) from public;
revoke execute on function ops.request_line(bytea, uuid) from public;
revoke execute on function ops.mark_request_notified(bytea, uuid, text) from public;

/* ให้สิทธิ์ตามที่ฟังก์ชันพี่น้องมีอยู่ (แบบเดียวกับ 031 · 037 · 039) — ครอบคลุมชื่อ role ของทุกเครื่อง */
do $grant$
declare r text;
begin
  for r in
    select distinct a.grantee::regrole::text
      from pg_proc p, aclexplode(p.proacl) a
     where p.pronamespace = 'ops'::regnamespace
       and p.proname = 'issue_owner_reset'
       and a.privilege_type = 'EXECUTE'
       and a.grantee <> 0
       and a.grantee <> p.proowner
  loop
    execute format('grant execute on function ops.link_signup_line(text, text) to %I', r);
    execute format('grant execute on function ops.request_line(bytea, uuid) to %I', r);
    execute format('grant execute on function ops.mark_request_notified(bytea, uuid, text) to %I', r);
  end loop;
end
$grant$;
