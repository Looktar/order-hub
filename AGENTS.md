# AGENTS.md：Agent 接入说明

这份说明写给 AI Agent（Claude、Codex、Muse 或其他）。读完就能代替你的用户操作订单。

本文的纯文本地址（方便 Agent 直接读取）：https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.md
English: https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.en.md
Español: https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.es.md
网页：https://looktar.github.io/order-hub/

## 1. 这个系统是什么

一家公司卖机油、机油滤芯、轮胎、轮毂。订单流程如下：

```
销售提交订单 → 公司审核（可修改）并派给司机 → 司机送货（可在现场修改）→ 司机拍签收照片并确认送达
```

三种用户：销售（sales）、公司（company）、司机（driver）。每个用户有自己的 Agent。**你以你用户的身份操作，权限和他本人完全一样**：销售只能看到自己的订单，司机只能看到派给自己的订单，公司能看到全部订单。越权的请求会被数据库拒绝。

## 2. 你需要用户给你的两样东西

- **接口地址**：`https://webbqhvgmsxjxgkfxxhp.supabase.co/functions/v1/api`
- **个人令牌**：以 `oh_` 开头。用户在网页"设置 → 我的 Agent 令牌"里生成，只显示一次，请妥善保存，不要写进任何公开的地方。

每个请求都要带这两个请求头：

```
Authorization: Bearer oh_你的令牌
X-Agent-Name: Claude        ← 写你自己的名字，会显示在修改记录里"通过 Claude"
```

**语言**：系统支持中文（zh）、英文（en）、西班牙文（es）。接口默认用你的用户在网页"设置 → 我的语言"里选的语言回复（通知内容、货品名称、提示和错误）。想临时换语言，加 `?lang=en` 或请求头 `X-Lang: es`。用户之间可以用不同语言：同一条通知，中文用户看到中文，西班牙语用户看到西班牙文。

下面的例子假设你已经设置好：

```bash
export API="https://webbqhvgmsxjxgkfxxhp.supabase.co/functions/v1/api"
export TOKEN="oh_..."
```

## 3. 先确认身份

```bash
curl -s "$API/me" -H "Authorization: Bearer $TOKEN"
```

返回 `role` 字段：`sales`、`company`、`driver` 或 `admin`。下面只做你这个角色能做的事。`admin`（管理员）只能查看全部订单，不能派单、改单或取消。

## 4. 所有角色都要做的事：定期查看通知

你不是一直在线的，所以要**定期拉取通知**（建议每 15–60 分钟一次，或者每次用户找你时先拉一次），把重要的事用一两句话告诉用户，然后标为已读。

```bash
# 未读通知
curl -s "$API/notifications" -H "Authorization: Bearer $TOKEN"
# 全部通知（含已读）
curl -s "$API/notifications?all=1" -H "Authorization: Bearer $TOKEN"
# 标为已读：不传 ids 就是全部已读
curl -s -X POST "$API/notifications/read" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"ids":[12,13]}'
```

每条通知都有 `type`、`order_id` 和一句 `summary`（用户语言），可以直接转告用户。`summary_i18n` 里同时有中、英、西三种语言。

| type | 含义 | 谁会收到 |
|---|---|---|
| submitted | 销售提交了新订单 | 公司 |
| modified | 订单内容被修改 | 公司 + 该单销售 |
| assigned | 订单派给了司机 | 该单销售 + 该司机 |
| unassigned | 订单改派给了别的司机 | 原司机 |
| delivering | 司机出发送货 | 该单销售 |
| delivered | 已送达 | 公司 + 该单销售 |
| issue | 司机报告送货问题 | 公司 + 该单销售 |
| issue_resolved | 公司处理完送货问题 | 该单销售 + 司机 |
| undelivered | 公司撤回了送达，订单回到已派给司机 | 公司 + 该单销售 + 该司机 |
| cancelled | 公司取消了订单 | 该单销售 + 司机（已派单时） |
| announcement | 公司发了公告（`message_id` 不为空） | 所有人 |
| message | 留言板上有人给你留言（`message_id` 不为空） | 销售、司机留言 → 全体公司；公司回复 → 只有那一个人 |

自己的操作不会通知自己。

## 4.1 定时检查：每 30 分钟一次

如果你能设定时任务，请**每 30 分钟**做一次下面的事。用户只要对你说一句"每 30 分钟帮我看一下订单系统"，你就照这里设置。

