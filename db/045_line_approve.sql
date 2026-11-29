-- =====================================================================
-- 045 — ทีมอนุมัติใบสมัครจากใน LINE (29 พ.ย. 2569 · PLAN-line-approve-2569-11-29.md)
--
-- ผู้ใช้ขอไว้ตั้งแต่ 25 พ.ย. (ขั้น B): มีใบสมัครใหม่แล้วแจ้งเข้า LINE ของทีม และทีมกดอนุมัติได้จากใน LINE
-- ปุ่มอยู่ในแชตส่วนตัวของทีมแต่ละคนกับ @drivego — ไม่ใช่แชตของลูกค้า (ลูกค้าเห็นทุกปุ่มในแชตของตัวเอง)
--
-- การกดปุ่มใน LINE มาถึงเราเป็นเว็บฮุก ไม่มีคุกกี้ dgl_ops จึงเรียก ops.require_session ไม่ได้
-- ทางเข้าใหม่ตรวจสามชั้น ต้องผ่านครบ
--   1. ลายเซ็นของ LINE — แอปตรวจก่อนเรียกฟังก์ชันในไฟล์นี้ (/api/line/webhook)
--   2. userId ของคนกด ต้องผูกกับ ops.operators ที่ยัง active                (ops.line_operator)
--   3. โทเคนใช้ครั้งเดียวในปุ่ม ออกให้รายคนรายใบ ฐานเก็บแค่ sha256          (ops.line_actions)
-- ชั้นที่ 3 ทำให้ "รู้ userId ของทีม" อย่างเดียวไม่พอ และโทเคนของคนหนึ่งใช้กับ LINE ของอีกคนไม่ได้
--
-- เนื้อของ ops.decide_request (038) ย้ายไป ops.decide_request_core ให้ทางคอนโซลกับทาง LINE ใช้ตัวเดียวกัน
-- ops.decide_request ชื่อเดิม ชนิดที่คืนเดิม (create or replace) สิทธิ์ที่ให้ไว้จึงอยู่ครบ
--
-- ไฟล์นี้อยู่ใน FRESH_FILES (tools/migrate.impl.mjs) — ตารางใหม่ไม่มีคู่ใน 001/002 และนิยาม grant_app ใหม่
-- ต้องรันหลัง 044 · **รันซ้ำได้ทั้งไฟล์**
-- =====================================================================

set local lock_timeout = '5s';

/* ---------------------------------------------------------------------
   LINE ของทีมงาน — หนึ่งบัญชี LINE ผูกได้กับบัญชีคอนโซลเดียว
   --------------------------------------------------------------------- */
alter table ops.operators
  add column if not exists line_user_id   text,
  add column if not exists line_linked_at timestamptz;

alter table ops.operators drop constraint if exists operators_line_user_check;
alter table ops.operators
  add constraint operators_line_user_check
  check (line_user_id is null or line_user_id ~ '^U[0-9a-f]{32}$');

create unique index if not exists operators_line_user
  on ops.operators (line_user_id) where line_user_id is not null;

comment on column ops.operators.line_user_id is
  'userId ของ LINE ที่ผู้ให้บริการเชื่อมเอง — ใช้ส่งแจ้งเตือนใบสมัครและตรวจว่าใครกดปุ่ม (045)';

/* รหัสเชื่อม OPS-XXXXXXXX — เก็บแค่ hash · ใช้ได้ 10 นาที ครั้งเดียว */
create table if not exists ops.line_link_codes (
  code_hash   bytea       primary key,
  operator_id uuid        not null references ops.operators(id) on delete cascade,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz not null,
  used_at     timestamptz
);

create index if not exists line_link_codes_operator on ops.line_link_codes (operator_id);

/* โทเคนในปุ่มของ LINE — เก็บแค่ hash
   step = open    ปุ่มในข้อความแจ้งเตือน ใช้ได้จนใบถูกตัดสิน (expires_at ว่าง) กดซ้ำได้
   step = approve / reject  ปุ่มยืนยัน ใช้ได้ 10 นาที ครั้งเดียว */
