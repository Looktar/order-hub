#!/usr/bin/env bash
# 端到端测试：在本地 Supabase（supabase start）上，用真实的登录、接口、照片存储走一遍完整流程。
# 需要环境变量：API_URL、ANON_KEY、SERVICE_ROLE_KEY（来自 supabase status -o env）
set -euo pipefail
FN="$API_URL/functions/v1/api"
pass=0
ok()   { echo "通过：$1"; pass=$((pass+1)); }
die()  { echo "测试失败：$1"; echo "$2"; exit 1; }
expect() { # 描述 期望值 实际值
  if [ "$2" = "$3" ]; then ok "$1"; else die "$1" "期望 [$2]，实际 [$3]"; fi
}

login() { # 邮箱 密码 → access token
  curl -sf "$API_URL/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H "Content-Type: application/json" \
    -d "{\"email\":\"$1\",\"password\":\"$2\"}" | jq -r .access_token
}
call() { # 令牌 方法 路径 [JSON]
  local tok=$1 m=$2 p=$3 b=${4:-}
  if [ -n "$b" ]; then
    curl -s -X "$m" "$FN$p" -H "Authorization: Bearer $tok" -H "X-Agent-Name: ${AGENT:-测试Agent}" -H "Content-Type: application/json" -d "$b"
  else
    curl -s -X "$m" "$FN$p" -H "Authorization: Bearer $tok" -H "X-Agent-Name: ${AGENT:-测试Agent}"
  fi
}
code() { # 只取状态码
  local tok=$1 m=$2 p=$3 b=${4:-"{}"}
  curl -s -o /dev/null -w "%{http_code}" -X "$m" "$FN$p" -H "Authorization: Bearer $tok" -H "Content-Type: application/json" -d "$b"
}

# ---------- 第一个管理员 ----------
curl -sf "$API_URL/auth/v1/admin/users" -H "apikey: $SERVICE_ROLE_KEY" -H "Authorization: Bearer $SERVICE_ROLE_KEY" \
  -H "Content-Type: application/json" -d '{"email":"boss@example.com","password":"boss-pass-1234","email_confirm":true}' > /dev/null
BOSS=$(login boss@example.com boss-pass-1234)
curl -sf "$API_URL/rest/v1/rpc/bootstrap_admin" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $BOSS" \
  -H "Content-Type: application/json" -d '{"p_name":"老板"}' > /dev/null
expect "第一个管理员设置成功" "company" "$(call "$BOSS" GET /me | jq -r .role)"

# ---------- 管理员开账号 ----------
mk() { call "$BOSS" POST /admin/users "{\"name\":\"$1\",\"role\":\"$2\",\"login\":\"$3\",\"password\":\"pass-$3\"}" | jq -r .id; }
mk 销售甲 sales sales-a > /dev/null
mk 销售乙 sales sales-b > /dev/null
mk 公司二 company office2 > /dev/null
mk 司机老王 driver wang01 > /dev/null
mk 司机老李 driver li02 > /dev/null
expect "管理员开了 5 个账号" "6" "$(call "$BOSS" GET /admin/users | jq length)"

D=users.order-hub.app
SA_W=$(login sales-a@$D pass-sales-a); SB_W=$(login sales-b@$D pass-sales-b)
C2_W=$(login office2@$D pass-office2); D1_W=$(login wang01@$D pass-wang01); D2_W=$(login li02@$D pass-li02)
expect "没有邮箱的司机用登录名也能登录" "driver" "$(call "$D1_W" GET /me | jq -r .role)"
expect "非管理员不能开账号" "403" "$(code "$SA_W" POST /admin/users '{"name":"x","role":"sales","login":"xx1","password":"12345678"}')"

# ---------- 每人生成 Agent 令牌 ----------
tok() { call "$1" POST /tokens "{\"label\":\"$2\"}" | jq -r .token; }
SA=$(tok "$SA_W" Claude); SB=$(tok "$SB_W" Muse); C1=$(tok "$BOSS" 公司Agent); C2=$(tok "$C2_W" 公司Agent2)
D1=$(tok "$D1_W" Codex); D2=$(tok "$D2_W" 其他Agent)
expect "令牌以 oh_ 开头" "oh_" "${SA:0:3}"
expect "Agent 不能用令牌再生成令牌" "403" "$(code "$SA" POST /tokens)"

# ---------- 销售甲提交订单并上传照片 ----------
AGENT=Claude
O1=$(call "$SA" POST /orders '{"customer":"客户甲汽修","address":"123 Main St, Markham","contact":"王先生 905-000-0000","due_date":"2026-11-20",
  "items":[{"category":"oil","spec":"5W-30","qty":12,"unit":"箱"},{"category":"oil_filter","spec":"PH-3614","qty":20,"unit":"个"}]}' | jq -r .id)
expect "销售甲提交订单" "1" "$O1"
printf '\xff\xd8\xff\xe0fakejpeg' > /tmp/p.jpg
PH=$(curl -s -X POST "$FN/orders/$O1/photos?kind=order" -H "Authorization: Bearer $SA" -H "Content-Type: image/jpeg" --data-binary @/tmp/p.jpg | jq -r .id)
[ "$PH" != "null" ] && ok "销售甲上传订单照片" || die "销售甲上传订单照片" "$PH"
URL=$(call "$SA" GET "/photos/$PH" | jq -r .url)
# 本地测试时接口内部看到的地址是 kong:8000，换成外部地址；线上没有这个问题
URL=$(echo "$URL" | sed -E "s#^https?://(kong|supabase_kong[^/]*)(:8000)?#$API_URL#")
expect "销售甲能打开自己的照片" "200" "$(curl -s -o /dev/null -w '%{http_code}' "$URL")"
O2=$(call "$SB" POST /orders '{"customer":"客户乙","items":[{"category":"tire","spec":"225/65R17","qty":4,"unit":"条"}]}' | jq -r .id)

# ---------- 隔离 ----------
expect "销售乙读不到订单 1" "404" "$(code "$SB" GET /orders/$O1)"
expect "销售乙打不开订单 1 的照片" "404" "$(code "$SB" GET /photos/$PH)"
expect "销售乙列表只有自己的订单" "$O2" "$(call "$SB" GET /orders | jq -r '[.[].id] | join(",")')"
expect "错误令牌被拒绝" "401" "$(code oh_wrong GET /orders)"
expect "不带令牌被拒绝" "401" "$(curl -s -o /dev/null -w '%{http_code}' "$FN/orders")"
notok() { if [ "$2" != "200" ]; then ok "$1（$2）"; else die "$1" "返回了 200"; fi; }
notok "匿名直接读数据库被拒绝" "$(curl -s -o /dev/null -w '%{http_code}' "$API_URL/rest/v1/orders" -H "apikey: $ANON_KEY")"
PHPATH=$(call "$SA" GET /orders/$O1 | jq -r '.photos[0].path')
notok "匿名直接读照片被拒绝" "$(curl -s -o /dev/null -w '%{http_code}' "$API_URL/storage/v1/object/authenticated/photos/$PHPATH" -H "apikey: $ANON_KEY")"
SB_JWT_CODE=$(curl -s -o /dev/null -w '%{http_code}' "$API_URL/storage/v1/object/authenticated/photos/$PHPATH" -H "apikey: $ANON_KEY" -H "Authorization: Bearer $SB_W")
notok "销售乙用自己的登录直接读订单 1 的照片被拒绝" "$SB_JWT_CODE"

# ---------- 公司派单、修改 ----------
AGENT=公司Agent
expect "公司收到新订单通知" "2" "$(call "$C1" GET /notifications | jq '[.[] | select(.type=="submitted")] | length')"
call "$C1" POST /orders/$O1/assign '{"driver_name":"司机老王"}' > /dev/null
call "$C1" POST /orders/$O2/assign '{"driver_name":"司机老李"}' > /dev/null
expect "中文 Agent 名字不乱码" "公司Agent" "$(call "$SA" GET /orders/$O1 | jq -r '.timeline[] | select(.type=="assigned") | .via')"
expect "派单后销售甲不能再改" "403" "$(code "$SA" POST /orders/$O1/changes '{"fields":{"note":"x"}}')"
for t in "$SA" "$SB" "$C1" "$C2" "$D1" "$D2"; do call "$t" POST /notifications/read '{}' > /dev/null; done

ITEM_OIL=$(call "$C1" GET /orders/$O1 | jq -r '.items[] | select(.category=="oil") | .id')
expect "公司改单不写原因被拒" "400" "$(code "$C1" POST /orders/$O1/changes "{\"items\":[{\"id\":$ITEM_OIL,\"qty\":10}]}")"
call "$C1" POST /orders/$O1/changes "{\"reason\":\"库存不足\",\"items\":[{\"id\":$ITEM_OIL,\"qty\":10}]}" > /dev/null
n_mod() { call "$1" GET /notifications | jq "[.[] | select(.type==\"modified\" and .order_id==$O1)] | length"; }
expect "公司改单：销售甲收到" "1" "$(n_mod "$SA")"
expect "公司改单：公司二收到" "1" "$(n_mod "$C2")"
expect "公司改单：操作人自己不收" "0" "$(n_mod "$C1")"
expect "公司改单：销售乙收不到" "0" "$(n_mod "$SB")"
expect "公司改单：司机老王收不到" "0" "$(n_mod "$D1")"
expect "公司改单：司机老李收不到" "0" "$(n_mod "$D2")"
for t in "$SA" "$C1" "$C2"; do call "$t" POST /notifications/read '{}' > /dev/null; done

# ---------- 司机送货、现场改单 ----------
AGENT=Codex
expect "司机老李读不到订单 1" "404" "$(code "$D2" GET /orders/$O1)"
expect "司机老王看到最新数量 10" "10" "$(call "$D1" GET /orders/$O1 | jq -r ".items[] | select(.id==$ITEM_OIL) | .qty")"
call "$D1" POST /orders/$O1/start > /dev/null
expect "司机不能改送货地址" "403" "$(code "$D1" POST /orders/$O1/changes '{"reason":"x","fields":{"address":"别处"}}')"
call "$D1" POST /orders/$O1/changes "{\"reason\":\"客户现场只收 8 箱\",\"items\":[{\"id\":$ITEM_OIL,\"qty\":8}]}" > /dev/null
expect "司机改单：销售甲收到" "1" "$(n_mod "$SA")"
expect "司机改单：公司一收到" "1" "$(n_mod "$C1")"
expect "司机改单：公司二收到" "1" "$(n_mod "$C2")"
expect "司机改单：销售乙收不到" "0" "$(n_mod "$SB")"
expect "司机改单：司机老李收不到" "0" "$(n_mod "$D2")"
CH=$(call "$SA" GET /orders/$O1 | jq -r '.changes[-1] | "\(.old)→\(.new)|\(.reason)|\(.via)|\(.role)"')
expect "修改记录有原值、新值、原因、经由" "10箱→8箱|客户现场只收 8 箱|Codex|driver" "$CH"

expect "没有签收照片不能确认送达" "400" "$(code "$D1" POST /orders/$O1/delivered)"
expect "司机老李不能给订单 1 传签收照片" "403" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$FN/orders/$O1/photos?kind=signoff" -H "Authorization: Bearer $D2" -H "Content-Type: image/jpeg" --data-binary @/tmp/p.jpg)"
curl -sf -X POST "$FN/orders/$O1/photos?kind=signoff" -H "Authorization: Bearer $D1" -H "Content-Type: image/jpeg" --data-binary @/tmp/p.jpg > /dev/null
call "$D1" POST /orders/$O1/delivered > /dev/null
expect "订单 1 已送达" "delivered" "$(call "$SA" GET /orders/$O1 | jq -r .status)"
expect "销售甲收到已送达通知" "1" "$(call "$SA" GET /notifications | jq '[.[] | select(.type=="delivered")] | length')"
expect "已送达后销售和司机不能改" "403 403" "$(code "$SA" POST /orders/$O1/changes "{\"reason\":\"x\",\"items\":[{\"id\":$ITEM_OIL,\"qty\":1}]}") $(code "$D1" POST /orders/$O1/changes "{\"reason\":\"x\",\"items\":[{\"id\":$ITEM_OIL,\"qty\":1}]}")"

# ---------- 公司修改已送达的订单、撤回送达 ----------
AGENT=公司Agent
for t in "$SA" "$C2" "$D1"; do call "$t" POST /notifications/read '{}' > /dev/null; done
call "$C1" POST /orders/$O1/changes "{\"reason\":\"司机报错数量\",\"items\":[{\"id\":$ITEM_OIL,\"qty\":7}]}" > /dev/null
expect "公司能改已送达的订单，状态不变" "delivered 7" "$(call "$C1" GET /orders/$O1 | jq -r "\"\(.status) \(.items[] | select(.id==$ITEM_OIL) | .qty)\"")"
expect "改已送达的订单：销售甲收到，司机收不到" "1 0" "$(n_mod "$SA") $(n_mod "$D1")"
expect "撤回送达不写原因被拒" "undo_reason_required" "$(call "$C1" POST /orders/$O1/undo-delivery '{}' | jq -r .code)"
expect "司机不能撤回送达" "403" "$(code "$D1" POST /orders/$O1/undo-delivery '{"reason":"x"}')"
expect "公司撤回送达" "200" "$(code "$C1" POST /orders/$O1/undo-delivery '{"reason":"送错地方了"}')"
expect "撤回后回到已派给司机，旧签收照片作废" "assigned null true" "$(call "$C1" GET /orders/$O1 | jq -r '"\(.status) \(.delivered_at) \([.photos[] | select(.kind=="signoff")][0].voided)"')"
n_undo() { call "$1" GET /notifications | jq "[.[] | select(.type==\"undelivered\" and .order_id==$O1)] | length"; }
expect "撤回通知：销售甲、公司二、司机老王收到，别人收不到" "1 1 1 0 0" "$(n_undo "$SA") $(n_undo "$C2") $(n_undo "$D1") $(n_undo "$SB") $(n_undo "$D2")"
AGENT=Codex
expect "撤回后没有新签收照片不能送达" "need_signoff_photo" "$(call "$D1" POST /orders/$O1/delivered | jq -r .code)"
call "$D1" POST /orders/$O1/start > /dev/null
curl -sf -X POST "$FN/orders/$O1/photos?kind=signoff" -H "Authorization: Bearer $D1" -H "Content-Type: image/jpeg" --data-binary @/tmp/p.jpg > /dev/null
call "$D1" POST /orders/$O1/delivered > /dev/null
expect "重新送达" "delivered" "$(call "$SA" GET /orders/$O1 | jq -r .status)"