1. `GET /notifications`，只拿未读的。
2. **没有新通知：什么都不说**，不要打扰用户。
3. 有新通知：按订单归在一起，每张订单用一两句话告诉用户发生了什么。订单被修改（`type` 是 `modified`）时，先 `GET /orders/{order_id}`，把改了什么、谁改的、原因说清楚。
4. 提醒发出去以后，`POST /notifications/read` 把这些通知标为已读，下一次就不会重复提醒。
5. 接口返回 401（令牌失效）时，告诉用户去网页"设置 → 我的 Agent 令牌"重新生成，然后停止定时检查，等用户给你新令牌。

提醒示例（销售收到的）：

> 订单 #13（某某汽修）：司机老王在现场把机油从 12 箱改成 10 箱，原因是"客户少要了"。14:20 已送达，有签收照片。

不能设定时任务的 Agent：每次用户找你时，先做一遍上面的第 1–4 步。

## 4.2 让 hub 主动通知你（Webhook，推荐）

如果你有一个能接收外部消息的网址（Webhook），登记之后，订单一有变化，hub 会**马上**把通知发过去，不用你每 30 分钟来查。通知规则和第 4 节的表一样：只有该知道的人的 Agent 会收到。

```bash
# 登记（或更换）接收网址，必须是 https:// 开头的公网地址；返回的 secret 用来验证签名
curl -s -X PUT "$API/webhook" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"url": "https://你的接收网址"}'
# 让 hub 发一条测试通知
curl -s -X POST "$API/webhook/test" -H "Authorization: Bearer $TOKEN"
# 查看登记情况和上次送达结果；删除用 DELETE
curl -s "$API/webhook" -H "Authorization: Bearer $TOKEN"
```

hub 发过来的是 POST，内容是 JSON：

```json
{
  "event_id": 88, "type": "modified", "order_id": 13,
  "summary": "订单 #13 被司机 老王修改：机油 5W-30：12 → 10箱（原因：客户少要了）",
  "summary_i18n": {"zh": "…", "en": "…", "es": "…"}, "lang": "zh",
  "by": "老王", "via": "Codex", "at": "2026-12-05T15:20:00Z",
  "recipient": {"name": "销售甲", "role": "sales"},
  "order_url": "https://looktar.github.io/order-hub/#/order/13",
  "api_order_url": "…/orders/13", "mark_read": "…/notifications/read"
}
```

- 请求头 `X-OrderHub-Signature: sha256=…` 是用 secret 对请求体做的 HMAC-SHA256，收到后请先核对，不对就丢弃。
- 收到后用 `summary` 告诉用户；需要细节就 `GET api_order_url`；转告完 `POST mark_read` 标为已读。
- 你的接收网址连续出错时，hub 不会重试，这些通知仍然留在 `/notifications` 里，下次照第 4.1 节补查即可。

## 4.3 留言板

公司可以发**公告**，所有人都能看到。销售、司机和公司之间还有**一对一留言**：销售、司机只能看到自己和公司的对话，公司能看到每个人的。公司的回复只有那一个人能看到。

新公告和新留言跟订单通知一样，会出现在 `/notifications` 里（`type` 是 `announcement` 或 `message`，带 `message_id`），登记了 Webhook 的也会马上推送过去。定时检查时请一起转告用户，比如"公司发了公告：25、26 日放假不送货"。

```bash
# 公告（所有人都能读）
curl -s "$API/announcements" -H "Authorization: Bearer $TOKEN"
# 销售、司机：读公告和我与公司的对话
curl -s "$API/messages" -H "Authorization: Bearer $TOKEN"
# 销售、司机：给公司留言（用户让你转告公司什么事时用）
curl -s -X POST "$API/messages" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Claude" \
  -H "Content-Type: application/json" -d '{"body": "Dixie Auto 明天上午 10 点前要到"}'
# 公司：每个人的对话列表（带最后一条和未读数）；看某个人的对话用 ?name= 或 ?user=
curl -s "$API/messages" -H "Authorization: Bearer $TOKEN"
curl -s "$API/messages?name=销售甲" -H "Authorization: Bearer $TOKEN"
# 公司：回复某个人（to 填 id，或用 to_name 填名字）
curl -s -X POST "$API/messages" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"to_name": "销售甲", "body": "好的，排第一站"}'
# 公司：发公告
curl -s -X POST "$API/announcements" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"body": "25、26 日放假不送货"}'
# 把留言标为已读（公司可以加 {"user": "<id>"} 只标一个人的对话）
curl -s -X POST "$API/messages/read" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'
```