create table if not exists ops.line_actions (
  token_hash  bytea       primary key,
  request_id  uuid        not null references ops.payment_requests(id) on delete cascade,
  operator_id uuid        not null references ops.operators(id) on delete cascade,
  step        text        not null check (step in ('open', 'approve', 'reject')),
  reason      text,
  created_at  timestamptz not null default now(),
  expires_at  timestamptz,
  used_at     timestamptz
);

create index if not exists line_actions_request on ops.line_actions (request_id);

comment on table ops.line_actions is
  'โทเคนใช้ครั้งเดียวของปุ่มอนุมัติ/ปฏิเสธใน LINE — ผูกกับผู้ให้บริการหนึ่งคนและใบสมัครหนึ่งใบ (045)';

alter table ops.payment_requests
  add column if not exists team_notified_at timestamptz;

comment on column ops.payment_requests.team_notified_at is
  'เวลาที่ออกปุ่มแจ้งทีมทาง LINE — มีค่าแล้วออกซ้ำไม่ได้ (045)';

/* ---------------------------------------------------------------------
   ตัดสินใบสมัคร — ตัวกลาง
   เนื้อเดิมของ ops.decide_request (038) ทุกบรรทัด ต่างกันแค่รับตัวผู้ให้บริการมาตรง ๆ
   และจดใน ops.audit ว่ามาจากทางไหน (console / line)
   ไม่ grant ให้แอป — เรียกได้จากฟังก์ชันที่ตรวจตัวตนผู้ให้บริการมาแล้วเท่านั้น
   --------------------------------------------------------------------- */
create or replace function ops.decide_request_core(
  p_op         uuid,
  p_id         uuid,
  p_approve    boolean,
  p_reason     text,
  p_token_hash bytea,
  p_expires_at timestamptz,
  p_via        text
)
returns table (tenant_id uuid, owner_email citext, expires_on date)
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_prev   text := coalesce(current_setting('app.tenant_id', true), '');
  r        ops.payment_requests;
  v_tenant uuid;
  v_until  date;
begin
  if p_op is null then
    raise exception 'ไม่รู้ว่าผู้ให้บริการคนไหนเป็นคนตัดสิน';
  end if;

  select * into r from ops.payment_requests pr where pr.id = p_id for update;
  if not found then
    raise exception 'ไม่พบคำขอนี้';
  end if;
  if r.status <> 'pending' then
    raise exception 'คำขอนี้%ไปแล้ว',
      case r.status when 'approved' then 'อนุมัติ' else 'ปฏิเสธ' end;
  end if;

  if not p_approve then
    if coalesce(trim(p_reason), '') = '' then
      raise exception 'ต้องบอกเหตุผลที่ปฏิเสธ — ข้อความนี้ถูกส่งถึงลูกค้า';
    end if;
    update ops.payment_requests pr
       set status = 'rejected', decided_at = now(), decided_by = p_op,
           reject_reason = trim(p_reason)
     where pr.id = p_id;
    perform ops.log(p_op, 'reject_request', r.tenant_id,
      jsonb_build_object('request', p_id, 'kind', r.kind, 'shop', r.shop_name,
                         'reason', trim(p_reason), 'via', p_via));
    return;
  end if;

  if r.kind <> 'signup' then
    raise exception 'ยังอนุมัติคำขอชนิด % ไม่ได้', r.kind;
  end if;

  v_tenant := ops.open_shop_core(p_op, r.shop_name, r.contact_tel, r.owner_email,
    r.contact_name, p_token_hash, p_expires_at);
  v_until := current_date + 365 * r.years;

  perform set_config('app.tenant_id', v_tenant::text, true);

  /* ตั้งค่าร้านจากใบสมัคร — เจ้าของอู่ไม่ต้องกรอกซ้ำ แก้ทีหลังได้ที่ตั้งค่าร้าน */
  update tenants t
     set vat_registered = r.vat_registered,
         tax_id = r.tax_id,
         addr_text = r.bill_addr_text,
         owner_name = coalesce(r.contact_name, '')
   where t.id = v_tenant;

  insert into subscriptions (tenant_id, plan, started_on, expires_on, amount, note)
  values (v_tenant, 'light-yearly', current_date, v_until, r.amount_paid,
          'สมัครออนไลน์ · ' || left(p_id::text, 8));

  perform set_config('app.tenant_id', v_prev, true);

  update ops.payment_requests pr
     set status = 'approved', decided_at = now(), decided_by = p_op, tenant_id = v_tenant
   where pr.id = p_id;

  perform ops.log(p_op, 'approve_request', v_tenant,
    jsonb_build_object('request', p_id, 'kind', r.kind, 'shop', r.shop_name,
                       'amount', r.amount_paid, 'to', v_until, 'via', p_via));

  tenant_id := v_tenant;
  owner_email := r.owner_email;
  expires_on := v_until;
  return next;
