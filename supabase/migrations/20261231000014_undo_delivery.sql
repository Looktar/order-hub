-- 1. 公司可以撤回送达，也可以修改已送达的订单（都要写原因）
-- 2. 提交订单防重复：同一次提交重试不会变成两张单
-- 3. 提交内容的检查：数量、品类、日期写错时给出看得懂的提示
-- 4. 停用或删除的人留过的言，公司仍然能看到、能标为已读
-- 5. 搜索订单；照片大小和格式限制

-- ---------------------------------------------------------------- 新增的列
alter table public.orders add column client_key text;   -- 提交时的编号（网页和 Agent 生成），重试时用来认出同一次提交
alter table public.orders add column submit_sig text;   -- 提交内容的指纹，用来判断两次提交是不是一样
create unique index orders_client_key on public.orders (created_by, client_key) where client_key is not null;
create index orders_created_by_at on public.orders (created_by, created_at);
create index orders_delivered_at on public.orders (delivered_at) where delivered_at is not null;
alter table public.order_photos add column voided_at timestamptz;   -- 撤回送达后，原来的签收照片作废（保留不删）

-- ---------------------------------------------------------------- 内容检查
create function app.parse_qty(p text, p_allow_zero boolean) returns numeric
language plpgsql immutable as $$
declare v numeric;
begin
  if p is null or trim(p) !~ '^-?[0-9]{1,9}([.][0-9]+)?$' then
    perform app.fail('qty_invalid', format('数量要填数字，比如 10；单位写在 unit 里（收到的是 %s）', coalesce(nullif(trim(p), ''), '空')),
                     jsonb_build_object('value', coalesce(left(trim(p), 40), '')));
  end if;
  v := round(trim(p)::numeric, 2);
  if v < 0 then perform app.fail('qty_negative', '数量不能小于 0'); end if;
  if v = 0 and not p_allow_zero then perform app.fail('qty_zero', '数量要大于 0'); end if;
  return v;
end $$;

create function app.parse_date(p text) returns date
language plpgsql immutable as $$
begin
  if nullif(trim(coalesce(p, '')), '') is null then return null; end if;
  if trim(p) ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    begin
      return to_date(trim(p), 'YYYY-MM-DD');
    exception when others then null;
    end;
  end if;
  perform app.fail('date_invalid', format('日期要写成 2026-12-31 这样（收到的是 %s）', left(p, 40)), jsonb_build_object('value', left(p, 40)));
  return null;
end $$;

create function app.parse_category(p text) returns public.item_category
language plpgsql immutable as $$
begin
  if p is null or p not in ('oil', 'oil_filter', 'tire', 'rim') then
    perform app.fail('category_invalid', 'category 只能是 oil、oil_filter、tire 或 rim', jsonb_build_object('value', coalesce(left(p, 40), '')));
  end if;
  return p::public.item_category;
end $$;

-- ---------------------------------------------------------------- 撤回送达
-- 送达时间平时不能改，只有从"已送达"退回时才清空；退回时保留原来的派单时间，出发时间清空（重新出发会再记）
create or replace function app.stamp_order() returns trigger
language plpgsql as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'assigned' and old.status <> 'delivered' then new.assigned_at := now(); end if;
    if new.status = 'delivering' then new.started_at := now(); end if;
    if new.status = 'delivered' and new.delivered_at is null then new.delivered_at := now(); end if;
    if new.status = 'cancelled' then new.cancelled_at := now(); end if;
  end if;
  if new.status = 'assigned' and new.driver_id is distinct from old.driver_id then new.assigned_at := now(); end if;
  new.created_at := old.created_at;
  if old.delivered_at is not null then
    if old.status = 'delivered' and new.status <> 'delivered' then
      new.delivered_at := null; new.started_at := null;
    else
      new.delivered_at := old.delivered_at;
    end if;
  end if;
  return new;
end $$;