# ---------- 防重复提交、内容检查、搜索 ----------
AGENT=Muse
DUP='{"customer":"重试客户","items":[{"category":"oil","spec":"0W-20","qty":3,"unit":"箱"}]}'
K1=$(call "$SB" POST /orders "$DUP" | jq -r .id)
expect "5 分钟内再提交一样的单：不建单，告诉原单号" "duplicate_suspected $K1" "$(call "$SB" POST /orders "$DUP" | jq -r '"\(.code) \(.id)"')"
idem() { curl -s -X POST "$FN/orders" -H "Authorization: Bearer $SB" -H "Content-Type: application/json" -H "Idempotency-Key: retry-1" -d "$1"; }
K2=$(idem '{"customer":"带编号","items":[{"category":"oil","qty":1}]}' | jq -r .id)
expect "带编号重试：返回同一张单" "$K2 true" "$(idem '{"customer":"带编号","items":[{"category":"oil","qty":1}]}' | jq -r '"\(.id) \(.duplicate)"')"
expect "带编号但内容变了" "duplicate_changed" "$(idem '{"customer":"带编号","items":[{"category":"oil","qty":9}]}' | jq -r .code)"
bad() { call "$SB" POST /orders "$1" | jq -r .code; }
expect "数量写成 10箱" "qty_invalid" "$(bad '{"customer":"x","items":[{"category":"oil","qty":"10箱"}]}')"
expect "品类写错" "category_invalid" "$(bad '{"customer":"x","items":[{"category":"机油","qty":1}]}')"
expect "日期写成 tomorrow" "date_invalid" "$(bad '{"customer":"x","due_date":"tomorrow","items":[{"category":"oil","qty":1}]}')"
expect "货品不是列表" "items_array" "$(bad '{"customer":"x","items":"机油"}')"
expect "请求内容不是对象" "bad_json" "$(bad '[]')"
expect "状态写错" "status_invalid" "$(call "$SB" GET '/orders?status=foo' | jq -r .code)"
expect "按规格搜" "$K1" "$(call "$SB" GET '/orders?q=0w-20&status=open' | jq -r '[.[].id] | join(",")')"
expect "搜不到别人的单" "0" "$(call "$SB" GET '/orders?q=PH-3614' | jq length)"
for k in $K1 $K2; do call "$C1" POST /orders/$k/cancel '{"reason":"测试单"}' > /dev/null; done
expect "网页保存接收网址用的 PUT 允许跨域" "true" "$(curl -s -i -X OPTIONS "$FN/webhook" -H 'Origin: https://looktar.github.io' -H 'Access-Control-Request-Method: PUT' -H 'Access-Control-Request-Headers: authorization,content-type,x-lang' | grep -i 'access-control-allow-methods' | grep -q PUT && echo true)"