end;
$$;

/** ทางคอนโซล — ตรวจ session แล้วส่งต่อให้ตัวกลาง · หน้าตาเดิมของ 038 */
create or replace function ops.decide_request(
  p_session    bytea,
  p_id         uuid,
  p_approve    boolean,
  p_reason     text,
  p_token_hash bytea,
  p_expires_at timestamptz
)
returns table (tenant_id uuid, owner_email citext, expires_on date)
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op uuid := ops.require_session(p_session);
begin
  return query
    select c.tenant_id, c.owner_email, c.expires_on
      from ops.decide_request_core(v_op, p_id, p_approve, p_reason, p_token_hash, p_expires_at, 'console') c;
end;
$$;

/* ---------------------------------------------------------------------
   เชื่อม LINE ของผู้ให้บริการ
   --------------------------------------------------------------------- */

/** ออกรหัสเชื่อมให้ตัวเอง — รหัสเก่าที่ยังไม่ใช้ถูกทิ้ง มีรหัสที่ใช้ได้ทีละรหัสเดียว */
create or replace function ops.start_line_link(p_session bytea, p_code_hash bytea)
returns timestamptz
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op    uuid := ops.require_session(p_session);
  v_until timestamptz := now() + interval '10 minutes';
begin
  if p_code_hash is null or length(p_code_hash) <> 32 then
    raise exception 'รหัสเชื่อมไม่ถูกต้อง';
  end if;
  delete from ops.line_link_codes c where c.operator_id = v_op and c.used_at is null;
  insert into ops.line_link_codes (code_hash, operator_id, expires_at)
  values (p_code_hash, v_op, v_until);
  return v_until;
end;
$$;

/** ยกเลิกการเชื่อมของตัวเอง — ปุ่มที่ส่งไปแล้วใช้ไม่ได้ทันที เพราะทุกปุ่มตรวจ userId กับบัญชีอีกรอบ */
create or replace function ops.unlink_line(p_session bytea)
returns void
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op uuid := ops.require_session(p_session);
begin
  update ops.operators o
     set line_user_id = null, line_linked_at = null
   where o.id = v_op and o.line_user_id is not null;
  if found then
    perform ops.log(v_op, 'unlink_line', null, '{}'::jsonb);
  end if;
  delete from ops.line_link_codes c where c.operator_id = v_op;
  delete from ops.line_actions a where a.operator_id = v_op;
end;
$$;

/** ใครเชื่อม LINE แล้วบ้าง — หน้าบัญชีผู้ให้บริการ · ไม่คืน userId (หน้าจอไม่ต้องใช้) */
create or replace function ops.operator_lines(p_session bytea)
returns table (operator_id uuid, line_linked_at timestamptz)
language plpgsql
security definer
set search_path = ops, public, pg_temp
stable
as $$
begin
  perform ops.require_session(p_session);
  return query
    select o.id, o.line_linked_at from ops.operators o where o.line_user_id is not null;
end;
$$;

