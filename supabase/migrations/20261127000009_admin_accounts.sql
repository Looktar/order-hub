-- 管理员角色与账号删除
-- 管理员（role = 'admin'）：管理账号，能看到全部订单但不能派单、改单、取消。
-- 原来的"公司 + 管理员权限"（is_admin）继续有效：既能处理订单，也能管理账号。
-- 删除账号：没有任何订单记录的直接删掉；有记录的保留姓名（历史记录里还要显示），只删掉登录和令牌。

alter table public.profiles add column deleted_at timestamptz;
update public.profiles set is_admin = true where role = 'admin';

create or replace function app.can_see_order(p_order bigint) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.orders o
    join public.profiles me on me.id = auth.uid() and me.active
    where o.id = p_order
      and (me.role in ('company', 'admin')
           or (me.role = 'sales'  and o.sales_id  = me.id)
           or (me.role = 'driver' and o.driver_id = me.id))
  )
$$;

create or replace function app.role_i18n(r public.user_role) returns jsonb
language sql immutable as $$
  select case r
    when 'sales'   then '{"zh":"销售","en":"sales rep","es":"vendedor"}'
    when 'company' then '{"zh":"公司","en":"company","es":"empresa"}'
    when 'driver'  then '{"zh":"司机","en":"driver","es":"conductor"}'
    when 'admin'   then '{"zh":"管理员","en":"admin","es":"administrador"}'
  end::jsonb
$$;

-- 账号有没有留下过订单记录（有的话不能真删，只删登录）
create function app.user_has_history(p_user uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.orders where sales_id = p_user or driver_id = p_user)
      or exists (select 1 from public.order_changes where actor_id = p_user)
      or exists (select 1 from public.events where actor_id = p_user)
      or exists (select 1 from public.order_photos where uploaded_by = p_user)
$$;
revoke execute on function app.user_has_history(uuid) from public, anon, authenticated;

-- 管理员只能看订单，不能改：所有写操作都会先锁订单，在这里统一拦住
create or replace function app.lock_order(p_order bigint) returns public.orders
language plpgsql security definer set search_path = public as $$
declare v public.orders;
begin
  if app.my_role() = 'admin' then
    perform app.fail('admin_read_only', '管理员只能查看订单，不能操作订单', '{}', '42501');
  end if;
  select * into v from public.orders where id = p_order for update;
  if v.id is null or not app.can_see_order(p_order) then
    perform app.fail('order_not_found', format('订单 #%s 不存在或无权访问', p_order), jsonb_build_object('id', p_order), '42501');
  end if;
  if v.status = 'cancelled' then
    perform app.fail('order_cancelled', format('订单 #%s 已取消，不能再操作', p_order), jsonb_build_object('id', p_order));
  end if;
  return v;
end $$;