# ---------- 取消订单 ----------
AGENT=公司Agent
O3=$(call "$SB" POST /orders '{"customer":"要取消的客户","items":[{"category":"oil","qty":2,"unit":"箱"}]}' | jq -r .id)
call "$C1" POST /orders/$O3/assign '{"driver_name":"司机老李"}' > /dev/null
call "$SB" POST /notifications/read '{}' > /dev/null; call "$D2" POST /notifications/read '{}' > /dev/null
expect "司机不能取消订单" "403" "$(code "$D2" POST /orders/$O3/cancel '{"reason":"x"}')"
expect "取消不写原因被拒" "400" "$(code "$C1" POST /orders/$O3/cancel '{}')"
call "$C1" POST /orders/$O3/cancel '{"reason":"客户不要了"}' > /dev/null
expect "订单变为已取消" "cancelled" "$(call "$SB" GET /orders/$O3 | jq -r .status)"
expect "销售收到取消通知" "1" "$(call "$SB" GET /notifications | jq '[.[] | select(.type=="cancelled")] | length')"
expect "司机收到取消通知" "1" "$(call "$D2" GET /notifications | jq '[.[] | select(.type=="cancelled")] | length')"
expect "销售甲收不到别人订单的取消通知" "0" "$(call "$SA" GET /notifications | jq '[.[] | select(.type=="cancelled")] | length')"
expect "取消后司机不能出发" "400" "$(code "$D2" POST /orders/$O3/start)"
expect "取消后的报错代码" "order_cancelled" "$(call "$D2" POST /orders/$O3/start | jq -r .code)"
expect "已送达的订单不能取消" "400" "$(code "$C1" POST /orders/$O1/cancel '{"reason":"x"}')"