-- 订单回到"已派给司机"，还是原来的司机；公司可以接着改派、修改或取消。
-- 原来的签收照片作废，司机要重新拍照才能再次确认送达。
create function public.undo_delivery(p_order bigint, p_reason text, p_via text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  me public.profiles := app.require_me();
  o  public.orders := app.lock_order(p_order);
  v  text := nullif(trim(coalesce(p_reason, '')), '');
begin
  if me.role <> 'company' then perform app.fail('company_only_undo', '只有公司可以撤回送达', '{}', '42501'); end if;
  if o.status <> 'delivered' then perform app.fail('bad_state_undo', '只有已送达的订单才能撤回送达'); end if;
  if v is null then perform app.fail('undo_reason_required', '撤回送达必须填写原因'); end if;
  update public.order_photos set voided_at = now() where order_id = p_order and kind = 'signoff' and voided_at is null;
  update public.orders set status = 'assigned', updated_at = now() where id = p_order;
  perform app.emit(p_order, 'undelivered', p_via, app.tri(
    format('订单 #%s（%s）的送达已被公司 %s 撤回，回到已派给司机（原因：%s）', p_order, o.customer, me.name, v),
    format('Delivery of order #%s (%s) was undone by %s (company). The order is back with the driver. Reason: %s', p_order, o.customer, me.name, v),
    format('La entrega del pedido #%s (%s) fue anulada por %s (empresa). El pedido vuelve al conductor. Motivo: %s', p_order, o.customer, me.name, v)),
    array['company', 'sales', 'driver']);
end $$;
revoke execute on function public.undo_delivery(bigint, text, text) from public, anon;
grant execute on function public.undo_delivery(bigint, text, text) to authenticated;

-- 确认送达：作废的签收照片不算数
create or replace function public.confirm_delivered(p_order bigint, p_via text default null) returns void
language plpgsql security definer set search_path = public as $$
declare
  me public.profiles := app.require_me();
  o  public.orders := app.lock_order(p_order);
begin
  if me.role <> 'driver' or o.driver_id is distinct from me.id then
    perform app.fail('driver_only_deliver', '只有被派单的司机可以确认送达', '{}', '42501');
  end if;
  if o.status not in ('assigned', 'delivering') then perform app.fail('bad_state_deliver', '订单当前状态不能确认送达'); end if;
  if not exists (select 1 from public.order_photos where order_id = p_order and kind = 'signoff' and voided_at is null) then
    perform app.fail('need_signoff_photo', '请先上传签收照片');
  end if;
  update public.orders set status = 'delivered', delivered_at = now(), updated_at = now() where id = p_order;
  perform app.emit(p_order, 'delivered', p_via, app.tri(
    format('订单 #%s（%s）已送达，司机 %s 已上传签收照片', p_order, o.customer, me.name),
    format('Order #%s (%s) delivered. Driver %s uploaded the proof-of-delivery photo.', p_order, o.customer, me.name),
    format('Pedido #%s (%s) entregado. El conductor %s subió la foto de entrega.', p_order, o.customer, me.name)),
    array['company', 'sales']);
end $$;

-- ---------------------------------------------------------------- 修改订单：公司现在也能改已送达的
create or replace function public.modify_order(p_order bigint, p_changes jsonb, p_reason text, p_via text default null)
returns int
language plpgsql security definer set search_path = public as $$
declare
  me public.profiles := app.require_me();
  o  public.orders := app.lock_order(p_order);
  v_reason text := nullif(trim(coalesce(p_reason, '')), '');
  f text; v_old text; v_new text;
  ch jsonb; it public.order_items;
  n int := 0;
  lz text[] := '{}'; le text[] := '{}'; ls text[] := '{}';
  lab jsonb; fl jsonb;
  v_pos int; v_new_id bigint; v_qty numeric; v_unit text; v_cat public.item_category; v_spec text;
  rl jsonb := app.role_i18n(me.role);
begin
  if me.role = 'sales' then
    if o.sales_id <> me.id or o.status <> 'pending' then
      perform app.fail('sales_edit_locked', '公司开始处理后，销售不能再改订单', '{}', '42501');
    end if;
  elsif me.role = 'driver' then
    if o.driver_id is distinct from me.id or o.status not in ('assigned', 'delivering') then
      perform app.fail('driver_edit_scope', '司机只能修改派给自己、尚未送达的订单', '{}', '42501');
    end if;
    if p_changes ? 'fields' and p_changes->'fields' <> '{}'::jsonb then
      perform app.fail('driver_items_only', '司机只能修改货品，不能改客户和送货信息', '{}', '42501');
    end if;
  end if;
  if me.role in ('company', 'driver') and v_reason is null then
    perform app.fail('reason_required', '修改订单必须填写原因');
  end if;

  if jsonb_typeof(coalesce(nullif(p_changes->'fields', 'null'), '{}')) <> 'object' then
    perform app.fail('fields_object', 'fields 必须是一个对象，例如 {"address": "新地址"}');
  end if;
  if jsonb_typeof(coalesce(nullif(p_changes->'items', 'null'), '[]')) <> 'array' then
    perform app.fail('items_array', 'items 必须是列表，例如 [{"id": 31, "qty": 8}]');
  end if;

  -- 订单字段
  for f, v_new in select key, value #>> '{}' from jsonb_each(coalesce(nullif(p_changes->'fields', 'null'), '{}')) loop
    if f not in ('customer', 'address', 'contact', 'due_date', 'note') then
      perform app.fail('bad_field', format('不能修改字段 %s', f), jsonb_build_object('field', f));
    end if;
    if f = 'customer' and nullif(trim(coalesce(v_new, '')), '') is null then perform app.fail('customer_required', '请填写客户名称'); end if;
    if f = 'due_date' then v_new := app.parse_date(v_new)::text; end if;
    execute format('select (%I)::text from public.orders where id = $1', f) into v_old using p_order;
    if coalesce(v_old, '') is distinct from coalesce(v_new, '') then
      execute format('update public.orders set %I = $1::%s where id = $2', f,
                     case f when 'due_date' then 'date' else 'text' end)
        using case when f in ('due_date') then nullif(v_new, '') else coalesce(v_new, '') end, p_order;
      fl := app.field_i18n(f);
      insert into public.order_changes (order_id, actor_id, actor_role, via, field, field_key, old_value, new_value, reason)
      values (p_order, me.id, me.role, app.via(p_via), fl->>'zh', f, v_old, v_new, v_reason);
      lz := lz || format('%s：%s → %s', fl->>'zh', coalesce(nullif(v_old, ''), '空'), coalesce(nullif(v_new, ''), '空'));
      le := le || format('%s: %s → %s', fl->>'en', coalesce(nullif(v_old, ''), '(empty)'), coalesce(nullif(v_new, ''), '(empty)'));
      ls := ls || format('%s: %s → %s', fl->>'es', coalesce(nullif(v_old, ''), '(vacío)'), coalesce(nullif(v_new, ''), '(vacío)'));
      n := n + 1;
    end if;
  end loop;

  -- 货品
  for ch in select * from jsonb_array_elements(coalesce(nullif(p_changes->'items', 'null'), '[]')) loop
    if ch ? 'add' then
      v_cat := app.parse_category(ch->'add'->>'category');
      v_spec := coalesce(ch->'add'->>'spec', '');
      v_qty := app.parse_qty(ch->'add'->>'qty', false);
      v_unit := coalesce(ch->'add'->>'unit', '');
      select coalesce(max(position), 0) + 1 into v_pos from public.order_items where order_id = p_order;
      insert into public.order_items (order_id, category, spec, qty, unit, original_qty, position)
      values (p_order, v_cat, v_spec, v_qty, v_unit, 0, v_pos)
      returning id into v_new_id;
      lab := app.category_i18n(v_cat);
      insert into public.order_changes (order_id, actor_id, actor_role, via, item_id, field, field_key, old_value, new_value, reason)
      values (p_order, me.id, me.role, app.via(p_via), v_new_id, trim(lab->>'zh' || ' ' || v_spec) || ' 数量', 'add',
              '0', app.qu(v_qty, v_unit), v_reason);
      lz := lz || format('新增 %s × %s', trim(lab->>'zh' || ' ' || v_spec), app.qu(v_qty, v_unit));
      le := le || format('added %s × %s', trim(lab->>'en' || ' ' || v_spec), app.qu(v_qty, v_unit));
      ls := ls || format('se agregó %s × %s', trim(lab->>'es' || ' ' || v_spec), app.qu(v_qty, v_unit));
      n := n + 1;
      continue;
    end if;

    it := null;
    if coalesce(ch->>'id', '') ~ '^[0-9]{1,18}$' then
      select * into it from public.order_items where id = (ch->>'id')::bigint and order_id = p_order and not removed;
    end if;
    if it.id is null then
      perform app.fail('no_item', format('订单 #%s 没有货品 %s', p_order, ch->>'id'), jsonb_build_object('id', p_order, 'item', ch->>'id'));
    end if;
    lab := app.category_i18n(it.category);

    if coalesce(ch->>'remove', '') = 'true' then
      update public.order_items set removed = true, qty = 0 where id = it.id;
      insert into public.order_changes (order_id, actor_id, actor_role, via, item_id, field, field_key, old_value, new_value, reason)
      values (p_order, me.id, me.role, app.via(p_via), it.id, trim(lab->>'zh' || ' ' || it.spec) || ' 数量', 'remove',
              app.qu(it.qty, it.unit), null, v_reason);
      lz := lz || format('删除 %s', trim(lab->>'zh' || ' ' || it.spec));
      le := le || format('removed %s', trim(lab->>'en' || ' ' || it.spec));
      ls := ls || format('se eliminó %s', trim(lab->>'es' || ' ' || it.spec));
      n := n + 1;
    elsif ch ? 'qty' and app.parse_qty(ch->>'qty', true) is distinct from it.qty then
      v_qty := app.parse_qty(ch->>'qty', true);
      update public.order_items set qty = v_qty where id = it.id;
      insert into public.order_changes (order_id, actor_id, actor_role, via, item_id, field, field_key, old_value, new_value, reason)
      values (p_order, me.id, me.role, app.via(p_via), it.id, trim(lab->>'zh' || ' ' || it.spec) || ' 数量', 'qty',
              app.qu(it.qty, it.unit), app.qu(v_qty, it.unit), v_reason);
      lz := lz || format('%s：%s → %s', trim(lab->>'zh' || ' ' || it.spec), app.fmt_qty(it.qty), app.qu(v_qty, it.unit));
      le := le || format('%s: %s → %s', trim(lab->>'en' || ' ' || it.spec), app.fmt_qty(it.qty), app.qu(v_qty, it.unit));
      ls := ls || format('%s: %s → %s', trim(lab->>'es' || ' ' || it.spec), app.fmt_qty(it.qty), app.qu(v_qty, it.unit));
      n := n + 1;
    end if;
  end loop;

  if n = 0 then perform app.fail('nothing_changed', '没有需要修改的内容'); end if;
  if not exists (select 1 from public.order_items where order_id = p_order and not removed) then
    perform app.fail('keep_one_item', '订单至少要保留一项货品');
  end if;

  update public.orders
     set updated_at = now(),
         modified_by = case when me.role in ('company', 'driver') then me.role else modified_by end
   where id = p_order;

  -- 通知：只发给公司和这张订单的销售
  perform app.emit(p_order, 'modified', p_via, app.tri(
    format('订单 #%s 被%s %s修改：%s%s', p_order, rl->>'zh', me.name, array_to_string(lz, '；'),
           coalesce('（原因：' || v_reason || '）', '')),
    format('Order #%s changed by %s (%s): %s%s', p_order, me.name, rl->>'en', array_to_string(le, '; '),
           coalesce(' (reason: ' || v_reason || ')', '')),
    format('Pedido #%s modificado por %s (%s): %s%s', p_order, me.name, rl->>'es', array_to_string(ls, '; '),
           coalesce(' (motivo: ' || v_reason || ')', ''))),
    array['company', 'sales']);
  return n;
end $$;

-- ---------------------------------------------------------------- 提交订单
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
  v_key text := left(nullif(trim(coalesce(p->>'client_key', '')), ''), 100);
  v_sig text;
  v_dup public.orders;
  v_due date;
begin
  if me.role not in ('sales', 'company') then
    perform app.fail('sales_only_submit', '只有销售和公司可以新建订单', '{}', '42501');
  end if;
  if nullif(trim(coalesce(c, '')), '') is null then perform app.fail('customer_required', '请填写客户名称'); end if;
  if jsonb_typeof(coalesce(nullif(p->'items', 'null'), '[]')) <> 'array' then
    perform app.fail('items_array', 'items 必须是列表，例如 [{"category": "oil", "spec": "5W-30", "qty": 12, "unit": "箱"}]');
  end if;
  if jsonb_array_length(coalesce(nullif(p->'items', 'null'), '[]')) = 0 then perform app.fail('need_items', '订单至少要有一项货品'); end if;
  v_due := app.parse_date(p->>'due_date');

  if me.role = 'sales' then
    v_sales := me;
  elsif nullif(p->>'sales_id', '') is not null then
    select * into v_sales from public.profiles where id::text = lower(p->>'sales_id') and role = 'sales' and active and deleted_at is null;
    if v_sales.id is null then perform app.fail('sales_not_found', '找不到这位销售'); end if;
  end if;

  -- 防重复：同一个人的提交排队处理，再比较内容
  v_sig := md5(concat_ws(chr(31), lower(trim(c)), lower(trim(coalesce(p->>'address', ''))), coalesce(v_due::text, '-'), coalesce(v_sales.id::text, '-'),
    trim(coalesce(p->>'contact', '')), trim(coalesce(p->>'note', '')),
    (select string_agg(concat_ws(chr(30), e->>'category', lower(trim(coalesce(e->>'spec', ''))),
                                 trim_scale(app.parse_qty(e->>'qty', false))::text, trim(coalesce(e->>'unit', ''))), chr(29) order by ord)
       from jsonb_array_elements(p->'items') with ordinality x(e, ord))));
  perform pg_advisory_xact_lock(hashtextextended('submit_order:' || me.id::text, 0));
  if v_key is not null then
    select * into v_dup from public.orders where created_by = me.id and client_key = v_key;
    if v_dup.id is not null then
      -- 同一次提交重试：不再建单，返回原来那张；内容变了就说清楚，不悄悄丢掉
      if v_dup.submit_sig is distinct from v_sig then
        perform app.fail('duplicate_changed', format('这张单刚才已经提交成功了（#%s），但内容和现在填的不一样。请打开 #%s 修改', v_dup.id, v_dup.id),
                         jsonb_build_object('id', v_dup.id));
      end if;
      return v_dup.id;
    end if;
  end if;
  -- 没有编号的重试（Agent 网络超时后再发一次）：5 分钟内内容完全一样就先问一句
  if p->>'check_duplicate' = 'true' then
    select * into v_dup from public.orders
     where created_by = me.id and submit_sig = v_sig and status <> 'cancelled' and created_at > now() - interval '5 minutes'
     order by id desc limit 1;
    if v_dup.id is not null then
      perform app.fail('duplicate_suspected', format('5 分钟内已经提交过一张内容完全一样的订单 #%s，所以没有再建单', v_dup.id),
                       jsonb_build_object('id', v_dup.id));
    end if;
  end if;

  insert into public.orders (sales_id, created_by, customer, address, contact, due_date, note, client_key, submit_sig)
  values (v_sales.id, me.id, trim(c), coalesce(p->>'address', ''), coalesce(p->>'contact', ''),
          v_due, coalesce(p->>'note', ''), v_key, v_sig)
  returning id into v_id;

  for it in select * from jsonb_array_elements(p->'items') loop
    i := i + 1;
    insert into public.order_items (order_id, category, spec, qty, unit, original_qty, position)
    values (v_id, app.parse_category(it->>'category'), coalesce(it->>'spec', ''),
            app.parse_qty(it->>'qty', false), coalesce(it->>'unit', ''), app.parse_qty(it->>'qty', false), i);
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

-- ---------------------------------------------------------------- 订单详情：照片带上是否作废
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
        'id', ph.id, 'kind', ph.kind, 'path', ph.path, 'at', ph.created_at, 'voided', ph.voided_at is not null) order by ph.id)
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

