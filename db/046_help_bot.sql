-- =====================================================================
-- 046 — น้องไลท์ ผู้ช่วยตอบคำถามการใช้งานทาง LINE (29 พ.ย. 2569 · PLAN-help-chat-2569-11-29.md)
--
-- ลูกค้าถามวิธีใช้ใน LINE @drivego → Claude อ่านคู่มือแล้วตอบ (Sonnet ก่อน · ไม่เข้าใจจึง Opus · ยังไม่เข้าใจจึงส่งต่อทีม)
-- เว็บฮุกไม่มี session — ฟังก์ชันฝั่งบอตรับ userId ของ LINE ที่แอปได้จากเว็บฮุกที่ตรวจลายเซ็นแล้วเท่านั้น
-- และทำได้แค่กับแถวของ userId นั้นเอง (บริบท ตัวนับ การส่งต่อ) · ปุ่ม "ตอบเสร็จแล้ว" ของทีมตรวจด้วย ops.line_operator (045)
--
-- ข้อมูลที่เก็บและอายุ (ตรงกับหน้า /privacy ข้อ 5 · 6)
--   help_chats      บริบท 10 ข้อความล่าสุด ผูก userId   ลืมเมื่อเงียบเกิน 24 ชั่วโมง
--   help_usage      ตัวนับคำถามต่อวัน                    2 วัน
--   help_handoffs   เรื่องที่ส่งต่อทีม                     7 วัน
--   help_log        คำถาม-คำตอบ **ไม่มี userId**          90 วัน
--   help_faq        คำถามที่ทีมรับรองแล้ว                 จนทีมลบ
-- การลบทำในฟังก์ชันที่ถูกเรียกอยู่แล้ว (ไม่ต้องรอ cron รายเดือน)
--
-- ไฟล์นี้อยู่ใน FRESH_FILES (tools/migrate.impl.mjs) — ตารางใหม่ไม่มีคู่ใน 001/002 และนิยาม grant_app ใหม่
-- ต้องรันหลัง 045 · **รันซ้ำได้ทั้งไฟล์**
-- =====================================================================

set local lock_timeout = '5s';

create table if not exists ops.help_chats (
  line_user_id text        primary key check (line_user_id ~ '^U[0-9a-f]{32}$'),
  /* [{"r":"u"|"a","t":"…"}] — ข้อความเท่านั้น รูปเหลือเป็นคำบรรยายสั้น ๆ ที่ Claude เขียน */
  turns        jsonb       not null default '[]'::jsonb,
  /* รอบของเรื่องที่กำลังคุย: 0 ยังไม่ตอบ · 1 Sonnet ตอบแล้ว · 2 Opus ตอบแล้ว */
  level        smallint    not null default 0 check (level between 0 and 2),
  answered_at  timestamptz,
  paused_until timestamptz,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now()
);

create index if not exists help_chats_updated on ops.help_chats (updated_at);

comment on table ops.help_chats is
  'บริบทการคุยกับน้องไลท์ต่อ userId ของ LINE — ลืมเมื่อเงียบเกิน 24 ชั่วโมง · paused_until = ส่งต่อทีมแล้ว บอตเงียบ (046)';

create table if not exists ops.help_usage (
  line_user_id text    not null,
  day          date    not null,
  n            integer not null default 0,
  primary key (line_user_id, day)
);

create index if not exists help_usage_day on ops.help_usage (day);

create table if not exists ops.help_handoffs (
  id           uuid        primary key default gen_random_uuid(),
  line_user_id text        not null,
  reason       text        not null,
  note         text        not null default '',
  notified     integer     not null default 0,
  created_at   timestamptz not null default now(),
  closed_at    timestamptz,
  closed_by    uuid        references ops.operators(id) on delete set null,
  closed_via   text
);

create index if not exists help_handoffs_user on ops.help_handoffs (line_user_id, created_at desc);
create index if not exists help_handoffs_created on ops.help_handoffs (created_at);