/**
 * เว็บฮุกได้รหัส OPS-… จากแชต → ผูก userId กับเจ้าของรหัส
 * ไม่มี session — สิ่งที่พิสูจน์ตัวคือรหัสที่ออกให้ในคอนโซลหลังล็อกอินเมื่อไม่เกิน 10 นาทีก่อน
 * ไม่คืนแถว = รหัสผิด · หมดอายุ · ใช้แล้ว · บัญชีถูกปิด · หรือ LINE นี้เชื่อมกับบัญชีอื่นอยู่ — ตอบเหมือนกันหมด
 */
create or replace function ops.link_operator_line(p_code_hash bytea, p_line_user text)
returns table (email citext, name text)
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op uuid;
begin
  if p_line_user is null or p_line_user !~ '^U[0-9a-f]{32}$' then
    return;
  end if;

  select c.operator_id into v_op
    from ops.line_link_codes c
    join ops.operators o on o.id = c.operator_id
   where c.code_hash = p_code_hash
     and c.used_at is null
     and c.expires_at > now()
     and o.active
     for update of c;
  if v_op is null then
    return;
  end if;

  /* LINE เดียวเชื่อมสองบัญชีไม่ได้ — ไม่งั้นการกดปุ่มหนึ่งครั้งไม่รู้ว่าเป็นการกระทำของบัญชีไหน */
  if exists (select 1 from ops.operators o where o.line_user_id = p_line_user and o.id <> v_op) then
    return;
  end if;

  update ops.line_link_codes c set used_at = now() where c.code_hash = p_code_hash;
  update ops.operators o
     set line_user_id = p_line_user, line_linked_at = now()
   where o.id = v_op;
  perform ops.log(v_op, 'link_line', null, '{}'::jsonb);

  return query select o.email, o.name from ops.operators o where o.id = v_op;
end;
$$;

/** userId ของ LINE → ผู้ให้บริการที่ยังใช้งานอยู่ · ไม่พบ = null — ของภายใน ไม่ grant ให้แอป */
create or replace function ops.line_operator(p_line_user text)
returns uuid
language sql
security definer
set search_path = ops, public, pg_temp
stable
as $$
  select o.id from ops.operators o
   where o.line_user_id = p_line_user and o.active
     and p_line_user ~ '^U[0-9a-f]{32}$';
$$;

/* ---------------------------------------------------------------------
   แจ้งทีมเมื่อมีใบสมัครใหม่
   แอปเรียกหลังลูกค้าส่งใบ — **ไม่มี session ของทีม** จึงจำกัดให้แคบที่สุด:
   เฉพาะใบที่ยังรอตรวจ และใบละครั้งเดียว (team_notified_at) · ใบรอตรวจมีได้ไม่เกิน 30 ใบ (038)
   จึงถมโควตาข้อความไม่ได้ไม่จำกัด

   แอปสุ่มโทเคนมาเป็นชุด (p_token_hashes) ฟังก์ชันแจกให้ผู้รับคนละหนึ่งตามลำดับ
   จำนวนผู้รับจึงไม่เกินจำนวน hash ที่ส่งมา · คืน token_no ให้แอปรู้ว่าโทเคนตัวไหนเป็นของใคร
   --------------------------------------------------------------------- */
create or replace function ops.signup_notice(p_id uuid, p_token_hashes bytea[])
returns table (
  line_user_id   text,
  token_no       integer,
  code           text,
  shop_name      text,
  shop_province  text,
  ctype          text,
  vat_registered boolean,
  amount_due     numeric,
  amount_paid    numeric,
  paid_at        timestamptz
)
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  r  ops.payment_requests;
  o  record;
  n  integer := 0;
