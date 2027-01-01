-- 权限与通知规则测试。对应开发提示词第 11 节的验收标准。
-- 运行：先执行 supabase_stub.sql（仅本地）和全部迁移，再执行本文件。任何一条失败都会报错退出。
\set ON_ERROR_STOP 1
set client_min_messages = notice;

create schema t;
grant usage on schema t to authenticated, anon;
create function t.ok(cond boolean, msg text) returns void language plpgsql as $$
begin
  if cond is not true then raise exception '测试失败：%', msg; end if;
  raise notice '通过：%', msg;
end $$;
create function t.fails(sql text, msg text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    raise notice '通过：% （%）', msg, sqlerrm;
    return;
  end;
  raise exception '测试失败：本应被拒绝：%', msg;
end $$;
grant execute on all functions in schema t to authenticated, anon;

-- 测试账号
insert into auth.users (id) values
  ('00000000-0000-0000-0000-00000000a001'), ('00000000-0000-0000-0000-00000000a002'),
  ('00000000-0000-0000-0000-00000000c001'), ('00000000-0000-0000-0000-00000000c002'),
  ('00000000-0000-0000-0000-00000000d001'), ('00000000-0000-0000-0000-00000000d002');
insert into public.profiles (id, name, role, is_admin) values
  ('00000000-0000-0000-0000-00000000a001', '销售甲', 'sales', false),
  ('00000000-0000-0000-0000-00000000a002', '销售乙', 'sales', false),
  ('00000000-0000-0000-0000-00000000c001', '公司一', 'company', true),
  ('00000000-0000-0000-0000-00000000c002', '公司二', 'company', false),
  ('00000000-0000-0000-0000-00000000d001', '司机一', 'driver', false),
  ('00000000-0000-0000-0000-00000000d002', '司机二', 'driver', false);

create function t.as_user(p text) returns void language sql as $$
  select set_config('request.jwt.claim.sub', p, false)
$$;
grant execute on function t.as_user(text) to authenticated, anon;

-- ============ 销售提交订单 ============
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.ok(public.submit_order('{"customer":"客户甲","address":"地址甲","items":[
  {"category":"oil","spec":"5W-30","qty":12,"unit":"箱"},
  {"category":"oil_filter","spec":"F-100","qty":20,"unit":"个"}]}', 'Claude') = 1, '销售甲提交订单 #1');

select t.as_user('00000000-0000-0000-0000-00000000a002');
select t.ok(public.submit_order('{"customer":"客户乙","items":[
  {"category":"tire","spec":"225/65R17","qty":4,"unit":"条"}]}') = 2, '销售乙提交订单 #2');

-- 销售之间互相隔离
select t.ok((select count(*) from public.orders) = 1 and (select min(id) from public.orders) = 2, '销售乙只看到自己的订单');
select t.ok((select count(*) from public.order_items where order_id = 1) = 0, '销售乙读不到订单 #1 的货品');
select t.ok(public.order_detail(1) is null, '销售乙读不到订单 #1 的详情');
select t.fails($$select public.modify_order(1, '{"items":[{"id":1,"qty":1}]}', 'x')$$, '销售乙不能改销售甲的订单');

select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.ok((select count(*) from public.orders) = 1 and (select min(id) from public.orders) = 1, '销售甲只看到自己的订单');

-- 销售在公司处理前可以改
select t.ok(public.modify_order(1, '{"fields":{"note":"下午送"}}', null) = 1, '销售甲在公司处理前可以改自己的订单');
select public.modify_order(1, '{"items":[{"id":2,"qty":22}]}', null);
select t.ok((select original_qty from public.order_items where id = 2) = 22, '销售更正数量时，原数量跟着更正');
select public.modify_order(1, '{"items":[{"id":2,"qty":20}]}', null);

-- 角色限制
select t.fails($$select public.assign_driver(1, '00000000-0000-0000-0000-00000000d001')$$, '销售不能派单');

-- ============ 公司 ============
select t.as_user('00000000-0000-0000-0000-00000000c001');
select t.ok((select count(*) from public.orders) = 2, '公司看到全部订单');
select t.ok((select count(*) from public.my_notifications() where type = 'submitted') = 2, '公司收到两张新订单通知');


select public.assign_driver(1, '00000000-0000-0000-0000-00000000d001', '公司Agent');
select public.assign_driver(2, '00000000-0000-0000-0000-00000000d002');

-- 派单后销售不能再改
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.fails($$select public.modify_order(1, '{"fields":{"note":"改"}}', null)$$, '公司处理后销售不能再改');
select t.ok(exists (select 1 from public.my_notifications() where order_id = 1 and type = 'assigned'), '销售甲收到派单通知');

-- 先清空所有人的未读，方便下面精确检查"谁收到了修改通知"
reset role;
update public.event_recipients set read_at = now();
set role authenticated;

-- 公司修改订单
select t.as_user('00000000-0000-0000-0000-00000000c001');
select t.fails($$select public.modify_order(1, '{"items":[{"id":1,"qty":10}]}', '')$$, '公司修改必须填原因');
select t.ok(public.modify_order(1, '{"items":[{"id":1,"qty":10}]}', '库存不足', '公司Agent') = 1, '公司把机油 12 箱改为 10 箱');

reset role;
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r
               join public.events e on e.id = r.event_id join public.profiles p on p.id = r.user_id
              where e.type = 'modified' and e.order_id = 1 and r.read_at is null)
            = array['公司二', '销售甲'], '公司修改：只有其他公司账号和该单销售收到通知（司机、其他销售、操作人本人都收不到）');