# ---------- 公司接电话下单 ----------
AGENT=公司Agent
for t in "$SA" "$C2"; do call "$t" POST /notifications/read '{}' > /dev/null; done
P1=$(call "$C1" POST /orders '{"customer":"电话客户甲","sales_name":"销售甲","items":[{"category":"oil","qty":6,"unit":"箱"}]}' | jq -r .id)
P2=$(call "$C1" POST /orders '{"customer":"电话客户乙","items":[{"category":"tire","qty":4,"unit":"条"}]}' | jq -r .id)
expect "公司能替销售下单" "销售甲" "$(call "$C1" GET /orders/$P1 | jq -r .sales.name)"
expect "订单记下录单人" "老板" "$(call "$C1" GET /orders/$P1 | jq -r .created_by.name)"
expect "公司直接接的单没有归属销售" "null" "$(call "$C1" GET /orders/$P2 | jq -r .sales)"
expect "归属销售收到新订单通知" "1" "$(call "$SA" GET /notifications | jq "[.[] | select(.type==\"submitted\" and .order_id==$P1)] | length")"
expect "公司直接接的单不通知销售" "0" "$(call "$SA" GET /notifications | jq "[.[] | select(.order_id==$P2)] | length")"
expect "其他公司账号收到两张新单" "2" "$(call "$C2" GET /notifications | jq "[.[] | select(.type==\"submitted\" and (.order_id==$P1 or .order_id==$P2))] | length")"
expect "销售名字不对时提示" "400" "$(code "$C1" POST /orders '{"customer":"x","sales_name":"不存在","items":[{"category":"oil","qty":1}]}')"
expect "司机不能下单" "403" "$(code "$D2" POST /orders '{"customer":"x","items":[{"category":"oil","qty":1}]}')"
expect "销售名单接口" "true" "$(call "$C1" GET /sales | jq 'map(.name) | index("销售甲") != null')"

# ---------- 留言板 ----------
for t in "$SA" "$SB" "$C2" "$D1"; do call "$t" POST /notifications/read '{}' > /dev/null; done
AGENT=公司Agent
expect "公司发公告" "201" "$(code "$C1" POST /announcements '{"body":"25、26 日放假不送货"}')"
expect "销售不能发公告" "403" "$(code "$SA" POST /announcements '{"body":"x"}')"
AGENT=Claude
expect "销售甲给公司留言" "201" "$(code "$SA" POST /messages '{"body":"Dixie 明天上午 10 点前要到"}')"
expect "空留言不行" "400" "$(code "$SA" POST /messages '{"body":"  "}')"
AGENT=Codex
expect "司机老王给公司留言" "201" "$(code "$D1" POST /messages '{"body":"Woodbine 那家下午 3 点关门"}')"
AGENT=公司Agent2
expect "公司二按名字回复销售甲" "201" "$(code "$C2" POST /messages '{"to_name":"销售甲","body":"好的，排第一站"}')"
expect "公司回复要写给谁" "400" "$(code "$C2" POST /messages '{"body":"没写给谁"}')"
expect "销售甲看到公告" "1" "$(call "$SA" GET /messages | jq '.announcements | length')"
expect "销售甲看到自己和公司的两条留言" "2" "$(call "$SA" GET /messages | jq '.messages | length')"
expect "销售乙看不到销售甲的留言" "0" "$(call "$SB" GET /messages | jq '.messages | length')"
expect "司机老王看不到销售甲的留言" "1" "$(call "$D1" GET /messages | jq '.messages | length')"
expect "公司看到每个人的对话" "true" "$(call "$C1" GET /messages | jq '[.threads[] | select(.name=="销售甲" or .name=="司机老王") | select(.last_body != null)] | length == 2')"
expect "公司按名字看销售甲的对话" "2" "$(call "$C1" GET "/messages?name=$(jq -rn --arg n 销售甲 '$n|@uri')" | jq '.messages | length')"
expect "留言记下是通过哪个 Agent" "Claude" "$(call "$C1" GET "/messages?name=$(jq -rn --arg n 销售甲 '$n|@uri')" | jq -r '.messages[0].via')"
expect "销售甲的通知里有公告和公司回复" "2" "$(call "$SA" GET /notifications | jq '[.[] | select(.message_id != null)] | length')"
expect "销售乙只收到公告通知" "1" "$(call "$SB" GET /notifications | jq '[.[] | select(.message_id != null)] | length')"
expect "公司二收到销售甲和司机的留言通知" "2" "$(call "$C2" GET /notifications | jq '[.[] | select(.type == "message")] | length')"
expect "公司二收到公告通知" "1" "$(call "$C2" GET /notifications | jq '[.[] | select(.type == "announcement")] | length')"
expect "留言标为已读" "2" "$(call "$SA" POST /messages/read '{}' | jq .marked)"

# ---------- hub 主动通知各自的 Agent（Webhook） ----------
if [ -n "${HOOK_BASE:-}" ]; then
  reg() { local sec; sec=$(call "$1" PUT /webhook "{\"url\":\"$HOOK_BASE/hook/$2\"}" | jq -r .secret); printf %s "$sec" > /tmp/webhook-secrets/$2; }
  reg "$SA" sales-a; reg "$SB" sales-b; reg "$C2" office2; reg "$D2" li02
  expect "不是 https 的公网地址会被拒绝（测试环境放开了 http，这里测格式）" "400" "$(code "$SA" PUT /webhook '{"url":"ftp://x"}')"
  expect "Webhook 测试通知送达" "true" "$(call "$SA" POST /webhook/test | jq -r .ok)"
  : > /tmp/webhooks.jsonl
  AGENT=Claude
  O4=$(call "$SA" POST /orders '{"customer":"Webhook 客户","items":[{"category":"oil","qty":5,"unit":"箱"}]}' | jq -r .id)
  AGENT=公司Agent
  call "$C1" POST /orders/$O4/assign '{"driver_name":"司机老李"}' > /dev/null
  W_ITEM=$(call "$C1" GET /orders/$O4 | jq -r '.items[0].id')
  call "$C1" POST /orders/$O4/changes "{\"reason\":\"库存不足\",\"items\":[{\"id\":$W_ITEM,\"qty\":4}]}" > /dev/null
  hooks() { jq -s "[.[] | select(.to==\"$1\" and .body.order_id==$O4 and .event==\"$2\")] | length" /tmp/webhooks.jsonl; }
  for i in $(seq 1 20); do [ "$(hooks sales-a modified)" -ge 1 ] && [ "$(hooks office2 modified)" -ge 1 ] && break; sleep 1; done
  expect "Webhook：公司二的 Agent 收到新订单" "1" "$(hooks office2 submitted)"
  expect "Webhook：销售甲的 Agent 收到派单" "1" "$(hooks sales-a assigned)"
  expect "Webhook：销售甲的 Agent 收到改单" "1" "$(hooks sales-a modified)"
  expect "Webhook：公司二的 Agent 收到改单" "1" "$(hooks office2 modified)"
  expect "Webhook：司机老李的 Agent 收到派单" "1" "$(hooks li02 assigned)"
  expect "Webhook：司机老李的 Agent 收不到改单（通知规则不变）" "0" "$(hooks li02 modified)"
  expect "Webhook：销售乙的 Agent 收不到别人订单的任何消息" "0" "$(jq -s "[.[] | select(.to==\"sales-b\" and .body.order_id==$O4)] | length" /tmp/webhooks.jsonl)"
  expect "Webhook：所有消息签名都正确" "0" "$(jq -s '[.[] | select(.signature_ok != true)] | length' /tmp/webhooks.jsonl)"
  expect "Webhook：改单通知里带原因" "true" "$(jq -s "[.[] | select(.to==\"sales-a\" and .event==\"modified\")][0].body.summary | contains(\"库存不足\")" /tmp/webhooks.jsonl)"
  expect "Webhook：登记情况里有上次送达时间" "true" "$(call "$SA" GET /webhook | jq '.last_ok_at != null')"
  AGENT=公司Agent
  call "$C1" POST /announcements '{"body":"Webhook 公告测试"}' > /dev/null
  call "$C1" POST /messages '{"to_name":"销售甲","body":"Webhook 私信测试"}' > /dev/null
  mhooks() { jq -s "[.[] | select(.to==\"$1\" and .event==\"$2\" and .body.message_id != null)] | length" /tmp/webhooks.jsonl; }
  for i in $(seq 1 20); do [ "$(mhooks sales-a message)" -ge 1 ] && [ "$(mhooks li02 announcement)" -ge 1 ] && break; sleep 1; done
  expect "Webhook：公告推给所有人的 Agent" "true" "$([ "$(mhooks sales-a announcement)" -ge 1 ] && [ "$(mhooks sales-b announcement)" -ge 1 ] && [ "$(mhooks li02 announcement)" -ge 1 ] && echo true)"
  expect "Webhook：公司的回复只推给销售甲" "1" "$(jq -s '[.[] | select(.event=="message" and .body.message_id != null and (.body.summary | contains("Webhook 私信测试")))] | length' /tmp/webhooks.jsonl)"
  expect "Webhook：留言通知带留言地址" "true" "$(jq -s '[.[] | select(.to=="sales-a" and .event=="message")][0].body.api_messages_url | endswith("/messages")' /tmp/webhooks.jsonl)"
  expect "Webhook：删除接收网址" "200" "$(code "$SB" DELETE /webhook)"
else
  echo "（没有 HOOK_BASE，跳过 Webhook 测试）"
fi

# ---------- 管理员：改角色、删账号 ----------
mk 临时司机 driver temp01 > /dev/null
TMP=$(call "$BOSS" GET /admin/users | jq -r '.[] | select(.login=="temp01") | .id')
expect "管理员把临时司机改成销售" "200" "$(code "$BOSS" PATCH /admin/users/$TMP '{"role":"sales"}')"
expect "角色已改" "sales" "$(call "$BOSS" GET /admin/users | jq -r '.[] | select(.login=="temp01") | .role')"
expect "不能把角色改成不存在的" "400" "$(code "$BOSS" PATCH /admin/users/$TMP '{"role":"boss"}')"
expect "管理员不能删自己" "400" "$(code "$BOSS" DELETE /admin/users/$(call "$BOSS" GET /me | jq -r .id))"
expect "没有订单记录的账号整个删掉" "full" "$(call "$BOSS" DELETE /admin/users/$TMP | jq -r .deleted)"
expect "删掉后列表里没有了" "0" "$(call "$BOSS" GET /admin/users | jq '[.[] | select(.login=="temp01")] | length')"
expect "删掉的账号不能登录" "null" "$(curl -s "$API_URL/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H "Content-Type: application/json" -d "{\"email\":\"temp01@$D\",\"password\":\"pass-temp01\"}" | jq -r .access_token)"
U_SB=$(call "$BOSS" GET /admin/users | jq -r '.[] | select(.login=="sales-b") | .id')
expect "有订单记录的账号只删登录" "login_only" "$(call "$BOSS" DELETE /admin/users/$U_SB | jq -r .deleted)"
expect "被删的销售乙不能再登录" "null" "$(curl -s "$API_URL/auth/v1/token?grant_type=password" -H "apikey: $ANON_KEY" -H "Content-Type: application/json" -d "{\"email\":\"sales-b@$D\",\"password\":\"pass-sales-b\"}" | jq -r .access_token)"
expect "被删的销售乙的 Agent 令牌失效" "401" "$(code "$SB" GET /orders)"
expect "订单历史里还保留销售乙的名字" "销售乙" "$(call "$C1" GET /orders/$O2 | jq -r .sales.name)"
expect "登录名空出来可以重新用" "201" "$(curl -s -o /dev/null -w '%{http_code}' -X POST "$FN/admin/users" -H "Authorization: Bearer $BOSS" -H "Content-Type: application/json" -d '{"name":"新销售乙","role":"sales","login":"sales-b","password":"pass-sales-b"}')"
mk 管理员二 admin admin02 > /dev/null
A2_W=$(login admin02@$D pass-admin02); A2=$(tok "$A2_W" 管理员Agent)
expect "管理员角色能看全部订单" "true" "$(call "$A2" GET /orders | jq 'length >= 3')"
expect "管理员角色不能派单" "403" "$(code "$A2" POST /orders/$O1/assign '{"driver_name":"司机老李"}')"
expect "管理员角色能管理账号" "200" "$(code "$A2_W" GET /admin/users)"
U_A2=$(call "$BOSS" GET /admin/users | jq -r '.[] | select(.login=="admin02") | .id')
U_BOSS=$(call "$BOSS" GET /me | jq -r .id)
expect "管理员二能把老板的管理权限关掉（还有管理员二在）" "200" "$(code "$A2_W" PATCH /admin/users/$U_BOSS '{"is_admin":false}')"
expect "管理员不能取消自己的管理员身份" "400" "$(code "$A2_W" PATCH /admin/users/$U_A2 '{"role":"sales"}')"
expect "把老板的管理权限恢复" "200" "$(code "$A2_W" PATCH /admin/users/$U_BOSS '{"is_admin":true}')"

# ---------- 令牌作废 ----------
U_D1=$(call "$BOSS" GET /admin/users | jq -r '.[] | select(.login=="wang01") | .id')
call "$BOSS" POST /admin/users/$U_D1/tokens/reset > /dev/null
expect "管理员作废令牌后立刻失效" "401" "$(code "$D1" GET /orders)"

echo "共 $pass 项通过"
echo E2E_API_PASSED