begin
  select * into r from ops.payment_requests pr
   where pr.id = p_id and pr.kind = 'signup' and pr.status = 'pending'
     and pr.team_notified_at is null
     for update;
  if not found then
    return;
  end if;
  update ops.payment_requests pr set team_notified_at = now() where pr.id = p_id;

  for o in
    select op.id, op.line_user_id as lu
      from ops.operators op
     where op.active and op.line_user_id is not null
     order by op.created_at, op.id
  loop
    n := n + 1;
    exit when n > coalesce(array_length(p_token_hashes, 1), 0);
    if p_token_hashes[n] is null or length(p_token_hashes[n]) <> 32 then
      raise exception 'โทเคนของปุ่มไม่ถูกต้อง';
    end if;
    insert into ops.line_actions (token_hash, request_id, operator_id, step)
    values (p_token_hashes[n], p_id, o.id, 'open');

    line_user_id := o.lu;
    token_no := n;
    code := r.code;
    shop_name := r.shop_name;
    shop_province := r.shop_province;
    ctype := r.ctype;
    vat_registered := r.vat_registered;
    amount_due := r.amount_due;
    amount_paid := r.amount_paid;
    paid_at := r.paid_at;
    return next;
  end loop;
end;
$$;

comment on function ops.signup_notice(uuid, bytea[]) is
  'ออกปุ่มแจ้งทีมทาง LINE สำหรับใบสมัครหนึ่งใบ — ไม่ต้องมี session · ใบละครั้ง เฉพาะใบที่รอตรวจ (045)';

/* ---------------------------------------------------------------------
   กดปุ่มในข้อความแจ้งเตือน
   p_step = peek     แค่ถามสถานะ (ก่อนแสดงรายการเหตุผลปฏิเสธ)
          = approve  ออกโทเคนยืนยันอนุมัติ
          = reject   ออกโทเคนยืนยันปฏิเสธ พร้อมเหตุผล
   outcome = denied   userId ไม่ผูกกับบัญชีที่ใช้งานอยู่ หรือโทเคนไม่ใช่ของคนนี้ — ไม่บอกว่ากรณีไหน
           = decided  ใบถูกตัดสินไปแล้ว (คืนว่าใคร เมื่อไร)
           = ask      ผ่าน — แอปถามยืนยันต่อ
   โทเคน open ไม่ถูกใช้หมด: กดยกเลิกแล้วกดใหม่ได้ · โทเคนยืนยันเก่าของคนเดิมใบเดิมถูกทิ้ง เหลือใช้ได้ตัวล่าสุดตัวเดียว
   --------------------------------------------------------------------- */
create or replace function ops.line_open(
  p_line_user  text,
  p_token_hash bytea,
  p_step       text,
  p_reason     text,
  p_next_hash  bytea
)
returns table (
  outcome        text,
  request_id     uuid,
  code           text,
  shop_name      text,
  amount_paid    numeric,
  status         text,
  decided_by     text,
  decided_at     timestamptz
)
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op uuid := ops.line_operator(p_line_user);
  a    ops.line_actions;
  r    ops.payment_requests;
begin
  if p_step not in ('peek', 'approve', 'reject') then
    raise exception 'ไม่รู้จักขั้น %', p_step;
  end if;

  if v_op is not null then
    select * into a from ops.line_actions x
     where x.token_hash = p_token_hash and x.operator_id = v_op and x.step = 'open';
  end if;
  if v_op is null or a.token_hash is null then
    outcome := 'denied';
    return next;
    return;
  end if;

  select * into r from ops.payment_requests pr where pr.id = a.request_id;
  request_id := r.id;
  code := r.code;
  shop_name := r.shop_name;
  amount_paid := r.amount_paid;
  status := r.status;

  if r.status <> 'pending' then
    outcome := 'decided';
    decided_at := r.decided_at;
    select coalesce(nullif(o.name, ''), o.email::text) into decided_by
      from ops.operators o where o.id = r.decided_by;
    return next;
    return;
  end if;

  if p_step <> 'peek' then
    if p_step = 'reject' and coalesce(trim(p_reason), '') = '' then
      raise exception 'ต้องบอกเหตุผลที่ปฏิเสธ — ข้อความนี้ถูกส่งถึงลูกค้า';
    end if;
    if p_next_hash is null or length(p_next_hash) <> 32 then
      raise exception 'โทเคนของปุ่มไม่ถูกต้อง';
    end if;
    delete from ops.line_actions x
     where x.request_id = r.id and x.operator_id = v_op and x.step <> 'open' and x.used_at is null;
    insert into ops.line_actions (token_hash, request_id, operator_id, step, reason, expires_at)
    values (p_next_hash, r.id, v_op, p_step,
            case when p_step = 'reject' then trim(p_reason) end,
            now() + interval '10 minutes');
  end if;

  outcome := 'ask';
  return next;