select t.ok((select old_value || '→' || new_value || '|' || reason || '|' || via || '|' || actor_role
               from public.order_changes where order_id = 1 and item_id = 1 and actor_role = 'company')
            = '12箱→10箱|库存不足|公司Agent|company', '修改记录有原值、新值、原因、经由');
update public.event_recipients set read_at = now();
set role authenticated;

-- ============ 司机 ============
select t.as_user('00000000-0000-0000-0000-00000000d002');
select t.ok((select count(*) from public.orders) = 1 and (select min(id) from public.orders) = 2, '司机二只看到派给自己的订单');
select t.fails($$select public.modify_order(1, '{"items":[{"id":1,"qty":1}]}', '客户要求')$$, '司机二不能改别人的订单');
select t.fails($$select public.start_delivery(1)$$, '司机二不能操作别人的订单');

select t.as_user('00000000-0000-0000-0000-00000000d001');
select t.ok((select count(*) from public.orders) = 1 and (select min(id) from public.orders) = 1, '司机一只看到派给自己的订单');
select t.ok((select (public.order_detail(1)->'items'->0->>'qty')::numeric) = 10, '司机看到的是公司修改后的最新数量');
select t.ok((select public.order_detail(1)->>'modified_by') = 'company', '司机看到"公司改过"的标记');
select public.start_delivery(1, 'Codex');

select t.fails($$select public.modify_order(1, '{"items":[{"id":1,"qty":8}]}', null)$$, '司机修改必须填原因');
select t.fails($$select public.modify_order(1, '{"fields":{"address":"别处"}}', '客户要求')$$, '司机不能改送货地址');
select t.ok(public.modify_order(1, '{"items":[{"id":1,"qty":8},{"add":{"category":"rim","spec":"17寸","qty":4,"unit":"个"}}]}',
                                '客户现场只收 8 箱，另加 4 个轮毂', 'Codex') = 2, '司机在送货时修改数量并加货品');

reset role;
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r
               join public.events e on e.id = r.event_id join public.profiles p on p.id = r.user_id
              where e.type = 'modified' and e.order_id = 1 and r.read_at is null)
            = array['公司一', '公司二', '销售甲'], '司机修改：只有公司和该单销售收到通知');
select t.ok((select count(*) from public.order_changes where order_id = 1 and actor_role = 'driver') = 2, '司机的两项修改都有记录');
select t.ok((select modified_by from public.orders where id = 1) = 'driver', '订单标记为司机修改过');

-- 直接改表一律被拒绝
set role authenticated;
select t.fails($$update public.orders set status = 'delivered' where id = 1$$, '不能绕过函数直接改订单表');
select t.fails($$delete from public.order_changes$$, '修改记录不能删除');
select t.fails($$update public.order_changes set reason = 'x'$$, '修改记录不能改');
select t.fails($$select * from public.agent_tokens$$, '读不到 Agent 令牌表');
select t.fails($$select app.emit(1, 'x', null, '{"zh":"x","en":"x","es":"x"}'::jsonb, array['company'])$$, '不能直接伪造通知');

