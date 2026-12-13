-- =====================================================================
-- 047 — สมัครทดลองใช้ 60 วัน ไม่ต้องโอนเงินแนบสลิป (13 ธ.ค. 2569)
--
-- ผู้ใช้ขอ: หน้าสมัครมีทางเลือก "ทดลองใช้" ไม่ใช่ต้องโอนเงินอย่างเดียว
-- ผู้ใช้เลือก (13 ธ.ค. 2569): ทีมกดอนุมัติก่อนเหมือนใบที่จ่ายเงิน · กรอกข้อมูลครบเหมือนเดิม (ยกเว้นการโอน)
--                          ทดลองใช้ 60 วัน ครบแล้วแจ้งชำระที่หน้าลิขสิทธิ์ (renewal_requests · 039)
--
-- ใบทดลองใช้อยู่ในตารางเดียวกับใบสมัคร (ops.payment_requests) — คิว /ops/requests แจ้ง LINE ทีม ปุ่มอนุมัติ
-- และลิงก์ตั้งรหัสผ่านทาง LINE ใช้ทางเดิมทั้งหมด ต่างกันแค่
--   - trial = true · ไม่มียอดที่ต้องโอน ยอดที่โอน เวลาโอน และสลิป (ช่องเหล่านี้เป็น null)
--   - อนุมัติแล้วเปิดอู่โดย **ไม่** บันทึกลิขสิทธิ์ → อู่อยู่ในช่วงทดลองใช้นับจากวันเปิด (license-window.ts)
--
-- ฟังก์ชันไม่เปลี่ยนชื่อ ไม่เปลี่ยนพารามิเตอร์ ไม่เปลี่ยนชนิดที่คืน — create or replace จึงคงสิทธิ์เดิมไว้
--   ops.submit_signup        รับ p->>'trial' (ไม่มีสลิป/ยอด) · ใบที่จ่ายเงินยังต้องมีสลิปเหมือนเดิม
--   ops.decide_request_core  ใบทดลองใช้ไม่บันทึก subscriptions
-- แอปรู้ว่าเป็นใบทดลองใช้จาก amount_paid เป็น null (ฟังก์ชันอ่านเดิมคืนคอลัมน์นี้อยู่แล้ว ไม่ต้องแก้ชนิดที่คืน)
--
-- อยู่ใน FRESH_FILES (tools/migrate.impl.mjs) — ตารางนี้ไม่มีคู่ใน 001/002 · ต้องรันหลัง 046 · **รันซ้ำได้ทั้งไฟล์**
-- =====================================================================

set local lock_timeout = '5s';

alter table ops.payment_requests add column if not exists trial boolean not null default false;
alter table ops.payment_requests alter column amount_due drop not null;
alter table ops.payment_requests alter column amount_paid drop not null;
alter table ops.payment_requests alter column paid_at drop not null;
alter table ops.payment_requests alter column slip_mime drop not null;

/* ใบที่จ่ายเงินต้องมีการจ่ายครบเหมือนเดิม · ใบทดลองใช้ต้องไม่มีการจ่ายเลย (สองแบบไม่ปนกัน) */
alter table ops.payment_requests drop constraint if exists payment_requests_payment;
alter table ops.payment_requests add constraint payment_requests_payment check (
  case when trial
    then amount_due is null and amount_paid is null and paid_at is null
         and slip_mime is null and slip_bytes is null and wht_cert_bytes is null
    else amount_due is not null and amount_paid is not null and paid_at is not null and slip_mime is not null
  end);

comment on column ops.payment_requests.trial is
  'สมัครทดลองใช้ 60 วัน ไม่โอนเงิน (047) — อนุมัติแล้วเปิดอู่โดยไม่บันทึกลิขสิทธิ์';

