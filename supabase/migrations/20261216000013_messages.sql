-- 留言板
-- 公告：公司发，所有人都能看到。
-- 一对一留言：每个销售、司机和公司之间一条对话。销售、司机只能看到自己的那条；公司能看到所有人的。
-- 公司的回复只通知那一个人。有新留言时照常写进通知，hub 会马上推送给对方的 Agent（Webhook）。

create table public.messages (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('announcement', 'direct')),
  thread_user uuid references public.profiles (id) on delete cascade,  -- 一对一留言属于哪位销售或司机；公告为空
  author_id   uuid not null references public.profiles (id) on delete cascade,
  body        text not null check (length(body) between 1 and 2000),
  via         text not null default '本人',
  created_at  timestamptz not null default now(),
  check ((kind = 'announcement') = (thread_user is null))
);
create index on public.messages (thread_user, created_at);
create index on public.messages (kind, created_at);

alter table public.messages enable row level security;
create policy messages_read on public.messages for select to authenticated
  using (app.my_role() is not null and (
    kind = 'announcement' or thread_user = auth.uid() or app.my_role() in ('company', 'admin')));
grant select on public.messages to authenticated;

-- 通知也可以指向一条留言
alter table public.events alter column order_id drop not null;
alter table public.events add column message_id bigint references public.messages (id) on delete cascade;
create index on public.events (message_id);

create function app.can_see_message(p_message bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.messages m
     where m.id = p_message and app.my_role() is not null
       and (m.kind = 'announcement' or m.thread_user = auth.uid() or app.my_role() in ('company', 'admin')))
$$;

drop policy events_read on public.events;
create policy events_read on public.events for select to authenticated
  using ((order_id is not null and app.can_see_order(order_id))
      or (message_id is not null and app.can_see_message(message_id)));