-- 送达
select t.fails($$select public.confirm_delivered(1)$$, '没有签收照片不能确认送达');
select t.as_user('00000000-0000-0000-0000-00000000d002');
select t.fails($$insert into storage.objects (bucket_id, name) values ('photos', '1/signoff/x.jpg')$$, '司机二不能给订单 #1 传签收照片');
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.fails($$insert into storage.objects (bucket_id, name) values ('photos', '1/signoff/y.jpg')$$, '销售不能传签收照片');
select t.as_user('00000000-0000-0000-0000-00000000d001');
insert into storage.objects (bucket_id, name) values ('photos', '1/signoff/ok.jpg');
select t.ok(public.add_photo(1, 'signoff', '1/signoff/ok.jpg', 'Codex') > 0, '司机一上传签收照片');
select t.fails($$select public.add_photo(1, 'signoff', '2/signoff/z.jpg')$$, '照片路径必须属于本订单');
select public.confirm_delivered(1, 'Codex');
select t.fails($$select public.modify_order(1, '{"items":[{"id":1,"qty":1}]}', 'x')$$, '已送达后司机不能再改');

select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.ok(exists (select 1 from public.my_notifications() where order_id = 1 and type = 'delivered'), '销售甲收到已送达通知');
select t.ok((select count(*) from storage.objects where name like '1/%') = 1, '销售甲能看到自己订单的照片');
select t.ok(public.mark_read() > 0, '销售甲标记通知已读');
select t.ok((select count(*) from public.my_notifications()) = 0, '标记后没有未读通知');

select t.as_user('00000000-0000-0000-0000-00000000a002');
select t.ok((select count(*) from storage.objects where name like '1/%') = 0, '销售乙看不到订单 #1 的照片');
select t.ok(not exists (select 1 from public.my_notifications(false) where order_id = 1), '销售乙从没收到过订单 #1 的任何通知');
select t.ok((select count(*) from public.events where order_id = 1) = 0, '销售乙读不到订单 #1 的事件');

-- 问题上报
select t.as_user('00000000-0000-0000-0000-00000000d002');
select public.report_issue(2, '客户不在');
select t.as_user('00000000-0000-0000-0000-00000000a002');
select t.ok(exists (select 1 from public.my_notifications() where order_id = 2 and type = 'issue'), '销售乙收到送货问题通知');
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.ok(not exists (select 1 from public.my_notifications(false) where order_id = 2), '销售甲收不到订单 #2 的通知');

-- 停用账号
reset role;
update public.profiles set active = false where id = '00000000-0000-0000-0000-00000000a002';
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000a002');
select t.ok((select count(*) from public.orders) = 0, '停用的账号看不到任何订单');

-- 未登录
reset role;
set role anon;
select t.as_user('');
select t.fails($$select * from public.orders$$, '未登录读不到订单');
select t.fails($$select * from public.my_notifications()$$, '未登录读不到通知');
select t.fails($$select public.order_detail(1)$$, '未登录读不到订单详情');
set role authenticated;
select t.as_user('');
select t.ok((select count(*) from public.orders) = 0, '令牌无效（无身份）时读不到订单');
select t.ok((select count(*) from storage.objects) = 0, '令牌无效（无身份）时读不到照片');

-- 时间戳
reset role;
select t.ok((select created_at is not null and assigned_at is not null and started_at is not null and delivered_at is not null
               and created_at <= assigned_at and assigned_at <= started_at and started_at <= delivered_at
             from public.orders where id = 1), '订单 #1 下单、派单、出发、送达时间都有，且先后顺序正确');
select t.ok((select assigned_at is not null and started_at is null and delivered_at is null from public.orders where id = 2), '订单 #2 只有派单时间（还没出发）');
select t.ok((public.order_detail(1) ? 'started_at') and (public.order_detail(1) ? 'assigned_at'), '订单详情里有派单和出发时间');
update public.orders set created_at = now() + interval '1 day' where id = 1;
select t.ok((select created_at < now() from public.orders where id = 1), '下单时间不能被改');