end;
$$;

/* ---------------------------------------------------------------------
   กดปุ่มยืนยัน — ตัดสินใบสมัครในนามผู้ให้บริการที่ผูกกับ userId นี้
   outcome = denied   userId หรือโทเคนไม่ผ่าน
           = expired  ปุ่มยืนยันเกิน 10 นาที หรือถูกใช้ไปแล้ว — ให้กดจากข้อความแจ้งเตือนใหม่
           = decided  ใบถูกตัดสินไปก่อนแล้ว (จากคอนโซลหรือคนอื่น)
           = done     ตัดสินแล้ว — คืนข้อมูลให้แอปส่งผลหาลูกค้า (applicant_line = userId ของลูกค้า ถ้าผูกไว้)
   เปิดอู่ไม่ได้ (เช่น อีเมลถูกใช้ไปแล้ว) → ตัวกลางโยน error ทั้งทรานแซกชันย้อน โทเคนยังไม่ถูกใช้
   --------------------------------------------------------------------- */
create or replace function ops.line_decide(
  p_line_user     text,
  p_token_hash    bytea,
  p_setup_hash    bytea,
  p_setup_expires timestamptz
)
returns table (
  outcome        text,
  approved       boolean,
  request_id     uuid,
  code           text,
  shop_name      text,
  owner_email    citext,
  reason         text,
  applicant_line text,
  expires_on     date,
  decided_by     text,
  decided_at     timestamptz
)
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op uuid := ops.line_operator(p_line_user);
  a    ops.line_actions;
  r    ops.payment_requests;
  d    record;
begin
  if v_op is not null then
    select * into a from ops.line_actions x
     where x.token_hash = p_token_hash and x.operator_id = v_op
       and x.step in ('approve', 'reject')
       for update;
  end if;
  if v_op is null or a.token_hash is null then
    outcome := 'denied';
    return next;
    return;
  end if;

  /* ล็อกใบก่อนอ่านสถานะ — สองคนกดยืนยันพร้อมกัน คนที่สองต้องเห็นว่าใบถูกตัดสินแล้ว */
  select * into r from ops.payment_requests pr where pr.id = a.request_id for update;
  request_id := r.id;
  code := r.code;
  shop_name := r.shop_name;

  if r.status <> 'pending' then
    outcome := 'decided';
    approved := r.status = 'approved';
    decided_at := r.decided_at;
    select coalesce(nullif(o.name, ''), o.email::text) into decided_by
      from ops.operators o where o.id = r.decided_by;
    return next;
    return;
  end if;

  if a.used_at is not null or a.expires_at is null or a.expires_at <= now() then
    outcome := 'expired';
    return next;
    return;
  end if;

  update ops.line_actions x set used_at = now() where x.token_hash = p_token_hash;

  if a.step = 'approve' then
    select c.owner_email, c.expires_on into d
      from ops.decide_request_core(v_op, r.id, true, null, p_setup_hash, p_setup_expires, 'line') c;
    expires_on := d.expires_on;
  else
    perform ops.decide_request_core(v_op, r.id, false, a.reason, null, null, 'line');
    reason := a.reason;
  end if;

  outcome := 'done';
  approved := a.step = 'approve';
  owner_email := r.owner_email;
  applicant_line := r.line_user_id;
  decided_at := now();
  select coalesce(nullif(o.name, ''), o.email::text) into decided_by
    from ops.operators o where o.id = v_op;
  return next;
end;
$$;

/**
 * จดผลการส่ง LINE หาลูกค้า หลังตัดสินจากใน LINE — คู่ของ ops.mark_request_notified ที่ต้องมี session
 * เขียนได้เฉพาะใบที่ userId นี้เป็นคนตัดสินเอง
 */