-- ---------------------------------------------------------------- 留言：停用或删除的人，留过言的仍然列出来
drop function public.message_threads();
create function public.message_threads() returns table (
  user_id uuid, name text, role public.user_role, last_body text, last_at timestamptz, last_author text, unread int, active boolean)
language sql stable security definer set search_path = public as $$
  select p.id, p.name, p.role, lm.body, lm.created_at, la.name,
         (select count(*)::int from public.event_recipients r
            join public.events e on e.id = r.event_id
            join public.messages m on m.id = e.message_id
           where r.user_id = auth.uid() and r.read_at is null and m.thread_user = p.id),
         p.active and p.deleted_at is null and p.role in ('sales', 'driver')
    from public.profiles p
    left join lateral (select * from public.messages m where m.thread_user = p.id order by m.id desc limit 1) lm on true
    left join public.profiles la on la.id = lm.author_id
   where app.my_role() in ('company', 'admin')
     and ((p.role in ('sales', 'driver') and p.active and p.deleted_at is null) or lm.id is not null)
   order by lm.created_at desc nulls last, p.name
$$;
revoke execute on function public.message_threads() from public, anon;
grant execute on function public.message_threads() to authenticated;

-- ---------------------------------------------------------------- 搜索：单号、客户、地址、收货人、规格、司机、销售
-- 以调用者本人的权限执行，只会搜到自己能看到的订单。p_before 用来翻页（只要比这个单号小的）。
-- p_status：open（没结束的）或某个状态，不填就是全部。
create function public.search_orders(p_q text default '', p_before bigint default null, p_limit int default 30,
                                     p_status text default null) returns setof bigint