-- 取消订单
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.fails($$select public.cancel_order(1, '不要了')$$, '销售不能取消订单');
select t.as_user('00000000-0000-0000-0000-00000000d002');
select t.fails($$select public.cancel_order(2, '不要了')$$, '司机不能取消订单');
select t.as_user('00000000-0000-0000-0000-00000000c001');
select t.fails($$select public.cancel_order(1, '不要了')$$, '已送达的订单不能取消');
select t.fails($$select public.cancel_order(2, '  ')$$, '取消必须写原因');
reset role; update public.event_recipients set read_at = now(); set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000c001');
select public.cancel_order(2, '客户改主意了', '公司Agent');
reset role;
select t.ok((select status = 'cancelled' and cancelled_at is not null and cancel_reason = '客户改主意了' from public.orders where id = 2), '公司取消订单 #2，记下了时间和原因');
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r join public.events e on e.id = r.event_id
               join public.profiles p on p.id = r.user_id where e.type = 'cancelled' and e.order_id = 2)
            = array['司机二', '销售乙'], '取消通知只发给该单销售和司机');
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000d002');
select t.ok((public.order_detail(2)->>'status') = 'cancelled', '司机还能看到这张单，状态是已取消');
select t.fails($$select public.start_delivery(2)$$, '取消后司机不能出发');
select t.fails($$select public.modify_order(2, '{"items":[{"id":3,"qty":1}]}', 'x')$$, '取消后司机不能改单');
select t.fails($$select public.report_issue(2, 'x')$$, '取消后不能报告问题');
select t.as_user('00000000-0000-0000-0000-00000000c001');
select t.fails($$select public.modify_order(2, '{"fields":{"note":"x"}}', 'x')$$, '取消后公司也不能改单');
select t.fails($$select public.assign_driver(2, '00000000-0000-0000-0000-00000000d001')$$, '取消后不能再派单');
select t.fails($$select public.cancel_order(2, '再取消一次')$$, '不能重复取消');
reset role;

-- 管理员角色
reset role;
insert into auth.users (id) values ('00000000-0000-0000-0000-0000000000a9');
insert into public.profiles (id, name, role, is_admin) values ('00000000-0000-0000-0000-0000000000a9', '管理员甲', 'admin', true);
set role authenticated;
select t.as_user('00000000-0000-0000-0000-0000000000a9');
select t.ok((select count(*) from public.orders) = 2, '管理员能看到全部订单');
select t.ok(public.order_detail(1) is not null, '管理员能看订单详情');
select t.fails($$select public.assign_driver(1, '00000000-0000-0000-0000-00000000d001')$$, '管理员不能派单');
select t.fails($$select public.modify_order(1, '{"fields":{"note":"x"}}', 'x')$$, '管理员不能改单');
select t.fails($$select public.cancel_order(1, 'x')$$, '管理员不能取消订单');
select t.fails($$select public.submit_order('{"customer":"x","items":[{"category":"oil","qty":1}]}')$$, '管理员不能下单');
reset role;
select t.ok(app.user_has_history('00000000-0000-0000-0000-00000000a001'), '销售甲有订单记录');
select t.ok(not app.user_has_history('00000000-0000-0000-0000-0000000000a9'), '新管理员没有订单记录');
select t.ok((app.role_i18n('admin')->>'es') = 'administrador', '管理员角色有三语名称');

-- 公司电话下单
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000d001');
select t.fails($$select public.submit_order('{"customer":"x","items":[{"category":"oil","qty":1}]}')$$, '司机不能下单');
select t.as_user('00000000-0000-0000-0000-00000000c001');
reset role; update public.event_recipients set read_at = now(); set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000c001');
select t.ok(public.submit_order('{"customer":"电话客户","items":[{"category":"oil","qty":3,"unit":"箱"}]}', '本人') > 0, '公司能直接接单（不归任何销售）');
select t.ok(public.submit_order('{"customer":"电话客户二","sales_id":"00000000-0000-0000-0000-00000000a001","items":[{"category":"tire","qty":4,"unit":"条"}]}') > 0, '公司能替销售甲接单');
select t.fails($$select public.submit_order('{"customer":"x","sales_id":"00000000-0000-0000-0000-00000000d001","items":[{"category":"oil","qty":1}]}')$$, '归属人必须是销售');
reset role;
select t.ok((select sales_id is null and created_by = '00000000-0000-0000-0000-00000000c001' from public.orders where customer = '电话客户'), '公司直接接的单没有归属销售，记下了是谁录的');
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r join public.events e on e.id = r.event_id
               join public.profiles p on p.id = r.user_id join public.orders o on o.id = e.order_id
              where o.customer = '电话客户' and e.type = 'submitted') = array['公司二'], '公司直接接单：只通知其他公司账号');
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r join public.events e on e.id = r.event_id
               join public.profiles p on p.id = r.user_id join public.orders o on o.id = e.order_id
              where o.customer = '电话客户二' and e.type = 'submitted') = array['公司二', '销售甲'], '替销售甲接单：通知其他公司账号和销售甲');
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.ok(exists (select 1 from public.orders where customer = '电话客户二'), '销售甲能看到公司替他接的单');
select t.ok(not exists (select 1 from public.orders where customer = '电话客户'), '销售甲看不到公司直接接的单');
select t.ok((select public.order_detail(id)->'created_by'->>'name' from public.orders where customer = '电话客户二') = '公司一', '订单详情里显示是谁录的单');
select t.as_user('00000000-0000-0000-0000-00000000c001');
select public.assign_driver((select id from public.orders where customer = '电话客户'), '00000000-0000-0000-0000-00000000d001');
reset role;
select t.ok((select driver_id = '00000000-0000-0000-0000-00000000d001' and status = 'assigned' from public.orders where customer = '电话客户'), '公司直接接的单派单成功');

