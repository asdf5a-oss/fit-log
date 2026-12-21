-- ============================================================================
-- 커피사피엔스 가산 한라원앤원점 · '회의실 배달 주문' (cafe-order) — Supabase 초기 설정
-- Supabase 대시보드 → SQL Editor → New query → 아래 전체를 붙여 넣고 RUN (한 번만)
-- 다시 실행해도 안전합니다 (if not exists / drop 후 재생성).
-- ※ cafe-ops(관리수첩)의 cafe_ops_* 테이블과는 완전히 별개입니다.
--    같은 Supabase 프로젝트에서 cafe-ops/supabase-setup.sql과 함께 실행해도 됩니다.
-- ============================================================================

-- 1) 주문 테이블 -------------------------------------------------------------
create table if not exists public.cafe_orders (
  id             text primary key,
  order_no       text not null,                         -- 예: 1221-01 (월일-일련번호)
  status         text not null default 'pending'
                 check (status in ('pending', 'accepted', 'making', 'delivering', 'done')),
  items          jsonb not null default '[]'::jsonb,   -- [{menu_id, name, temp, size, bean, shots, less, ice, qty, unit_price, line_total, summary}]
  total          integer not null default 0,
  building       text not null default '',              -- 한라원앤원타워 / KM타워 / 에이스 가산타워 / 직접 입력
  floor          text not null default '',              -- 층
  room           text not null default '',              -- 호실 · 회의실명
  customer_name  text not null default '',              -- 주문자 이름 (또는 회사·팀명)
  phone          text not null default '',
  request        text not null default '',              -- 요청사항
  payment_method text not null default 'card_on_delivery'
                 check (payment_method in ('card_on_delivery', 'transfer')),
  status_log     jsonb not null default '[]'::jsonb,   -- [{status, at}]
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists cafe_orders_created_at_idx on public.cafe_orders (created_at desc);
create index if not exists cafe_orders_status_idx on public.cafe_orders (status);
create index if not exists cafe_orders_order_no_idx on public.cafe_orders (order_no);

-- 기존 테이블에 building 컬럼이 없던 경우 보강
alter table public.cafe_orders add column if not exists building text not null default '';

-- 2) 메뉴·가격 테이블 ---------------------------------------------------------
create table if not exists public.cafe_order_menu (
  id          text primary key,                         -- americano / cafe-latte / menu-...
  category    text not null default '커피',
  name        text not null,
  description text not null default '',
  price       integer not null default 0,               -- 기본 사이즈 가격
  hot         boolean not null default true,
  ice         boolean not null default true,
  large_price integer not null default 0,               -- 1L 대용량 가격 (0 이면 대용량 옵션 없음)
  large_label text not null default '1L 대용량',
  bean_choice boolean not null default false,           -- A원두 / B원두 선택 옵션
  sold_out    boolean not null default false,
  sort        integer not null default 0,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

-- 3) updated_at 자동 갱신 -----------------------------------------------------
create or replace function public.cafe_order_touch()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_cafe_orders_touch on public.cafe_orders;
create trigger trg_cafe_orders_touch
  before insert or update on public.cafe_orders
  for each row execute function public.cafe_order_touch();

drop trigger if exists trg_cafe_order_menu_touch on public.cafe_order_menu;
create trigger trg_cafe_order_menu_touch
  before insert or update on public.cafe_order_menu
  for each row execute function public.cafe_order_touch();

-- 4) RLS + anon 접근 정책 -----------------------------------------------------
-- ⚠️ 매장 PIN(0328)은 화면 잠금용입니다. 아래 정책은 anon key를 가진 기기(배포된 페이지)가
--    주문을 넣고(손님) 상태를 바꾸게(매장) 열어 둡니다.
--    손님 화면에는 매장 접수 화면 링크를 노출하지 마세요.
do $$
declare
  t text;
begin
  foreach t in array array['cafe_orders', 'cafe_order_menu'] loop
    execute 'alter table public.' || quote_ident(t) || ' enable row level security';
    execute 'drop policy if exists "cafe_order_all_anon" on public.' || quote_ident(t);
    execute 'create policy "cafe_order_all_anon" on public.' || quote_ident(t)
         || ' for all to anon, authenticated using (true) with check (true)';
    execute 'grant select, insert, update, delete on public.' || quote_ident(t) || ' to anon, authenticated';
  end loop;
end;
$$;

-- 5) Realtime 구독 활성화 -----------------------------------------------------
-- 앱은 postgres_changes 구독으로 새 주문·상태 변경을 즉시 받아오고,
-- 구독이 안 되면 자동 새로고침(폴링)으로 같은 결과를 냅니다.
do $$
declare
  t text;
begin
  foreach t in array array['cafe_orders', 'cafe_order_menu'] loop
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

-- 끝! 이제 cafe-order/config.js에 프로젝트 URL과 anon key를 적어 두거나
-- 매장 접수 화면(admin.html)의 ⚙️ 설정에서 입력하면 됩니다.
