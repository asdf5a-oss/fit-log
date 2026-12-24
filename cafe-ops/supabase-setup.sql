-- ============================================================================
-- 커피사피엔스 가산 한라원앤원점 · '매장 수첩' (cafe-ops) — Supabase 초기 설정
-- Supabase 대시보드 → SQL Editor → New query → 아래 전체를 붙여 넣고 RUN (한 번만)
-- 다시 실행해도 안전합니다 (if not exists / drop 후 재생성).
-- ============================================================================

-- 1) 테이블 ------------------------------------------------------------------
create table if not exists public.cafe_ops_shopping (
  id         text primary key,
  category   text not null default '원두·부재료',
  name       text not null,
  qty        text not null default '',
  memo       text not null default '',
  url        text not null default '',
  done       boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 기존 프로젝트에 이미 shopping 테이블이 있던 경우: 품목 링크(url) 컬럼 추가
alter table public.cafe_ops_shopping add column if not exists url text not null default '';

create table if not exists public.cafe_ops_tasks (
  id         text primary key,
  section    text not null default 'setup' check (section in ('setup', 'daily')),
  scope      text not null default 'staff' check (scope in ('staff', 'owner')),
  grp        text not null default '개업',
  title      text not null,
  detail     text not null default '',
  done       boolean not null default false,
  sort       integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 기존 프로젝트에 이미 tasks 테이블이 있던 경우: scope 컬럼 추가 + 제약
-- (개업 후속 할 일(setup)은 대표자 업무(owner), 일상 업무(daily)는 직원 업무(staff)로 한 번 분류)
alter table public.cafe_ops_tasks add column if not exists scope text not null default 'staff';
alter table public.cafe_ops_tasks drop constraint if exists cafe_ops_tasks_scope_check;
alter table public.cafe_ops_tasks add constraint cafe_ops_tasks_scope_check check (scope in ('staff', 'owner'));
update public.cafe_ops_tasks set scope = 'owner' where section = 'setup' and scope = 'staff';

create table if not exists public.cafe_ops_info (
  id         text primary key,
  label      text not null,
  value      text not null default '',
  memo       text not null default '',
  sort       integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.cafe_ops_creds (
  id         text primary key,
  category   text not null default '기타',
  site       text not null,
  username   text not null default '',
  password   text not null default '',
  memo       text not null default '',
  url        text not null default '',
  sort       integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 기존 프로젝트에 이미 creds 테이블이 있던 경우: 계정 사이트 링크(url) 컬럼 추가
alter table public.cafe_ops_creds add column if not exists url text not null default '';

create table if not exists public.cafe_ops_meta (
  key        text primary key,
  value      text not null default '',
  updated_at timestamptz not null default now()
);

-- 1-b) 폰 푸시(Web Push) 구독 — 앱의 🔔 알림 켜기를 누른 기기마다 한 행 (endpoint가 기본 키)
create table if not exists public.cafe_ops_push_subs (
  endpoint   text primary key,
  p256dh     text not null,
  auth       text not null,
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- 2) updated_at 자동 갱신 -----------------------------------------------------
create or replace function public.cafe_ops_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

do $$
declare
  t text;
begin
  foreach t in array array[
    'cafe_ops_shopping', 'cafe_ops_tasks', 'cafe_ops_info', 'cafe_ops_creds', 'cafe_ops_meta', 'cafe_ops_push_subs'
  ] loop
    execute 'drop trigger if exists ' || quote_ident('trg_' || t || '_touch') || ' on public.' || quote_ident(t);
    execute 'create trigger ' || quote_ident('trg_' || t || '_touch')
         || ' before insert or update on public.' || quote_ident(t)
         || ' for each row execute function public.cafe_ops_touch()';
  end loop;
end;
$$;

-- 3) RLS + anon 접근 정책 -----------------------------------------------------
-- ⚠️ 화면 잠금(대표자 비밀번호)은 화면용입니다. 아래 정책은 anon key를 가진 기기(배포된 페이지)가
--    이 다섯 테이블을 읽고 쓰게 열어 둡니다. anon key는 페이지 소스에 들어가므로
--    아주 민감한 비밀번호는 적지 않는 편이 안전합니다.
do $$
declare
  t text;
begin
  foreach t in array array[
    'cafe_ops_shopping', 'cafe_ops_tasks', 'cafe_ops_info', 'cafe_ops_creds', 'cafe_ops_meta', 'cafe_ops_push_subs'
  ] loop
    execute 'alter table public.' || quote_ident(t) || ' enable row level security';
    execute 'drop policy if exists "cafe_ops_all_anon" on public.' || quote_ident(t);
    execute 'create policy "cafe_ops_all_anon" on public.' || quote_ident(t)
         || ' for all to anon, authenticated using (true) with check (true)';
    execute 'grant select, insert, update, delete on public.' || quote_ident(t) || ' to anon, authenticated';
  end loop;
end;
$$;

-- 푸시 발송 Edge Function(cafe-ops-push)은 service_role 로 구독을 읽고 만료 구독(404/410)을 지운다.
grant select, insert, update, delete on public.cafe_ops_push_subs to service_role;

-- 4) Realtime 구독 활성화 -----------------------------------------------------
-- 앱은 postgres_changes 구독으로 바뀐 내용을 즉시 받아오고,
-- 구독이 안 되면 5초 간격 자동 새로고침으로 같은 결과를 냅니다.
do $$
declare
  t text;
begin
  foreach t in array array[
    'cafe_ops_shopping', 'cafe_ops_tasks', 'cafe_ops_info', 'cafe_ops_creds', 'cafe_ops_meta'
  ] loop
    execute 'alter table public.' || quote_ident(t) || ' replica identity full';
    begin
      execute 'alter publication supabase_realtime add table public.' || quote_ident(t);
    exception
      when duplicate_object then null;   -- 이미 추가됨
      when undefined_object then null;   -- supabase_realtime publication 이 없는 프로젝트
    end;
  end loop;
end;
$$;

-- 끝! 이제 앱의 ⚙️ 설정에 프로젝트 URL과 anon key를 넣거나 config.js에 적어 두면 됩니다.