-- 多语言
reset role;
select t.ok((select count(*) from public.events where summary_i18n ?& array['zh', 'en', 'es']) = (select count(*) from public.events), '每条通知都有中英西三种语言');
select t.ok((select summary_i18n->>'en' from public.events where type = 'modified' and order_id = 1 order by id desc limit 1)
            like 'Order #1 changed by 司机一 (driver): Engine oil 5W-30: 10 → 8箱%reason: 客户现场只收 8 箱%', '英文修改通知内容正确');
select t.ok((select summary_i18n->>'es' from public.events where type = 'delivered' and order_id = 1) like 'Pedido #1 (客户甲) entregado.%', '西班牙文送达通知内容正确');
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000a001');
select public.set_my_lang('es');
select t.ok((select summary from public.my_notifications(false) where type = 'delivered' limit 1) like 'Pedido #1%', '销售甲改成西班牙语后通知按西班牙语显示');
select t.ok((select summary from public.my_notifications(false, 50, 'en') where type = 'delivered' limit 1) like 'Order #1%', '可以临时指定英语');
select t.ok((public.order_detail(1)->'items'->0->>'category_label') = 'Aceite de motor', '订单详情货品名按西班牙语显示');
select t.ok((select string_agg(c->>'field', ',') from jsonb_array_elements(public.order_detail(1, 'en')->'changes') c) like '%Engine oil 5W-30%', '修改记录按英语显示货品名');
select t.fails($$select public.set_my_lang('fr')$$, '不支持的语言被拒绝');
do $$ begin
  perform public.modify_order(1, '{"items":[{"id":1,"qty":1}]}', 'x');
  raise exception '本应失败';
exception when others then
  declare h text; begin
    get stacked diagnostics h = pg_exception_hint;
    if h is distinct from 'order_not_found' and h is distinct from 'sales_edit_locked' then raise exception '测试失败：错误代码不对：%', h; end if;
    raise notice '通过：报错带错误代码（%）', h;
  end;
end $$;

-- 第一个管理员只能设一次
reset role;
insert into auth.users (id, email) values ('00000000-0000-0000-0000-0000000000e1', 'x@example.com');
set role authenticated;
select t.as_user('00000000-0000-0000-0000-0000000000e1');
select t.ok(public.needs_bootstrap() = false, '已有管理员时不需要初始化');
select t.fails($$select public.bootstrap_admin('冒充者')$$, '已有管理员时不能再把自己设为管理员');
select t.ok((select count(*) from public.orders) = 0, '没有资料的登录用户看不到任何订单');