create table if not exists ops.help_log (
  id         bigint      generated always as identity primary key,
  created_at timestamptz not null default now(),
  question   text        not null default '',
  answer     text        not null default '',
  model      text,
  level      smallint,
  outcome    text        not null check (outcome in ('answer', 'ask', 'handoff', 'limit', 'error', 'refusal')),
  reason     text,
  had_image  boolean     not null default false,
  /* token ที่ใช้ {input, output, cache_read, cache_write} — ใช้ประมาณค่าใช้จ่ายในหน้า /ops/help */
  usage      jsonb       not null default '{}'::jsonb
);

create index if not exists help_log_created on ops.help_log (created_at desc);

comment on table ops.help_log is
  'คำถาม-คำตอบของน้องไลท์ ไม่มีว่าใครถาม — ทีมดูว่าคู่มือขาดอะไร · ลบหลัง 90 วัน (046)';

create table if not exists ops.help_faq (
  id         uuid        primary key default gen_random_uuid(),
  question   text        not null check (length(question) between 1 and 500),
  answer     text        not null check (length(answer) between 1 and 2000),
  created_by uuid        references ops.operators(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

/* ---------------------------------------------------------------------
   ฝั่งบอต — เว็บฮุกเรียก (ไม่มี session)
   --------------------------------------------------------------------- */

/**
 * เริ่มตอบหนึ่งข้อความ: ลืมบริบทที่เก่า · ดูว่าบอตเงียบอยู่ไหม · นับคำถาม (p_count) ตามเพดาน
 * status = ok · paused · user_limit · overall_limit — ไม่ใช่ ok แล้วไม่นับ
 * วันนับตามเวลาไทย
 */
create or replace function ops.help_begin(
  p_line_user text, p_per_user integer, p_overall integer, p_count boolean
)
returns table (status text, turns jsonb, level smallint, answered_at timestamptz, is_new boolean, used integer)
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_day  date := (now() at time zone 'Asia/Bangkok')::date;
  v_row  ops.help_chats%rowtype;
  v_new  boolean;
  v_used integer;
  v_all  integer;
begin
  if p_line_user is null or p_line_user !~ '^U[0-9a-f]{32}$' then
    raise exception 'รหัสผู้ใช้ LINE ไม่ถูกต้อง';
  end if;

  delete from ops.help_chats c
   where c.updated_at < now() - interval '24 hours'
     and (c.paused_until is null or c.paused_until < now());
  delete from ops.help_usage u where u.day < v_day - 1;

  insert into ops.help_chats (line_user_id) values (p_line_user)
  on conflict (line_user_id) do nothing;
  v_new := found;

  select * into v_row from ops.help_chats c where c.line_user_id = p_line_user for update;

  if v_row.paused_until is not null and v_row.paused_until > now() then
    return query select 'paused'::text, v_row.turns, v_row.level, v_row.answered_at, v_new, 0;
    return;
  end if;

  select u.n into v_used from ops.help_usage u where u.line_user_id = p_line_user and u.day = v_day;
  v_used := coalesce(v_used, 0);

  if p_count then
    if v_used >= greatest(p_per_user, 0) then
      return query select 'user_limit'::text, v_row.turns, v_row.level, v_row.answered_at, v_new, v_used;
      return;
    end if;
    select coalesce(sum(u.n), 0) into v_all from ops.help_usage u where u.day = v_day;
    if v_all >= greatest(p_overall, 0) then
      return query select 'overall_limit'::text, v_row.turns, v_row.level, v_row.answered_at, v_new, v_used;
      return;
    end if;
    insert into ops.help_usage (line_user_id, day, n) values (p_line_user, v_day, 1)
    on conflict (line_user_id, day) do update set n = ops.help_usage.n + 1;
    v_used := v_used + 1;
  end if;

  return query select 'ok'::text, v_row.turns, v_row.level, v_row.answered_at, v_new, v_used;
end;
$$;

/** จำบริบทหลังตอบ — แอปตัดให้เหลือ 10 ข้อความเอง · ที่นี่กันก้อนใหญ่ผิดปกติ */
create or replace function ops.help_save(
  p_line_user text, p_turns jsonb, p_level smallint, p_answered boolean
)
returns void
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
begin
  if p_turns is null or jsonb_typeof(p_turns) <> 'array' or length(p_turns::text) > 60000 then
    raise exception 'บริบทการคุยไม่ถูกต้อง';
  end if;
  update ops.help_chats c
     set turns = p_turns,
         level = greatest(0, least(2, coalesce(p_level, 0))),
         answered_at = case when p_answered then now() else c.answered_at end,
         updated_at = now()
   where c.line_user_id = p_line_user;
end;
$$;

/**
 * ส่งต่อทีม: บอตเงียบกับคนนี้ p_pause_hours ชั่วโมง · คืนรายชื่อ LINE ของทีมที่ต้องแจ้ง
 * แจ้งทีมไม่เกินคนละครั้งต่อชั่วโมง และรวมไม่เกิน 50 เรื่องต่อวัน — คนกด "คุยกับเจ้าหน้าที่" ซ้ำ ๆ
 * ต้องไม่ถมโควตาข้อความของ OA (push นับโควตา)
 */
create or replace function ops.help_handoff(
  p_line_user text, p_reason text, p_note text, p_pause_hours integer
)
returns table (handoff_id uuid, notify boolean, operator_lines text[])
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_hours  integer := greatest(1, least(48, coalesce(p_pause_hours, 12)));
  v_recent boolean;
  v_today  integer;
  v_lines  text[] := '{}';
  v_id     uuid;
begin
  if p_line_user is null or p_line_user !~ '^U[0-9a-f]{32}$' then
    raise exception 'รหัสผู้ใช้ LINE ไม่ถูกต้อง';
  end if;

  insert into ops.help_chats (line_user_id, level, paused_until, updated_at)
  values (p_line_user, 0, now() + make_interval(hours => v_hours), now())
  on conflict (line_user_id) do update
    set level = 0, paused_until = excluded.paused_until, updated_at = now();

  delete from ops.help_handoffs h where h.created_at < now() - interval '7 days';

  v_recent := exists (
    select 1 from ops.help_handoffs h
     where h.line_user_id = p_line_user and h.notified > 0 and h.created_at > now() - interval '1 hour');
  select count(*) into v_today from ops.help_handoffs h
   where h.notified > 0 and h.created_at > now() - interval '24 hours';

  if not v_recent and v_today < 50 then
    select coalesce(array_agg(x.line_user_id order by x.line_linked_at), '{}') into v_lines
      from (select o.line_user_id, o.line_linked_at from ops.operators o
             where o.active and o.line_user_id is not null
             order by o.line_linked_at limit 10) x;
  end if;

  update ops.help_handoffs h set closed_at = now(), closed_via = 'superseded'
   where h.line_user_id = p_line_user and h.closed_at is null;

  insert into ops.help_handoffs (line_user_id, reason, note, notified)
  values (p_line_user, left(coalesce(nullif(p_reason, ''), 'other'), 40), left(coalesce(p_note, ''), 300),
          coalesce(array_length(v_lines, 1), 0))
  returning id into v_id;

  return query select v_id, coalesce(array_length(v_lines, 1), 0) > 0, v_lines;
end;
$$;

/** ลูกค้ากด "ถามน้องไลท์ต่อ" — เลิกเงียบ · true = เงียบอยู่จริง */
create or replace function ops.help_resume(p_line_user text)
returns boolean
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_was boolean;
begin
  update ops.help_chats c set paused_until = null, updated_at = now()
   where c.line_user_id = p_line_user and c.paused_until > now();
  v_was := found;
  update ops.help_handoffs h set closed_at = now(), closed_via = 'customer'
   where h.line_user_id = p_line_user and h.closed_at is null;
  return v_was;
end;
$$;

/**
 * ทีมกด "ตอบเสร็จแล้ว" ในข้อความแจ้งเตือน — คนกดต้องเป็น LINE ของผู้ให้บริการที่ยังใช้งานอยู่ (045)
 * outcome = denied · gone (เกิน 7 วันหรือไม่มี) · closed (ปิดไปแล้ว) · done
 */
create or replace function ops.help_done(p_line_user text, p_id uuid)
returns text
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op uuid := ops.line_operator(p_line_user);
  v_h  ops.help_handoffs%rowtype;
begin
  if v_op is null then
    return 'denied';
  end if;
  select * into v_h from ops.help_handoffs h where h.id = p_id for update;
  if not found then
    return 'gone';
  end if;
  if v_h.closed_at is not null then
    return 'closed';
  end if;
  update ops.help_handoffs h set closed_at = now(), closed_by = v_op, closed_via = 'line' where h.id = p_id;
  update ops.help_chats c set paused_until = null where c.line_user_id = v_h.line_user_id;
  perform ops.log(v_op, 'help_done', null, jsonb_build_object('reason', v_h.reason));
  return 'done';
end;
$$;

/** จดคำถาม-คำตอบหนึ่งรอบ (ไม่มี userId) และลบที่เกิน 90 วัน */
create or replace function ops.help_record(
  p_question text, p_answer text, p_model text, p_level smallint,
  p_outcome text, p_reason text, p_image boolean, p_usage jsonb
)
returns void
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
begin
  delete from ops.help_log l where l.created_at < now() - interval '90 days';
  insert into ops.help_log (question, answer, model, level, outcome, reason, had_image, usage)
  values (left(coalesce(p_question, ''), 1000), left(coalesce(p_answer, ''), 5000), left(p_model, 60), p_level,
          p_outcome, left(p_reason, 40), coalesce(p_image, false),
          case when jsonb_typeof(p_usage) = 'object' then p_usage else '{}'::jsonb end);
end;
$$;

/** คำถามที่ทีมรับรอง — ส่งให้ Claude ต่อท้ายคู่มือ · เนื้อหาเป็นของกลาง ไม่ต้องมี session */
create or replace function ops.help_faq_public()
returns table (question text, answer text)
language sql
security definer
set search_path = ops, public, pg_temp
stable
as $$
  select f.question, f.answer from ops.help_faq f order by f.created_at, f.id limit 200;
$$;

/* ---------------------------------------------------------------------
   ฝั่งคอนโซล (/ops/help) — ต้องมี session
   --------------------------------------------------------------------- */

/** คำถามล่าสุด · p_filter = all · opus · handoff · unanswered (คู่มือไม่มี)
    แถว reason = escalated คือคำตอบของ Sonnet ที่ไม่ได้ส่ง (ถามซ้ำจึงยกให้ Opus) — จดไว้ให้ค่าใช้จ่ายครบ */
create or replace function ops.help_recent(p_session bytea, p_filter text, p_limit integer)
returns table (id bigint, at timestamptz, question text, answer text, model text, level smallint,
               outcome text, reason text, had_image boolean)
language plpgsql
security definer
set search_path = ops, public, pg_temp
stable
as $$
begin
  perform ops.require_session(p_session);
  return query
    select l.id, l.created_at, l.question, l.answer, l.model, l.level, l.outcome, l.reason, l.had_image
      from ops.help_log l
     where case coalesce(p_filter, 'all')
             when 'opus' then l.level = 2
             when 'handoff' then l.outcome = 'handoff'
             when 'unanswered' then l.reason = 'not_in_manual'
             else true end
     order by l.created_at desc, l.id desc
     limit least(greatest(coalesce(p_limit, 100), 1), 500);
end;
$$;

/** คำถามที่ถูกถามซ้ำ — จับคู่หลังตัดช่องว่างและเครื่องหมาย (คำที่ต่างกันจริงไม่ถูกรวม) */
create or replace function ops.help_frequent(p_session bytea, p_days integer, p_limit integer)
returns table (question text, times integer, last_at timestamptz, answer text)
language plpgsql
security definer
set search_path = ops, public, pg_temp
stable
as $$
begin
  perform ops.require_session(p_session);
  return query
    with q as (
      select regexp_replace(lower(l.question), '[[:space:][:punct:]]+', '', 'g') as k,
             l.question, l.answer, l.created_at
        from ops.help_log l
       where l.created_at > now() - make_interval(days => greatest(coalesce(p_days, 30), 1))
         and l.outcome in ('answer', 'ask', 'handoff') and l.question <> ''
         and coalesce(l.reason, '') <> 'escalated'
    )
    select (array_agg(q.question order by q.created_at desc))[1], count(*)::integer,
           max(q.created_at), (array_agg(q.answer order by q.created_at desc))[1]
      from q
     where q.k <> ''
     group by q.k
    having count(*) > 1
     order by count(*) desc, max(q.created_at) desc
     limit least(greatest(coalesce(p_limit, 20), 1), 100);
end;
$$;

/** ยอดใช้ต่อวัน (เวลาไทย) ต่อรุ่น ต่อผล — แอปคิดเป็นเงินเอง · escalated = คำตอบของ Sonnet ที่ไม่ได้ส่ง (ไม่ใช่คำถามใหม่) */
create or replace function ops.help_usage_summary(p_session bytea, p_days integer)
returns table (day date, model text, outcome text, n integer, escalated integer,
               input_tokens bigint, output_tokens bigint, cache_read bigint, cache_write bigint)
language plpgsql
security definer
set search_path = ops, public, pg_temp
stable
as $$
begin
  perform ops.require_session(p_session);
  return query
    select (l.created_at at time zone 'Asia/Bangkok')::date, coalesce(l.model, ''), l.outcome, count(*)::integer,
           (count(*) filter (where l.reason = 'escalated'))::integer,
           coalesce(sum((l.usage->>'input')::bigint), 0)::bigint,
           coalesce(sum((l.usage->>'output')::bigint), 0)::bigint,
           coalesce(sum((l.usage->>'cache_read')::bigint), 0)::bigint,
           coalesce(sum((l.usage->>'cache_write')::bigint), 0)::bigint
      from ops.help_log l
     where l.created_at > now() - make_interval(days => greatest(coalesce(p_days, 30), 1))
     group by 1, 2, 3
     order by 1 desc, 2, 3;
end;
$$;

/** เรื่องที่ส่งต่อทีมและยังไม่ปิด — ไม่คืน userId (ทีมหาแชตจากชื่อใน LINE OA Manager) */
create or replace function ops.help_open_handoffs(p_session bytea)
returns table (id uuid, at timestamptz, reason text, note text, paused_until timestamptz)
language plpgsql
security definer
set search_path = ops, public, pg_temp
stable
as $$
begin
  perform ops.require_session(p_session);
  return query
    select h.id, h.created_at, h.reason, h.note, c.paused_until
      from ops.help_handoffs h
      left join ops.help_chats c on c.line_user_id = h.line_user_id
     where h.closed_at is null
     order by h.created_at desc
     limit 100;
end;
$$;

/** ปิดเรื่องจากคอนโซล — แบบเดียวกับปุ่มใน LINE */
create or replace function ops.help_close_handoff(p_session bytea, p_id uuid)
returns boolean
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op   uuid := ops.require_session(p_session);
  v_user text;
  v_why  text;
begin
  update ops.help_handoffs h set closed_at = now(), closed_by = v_op, closed_via = 'console'
   where h.id = p_id and h.closed_at is null
  returning h.line_user_id, h.reason into v_user, v_why;
  if v_user is null then
    return false;
  end if;
  update ops.help_chats c set paused_until = null where c.line_user_id = v_user;
  perform ops.log(v_op, 'help_done', null, jsonb_build_object('reason', v_why, 'via', 'console'));
  return true;
end;
$$;

create or replace function ops.help_faq_list(p_session bytea)
returns table (id uuid, question text, answer text, updated_at timestamptz, by_email text)
language plpgsql
security definer
set search_path = ops, public, pg_temp
stable
as $$
begin
  perform ops.require_session(p_session);
  return query
    select f.id, f.question, f.answer, f.updated_at, coalesce(o.email::text, '')
      from ops.help_faq f left join ops.operators o on o.id = f.created_by
     order by f.created_at, f.id;
end;
$$;

/** เพิ่ม (p_id ว่าง) หรือแก้คำถามที่รับรอง */
create or replace function ops.help_faq_save(p_session bytea, p_id uuid, p_question text, p_answer text)
returns uuid
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op uuid := ops.require_session(p_session);
  v_q  text := btrim(coalesce(p_question, ''));
  v_a  text := btrim(coalesce(p_answer, ''));
  v_id uuid;
begin
  if length(v_q) = 0 or length(v_q) > 500 then
    raise exception 'คำถามต้องยาว 1–500 ตัวอักษร';
  end if;
  if length(v_a) = 0 or length(v_a) > 2000 then
    raise exception 'คำตอบต้องยาว 1–2,000 ตัวอักษร';
  end if;
  if p_id is null then
    if (select count(*) from ops.help_faq) >= 200 then
      raise exception 'คำถามที่รับรองเต็ม 200 ข้อแล้ว — ลบข้อที่ไม่ใช้ก่อน หรือย้ายเข้าคู่มือ';
    end if;
    insert into ops.help_faq (question, answer, created_by) values (v_q, v_a, v_op) returning id into v_id;
  else
    update ops.help_faq f set question = v_q, answer = v_a, updated_at = now()
     where f.id = p_id returning f.id into v_id;
    if v_id is null then
      raise exception 'ไม่พบคำถามนี้ — อาจถูกลบไปแล้ว';
    end if;
  end if;
  perform ops.log(v_op, 'help_faq_save', null, jsonb_build_object('question', left(v_q, 120)));
  return v_id;
end;
$$;

create or replace function ops.help_faq_delete(p_session bytea, p_id uuid)
returns void
language plpgsql
security definer
set search_path = ops, public, pg_temp
as $$
declare
  v_op uuid := ops.require_session(p_session);
  v_q  text;
begin
  delete from ops.help_faq f where f.id = p_id returning f.question into v_q;
  if v_q is not null then
    perform ops.log(v_op, 'help_faq_delete', null, jsonb_build_object('question', left(v_q, 120)));
  end if;
end;
$$;

/* ---------------------------------------------------------------------
   สิทธิ์ — นิยาม grant_app ใหม่ทั้งตัว (รุ่นก่อนอยู่ใน 045 ซึ่งขึ้นเครื่องจริงแล้ว แก้ไฟล์เดิมไม่ได้)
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
    /* ของ 038_payment_requests */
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
    'line_mark_notified(text, uuid, text)',
    /* ของ 046 — น้องไลท์ */
    'help_begin(text, integer, integer, boolean)',
    'help_save(text, jsonb, smallint, boolean)',
    'help_handoff(text, text, text, integer)',
    'help_resume(text)',
    'help_done(text, uuid)',
    'help_record(text, text, text, smallint, text, text, boolean, jsonb)',
    'help_faq_public()',
    'help_recent(bytea, text, integer)',
    'help_frequent(bytea, integer, integer)',
    'help_usage_summary(bytea, integer)',
    'help_open_handoffs(bytea)',
    'help_close_handoff(bytea, uuid)',
    'help_faq_list(bytea)',
    'help_faq_save(bytea, uuid, text, text)',
    'help_faq_delete(bytea, uuid)'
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

/* ฟังก์ชันใหม่สร้างมาให้ PUBLIC เรียกได้ตามค่าตั้งต้นของ Postgres — ปิดก่อน แล้วให้ทีละ role */
do $grant$
declare
  fns text[] := array[
    'help_begin(text, integer, integer, boolean)',
    'help_save(text, jsonb, smallint, boolean)',
    'help_handoff(text, text, text, integer)',
    'help_resume(text)',
    'help_done(text, uuid)',
    'help_record(text, text, text, smallint, text, text, boolean, jsonb)',
    'help_faq_public()',
    'help_recent(bytea, text, integer)',
    'help_frequent(bytea, integer, integer)',
    'help_usage_summary(bytea, integer)',
    'help_open_handoffs(bytea)',
    'help_close_handoff(bytea, uuid)',
    'help_faq_list(bytea)',
    'help_faq_save(bytea, uuid, text, text)',
    'help_faq_delete(bytea, uuid)'
  ];
  fn text;
  r  text;
begin
  foreach fn in array fns loop
    execute format('revoke execute on function ops.%s from public', fn);
  end loop;

  /* ให้สิทธิ์ตามที่ฟังก์ชันพี่น้องมีอยู่ (แบบเดียวกับ 031 · 037 · 039 · 044 · 045) — ครอบคลุมชื่อ role ของทุกเครื่อง */
  for r in
    select distinct a.grantee::regrole::text
      from pg_proc p, aclexplode(p.proacl) a
     where p.pronamespace = 'ops'::regnamespace
       and p.proname = 'issue_owner_reset'
       and a.privilege_type = 'EXECUTE'
       and a.grantee <> 0
       and a.grantee <> p.proowner
  loop
    foreach fn in array fns loop
      execute format('grant execute on function ops.%s to %I', fn, r);
    end loop;
  end loop;
end
$grant$;