/* ---------------------------------------------------------------------
   ส่งใบสมัคร — เหมือน 044 ทุกอย่าง เพิ่มทางทดลองใช้ (p->>'trial')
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
  v_trial boolean := coalesce((p->>'trial')::boolean, false);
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
  /* ทดลองใช้ได้ครั้งเดียวต่ออีเมล — ใบที่เคยอนุมัติแล้วถูกกันด้วย email_taken อยู่แล้ว (เปิดอู่ = มีผู้ใช้)
     ข้อนี้กันกรณีอู่ทดลองถูกลบไปแล้วสมัครทดลองใหม่ด้วยอีเมลเดิม */
  if v_trial and exists (select 1 from ops.payment_requests
                          where trial and status = 'approved' and owner_email = v_email) then
    raise exception 'อีเมล % เคยทดลองใช้แล้ว — สมัครใช้งานแบบชำระเงินได้เลย', v_email;
  end if;
  if not v_trial and (p_slip is null or p_slip_mime is null or p_amount_due is null) then
    raise exception 'ต้องแนบสลิปการโอนเงิน';
  end if;

  insert into ops.payment_requests (
    kind, trial, ctype, vat_registered, bill_name, tax_id, branch_no, bill_addr, bill_addr_text,
    bill_email, wht, shop_name, shop_province, contact_name, contact_pos, contact_tel,
    owner_email, consent_at, years, amount_due, amount_paid, paid_at,
    slip_mime, slip_bytes, wht_cert_mime, wht_cert_bytes, ip, code)
  values (
    'signup', v_trial, p->>'ctype', (p->>'vat_registered')::boolean, p->>'bill_name',
    nullif(p->>'tax_id', ''), nullif(p->>'branch_no', ''), p->'bill_addr', p->>'bill_addr_text',
    lower(trim(p->>'bill_email')), (p->>'wht')::boolean, p->>'shop_name', p->>'shop_province',
    p->>'contact_name', coalesce(p->>'contact_pos', ''), p->>'contact_tel',
    v_email, now(), 1,
    case when v_trial then null else p_amount_due end,
    case when v_trial then null else (p->>'amount_paid')::numeric end,
    case when v_trial then null else (p->>'paid_at')::timestamptz end,
    case when v_trial then null else p_slip_mime end,
    case when v_trial then null else p_slip end,
    case when v_trial then null else p_wht_mime end,
    case when v_trial then null else p_wht end,
    p_ip, nullif(upper(trim(p->>'code')), ''))
  returning id into v_id;

  return v_id;
end;
$$;

comment on function ops.submit_signup(jsonb, numeric, text, bytea, text, bytea, inet) is
  'ส่งใบสมัคร — แบบชำระเงิน (สลิป) หรือทดลองใช้ (p->>trial · 047) · ไม่ต้องล็อกอิน · เพดาน pending 30 ใบ · อีเมลซ้ำไม่ได้ · ทดลองได้ครั้งเดียวต่ออีเมล';

/* ---------------------------------------------------------------------
   ตัดสินใบสมัคร — ตัวกลาง (ของ 045) เพิ่มทางทดลองใช้: ไม่บันทึกลิขสิทธิ์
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
  /* ทดลองใช้ (047): ไม่บันทึกลิขสิทธิ์ — อู่ที่ไม่มีแถว subscriptions อยู่ในช่วงทดลองใช้
     นับจากวันเปิดอู่ (apps/web/src/lib/license-window.ts · TRIAL_DAYS = 60) ครบแล้วแจ้งชำระที่หน้าลิขสิทธิ์ */
  v_until := case when r.trial then current_date + 60 else current_date + 365 * r.years end;

  perform set_config('app.tenant_id', v_tenant::text, true);

  /* ตั้งค่าร้านจากใบสมัคร — เจ้าของอู่ไม่ต้องกรอกซ้ำ แก้ทีหลังได้ที่ตั้งค่าร้าน */
  update tenants t
     set vat_registered = r.vat_registered,
         tax_id = r.tax_id,
         addr_text = r.bill_addr_text,
         owner_name = coalesce(r.contact_name, '')
   where t.id = v_tenant;

  if not r.trial then
    insert into subscriptions (tenant_id, plan, started_on, expires_on, amount, note)
    values (v_tenant, 'light-yearly', current_date, v_until, r.amount_paid,
            'สมัครออนไลน์ · ' || left(p_id::text, 8));
  end if;

  perform set_config('app.tenant_id', v_prev, true);

  update ops.payment_requests pr
     set status = 'approved', decided_at = now(), decided_by = p_op, tenant_id = v_tenant
   where pr.id = p_id;

  perform ops.log(p_op, 'approve_request', v_tenant,
    jsonb_build_object('request', p_id, 'kind', r.kind, 'shop', r.shop_name,
                       'amount', r.amount_paid, 'trial', r.trial, 'to', v_until, 'via', p_via));

  tenant_id := v_tenant;
  owner_email := r.owner_email;
  expires_on := v_until;
  return next;
end;
$$;


revoke execute on function ops.decide_request_core(uuid, uuid, boolean, text, bytea, timestamptz, text) from public;