-- 留言板
reset role; update public.profiles set active = true where id = '00000000-0000-0000-0000-00000000a002'; update public.event_recipients set read_at = now(); set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000c001');
select t.ok(public.post_message('25、26 日放假不送货', null, true, '公司Agent') > 0, '公司能发公告');
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.fails($$select public.post_message('我也想发公告', null, true)$$, '销售不能发公告');
select t.ok(public.post_message('Dixie 明天上午要到') > 0, '销售能给公司留言');
select t.fails($$select public.post_message('   ')$$, '空留言不行');
select t.as_user('00000000-0000-0000-0000-00000000d001');
select t.ok(public.post_message('Woodbine 那家下午关门早') > 0, '司机能给公司留言');
select t.as_user('00000000-0000-0000-0000-00000000c002');
select t.ok(public.post_message('好的，排第一站', '00000000-0000-0000-0000-00000000a001') > 0, '公司能回复销售甲');
select t.fails($$select public.post_message('没写给谁')$$, '公司回复要写给谁');
select t.fails($$select public.post_message('发给公司一', '00000000-0000-0000-0000-00000000c001')$$, '公司不能给公司账号发一对一留言');
select t.as_user('00000000-0000-0000-0000-0000000000a9');
select t.fails($$select public.post_message('管理员留言')$$, '管理员不能发留言');
select t.ok((select count(*) from public.messages) = 4, '管理员能看到全部留言');
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.ok((select count(*) from public.messages) = 3, '销售甲看到公告、自己的留言和公司的回复');
select t.ok(not exists (select 1 from public.messages where thread_user = '00000000-0000-0000-0000-00000000d001'), '销售甲看不到司机的留言');
select t.as_user('00000000-0000-0000-0000-00000000a002');
select t.ok((select count(*) from public.messages) = 1, '销售乙只看到公告');
select t.ok(not exists (select 1 from public.events where message_id is not null and type = 'message'), '销售乙看不到别人留言的通知');
select t.ok(not exists (select 1 from public.message_threads()), '销售看不到全部对话列表');
select t.as_user('00000000-0000-0000-0000-00000000c001');
select t.ok((select count(*) from public.messages) = 4, '公司能看到所有留言');
select t.ok((select unread from public.message_threads() where name = '销售甲') = 1, '公司一有 1 条销售甲的未读留言');
select t.ok((select unread from public.message_threads() where name = '司机一') = 1, '公司一有 1 条司机一的未读留言');
select t.ok(public.mark_messages_read('00000000-0000-0000-0000-00000000a001') = 1, '公司一只把销售甲的对话标为已读');
select t.ok((select unread from public.message_threads() where name = '司机一') = 1, '司机一的留言还是未读');
reset role;
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r join public.events e on e.id = r.event_id
               join public.profiles p on p.id = r.user_id join public.messages m on m.id = e.message_id
              where m.kind = 'announcement') = array['公司二', '司机一', '司机二', '销售乙', '销售甲'], '公告通知所有人（除了自己和管理员）');
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r join public.events e on e.id = r.event_id
               join public.profiles p on p.id = r.user_id join public.messages m on m.id = e.message_id
              where m.body = 'Dixie 明天上午要到') = array['公司一', '公司二'], '销售留言通知所有公司账号');
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r join public.events e on e.id = r.event_id
               join public.profiles p on p.id = r.user_id join public.messages m on m.id = e.message_id
              where m.body = '好的，排第一站') = array['销售甲'], '公司回复只通知那一个人');
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.ok((select count(*) from public.my_notifications(true, 50, null) where message_id is not null) = 2, '销售甲的通知里有公告和公司的回复');
select t.ok(public.mark_messages_read() = 2, '销售甲看过留言后标为已读');

-- ============ 撤回送达、修改已送达的订单 ============
reset role; update public.event_recipients set read_at = now(); set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000c001');
select t.ok((select status from public.orders where id = 1) = 'delivered', '订单 #1 现在是已送达');
select t.fails($$select public.modify_order(1, '{"items":[{"id":1,"qty":7}]}', '')$$, '公司改已送达的订单也要写原因');
select t.ok(public.modify_order(1, '{"items":[{"id":1,"qty":7}]}', '司机报错数量', '公司Agent') = 1, '公司能修改已送达的订单');
select t.ok((select status = 'delivered' and delivered_at is not null from public.orders where id = 1), '修改后仍是已送达，送达时间不变');
reset role;
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r
               join public.events e on e.id = r.event_id join public.profiles p on p.id = r.user_id
              where e.type = 'modified' and e.order_id = 1 and r.read_at is null)
            = array['公司二', '销售甲'], '改已送达的订单：还是只通知公司和该单销售，不通知司机');
update public.event_recipients set read_at = now();
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.fails($$select public.modify_order(1, '{"items":[{"id":1,"qty":1}]}', 'x')$$, '销售不能改已送达的订单');
select t.fails($$select public.undo_delivery(1, '点错了')$$, '销售不能撤回送达');
select t.as_user('00000000-0000-0000-0000-00000000d001');
select t.fails($$select public.undo_delivery(1, '点错了')$$, '司机不能撤回送达');
select t.as_user('00000000-0000-0000-0000-0000000000a9');
select t.fails($$select public.undo_delivery(1, '点错了')$$, '管理员不能撤回送达');
select t.as_user('00000000-0000-0000-0000-00000000c001');
select t.fails($$select public.undo_delivery(1, '  ')$$, '撤回送达必须写原因');
select t.fails($$select public.undo_delivery(2, '点错了')$$, '没送达的订单不能撤回送达');
create temp table before_undo as select assigned_at from public.orders where id = 1;
select public.undo_delivery(1, '送错地方了', '公司Agent');
select t.ok((select status = 'assigned' and delivered_at is null and started_at is null and driver_id = '00000000-0000-0000-0000-00000000d001'
                    and assigned_at = (select assigned_at from before_undo)
               from public.orders where id = 1), '撤回后回到已派给司机，还是原来的司机，派单时间不变');