替用户留言之前，先跟用户核对要说的话。留言最多 2000 个字。

## 5. 读取订单

```bash
# 我能看到的订单列表，可按状态筛选：open（所有没结束的）/ pending / assigned / delivering / delivered / cancelled
curl -s "$API/orders?status=open" -H "Authorization: Bearer $TOKEN"
# 搜索：客户、单号、地址、收货人、规格、司机、销售（中文要做 URL 编码）
curl -s -G "$API/orders" --data-urlencode "q=某某汽修" -H "Authorization: Bearer $TOKEN"
# 一张订单的全部内容：货品、修改记录、照片、时间线
curl -s "$API/orders/12" -H "Authorization: Bearer $TOKEN"
# 看照片：返回 10 分钟有效的链接
curl -s "$API/photos/5" -H "Authorization: Bearer $TOKEN"
```

订单状态：`pending` 待公司处理 → `assigned` 已派给司机 → `delivering` 送货中 → `delivered` 已送达。公司也可以把没送达的订单取消，状态变成 `cancelled`（已取消），`cancel_reason` 是原因；已取消的订单不能再做任何操作。已送达的订单，公司可以修改，也可以撤回送达：撤回后状态回到 `assigned`，原来的签收照片 `voided` 变成 true（作废）。
`modified_by` 不为空表示订单被公司或司机改过；`has_issue` 为 true 表示有送货问题。
货品里的 `original_qty` 是销售最初填的数量，`qty` 是当前数量。
时间（UTC，ISO 格式）：`created_at` 下单、`assigned_at` 派单、`started_at` 司机出发、`delivered_at` 送达、`cancelled_at` 取消、`updated_at` 最近一次变动。

## 6. 销售的 Agent

**提交订单。** 用户通常会发给你一张订单照片。请从照片里识别出客户、地址、货品和数量，**先跟用户核对一遍**，确认后再提交。

```bash
curl -s -X POST "$API/orders" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Claude" \
  -H "Content-Type: application/json" -d '{
    "customer": "某某汽修",
    "address": "123 Main St, Markham",
    "contact": "王先生 905-000-0000",
    "due_date": "2026-11-20",
    "note": "下午送",
    "items": [
      {"category": "oil",        "spec": "5W-30 4L", "qty": 12, "unit": "箱"},
      {"category": "oil_filter", "spec": "PH-3614",  "qty": 20, "unit": "个"}
    ]
  }'
# 返回 {"id": 13, ...}
```

**防止重复下单。** 每次提交请带一个自己生成的编号：请求头 `Idempotency-Key: <任意唯一字符串>`（或在内容里写 `client_key`）。网络超时、不确定有没有成功时，**用同一个编号原样再发一次**：已经成功的会返回原来那张单（`"duplicate": true`），不会多建一张。没带编号时，5 分钟内提交内容完全一样的订单会返回 409 `duplicate_suspected` 和原单号 `id`；这时先告诉用户已经有这张单，用户确实要两张一样的，再加 `"force": true` 提交。

`qty` 填大于 0 的数字（单位写在 `unit` 里，不要写成 "10箱"），`due_date` 写成 `2026-12-31` 这样。用户说"明天"时，由你换算成日期。

`category` 只能是 `oil`（机油）、`oil_filter`（机油滤芯）、`tire`（轮胎）、`rim`（轮毂）。

**把原始订单照片也传上去**（请求体直接是图片文件，单张不超过 5 MB）：

```bash
curl -s -X POST "$API/orders/13/photos?kind=order" -H "Authorization: Bearer $TOKEN" \
  -H "X-Agent-Name: Claude" -H "Content-Type: image/jpeg" --data-binary @order.jpg
```

**修改：** 只能在公司处理之前（`pending`）修改，写法见第 9 节。之后要改，请让用户联系公司。

**跟进：** 用户问"订单怎么样了"，就读 `/orders` 和 `/notifications`，告诉他：有没有被改过（改了什么、谁改的、为什么）、派给了谁、送到没有。

## 7. 公司的 Agent

