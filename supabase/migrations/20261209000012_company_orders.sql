-- 公司也能新建订单（客户打电话给公司下单）
-- 公司下单时可以指定归属的销售（那位销售能看到并收到后续通知），也可以不指定（公司直接接单，sales_id 为空）。
-- created_by 记录实际录入订单的人。

alter table public.orders alter column sales_id drop not null;
alter table public.orders add column created_by uuid references public.profiles (id);
-- 补历史数据：已取消的订单有保护触发器，补数据时暂时关掉
alter table public.orders disable trigger orders_block_cancelled;
alter table public.orders disable trigger orders_stamp;
update public.orders set created_by = sales_id where created_by is null;
alter table public.orders enable trigger orders_block_cancelled;
alter table public.orders enable trigger orders_stamp;

create or replace function public.submit_order(p jsonb, p_via text default null) returns bigint
language plpgsql security definer set search_path = public as $$
declare
  me public.profiles := app.require_me();
  v_id bigint;
  it jsonb;
  i int := 0;
  c text := p->>'customer';
  v_sales public.profiles;
  v_to text[];
begin
  if me.role not in ('sales', 'company') then
    perform app.fail('sales_only_submit', '只有销售和公司可以新建订单', '{}', '42501');
  end if;
  if nullif(trim(coalesce(c, '')), '') is null then perform app.fail('customer_required', '请填写客户名称'); end if;
  if jsonb_array_length(coalesce(p->'items', '[]')) = 0 then perform app.fail('need_items', '订单至少要有一项货品'); end if;

  if me.role = 'sales' then
    v_sales := me;
  elsif nullif(p->>'sales_id', '') is not null then
    select * into v_sales from public.profiles where id = (p->>'sales_id')::uuid and role = 'sales' and active and deleted_at is null;
    if v_sales.id is null then perform app.fail('sales_not_found', '找不到这位销售'); end if;
  end if;

  insert into public.orders (sales_id, created_by, customer, address, contact, due_date, note)
  values (v_sales.id, me.id, trim(c), coalesce(p->>'address', ''), coalesce(p->>'contact', ''),
          nullif(p->>'due_date', '')::date, coalesce(p->>'note', ''))
  returning id into v_id;

  for it in select * from jsonb_array_elements(p->'items') loop
    i := i + 1;
    if coalesce((it->>'qty')::numeric, -1) < 0 then perform app.fail('qty_negative', '数量不能小于 0'); end if;
    insert into public.order_items (order_id, category, spec, qty, unit, original_qty, position)
    values (v_id, (it->>'category')::public.item_category, coalesce(it->>'spec', ''),
            (it->>'qty')::numeric, coalesce(it->>'unit', ''), (it->>'qty')::numeric, i);
  end loop;

  if me.role = 'sales' then
    perform app.emit(v_id, 'submitted', p_via, app.tri(
      format('新订单 #%s：%s（销售 %s 提交）', v_id, trim(c), me.name),
      format('New order #%s: %s (submitted by sales rep %s)', v_id, trim(c), me.name),
      format('Nuevo pedido #%s: %s (enviado por el vendedor %s)', v_id, trim(c), me.name)),
      array['company']);
  else
    -- 公司代客户下单：通知其他公司账号；指定了销售的，也通知那位销售
    v_to := case when v_sales.id is not null then array['company', 'sales'] else array['company'] end;
    perform app.emit(v_id, 'submitted', p_via, app.tri(
      format('新订单 #%s：%s（公司 %s 接单%s）', v_id, trim(c), me.name, coalesce('，归销售 ' || v_sales.name, '')),
      format('New order #%s: %s (taken by %s at the company%s)', v_id, trim(c), me.name, coalesce(', for sales rep ' || v_sales.name, '')),
      format('Nuevo pedido #%s: %s (recibido por %s en la empresa%s)', v_id, trim(c), me.name, coalesce(', para el vendedor ' || v_sales.name, ''))),
      v_to);
  end if;
  return v_id;
end $$;

create or replace function public.order_detail(p_order bigint, p_lang text default null) returns jsonb
language sql stable security invoker set search_path = public as $$
  with l as (select coalesce(p_lang, (select lang from public.profiles where id = auth.uid()), 'zh') as lang)
  select jsonb_build_object(
    'id', o.id, 'status', o.status, 'customer', o.customer, 'address', o.address,
    'contact', o.contact, 'due_date', o.due_date, 'note', o.note,
    'has_issue', o.has_issue, 'issue_note', o.issue_note, 'modified_by', o.modified_by,
    'created_at', o.created_at, 'updated_at', o.updated_at, 'assigned_at', o.assigned_at,
    'started_at', o.started_at, 'delivered_at', o.delivered_at,
    'cancelled_at', o.cancelled_at, 'cancel_reason', o.cancel_reason,
    'sales', (select jsonb_build_object('id', id, 'name', name) from public.profiles where id = o.sales_id),
    'created_by', (select jsonb_build_object('id', id, 'name', name, 'role', role) from public.profiles where id = o.created_by),
    'driver', (select jsonb_build_object('id', id, 'name', name) from public.profiles where id = o.driver_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object(
        'id', i.id, 'category', i.category, 'category_label', app.category_i18n(i.category) ->> l.lang,
        'spec', i.spec, 'qty', i.qty, 'unit', i.unit, 'original_qty', i.original_qty, 'removed', i.removed)
        order by i.position) from public.order_items i where i.order_id = o.id), '[]'),
    'changes', coalesce((select jsonb_agg(jsonb_build_object(
        'at', c.created_at, 'by', p.name, 'role', c.actor_role, 'via', c.via,
        'field', case when c.item_id is not null
                      then trim((app.category_i18n(i.category) ->> l.lang) || ' ' || i.spec)
                      else coalesce(app.field_i18n(c.field_key) ->> l.lang, c.field) end,
        'field_key', coalesce(c.field_key, case when c.item_id is not null then 'qty' end), 'item_id', c.item_id,
        'old', c.old_value, 'new', c.new_value, 'reason', c.reason) order by c.id)
        from public.order_changes c join public.profiles p on p.id = c.actor_id
        left join public.order_items i on i.id = c.item_id where c.order_id = o.id), '[]'),
    'photos', coalesce((select jsonb_agg(jsonb_build_object(
        'id', ph.id, 'kind', ph.kind, 'path', ph.path, 'at', ph.created_at) order by ph.id)
        from public.order_photos ph where ph.order_id = o.id), '[]'),
    'timeline', coalesce((select jsonb_agg(jsonb_build_object(
        'at', e.created_at, 'type', e.type, 'via', e.via, 'by', p.name,
        'summary', coalesce(e.summary_i18n ->> l.lang, e.summary), 'summary_i18n', e.summary_i18n) order by e.id)
        from public.events e left join public.profiles p on p.id = e.actor_id where e.order_id = o.id), '[]')
  )
  from public.orders o, l where o.id = p_order
$$;


revoke execute on function public.order_detail(bigint, text) from public, anon;
grant execute on function public.order_detail(bigint, text) to authenticated;

revoke execute on function public.order_detail(bigint, text) from public, anon;
grant execute on function public.order_detail(bigint, text) to authenticated;