-- 发留言
-- p_announcement = true：发公告（只有公司能发）
-- 销售、司机：发给公司，不用填 p_to
-- 公司：p_to 填对方（销售或司机）的 id
create function public.post_message(p_body text, p_to uuid default null, p_announcement boolean default false,
                                    p_via text default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  me     public.profiles := app.require_me();
  v_body text := trim(coalesce(p_body, ''));
  v_to   public.profiles;
  v_id   bigint;
  v_ev   bigint;
  v_type text;
  v_sum  jsonb;
  v_short text;
begin
  if me.role = 'admin' then
    perform app.fail('admin_read_only_messages', '管理员只能查看留言，不能发留言', '{}', '42501');
  end if;
  if v_body = '' then perform app.fail('message_empty', '请写留言内容'); end if;
  if length(v_body) > 2000 then perform app.fail('message_too_long', '留言太长了，最多 2000 个字'); end if;
  v_short := case when length(v_body) > 120 then left(v_body, 120) || '…' else v_body end;

  if p_announcement then
    if me.role <> 'company' then perform app.fail('company_only_announce', '只有公司可以发公告', '{}', '42501'); end if;
    insert into public.messages (kind, author_id, body, via) values ('announcement', me.id, v_body, app.via(p_via))
    returning id into v_id;
    v_type := 'announcement';
    v_sum := app.tri(format('公司公告（%s）：%s', me.name, v_short),
                     format('Company notice (%s): %s', me.name, v_short),
                     format('Aviso de la empresa (%s): %s', me.name, v_short));
  elsif me.role in ('sales', 'driver') then
    insert into public.messages (kind, thread_user, author_id, body, via) values ('direct', me.id, me.id, v_body, app.via(p_via))
    returning id into v_id;
    v_type := 'message';
    v_sum := app.tri(format('%s 给公司留言：%s', me.name, v_short),
                     format('%s left a message for the company: %s', me.name, v_short),
                     format('%s dejó un mensaje para la empresa: %s', me.name, v_short));
  else
    select * into v_to from public.profiles
     where id = p_to and role in ('sales', 'driver') and active and deleted_at is null;
    if v_to.id is null then perform app.fail('message_to_invalid', '请选择要回复的销售或司机'); end if;
    insert into public.messages (kind, thread_user, author_id, body, via) values ('direct', v_to.id, me.id, v_body, app.via(p_via))
    returning id into v_id;
    v_type := 'message';
    v_sum := app.tri(format('公司（%s）回复你：%s', me.name, v_short),
                     format('The company (%s) replied: %s', me.name, v_short),
                     format('La empresa (%s) te respondió: %s', me.name, v_short));
  end if;

  insert into public.events (order_id, message_id, type, actor_id, via, summary, summary_i18n)
  values (null, v_id, v_type, me.id, app.via(p_via), v_sum->>'zh', v_sum)
  returning id into v_ev;

  insert into public.event_recipients (event_id, user_id)
  select v_ev, p.id from public.profiles p
   where p.active and p.deleted_at is null and p.id <> me.id
     and case
           when p_announcement then p.role in ('company', 'sales', 'driver')   -- 公告：所有人
           when me.role in ('sales', 'driver') then p.role = 'company'        -- 留给公司：所有公司账号
           else p.id = v_to.id                                                -- 公司回复：只给那一个人
         end;
  return v_id;
end $$;
revoke execute on function public.post_message(text, uuid, boolean, text) from public, anon;
grant execute on function public.post_message(text, uuid, boolean, text) to authenticated;

-- 公司看所有对话：每位销售、司机一行，带最后一条留言和我没读的条数
create function public.message_threads() returns table (
  user_id uuid, name text, role public.user_role, last_body text, last_at timestamptz, last_author text, unread int)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.role, lm.body, lm.created_at, la.name,
         (select count(*)::int from public.event_recipients r
            join public.events e on e.id = r.event_id
            join public.messages m on m.id = e.message_id
           where r.user_id = auth.uid() and r.read_at is null and m.thread_user = p.id)
    from public.profiles p
    left join lateral (select * from public.messages m where m.thread_user = p.id order by m.created_at desc limit 1) lm on true
    left join public.profiles la on la.id = lm.author_id
   where app.my_role() in ('company', 'admin')
     and p.role in ('sales', 'driver') and p.active and p.deleted_at is null
   order by lm.created_at desc nulls last, p.name
$$;
revoke execute on function public.message_threads() from public, anon;
grant execute on function public.message_threads() to authenticated;

-- 把留言通知标为已读
-- 销售、司机：全部留言和公告
-- 公司：p_thread 为某人时只标那条对话；p_announcements 为真时只标公告；都不填时全部
create function public.mark_messages_read(p_thread uuid default null, p_announcements boolean default false) returns int
language plpgsql security definer set search_path = public as $$
declare n int;
begin
  perform app.require_me();
  update public.event_recipients r set read_at = now()
    from public.events e join public.messages m on m.id = e.message_id
   where r.event_id = e.id and r.user_id = auth.uid() and r.read_at is null
     and (app.my_role() not in ('company', 'admin')
          or (p_thread is null and not p_announcements)
          or (p_thread is not null and m.thread_user = p_thread)
          or (p_announcements and m.kind = 'announcement'));
  get diagnostics n = row_count;
  return n;
end $$;
revoke execute on function public.mark_messages_read(uuid, boolean) from public, anon;
grant execute on function public.mark_messages_read(uuid, boolean) to authenticated;

-- 通知列表多返回 message_id，Agent 看到就知道这是一条留言
drop function public.my_notifications(boolean, int, text);
create function public.my_notifications(p_unread_only boolean default true, p_limit int default 50, p_lang text default null)
returns table (event_id bigint, order_id bigint, type text, summary text, summary_i18n jsonb, via text,
               actor_name text, created_at timestamptz, read_at timestamptz, message_id bigint)
language sql stable security definer set search_path = public as $$
  select e.id, e.order_id, e.type,
         coalesce(e.summary_i18n ->> coalesce(p_lang, (select lang from public.profiles where id = auth.uid()), 'zh'), e.summary),
         e.summary_i18n, e.via, p.name, e.created_at, r.read_at, e.message_id
  from public.event_recipients r
  join public.events e on e.id = r.event_id
  left join public.profiles p on p.id = e.actor_id
  where r.user_id = auth.uid() and app.my_role() is not null
    and (not p_unread_only or r.read_at is null)
  order by e.created_at desc
  limit least(greatest(p_limit, 1), 200)
$$;
revoke execute on function public.my_notifications(boolean, int, text) from public, anon;
grant execute on function public.my_notifications(boolean, int, text) to authenticated;
