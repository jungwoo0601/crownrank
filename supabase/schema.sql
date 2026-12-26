-- ============================================================================
-- CROWNRANK — Supabase schema (v1 · 2026-12-26)
-- 실서비스 백엔드: 프로필 · 시즌 · 부스트(유료 응원) · 라운지 · 소셜 피드 · 신고 · 대기자
--
-- 실행 방법
--   1) Supabase Dashboard > SQL Editor > New query
--   2) 이 파일 전체를 붙여넣고 Run (한 번에 끝)
--   3) 이어서 storage.sql, (배포 후) seed_admin_guide.sql 실행
--
-- 설계 원칙
--   * boosts(유료 응원)는 브라우저에서 직접 INSERT/UPDATE 불가.
--     Paddle 웹훅(Edge Function)이 service_role 키로만 기록한다.
--   * profiles.role / is_banned 는 일반 유저가 바꿀 수 없다(컬럼 권한 + 트리거 이중 차단).
--   * 주간 리셋(SQL 함수)은 service_role · 관리자 · postgres(pg_cron)만 실행 가능.
--   * 공개 랭킹/라운지/피드는 "읽기 전용 뷰"로만 공개한다.
-- ============================================================================

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------------------
-- 1. profiles — 유저 공개 프로필 + 권한/차단 상태
-- ---------------------------------------------------------------------------
create table if not exists public.profiles (
  user_id      uuid primary key references auth.users(id) on delete cascade,
  nickname     text,
  gender       text,
  country_code text,
  sns_handle   text,
  role         text not null default 'user',
  is_banned    boolean not null default false,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  constraint profiles_nickname_len  check (nickname is null or char_length(nickname) between 2 and 20),
  constraint profiles_gender_chk    check (gender is null or gender in ('f', 'm')),
  constraint profiles_country_chk   check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  constraint profiles_handle_chk    check (sns_handle is null or sns_handle ~ '^@[A-Za-z0-9_.]{2,30}$'),
  constraint profiles_role_chk      check (role in ('user', 'admin'))
);

-- 닉네임은 대소문자 구분 없이 1명만 사용 (대소문자만 다른 사칭 방지)
create unique index if not exists profiles_nickname_lower_uidx
  on public.profiles (lower(nickname)) where nickname is not null;

-- ---------------------------------------------------------------------------
-- 2. helper functions (profiles 이후에 정의)
-- ---------------------------------------------------------------------------
create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles p
    where p.user_id = auth.uid()
      and p.role = 'admin'
      and p.is_banned = false
  );
$$;

create or replace function public.guard_profile_columns()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  -- role / is_banned 는 service_role(웹훅·관리자 Edge Function)과 postgres(SQL Editor)만 변경 가능.
  if (auth.role() is distinct from 'service_role')
     and session_user not in ('postgres', 'supabase_admin')
     and (new.role is distinct from old.role or new.is_banned is distinct from old.is_banned) then
    raise exception 'protected_column' using errcode = '42501';
  end if;
  new.updated_at := now();
  return new;
end;
$$;

drop trigger if exists profiles_guard_columns on public.profiles;
create trigger profiles_guard_columns
  before update on public.profiles
  for each row execute function public.guard_profile_columns();

-- 신규 auth 유저(익명 로그인 포함) → profiles 행 자동 생성
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into public.profiles (user_id) values (new.id) on conflict (user_id) do nothing;
  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------------------------------------------------------------------------
-- 3. seasons — 주간 시즌 (활성 시즌은 항상 1개)
-- ---------------------------------------------------------------------------
create table if not exists public.seasons (
  season_no       integer primary key,
  week_no         integer,
  week_label      text not null,
  starts_at       timestamptz not null default now(),
  ends_at         timestamptz not null,
  status          text not null default 'active',
  winner_country  text,
  winner_user_id  uuid references auth.users(id) on delete set null,
  total_pool      numeric(14,2) not null default 0,
  hall_snapshot   jsonb,
  created_at      timestamptz not null default now(),
  constraint seasons_no_chk      check (season_no > 0),
  constraint seasons_week_chk    check (week_no is null or week_no between 1 and 53),
  constraint seasons_status_chk  check (status in ('active', 'archived')),
  constraint seasons_winner_chk  check (winner_country is null or winner_country ~ '^[A-Z]{2}$')
);

