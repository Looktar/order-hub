-- 手机推送：订单有变化时，hub 按通知规则直接推送给相关账号（网页推送，Web Push）。
-- 流程：写通知接收人（event_recipients）→ 触发器用 pg_net 调接口函数 /push/dispatch → 函数给这些人的手机发推送。
-- 推送失败绝不影响订单操作本身。

-- 内部配置（只有接口函数用服务连接能读写）：推送密钥、调度暗号、接口地址
create table app.config (
  key   text primary key,
  value text not null
);
revoke all on app.config from public, anon, authenticated;
insert into app.config (key, value) values ('dispatch_secret', encode(gen_random_bytes(24), 'hex'));

-- 每个人的推送订阅（一个人可以在多台设备上开启）
create table public.push_subscriptions (
  id         bigint generated always as identity primary key,
  user_id    uuid not null references public.profiles (id) on delete cascade,
  endpoint   text not null unique,
  p256dh     text not null,
  auth       text not null,
  site_url   text not null default '',
  user_agent text not null default '',
  created_at timestamptz not null default now(),
  last_ok_at timestamptz,
  failures   int not null default 0
);
create index on public.push_subscriptions (user_id);
alter table public.push_subscriptions enable row level security;
revoke all on public.push_subscriptions from anon, authenticated;

-- pg_net：Supabase 自带；本地测试用的普通 Postgres 没有，就跳过
do $$ begin
  if exists (select 1 from pg_available_extensions where name = 'pg_net') then
    create extension if not exists pg_net with schema extensions;
  end if;
end $$;

-- 有新的通知接收人时，通知接口函数去推送（一条语句触发一次，把这次的通知编号一起发过去）
create or replace function app.push_dispatch() returns trigger
language plpgsql security definer set search_path = public, app as $$
declare
  v_url    text;
  v_secret text;
  v_ids    bigint[];
begin
  if to_regproc('net.http_post') is null then return null; end if;
  select value into v_url from app.config where key = 'functions_url';
  select value into v_secret from app.config where key = 'dispatch_secret';
  if v_url is null or v_secret is null then return null; end if;
  select array_agg(distinct n.event_id) into v_ids from new_rows n
   where exists (select 1 from public.push_subscriptions s where s.user_id = n.user_id);
  if v_ids is null then return null; end if;
  begin
    execute 'select net.http_post(url := $1, body := $2, headers := $3, timeout_milliseconds := 8000)'
      using v_url || '/push/dispatch',
            jsonb_build_object('event_ids', v_ids),
            jsonb_build_object('Content-Type', 'application/json', 'X-Dispatch-Secret', v_secret);
  exception when others then
    raise warning 'push dispatch skipped: %', sqlerrm;
  end;
  return null;
end $$;
revoke execute on function app.push_dispatch() from public, anon, authenticated;

create trigger event_recipients_push after insert on public.event_recipients
  referencing new table as new_rows
  for each statement execute function app.push_dispatch();