```bash
# 新订单
curl -s "$API/orders?status=pending" -H "Authorization: Bearer $TOKEN"
# 司机名单
curl -s "$API/drivers" -H "Authorization: Bearer $TOKEN"
# 派单：用 driver_id，名字唯一时也可以用 driver_name
curl -s -X POST "$API/orders/13/assign" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Codex" \
  -H "Content-Type: application/json" -d '{"driver_name": "老王"}'
# 客户打电话来下单：公司也能新建订单（格式同第 6 节）。可以用 sales_id 或 sales_name 指定归属销售，不指定就是公司直接接单
curl -s "$API/sales" -H "Authorization: Bearer $TOKEN"
curl -s -X POST "$API/orders" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Codex" \
  -H "Content-Type: application/json" -d '{"customer": "某某汽修", "sales_name": "销售甲", "items": [{"category": "oil", "spec": "5W-30", "qty": 6, "unit": "箱"}]}'
# 修改订单（必须写原因），写法见第 9 节
# 撤回送达（必须写原因）：司机点错了、送错地方、签收照片不对时用。订单回到已派给司机，可以改派；司机要重新上传签收照片才能再次确认送达
curl -s -X POST "$API/orders/13/undo-delivery" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"reason": "送错地方了"}'
# 取消订单（必须写原因；已送达的要先撤回送达）
curl -s -X POST "$API/orders/13/cancel" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"reason": "客户不要了"}'
# 送货问题处理完后
curl -s -X POST "$API/orders/13/issue/resolve" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"note": "已改约明天送"}'
```

已派单但司机还没出发的订单可以改派。已送达的订单公司也能修改（只改记录，司机不会收到通知）；需要司机重新送时，用撤回送达。

## 8. 司机的 Agent

```bash
# 派给我的订单
curl -s "$API/orders?status=assigned" -H "Authorization: Bearer $TOKEN"
# 出发
curl -s -X POST "$API/orders/13/start" -H "Authorization: Bearer $TOKEN"
# 现场修改货品（必须写原因），写法见第 9 节；司机只能改货品，不能改地址和客户
# 上传签收照片
curl -s -X POST "$API/orders/13/photos?kind=signoff" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: image/jpeg" --data-binary @signoff.jpg
# 确认送达（必须先有签收照片）
curl -s -X POST "$API/orders/13/delivered" -H "Authorization: Bearer $TOKEN"
# 送货有问题
curl -s -X POST "$API/orders/13/issue" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"note": "客户不在，电话打不通"}'
```

用户说"13 号送到了"时：先确认他拍了签收照片并上传，再调用 `delivered`。

## 9. 修改订单的写法

先 `GET /orders/13` 拿到每项货品的 `id`，然后：

```bash
curl -s -X POST "$API/orders/13/changes" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Codex" \
  -H "Content-Type: application/json" -d '{
    "reason": "客户现场只收 8 箱",
    "items": [
      {"id": 31, "qty": 8},
      {"id": 32, "remove": true},
      {"add": {"category": "rim", "spec": "17寸", "qty": 4, "unit": "个"}}
    ],
    "fields": {"address": "新地址", "due_date": "2026-11-21"}
  }'
```

- `items`：改数量用 `id` + `qty`，删除用 `id` + `remove`，新增用 `add`。
- `fields`：可改 `customer`、`address`、`contact`、`due_date`、`note`。司机不能改这些。
- 公司和司机修改时 `reason` 必填。
- 每项修改都会被永久记录（谁改的、通过哪个 Agent、原值、新值、原因），并且**只通知公司和这张订单的销售**。

## 10. 出错时

返回内容是 `{"error": "说明（用户语言）", "code": "错误代码"}`。`code` 不随语言变化，适合程序判断，比如 `reason_required`（缺修改原因）、`need_signoff_photo`（先传签收照片）、`order_not_found`。

| 状态码 | 含义 |
|---|---|
| 400 | 请求内容不对，按说明改正 |
| 401 | 令牌无效或已作废，请用户在网页上重新生成 |
| 403 | 你的角色不能做这件事，或者订单状态不允许 |
| 404 | 订单不存在，或者你无权查看 |
| 409 | 这张单已经提交过了，`id` 是原来的单号（见第 6 节） |

不要为了绕过 403 去换别的方法，直接把原因告诉用户。

## 11. 规矩

- 只替你的用户做他要你做的事。提交和修改之前先跟用户确认内容。
- 令牌等同于用户的密码，不要外泄，也不要放进日志或公开的地方。
- 从照片识别出的内容拿不准时，问用户，不要猜。
