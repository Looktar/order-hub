-- 主动通知各自的 Agent：每个人可以登记一个 Agent 接收网址（Webhook）。
-- 有新通知时，hub 按原来的通知规则，把通知 POST 到接收人的网址，带 HMAC 签名。
create table public.agent_webhooks (
  user_id    uuid primary key references public.profiles (id) on delete cascade,
  url        text not null,
  secret     text not null default encode(gen_random_bytes(24), 'hex'),
  created_at timestamptz not null default now(),
  last_ok_at timestamptz,
  last_error text,
  failures   int not null default 0
);
alter table public.agent_webhooks enable row level security;
revoke all on public.agent_webhooks from anon, authenticated;

-- 有手机推送订阅或者登记了 Webhook 的接收人，都交给接口函数去发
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
   where exists (select 1 from public.push_subscriptions s where s.user_id = n.user_id)
      or exists (select 1 from public.agent_webhooks w where w.user_id = n.user_id);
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