select t.ok((select bool_and((p->>'voided')::boolean) from jsonb_array_elements(public.order_detail(1)->'photos') p where p->>'kind' = 'signoff'), '原来的签收照片标为作废，但还在');
select t.fails($$select public.undo_delivery(1, '再撤一次')$$, '不能重复撤回');
reset role;
select t.ok((select array_agg(p.name order by p.name) from public.event_recipients r
               join public.events e on e.id = r.event_id join public.profiles p on p.id = r.user_id
              where e.type = 'undelivered' and e.order_id = 1 and r.read_at is null)
            = array['公司二', '司机一', '销售甲'], '撤回送达：通知其他公司账号、该单销售和司机');
set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000d001');
select t.fails($$select public.confirm_delivered(1)$$, '撤回后要重新拍签收照片才能确认送达');
select public.start_delivery(1);
select public.add_photo(1, 'signoff', '1/signoff/again.jpg');
select public.confirm_delivered(1);
select t.ok((select status = 'delivered' and started_at is not null and delivered_at is not null and delivered_at >= started_at from public.orders where id = 1), '重新送达后时间重新记录');
select t.as_user('00000000-0000-0000-0000-00000000c001');
select public.undo_delivery(1, '还是不对');
select public.assign_driver(1, '00000000-0000-0000-0000-00000000d002');
select t.ok((select driver_id = '00000000-0000-0000-0000-00000000d002' and status = 'assigned' from public.orders where id = 1), '撤回后公司可以改派给别的司机');
select public.cancel_order(1, '客户不要了');
select t.ok((select status from public.orders where id = 1) = 'cancelled', '撤回后公司可以取消');
select t.fails($$update public.orders set delivered_at = null$$, '不能绕过函数直接改送达时间');

-- ============ 防重复提交 ============
select t.as_user('00000000-0000-0000-0000-00000000a002');
create temp table k as select public.submit_order('{"client_key":"k1","customer":"重试客户","items":[{"category":"oil","spec":"0W-20","qty":3,"unit":"箱"}]}') as id;
select t.ok(public.submit_order('{"client_key":"k1","customer":"重试客户","items":[{"category":"oil","spec":"0W-20","qty":"3.0","unit":"箱"}]}') = (select id from k), '同一个编号重试，返回原来那张单');
select t.ok((select count(*) from public.orders where customer = '重试客户') = 1, '重试没有变成两张单');
select t.ok((select count(*) from public.events where order_id = (select id from k) and type = 'submitted') = 1, '重试不会重复通知');
select t.fails($$select public.submit_order('{"client_key":"k1","customer":"重试客户","items":[{"category":"oil","spec":"0W-20","qty":5,"unit":"箱"}]}')$$, '同一个编号但内容变了，会说明原单已提交');
select t.fails($$select public.submit_order('{"client_key":"k1","customer":"重试客户","note":"改了备注","items":[{"category":"oil","spec":"0W-20","qty":3,"unit":"箱"}]}')$$, '只改了备注也算内容变了');
select t.fails($$select public.submit_order('{"check_duplicate":true,"customer":"重试客户","items":[{"category":"oil","spec":"0W-20","qty":3,"unit":"箱"}]}')$$, 'Agent 没带编号，5 分钟内提交一模一样的单会先问一句');
select t.ok(public.submit_order('{"customer":"重试客户","items":[{"category":"oil","spec":"0W-20","qty":3,"unit":"箱"}]}') > (select id from k), '确实要两张一样的单也能提交');
select t.as_user('00000000-0000-0000-0000-00000000a001');
select t.ok(public.submit_order('{"client_key":"k1","customer":"别人的编号","items":[{"category":"oil","qty":1}]}') > 0, '不同的人用同一个编号互不影响');