create or replace function ops.line_mark_notified(p_line_user text, p_id uuid, p_error text)
returns void
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op  uuid := ops.line_operator(p_line_user);
  v_err text := nullif(left(trim(coalesce(p_error, '')), 300), '');
begin
  if v_op is null then
    return;
  end if;
  update ops.payment_requests pr
     set notified_at = case when v_err is null then now() else pr.notified_at end,
         notify_error = v_err
   where pr.id = p_id and pr.decided_by = v_op;
end;
$$;

/* ---------------------------------------------------------------------
   เก็บกวาด — เหมือน 044 เพิ่มการล้างรหัสเชื่อมและโทเคนปุ่มที่หมดประโยชน์
   ค่าที่คืนยังเป็นจำนวนใบที่ถูกลบหรือถูกล้างรูปเหมือนเดิม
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
  delete from ops.line_link_codes where expires_at < now() - interval '1 day';
  delete from ops.line_actions a
   using ops.payment_requests pr
   where pr.id = a.request_id and pr.status <> 'pending'
     and pr.decided_at < now() - interval '7 days';
  delete from ops.line_actions
   where expires_at is not null and expires_at < now() - interval '1 day';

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
   สิทธิ์ — ops.grant_app() รุ่นล่าสุดอยู่ใน 044 เพิ่มฟังก์ชันของไฟล์นี้เข้ารายการ
   นิยามซ้ำทั้งตัว เพราะ 044 ขึ้นเครื่องจริงไปแล้ว แก้ไฟล์เดิมไม่ได้
   decide_request_core กับ line_operator ไม่อยู่ในรายการโดยตั้งใจ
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
    'mark_request_notified(bytea, uuid, text)',
    /* ของ 045 — ทีมอนุมัติจากใน LINE */
    'start_line_link(bytea, bytea)',
    'unlink_line(bytea)',
    'operator_lines(bytea)',
    'link_operator_line(bytea, text)',
    'signup_notice(uuid, bytea[])',
    'line_open(text, bytea, text, text, bytea)',
    'line_decide(text, bytea, bytea, timestamptz)',
    'line_mark_notified(text, uuid, text)'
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
revoke execute on function ops.decide_request_core(uuid, uuid, boolean, text, bytea, timestamptz, text) from public;
revoke execute on function ops.line_operator(text) from public;
revoke execute on function ops.start_line_link(bytea, bytea) from public;
revoke execute on function ops.unlink_line(bytea) from public;
revoke execute on function ops.operator_lines(bytea) from public;
revoke execute on function ops.link_operator_line(bytea, text) from public;
revoke execute on function ops.signup_notice(uuid, bytea[]) from public;
revoke execute on function ops.line_open(text, bytea, text, text, bytea) from public;
revoke execute on function ops.line_decide(text, bytea, bytea, timestamptz) from public;
revoke execute on function ops.line_mark_notified(text, uuid, text) from public;

/* ให้สิทธิ์ตามที่ฟังก์ชันพี่น้องมีอยู่ (แบบเดียวกับ 031 · 037 · 039 · 044) — ครอบคลุมชื่อ role ของทุกเครื่อง */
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
    execute format('grant execute on function ops.start_line_link(bytea, bytea) to %I', r);
    execute format('grant execute on function ops.unlink_line(bytea) to %I', r);
    execute format('grant execute on function ops.operator_lines(bytea) to %I', r);
    execute format('grant execute on function ops.link_operator_line(bytea, text) to %I', r);
    execute format('grant execute on function ops.signup_notice(uuid, bytea[]) to %I', r);
    execute format('grant execute on function ops.line_open(text, bytea, text, text, bytea) to %I', r);
    execute format('grant execute on function ops.line_decide(text, bytea, bytea, timestamptz) to %I', r);
    execute format('grant execute on function ops.line_mark_notified(text, uuid, text) to %I', r);
  end loop;
end
$grant$;