create unique index if not exists seasons_one_active_uidx
  on public.seasons ((status)) where status = 'active';

-- ---------------------------------------------------------------------------
-- 4. boosts — 유료 응원(부스트) + 무료 $1 체험(is_trial)
--    * 일반 유저 INSERT/UPDATE 정책 없음 → service_role(웹훅)만 기록 가능
-- ---------------------------------------------------------------------------
create table if not exists public.boosts (
  id            uuid primary key default gen_random_uuid(),
  season_no     integer not null references public.seasons(season_no) on delete restrict,
  user_id       uuid not null references auth.users(id) on delete cascade,
  country_code  text not null,
  amount_usd    numeric(12,2) not null,
  is_trial      boolean not null default false,
  message       text,
  sns_handle    text,
  paddle_txn_id text unique,
  status        text not null default 'confirmed',
  created_at    timestamptz not null default now(),
  constraint boosts_country_chk   check (country_code ~ '^[A-Z]{2}$'),
  constraint boosts_amount_chk    check (amount_usd >= 1 and amount_usd <= 100000),
  constraint boosts_message_chk   check (message is null or char_length(message) <= 60),
  constraint boosts_handle_chk    check (sns_handle is null or sns_handle ~ '^@[A-Za-z0-9_.]{2,30}$'),
  constraint boosts_status_chk    check (status in ('confirmed')),
  constraint boosts_paid_needs_txn check (is_trial or paddle_txn_id is not null)
);

create index if not exists boosts_season_user_idx    on public.boosts (season_no, user_id);
create index if not exists boosts_season_country_idx on public.boosts (season_no, country_code);
create index if not exists boosts_created_idx        on public.boosts (created_at desc);
-- 무료 $1 체험은 계정당 1회
create unique index if not exists boosts_one_trial_per_user_uidx
  on public.boosts (user_id) where is_trial = true;

-- ---------------------------------------------------------------------------
-- 5. lounge_messages — 글로벌/국가 라운지 채팅 (+황금 메시지 강조)
-- ---------------------------------------------------------------------------
create table if not exists public.lounge_messages (
  id            uuid primary key default gen_random_uuid(),
  season_no     integer not null references public.seasons(season_no) on delete cascade,
  room_code     text not null default 'GLOBAL',
  user_id       uuid not null references auth.users(id) on delete cascade,
  body          text not null,
  is_golden     boolean not null default false,
  paddle_txn_id text,
  amount_usd    numeric(12,2) not null default 0,
  is_deleted    boolean not null default false,
  created_at    timestamptz not null default now(),
  constraint lounge_room_chk    check (room_code = 'GLOBAL' or room_code ~ '^[A-Z]{2}$'),
  constraint lounge_body_chk    check (char_length(body) between 1 and 280),
  constraint lounge_amount_chk  check (amount_usd >= 0 and amount_usd <= 100),
  constraint lounge_golden_txn_chk check (not is_golden or paddle_txn_id is not null)
);

create unique index if not exists lounge_messages_paddle_txn_uidx
  on public.lounge_messages (paddle_txn_id) where paddle_txn_id is not null;
create index if not exists lounge_messages_room_idx on public.lounge_messages (season_no, room_code, created_at);
create index if not exists lounge_messages_user_idx on public.lounge_messages (user_id);

-- ---------------------------------------------------------------------------
-- 6. feed_posts / feed_likes — 소셜 피드
-- ---------------------------------------------------------------------------
create table if not exists public.feed_posts (
  id          uuid primary key default gen_random_uuid(),
  season_no   integer not null references public.seasons(season_no) on delete cascade,
  user_id     uuid not null references auth.users(id) on delete cascade,
  body        text not null default '',
  image_url   text,
  is_deleted  boolean not null default false,
  created_at  timestamptz not null default now(),
  constraint feed_body_chk    check (char_length(body) <= 280),
  constraint feed_image_chk   check (image_url is null or char_length(image_url) <= 600),
  constraint feed_content_chk check (char_length(body) > 0 or image_url is not null)
);