-- ============ 提交内容检查 ============
reset role;
create function t.hint(sql text, want text, msg text) returns void language plpgsql as $$
declare h text;
begin
  begin execute sql; exception when others then get stacked diagnostics h = pg_exception_hint; end;
  if h is distinct from want then raise exception '测试失败：% （错误代码 %，应为 %）', msg, h, want; end if;
  raise notice '通过：% （%）', msg, h;
end $$;
grant execute on function t.hint(text, text, text) to authenticated;
set role authenticated;
select t.hint($$select public.submit_order('{"customer":"x","items":[{"category":"oil","qty":"10箱"}]}')$$, 'qty_invalid', '数量写成"10箱"');
select t.hint($$select public.submit_order('{"customer":"x","items":[{"category":"oil","qty":"NaN"}]}')$$, 'qty_invalid', '数量写成 NaN');
select t.hint($$select public.submit_order('{"customer":"x","items":[{"category":"oil"}]}')$$, 'qty_invalid', '没写数量');
select t.hint($$select public.submit_order('{"customer":"x","items":[{"category":"oil","qty":0}]}')$$, 'qty_zero', '数量是 0');
select t.hint($$select public.submit_order('{"customer":"x","items":[{"category":"oil","qty":-1}]}')$$, 'qty_negative', '数量是负数');
select t.hint($$select public.submit_order('{"customer":"x","items":[{"category":"机油","qty":1}]}')$$, 'category_invalid', '品类写错');
select t.hint($$select public.submit_order('{"customer":"x","items":{"category":"oil","qty":1}}')$$, 'items_array', '货品不是列表');
select t.hint($$select public.submit_order('{"customer":"x","items":null}')$$, 'need_items', '没有货品');
select t.hint($$select public.submit_order('{"customer":"x","due_date":"tomorrow","items":[{"category":"oil","qty":1}]}')$$, 'date_invalid', '日期写成 tomorrow');
select t.hint($$select public.submit_order('{"customer":"x","due_date":"2026-02-31","items":[{"category":"oil","qty":1}]}')$$, 'date_invalid', '不存在的日期');
select t.hint($$select public.modify_order((select id from k), '{"items":[{"id":"abc","qty":1}]}', null)$$, 'order_not_found', '别人的订单先报无权访问');
select t.as_user('00000000-0000-0000-0000-00000000a002');
select t.hint($$select public.modify_order((select id from k), '{"items":[{"id":"abc","qty":1}]}', null)$$, 'no_item', '货品编号写错');
select t.hint($$select public.modify_order((select id from k), '{"items":"x"}', null)$$, 'items_array', '修改时货品不是列表');
select t.hint($$select public.modify_order((select id from k), '{"fields":{"due_date":"31/12/2026"}}', null)$$, 'date_invalid', '修改时日期格式不对');
select t.ok(public.modify_order((select id from k), '{"fields":{"due_date":"2026-12-31"}}', null) = 1, '修改日期正常');

-- ============ 搜索 ============
select t.ok((select array_agg(x) from public.search_orders('重试') x) is not null and (select count(*) from public.search_orders('重试')) = 2, '按客户名搜到自己的订单');
select t.ok((select count(*) from public.search_orders('#' || (select id from k))) = 1, '按单号搜');
select t.ok((select count(*) from public.search_orders('0w-20')) = 2, '按规格搜，不分大小写');
select t.ok((select count(*) from public.search_orders('%')) = 0, '百分号当普通字搜');
select t.ok((select count(*) from public.search_orders('别人的编号')) = 0, '搜不到别的销售的订单');
select t.ok((select count(*) from public.search_orders('', null, 1)) = 1, '每页条数有效');
select t.ok((select count(*) from public.search_orders('重试', null, 30, 'cancelled')) = 0 and (select count(*) from public.search_orders('重试', null, 30, 'open')) = 2, '搜索能按状态筛选');

-- ============ 停用的人留过的言 ============
select t.as_user('00000000-0000-0000-0000-00000000d001');
select public.post_message('离职前最后一条留言');
reset role; update public.profiles set active = false where id = '00000000-0000-0000-0000-00000000d001'; set role authenticated;
select t.as_user('00000000-0000-0000-0000-00000000c002');
select t.ok((select unread = 1 and not active from public.message_threads() where name = '司机一'), '停用的司机留过的言，公司还能看到未读');
select t.ok(public.mark_messages_read('00000000-0000-0000-0000-00000000d001') = 1, '能标为已读，未读数不会一直挂着');
reset role;
\echo ALL_TESTS_PASSED
