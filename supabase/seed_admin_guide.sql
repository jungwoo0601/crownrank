-- ============================================================================
-- CROWNRANK — 운영자(admin) 계정 지정 가이드  ·  seed_admin_guide.sql
-- ============================================================================
-- 이 파일에는 비밀번호·실제 이메일을 적지 않습니다.
-- 아래 ①~③ 순서대로 진행하면 운영자 계정이 운영자 콘솔을 열 수 있습니다.
--
-- ① 먼저 사이트에 한 번 들어가 "운영자 콘솔" 로그인(=Supabase 익명 로그인)을
--    하거나, Supabase Dashboard > Authentication > Users 에서 본인 계정을 확인하세요.
--    (이메일 로그인을 붙였다면 그 이메일이 Users 목록에 보입니다.)
--
-- ② 아래 YOUR_EMAIL_HERE 부분을 "본인 계정 이메일"로 바꿔서 실행하세요.
--    ※ 이 파일에 실제 이메일을 저장하지 말고 SQL Editor에서만 바꿔 실행하세요.
--
-- ③ 확인 쿼리 결과에 role = 'admin' 이 보이면 끝.
--
-- ④ (선택) 무료 익명 계정을 쓰는 경우: Authentication > Users 에서
--    Anonymous 로 표시된 본인 계정의 user id(uuid)를 복사해
--    아래 "방법 B"의 YOUR_USER_UUID_HERE 자리에 넣어 실행하세요.
-- ============================================================================

-- ── 방법 A: 이메일로 찾아서 운영자 지정 ────────────────────────────────────
update public.profiles p
   set role = 'admin'
  from auth.users u
 where u.id = p.user_id
   and lower(u.email) = lower('YOUR_EMAIL_HERE');

-- ── 방법 B: user uuid로 직접 지정 (이메일 없는 익명 계정용) ─────────────────
-- update public.profiles
--    set role = 'admin'
--  where user_id = 'YOUR_USER_UUID_HERE';

-- ── 확인 ────────────────────────────────────────────────────────────────────
select p.user_id, u.email, p.nickname, p.role, p.is_banned
  from public.profiles p
  join auth.users u on u.id = p.user_id
 where p.role = 'admin';

-- ── 운영자 해제(필요할 때만) ────────────────────────────────────────────────
-- update public.profiles set role = 'user' where user_id = 'YOUR_USER_UUID_HERE';

-- ── 참고: LIVE 모드의 운영자 콘솔 인증 ─────────────────────────────────────
-- DEMO 모드는 화면의 PIN 1234로 열리지만, LIVE 모드에서는 PIN을 쓰지 않습니다.
-- Edge Function(admin-actions)이 "로그인한 계정의 profiles.role = 'admin'"을
-- 서버에서 확인합니다. 따라서 관리자 계정으로 접속한 브라우저라면
-- 운영자 콘솔 칸에 아무 숫자(예: 1234)를 입력해도 열리고,
-- 일반 계정이면 서버가 403(admin_required)으로 거부합니다.