create index if not exists feed_posts_season_created_idx on public.feed_posts (season_no, created_at desc);
create index if not exists feed_posts_user_idx on public.feed_posts (user_id);

create table if not exists public.feed_likes (
  post_id    uuid not null references public.feed_posts(id) on delete cascade,
  user_id    uuid not null references auth.users(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (post_id, user_id)
);

-- ---------------------------------------------------------------------------
-- 7. reports — 신고(메시지/피드 글)
-- ---------------------------------------------------------------------------
create table if not exists public.reports (
  id           uuid primary key default gen_random_uuid(),
  target_type  text not null,
  target_id    uuid not null,
  reporter_id  uuid references auth.users(id) on delete set null,
  reason       text not null default 'other',
  status       text not null default 'open',
  created_at   timestamptz not null default now(),
  resolved_at  timestamptz,
  resolved_by  uuid references auth.users(id) on delete set null,
  constraint reports_type_chk    check (target_type in ('message', 'post')),
  constraint reports_reason_chk  check (reason in ('spam', 'abuse', 'other')),
  constraint reports_status_chk  check (status in ('open', 'resolved'))
);

-- 같은 사람이 같은 대상을 두 번 신고할 수 없음
create unique index if not exists reports_one_per_reporter_uidx
  on public.reports (target_type, target_id, coalesce(reporter_id, '00000000-0000-0000-0000-000000000000'::uuid));
create index if not exists reports_created_idx on public.reports (created_at desc);

-- ---------------------------------------------------------------------------
-- 8. waitlist — 얼리 액세스 대기자
-- ---------------------------------------------------------------------------
create table if not exists public.waitlist (
  id           uuid primary key default gen_random_uuid(),
  contact      text not null,
  country_code text,
  note         text,
  created_at   timestamptz not null default now(),
  constraint waitlist_contact_chk check (char_length(contact) between 3 and 120),
  constraint waitlist_country_chk check (country_code is null or country_code ~ '^[A-Z]{2}$'),
  constraint waitlist_note_chk    check (note is null or char_length(note) <= 200)
);

create unique index if not exists waitlist_contact_lower_uidx
  on public.waitlist (lower(contact));

-- ---------------------------------------------------------------------------
-- 9. 읽기 전용 집계 뷰 (base table RLS를 우회해 공개 집계만 안전하게 노출)
-- ---------------------------------------------------------------------------
-- 9-1. 유저 랭킹 (활성 시즌, 차단 유저 제외, 글로벌/국가 순위 포함)
create or replace view public.v_user_rankings as
with active as (
  select season_no from public.seasons where status = 'active' limit 1
),
agg as (
  select b.season_no,
         b.user_id,
         sum(b.amount_usd)::numeric(14,2) as total_usd,
         sum(case when b.is_trial then b.amount_usd else 0 end)::numeric(14,2) as trial_usd,
         (array_agg(b.country_code order by b.created_at desc, b.id desc))[1] as country_code,
         (array_agg(b.message order by b.created_at desc, b.id desc)
            filter (where b.message is not null and b.message <> ''))[1] as motto,
         (array_agg(b.sns_handle order by b.created_at desc, b.id desc)
            filter (where b.sns_handle is not null and b.sns_handle <> ''))[1] as sns_handle,
         max(b.created_at) as last_at
  from public.boosts b
  join active a on a.season_no = b.season_no
  where b.status = 'confirmed'
  group by b.season_no, b.user_id
)
select agg.season_no,
       agg.user_id,
       coalesce(p.nickname, 'Patron') as nickname,
       agg.country_code,
       agg.total_usd,
       agg.trial_usd,
       coalesce(agg.motto, '') as motto,
       coalesce(agg.sns_handle, '') as sns_handle,
       agg.last_at,
       rank() over (order by agg.total_usd desc, agg.last_at asc, agg.user_id asc) as rank,
       rank() over (partition by agg.country_code order by agg.total_usd desc, agg.last_at asc, agg.user_id asc) as country_rank,
       (rank() over (order by agg.total_usd desc, agg.last_at asc, agg.user_id asc) <= 10) as is_vip
from agg
join public.profiles p on p.user_id = agg.user_id
where p.is_banned = false;

-- 9-2. 국가 랭킹
create or replace view public.v_country_rankings as
with active as (
  select season_no from public.seasons where status = 'active' limit 1
),
tot as (
  select r.season_no,
         r.country_code,
         sum(r.total_usd)::numeric(14,2) as total_usd,
         count(*)::int as patrons
  from public.v_user_rankings r
  group by r.season_no, r.country_code
)
select tot.season_no,
       tot.country_code,
       tot.total_usd,
       tot.patrons,
       case when sum(tot.total_usd) over (partition by tot.season_no) > 0
            then round(tot.total_usd / sum(tot.total_usd) over (partition by tot.season_no), 4)
            else 0 end as share,
       rank() over (partition by tot.season_no order by tot.total_usd desc, tot.country_code asc) as rank
from tot
join active a on a.season_no = tot.season_no;

-- 9-3. 라운지 방별 참여자 수 · 10위 컷오프 (국가 방 개설 기준 = 10명)
create or replace view public.v_room_counts as
with per_user as (
  select season_no, user_id, country_code, total_usd from public.v_user_rankings
),
global_room as (
  select season_no, 'GLOBAL'::text as room_code, count(*)::int as participants,
         (array_agg(total_usd order by total_usd desc))[10] as cutoff
  from per_user group by season_no
),
country_rooms as (
  select season_no, country_code::text as room_code, count(*)::int as participants,
         (array_agg(total_usd order by total_usd desc))[10] as cutoff
  from per_user group by season_no, country_code
)
select * from global_room
union all
select * from country_rooms;

-- 9-4. 운영 지표 (관리자 전용 — anon/authenticated에는 SELECT 권한을 주지 않는다)
create or replace view public.v_admin_metrics as
with active as (
  select season_no from public.seasons where status = 'active' limit 1
),
b as (
  select b.season_no,
         coalesce(sum(case when b.is_trial then 0 else b.amount_usd end), 0)::numeric(14,2) as boost_total,
         coalesce(sum(case when b.is_trial then b.amount_usd else 0 end), 0)::numeric(14,2) as trial_total,
         count(distinct case when not b.is_trial then b.user_id end)::int as patrons,
         count(distinct case when b.is_trial then b.user_id end)::int as trial_patrons
  from public.boosts b
  join active a on a.season_no = b.season_no
  where b.status = 'confirmed'
  group by b.season_no
),
g as (
  select m.season_no,
         count(*)::int as golden_count,
         coalesce(sum(m.amount_usd), 0)::numeric(14,2) as golden_total
  from public.lounge_messages m
  join active a on a.season_no = m.season_no
  where m.is_golden = true and m.is_deleted = false and m.paddle_txn_id is not null
  group by m.season_no
)
select a.season_no,
       coalesce(b.boost_total, 0) as boost_total,
       coalesce(b.trial_total, 0) as trial_total,
       coalesce(b.patrons, 0) as patrons,
       coalesce(b.trial_patrons, 0) as trial_patrons,
       coalesce(g.golden_count, 0) as golden_count,
       coalesce(g.golden_total, 0) as golden_total,
       (coalesce(b.boost_total, 0) + coalesce(g.golden_total, 0))::numeric(14,2) as gmv
from active a
left join b on b.season_no = a.season_no
left join g on g.season_no = a.season_no;

-- ---------------------------------------------------------------------------
-- 10. 함수 — 라운지 발언 권한 / 무료 체험 / 주간 리셋
-- ---------------------------------------------------------------------------
create or replace function public.can_post_lounge(p_room text)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select coalesce((
    select case
      when p_room = 'GLOBAL' then r.rank <= 10
      else r.country_code = p_room
           and r.country_rank <= 10
           and coalesce((select c.participants from public.v_room_counts c
                          where c.room_code = p_room and c.season_no = r.season_no limit 1), 0) >= 10
    end
    from public.v_user_rankings r
    where r.user_id = auth.uid()
    limit 1
  ), false);
$$;

-- 무료 $1 응원 체험: 계정당 1회 (RLS를 우회해 안전하게만 기록)
create or replace function public.claim_trial_boost(p_country text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_uid     uuid := auth.uid();
  v_cc      text := upper(coalesce(p_country, ''));
  v_season  integer;
  v_profile public.profiles%rowtype;
  v_id      uuid;
begin
  if v_uid is null then
    raise exception 'auth_required' using errcode = '42501';
  end if;
  if v_cc !~ '^[A-Z]{2}$' then
    raise exception 'invalid_country' using errcode = '22023';
  end if;

  select * into v_profile from public.profiles where user_id = v_uid;
  if not found then
    insert into public.profiles (user_id) values (v_uid) on conflict (user_id) do nothing;
    select * into v_profile from public.profiles where user_id = v_uid;
  end if;
  if v_profile.is_banned then
    raise exception 'banned' using errcode = '42501';
  end if;

  if exists (select 1 from public.boosts where user_id = v_uid and is_trial = true) then
    raise exception 'trial_used' using errcode = '23505';
  end if;

  select season_no into v_season
  from public.seasons where status = 'active' order by season_no desc limit 1;
  if v_season is null then
    raise exception 'no_active_season' using errcode = 'P0001';
  end if;

  begin
    insert into public.boosts (season_no, user_id, country_code, amount_usd, is_trial, status)
    values (v_season, v_uid, v_cc, 1, true, 'confirmed')
    returning id into v_id;
  exception when unique_violation then
    raise exception 'trial_used' using errcode = '23505';
  end;

  return jsonb_build_object('ok', true, 'boost_id', v_id, 'season_no', v_season,
                            'country_code', v_cc, 'amount_usd', 1);
end;
$$;

-- 주간 시즌 마감 + 다음 시즌 자동 생성 (명예의 전당 스냅샷 포함)
-- 실행 권한: service_role(웹훅/Edge Function) · 관리자(profiles.role='admin') · postgres(pg_cron/SQL Editor)
create or replace function public.close_current_season()
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now            timestamptz := now();
  v_now_utc        timestamp := date_trunc('week', v_now at time zone 'UTC');
  v_season         public.seasons%rowtype;
  v_total          numeric(14,2) := 0;
  v_top            jsonb := '[]'::jsonb;
  v_champ_country  text;
  v_champ_amount   numeric(14,2) := 0;
  v_champ_user     uuid;
  v_next_no        integer;
  v_next_week      integer;
  v_next_ends      timestamptz := ((v_now_utc + interval '7 days') at time zone 'UTC');
  v_archived       jsonb;
begin
  -- 보안 가드: service_role JWT · postgres/pg_cron 세션 · 관리자 계정만 허용
  if auth.role() is distinct from 'service_role'
     and session_user not in ('postgres', 'supabase_admin')
     and not public.is_admin() then
    raise exception 'admin_required' using errcode = '42501';
  end if;

  select * into v_season
  from public.seasons where status = 'active' order by season_no desc limit 1
  for update;
  if not found then
    return jsonb_build_object('ok', false, 'error', 'no_active_season');
  end if;

  select coalesce(sum(r.total_usd), 0) into v_total
  from public.v_user_rankings r where r.season_no = v_season.season_no;

  select coalesce(jsonb_agg(jsonb_build_object(
           'rank', x.rn, 'nickname', x.nickname, 'country', x.country_code,
           'amount', x.total_usd, 'motto', x.motto) order by x.rn), '[]'::jsonb)
    into v_top
  from (
    select r.nickname, r.country_code, r.total_usd, r.motto,
           row_number() over (order by r.total_usd desc, r.last_at asc, r.user_id asc) as rn
    from public.v_user_rankings r
    where r.season_no = v_season.season_no
    order by r.total_usd desc, r.last_at asc, r.user_id asc
    limit 10
  ) x;

  select c.country_code, c.total_usd into v_champ_country, v_champ_amount
  from (
    select r.country_code, sum(r.total_usd)::numeric(14,2) as total_usd
    from public.v_user_rankings r
    where r.season_no = v_season.season_no
    group by r.country_code
    order by total_usd desc, r.country_code asc
    limit 1
  ) c;

  select r.user_id into v_champ_user
  from public.v_user_rankings r
  where r.season_no = v_season.season_no
  order by r.total_usd desc, r.last_at asc, r.user_id asc
  limit 1;

  update public.seasons
     set status         = 'archived',
         ends_at        = least(v_season.ends_at, v_now),
         winner_country = v_champ_country,
         winner_user_id = v_champ_user,
         total_pool     = v_total,
         hall_snapshot  = jsonb_build_object(
           'total_pool', v_total,
           'champion', case when v_champ_country is null then null
                            else jsonb_build_object('code', v_champ_country, 'amount', coalesce(v_champ_amount, 0)) end,
           'top10', v_top)
   where season_no = v_season.season_no;

  v_archived := jsonb_build_object(
    'season', v_season.season_no,
    'week', v_season.week_no,
    'week_label', v_season.week_label,
    'total_pool', v_total,
    'winner_country', v_champ_country,
    'top10', v_top
  );

  -- 다음 시즌: 지금 시작해서 다음 월요일 00:00 UTC에 끝난다.
  v_next_no   := v_season.season_no + 1;
  v_next_week := extract(week from (v_now_utc + interval '6 days'))::int;

  insert into public.seasons (season_no, week_no, week_label, starts_at, ends_at, status)
  values (v_next_no, v_next_week, 'W' || lpad(v_next_week::text, 2, '0'), v_now, v_next_ends, 'active');

  return jsonb_build_object(
    'ok', true,
    'archived', v_archived,
    'new_season', jsonb_build_object(
      'season', v_next_no, 'week', v_next_week, 'week_label', 'W' || lpad(v_next_week::text, 2, '0'),
      'starts_at', v_now, 'ends_at', v_next_ends)
  );
end;
$$;

-- 최초 활성 시즌이 없을 때만 하나 열어 둔다 (재실행 안전)
create or replace function public.open_initial_season()
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now   timestamptz := now();
  v_monday timestamp := date_trunc('week', v_now at time zone 'UTC');
  v_week  integer := extract(week from (date_trunc('week', v_now at time zone 'UTC') + interval '6 days'))::int;
  v_ends  timestamptz := ((v_monday + interval '7 days') at time zone 'UTC');
  v_next  integer;
begin
  if exists (select 1 from public.seasons where status = 'active') then
    return;
  end if;
  select coalesce(max(season_no), 0) + 1 into v_next from public.seasons;
  insert into public.seasons (season_no, week_no, week_label, starts_at, ends_at, status)
  values (v_next, v_week, 'W' || lpad(v_week::text, 2, '0'), v_now, v_ends, 'active');
end;
$$;

-- 얼리 액세스 대기자 등록 (비로그인도 가능 · 중복 연락처 차단 · 등록 순번 반환)
create or replace function public.join_waitlist(p_contact text, p_country text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_contact text := btrim(coalesce(p_contact, ''));
  v_cc      text := upper(btrim(coalesce(p_country, '')));
  v_note    text := btrim(coalesce(p_note, ''));
  v_id      uuid;
  v_pos     integer;
begin
  if char_length(v_contact) < 3 or char_length(v_contact) > 120
     or (v_contact !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]{2,}$'
         and v_contact !~ '^@?[A-Za-z0-9_.]{2,30}$') then
    raise exception 'invalid_contact' using errcode = '22023';
  end if;
  if v_cc !~ '^[A-Z]{2}$' then
    raise exception 'invalid_country' using errcode = '22023';
  end if;
  if char_length(v_note) > 200 then
    raise exception 'invalid_note' using errcode = '22023';
  end if;
  begin
    insert into public.waitlist (contact, country_code, note)
    values (v_contact, v_cc, nullif(v_note, ''))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'duplicate' using errcode = '23505';
  end;
  select count(*) into v_pos from public.waitlist;
  return jsonb_build_object('ok', true, 'position', v_pos, 'id', v_id);
end;
$$;

-- ---------------------------------------------------------------------------
-- 11. RLS 정책
-- ---------------------------------------------------------------------------
alter table public.profiles        enable row level security;
alter table public.seasons         enable row level security;
alter table public.boosts          enable row level security;
alter table public.lounge_messages enable row level security;
alter table public.feed_posts      enable row level security;
alter table public.feed_likes      enable row level security;
alter table public.reports         enable row level security;
alter table public.waitlist        enable row level security;

-- 11-1. profiles — 누구나 공개 정보 조회, 본인 행만 수정(컬럼 권한으로 role/is_banned 차단)
drop policy if exists profiles_select_public on public.profiles;
create policy profiles_select_public on public.profiles
  for select to anon, authenticated using (true);

drop policy if exists profiles_insert_own on public.profiles;
create policy profiles_insert_own on public.profiles
  for insert to authenticated
  with check (user_id = auth.uid() and role = 'user' and is_banned = false);

drop policy if exists profiles_update_own on public.profiles;
create policy profiles_update_own on public.profiles
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 11-2. seasons — 읽기 전용 공개 (쓰기 정책 없음 = service_role만 가능)
drop policy if exists seasons_select_public on public.seasons;
create policy seasons_select_public on public.seasons
  for select to anon, authenticated using (true);

-- 11-3. boosts — 본인 거래 내역만 조회. INSERT/UPDATE/DELETE 정책 없음(웹훅 전용)
drop policy if exists boosts_select_own on public.boosts;
create policy boosts_select_own on public.boosts
  for select to authenticated using (user_id = auth.uid());

-- 11-4. lounge_messages — 공개 읽기(삭제 제외) + VIP만 비-황금 메시지 INSERT
--      (황금 메시지는 Paddle 결제 후 웹훅이 service_role로 기록)
drop policy if exists lounge_select_public on public.lounge_messages;
create policy lounge_select_public on public.lounge_messages
  for select to anon, authenticated using (is_deleted = false);

drop policy if exists lounge_insert_vip on public.lounge_messages;
create policy lounge_insert_vip on public.lounge_messages
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and is_golden = false
    and is_deleted = false
    and paddle_txn_id is null
    and amount_usd = 0
    and season_no = (select s.season_no from public.seasons s where s.status = 'active' limit 1)
    and public.can_post_lounge(room_code)
  );

-- 11-5. feed_posts — 공개 읽기(삭제 제외), 본인 글 작성/수정(소프트 삭제), 차단 유저 차단
drop policy if exists feed_select_public on public.feed_posts;
create policy feed_select_public on public.feed_posts
  for select to anon, authenticated using (is_deleted = false);

drop policy if exists feed_insert_own on public.feed_posts;
create policy feed_insert_own on public.feed_posts
  for insert to authenticated
  with check (
    user_id = auth.uid()
    and is_deleted = false
    and season_no = (select s.season_no from public.seasons s where s.status = 'active' limit 1)
    and exists (select 1 from public.profiles p where p.user_id = auth.uid() and p.is_banned = false)
  );

drop policy if exists feed_update_own on public.feed_posts;
create policy feed_update_own on public.feed_posts
  for update to authenticated
  using (user_id = auth.uid())
  with check (user_id = auth.uid());

-- 11-6. feed_likes — 공개 읽기, 본인 좋아요만 추가/취소
drop policy if exists likes_select_public on public.feed_likes;
create policy likes_select_public on public.feed_likes
  for select to anon, authenticated using (true);

drop policy if exists likes_insert_own on public.feed_likes;
create policy likes_insert_own on public.feed_likes
  for insert to authenticated with check (user_id = auth.uid());

drop policy if exists likes_delete_own on public.feed_likes;
create policy likes_delete_own on public.feed_likes
  for delete to authenticated using (user_id = auth.uid());

-- 11-7. reports — 로그인 유저가 신고 접수(대상 존재 확인), 본인 신고만 조회
drop policy if exists reports_insert_own on public.reports;
create policy reports_insert_own on public.reports
  for insert to authenticated
  with check (
    reporter_id = auth.uid()
    and status = 'open'
    and (
      (target_type = 'message' and exists (
         select 1 from public.lounge_messages m where m.id = target_id and m.is_deleted = false))
      or
      (target_type = 'post' and exists (
         select 1 from public.feed_posts f where f.id = target_id and f.is_deleted = false))
    )
  );

drop policy if exists reports_select_own on public.reports;
create policy reports_select_own on public.reports
  for select to authenticated using (reporter_id = auth.uid() or public.is_admin());

-- 11-8. waitlist — 누구나 신청(INSERT)만 가능, 조회는 관리자/서버만
drop policy if exists waitlist_insert_any on public.waitlist;
create policy waitlist_insert_any on public.waitlist
  for insert to anon, authenticated
  with check (char_length(contact) between 3 and 120);

-- ---------------------------------------------------------------------------
-- 12. 테이블/함수 권한 (RLS + 컬럼 권한 이중 잠금)
-- ---------------------------------------------------------------------------
revoke all on public.profiles        from anon, authenticated;
revoke all on public.seasons         from anon, authenticated;
revoke all on public.boosts          from anon, authenticated;
revoke all on public.lounge_messages from anon, authenticated;
revoke all on public.feed_posts      from anon, authenticated;
revoke all on public.feed_likes      from anon, authenticated;
revoke all on public.reports         from anon, authenticated;
revoke all on public.waitlist        from anon, authenticated;

-- profiles
grant select on public.profiles to anon, authenticated;
grant insert (user_id, nickname, gender, country_code, sns_handle) on public.profiles to authenticated;
grant update (nickname, gender, country_code, sns_handle, updated_at) on public.profiles to authenticated;

-- seasons
grant select on public.seasons to anon, authenticated;

-- boosts: 본인 행 SELECT만 (INSERT/UPDATE/DELETE 권한 자체를 주지 않는다)
grant select on public.boosts to authenticated;

-- lounge_messages: 읽기 + 비-황금 메시지 INSERT 컬럼만
grant select on public.lounge_messages to anon, authenticated;
grant insert (season_no, room_code, user_id, body) on public.lounge_messages to authenticated;

-- feed_posts: 읽기 + 본인 글 INSERT/수정(소프트 삭제) 컬럼만
grant select on public.feed_posts to anon, authenticated;
grant insert (season_no, user_id, body, image_url) on public.feed_posts to authenticated;
grant update (body, image_url, is_deleted) on public.feed_posts to authenticated;

-- feed_likes
grant select on public.feed_likes to anon, authenticated;
grant insert (post_id, user_id) on public.feed_likes to authenticated;
grant delete on public.feed_likes to authenticated;

-- reports
grant select on public.reports to authenticated;
grant insert (target_type, target_id, reporter_id, reason) on public.reports to authenticated;

-- waitlist
grant insert (contact, country_code, note) on public.waitlist to anon, authenticated;

-- 뷰: 공개 랭킹 뷰만 공개, v_admin_metrics는 service_role 전용
revoke all on public.v_user_rankings    from anon, authenticated;
revoke all on public.v_country_rankings from anon, authenticated;
revoke all on public.v_room_counts      from anon, authenticated;
revoke all on public.v_admin_metrics    from anon, authenticated;
grant select on public.v_user_rankings    to anon, authenticated;
grant select on public.v_country_rankings to anon, authenticated;
grant select on public.v_room_counts      to anon, authenticated;
grant select on public.v_admin_metrics    to service_role;

-- 함수 실행 권한
revoke all on function public.is_admin()              from public;
revoke all on function public.can_post_lounge(text)   from public;
revoke all on function public.claim_trial_boost(text) from public;
revoke all on function public.close_current_season()  from public;
revoke all on function public.open_initial_season()   from public;
revoke all on function public.join_waitlist(text, text, text) from public;
revoke all on function public.handle_new_user()       from public;
revoke all on function public.guard_profile_columns() from public;

grant execute on function public.is_admin()              to anon, authenticated;
grant execute on function public.can_post_lounge(text)   to anon, authenticated;
grant execute on function public.claim_trial_boost(text) to authenticated;
grant execute on function public.close_current_season()  to authenticated, service_role;
grant execute on function public.open_initial_season()   to service_role;
grant execute on function public.join_waitlist(text, text, text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 13. 최초 활성 시즌 부트스트랩 (이미 있으면 아무 일도 하지 않음)
-- ---------------------------------------------------------------------------
select public.open_initial_season();

-- 확인용: 지금 활성 시즌 1개가 보이면 정상입니다.
-- select season_no, week_label, starts_at, ends_at, status from public.seasons;