language sql stable security invoker set search_path = public as $$
  with k as (select trim(coalesce(p_q, '')) as q, '%' || replace(replace(replace(trim(coalesce(p_q, '')), '\', '\\'), '%', '\%'), '_', '\_') || '%' as pat)
  select o.id from public.orders o, k
   where (p_before is null or o.id < p_before)
     and (p_status is null or o.status::text = p_status
          or (p_status = 'open' and o.status in ('pending', 'assigned', 'delivering')))
     and (k.q = '' or o.id::text = ltrim(k.q, '#')
          or o.customer ilike k.pat or o.address ilike k.pat or o.contact ilike k.pat
          or exists (select 1 from public.order_items i where i.order_id = o.id and not i.removed and i.spec ilike k.pat)
          or exists (select 1 from public.profiles p where p.id in (o.driver_id, o.sales_id) and p.name ilike k.pat))
   order by o.id desc
   limit least(greatest(coalesce(p_limit, 30), 1), 100)
$$;
revoke execute on function public.search_orders(text, bigint, int, text) from public, anon;
grant execute on function public.search_orders(text, bigint, int, text) to authenticated;

-- ---------------------------------------------------------------- 照片桶：单张最多 5 MB，只收图片
update storage.buckets set file_size_limit = 5242880,
       allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif']
 where id = 'photos';
