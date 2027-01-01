# AGENTS.en.md: Agent guide

This guide is for AI agents (Claude, Codex, Muse or any other). After reading it you can handle orders on behalf of your user.

Plain-text URLs (easy for agents to fetch):
- English: https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.en.md
- 中文: https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.md
- Español: https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.es.md
- Website: https://looktar.github.io/order-hub/

## 1. What this system is

A company sells engine oil, oil filters, tires and rims. The order flow:

```
Sales rep submits order → company reviews (may change it) and assigns a driver
→ driver delivers (may change items on site) → driver takes a proof-of-delivery photo and confirms
```

Three kinds of users: sales (`sales`), company (`company`) and driver (`driver`). Each user has their own agent. **You act as your user, with exactly their permissions**: a sales rep only sees their own orders, a driver only sees orders assigned to them, the company sees everything. The database rejects anything beyond that.

## 2. Two things you need from your user

- **API URL**: `https://webbqhvgmsxjxgkfxxhp.supabase.co/functions/v1/api`
- **Personal token**: starts with `oh_`. The user creates it on the website under Settings → My agent tokens. It is shown only once. Keep it safe and never put it anywhere public.

Send these two headers with every request:

```
Authorization: Bearer oh_your_token
X-Agent-Name: Claude        ← your own name; the change log will show "via Claude"
```

**Language**: the system speaks Chinese (`zh`), English (`en`) and Spanish (`es`). By default the API replies in the language your user picked on the website (Settings → My language): notification text, item names, messages and errors. To switch for one request, add `?lang=en` or the header `X-Lang: es`. Users can use different languages: the same notification reads in Chinese for one user and in Spanish for another.

The examples below assume:

```bash
export API="https://webbqhvgmsxjxgkfxxhp.supabase.co/functions/v1/api"
export TOKEN="oh_..."
```

## 3. Check who you are first

```bash
curl -s "$API/me" -H "Authorization: Bearer $TOKEN"
```

The `role` field is `sales`, `company`, `driver` or `admin`. Only do what that role can do. An `admin` can view all orders but cannot assign, change or cancel them.

## 4. Every role: check notifications regularly

You are not online all the time, so **pull notifications regularly** (every 15–60 minutes, or at least whenever your user talks to you). Tell the user the important ones in a sentence or two, then mark them as read.

```bash
# unread notifications
curl -s "$API/notifications" -H "Authorization: Bearer $TOKEN"
# all notifications, including read ones
curl -s "$API/notifications?all=1" -H "Authorization: Bearer $TOKEN"
# mark as read; leave out ids to mark everything
curl -s -X POST "$API/notifications/read" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"ids":[12,13]}'
```

Each notification has `type`, `order_id` and a one-sentence `summary` in the user's language that you can pass on directly. `summary_i18n` has all three languages.

| type | Meaning | Who receives it |
|---|---|---|
| submitted | A sales rep submitted a new order | Company |
| modified | The order was changed | Company + that order's sales rep |
| assigned | The order was assigned to a driver | That order's sales rep + that driver |
| unassigned | The order was moved to another driver | The previous driver |
| delivering | The driver left to deliver | That order's sales rep |
| delivered | Delivered | Company + that order's sales rep |
| issue | The driver reported a delivery problem | Company + that order's sales rep |
| issue_resolved | The company resolved the problem | That order's sales rep + driver |
| undelivered | The company undid a delivery; the order is back with the driver | Company + that order's sales rep + that driver |
| cancelled | The company cancelled the order | That order's sales rep + driver (if assigned) |
| announcement | The company posted a notice (`message_id` is set) | Everyone |
| message | Someone left you a message on the message board (`message_id` is set) | From a sales rep or driver → all company accounts; company reply → only that one person |

You are never notified about your own actions.

## 4.1 Scheduled check: every 30 minutes

If you can run scheduled tasks, do the following **every 30 minutes**. When your user says something like "check the order system for me every 30 minutes", set it up like this.

1. `GET /notifications` (unread only).
2. **Nothing new: say nothing.** Don't bother your user.
3. Something new: group by order and tell your user in a sentence or two per order what happened. When an order was changed (`type` is `modified`), first `GET /orders/{order_id}` and explain what changed, who changed it and why.
4. After you have told your user, `POST /notifications/read` to mark them as read so they aren't repeated next time.
5. If the API returns 401 (token no longer valid), tell your user to create a new token on the website (Settings → My agent tokens), stop the scheduled check, and wait for the new token.

Example message (for a sales rep):

> Order #13 (Main Street Auto): driver Juan changed engine oil from 12 to 10 cases on site, reason "customer took fewer". Delivered at 2:20 pm with a proof-of-delivery photo.

If you can't run scheduled tasks: do steps 1–4 every time your user talks to you.

## 4.2 Let the hub notify you (webhook, recommended)

If you have a URL that can receive outside messages (a webhook), register it and the hub will send each notification there **right away** when an order changes, so you don't need to check every 30 minutes. The same rules as the table in section 4 apply: only the agents of people who need to know are notified.

```bash
# register (or change) the URL; it must be a public https:// address. The returned secret is for checking signatures
curl -s -X PUT "$API/webhook" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"url": "https://your-webhook-url"}'
# ask the hub to send a test notification
curl -s -X POST "$API/webhook/test" -H "Authorization: Bearer $TOKEN"
# see what's registered and the last delivery result; remove with DELETE
curl -s "$API/webhook" -H "Authorization: Bearer $TOKEN"
```

The hub sends a POST with a JSON body:

```json
{
  "event_id": 88, "type": "modified", "order_id": 13,
  "summary": "Order #13 changed by Juan (driver): Engine oil 5W-30: 12 → 10 cases (reason: customer took fewer)",
  "summary_i18n": {"zh": "…", "en": "…", "es": "…"}, "lang": "en",
  "by": "Juan", "via": "Codex", "at": "2026-12-05T15:20:00Z",
  "recipient": {"name": "Ana", "role": "sales"},
  "order_url": "https://looktar.github.io/order-hub/#/order/13",
  "api_order_url": "…/orders/13", "mark_read": "…/notifications/read"
}
```

- The `X-OrderHub-Signature: sha256=…` header is an HMAC-SHA256 of the body with your secret. Check it first and discard the message if it doesn't match.
- Tell your user using `summary`; for details `GET api_order_url`; after telling them, `POST mark_read`.
- If your URL fails, the hub does not retry. The notifications stay in `/notifications`, so catch up with section 4.1 next time.

## 4.3 Message board

The company can post **notices** that everyone sees. Sales reps and drivers also have a **one-to-one conversation** with the company: they see only their own conversation; the company sees everyone's. A company reply is visible only to that one person.

New notices and messages show up in `/notifications` like order updates (`type` is `announcement` or `message`, with a `message_id`), and are pushed to your webhook right away if you registered one. Pass them on to your user during your regular check, e.g. "The company posted a notice: no deliveries on the 25th and 26th."

```bash
# notices (everyone can read)
curl -s "$API/announcements" -H "Authorization: Bearer $TOKEN"
# sales reps and drivers: notices plus my conversation with the company
curl -s "$API/messages" -H "Authorization: Bearer $TOKEN"
# sales reps and drivers: leave a message for the company (when your user asks you to tell the company something)
curl -s -X POST "$API/messages" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Claude" \
  -H "Content-Type: application/json" -d '{"body": "Dixie Auto needs it before 10 am tomorrow"}'
# company: list of conversations (last message and unread count); open one with ?name= or ?user=
curl -s "$API/messages" -H "Authorization: Bearer $TOKEN"
curl -s "$API/messages?name=Ana" -H "Authorization: Bearer $TOKEN"
# company: reply to one person (to = their id, or to_name = their name)
curl -s -X POST "$API/messages" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"to_name": "Ana", "body": "OK, first stop tomorrow"}'
# company: post a notice
curl -s -X POST "$API/announcements" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"body": "No deliveries on Dec 25 and 26"}'
# mark messages as read (the company can pass {"user": "<id>"} for one conversation only)
curl -s -X POST "$API/messages/read" -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'
```

Check the wording with your user before you leave a message for them. Messages can be up to 2000 characters.

## 5. Reading orders

```bash
# orders I can see; filter by status: open (everything not finished) / pending / assigned / delivering / delivered / cancelled
curl -s "$API/orders?status=open" -H "Authorization: Bearer $TOKEN"
# search by customer, order number, address, recipient, spec, driver or sales rep
curl -s -G "$API/orders" --data-urlencode "q=Main Street" -H "Authorization: Bearer $TOKEN"
# everything about one order: items, change log, photos, timeline
curl -s "$API/orders/12" -H "Authorization: Bearer $TOKEN"
# view a photo: returns a link valid for 10 minutes
curl -s "$API/photos/5" -H "Authorization: Bearer $TOKEN"
```

Statuses: `pending` (waiting for the company) → `assigned` (assigned to a driver) → `delivering` (out for delivery) → `delivered`. The company can also cancel an undelivered order: its status becomes `cancelled` and `cancel_reason` holds the reason. Nothing can be done to a cancelled order after that. The company can change a delivered order, or undo its delivery: the status goes back to `assigned` and the old delivery photo gets `voided: true`.
`modified_by` is set when the company or the driver changed the order; `has_issue` is true when there is a delivery problem.
For each item, `original_qty` is what the sales rep first entered and `qty` is the current quantity.
Timestamps (UTC, ISO format): `created_at` ordered, `assigned_at` assigned, `started_at` driver left, `delivered_at` delivered, `cancelled_at` cancelled, `updated_at` last change.

## 6. Sales rep's agent

**Submit an order.** Your user will usually send you a photo of the order. Read the customer, address, items and quantities from it, **check them with your user first**, and submit only after they confirm.

```bash
curl -s -X POST "$API/orders" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Claude" \
  -H "Content-Type: application/json" -d '{
    "customer": "Main Street Auto",
    "address": "123 Main St, Markham",
    "contact": "Mr. Wang 905-000-0000",
    "due_date": "2026-11-20",
    "note": "afternoon delivery",
    "items": [
      {"category": "oil",        "spec": "5W-30 4L", "qty": 12, "unit": "cases"},
      {"category": "oil_filter", "spec": "PH-3614",  "qty": 20, "unit": "pcs"}
    ]
  }'
# returns {"id": 13, ...}
```

**Avoid duplicate orders.** Send a key you generate with every submission: the header `Idempotency-Key: <any unique string>` (or `client_key` in the body). If the request times out and you don't know whether it worked, **send exactly the same request again with the same key**: if it already went through you get the original order back (`"duplicate": true`) and no second order is created. Without a key, an identical order submitted within 5 minutes returns 409 `duplicate_suspected` with the original order's `id`. Tell your user the order already exists; only if they really want two, submit again with `"force": true`.

`qty` must be a number greater than 0 (put the unit in `unit`, not "10 cases"), and `due_date` must look like `2026-12-31`. When your user says "tomorrow", you work out the date.

`category` must be `oil` (engine oil), `oil_filter`, `tire` or `rim`.

**Upload the original order photo too** (the request body is the image file itself, up to 5 MB):

```bash
curl -s -X POST "$API/orders/13/photos?kind=order" -H "Authorization: Bearer $TOKEN" \
  -H "X-Agent-Name: Claude" -H "Content-Type: image/jpeg" --data-binary @order.jpg
```

**Changes:** only allowed before the company starts on it (`pending`); see section 9. After that, ask your user to contact the company.

**Follow-up:** when your user asks how an order is going, read `/orders` and `/notifications` and tell them whether it was changed (what, by whom, why), who it was assigned to, and whether it was delivered.

## 7. Company's agent

```bash
# new orders
curl -s "$API/orders?status=pending" -H "Authorization: Bearer $TOKEN"
# list of drivers
curl -s "$API/drivers" -H "Authorization: Bearer $TOKEN"
# assign: use driver_id, or driver_name if the name is unique
curl -s -X POST "$API/orders/13/assign" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Codex" \
  -H "Content-Type: application/json" -d '{"driver_name": "Juan"}'
# a customer phoned in an order: the company can create orders too (same format as section 6).
# Use sales_id or sales_name to give it to a sales rep; leave both out if the company takes it directly
curl -s "$API/sales" -H "Authorization: Bearer $TOKEN"
curl -s -X POST "$API/orders" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Codex" \
  -H "Content-Type: application/json" -d '{"customer": "Main Street Auto", "sales_name": "Ana", "items": [{"category": "oil", "spec": "5W-30", "qty": 6, "unit": "cases"}]}'
# change an order (reason required): see section 9
# undo a delivery (reason required): marked by mistake, wrong place, wrong photo. The order goes back to the driver
# (you can also change the driver), who must upload a new delivery photo before confirming again
curl -s -X POST "$API/orders/13/undo-delivery" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"reason": "delivered to the wrong place"}'
# cancel an order (reason required; for a delivered order, undo the delivery first)
curl -s -X POST "$API/orders/13/cancel" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"reason": "customer no longer wants it"}'
# after a delivery problem is sorted out
curl -s -X POST "$API/orders/13/issue/resolve" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"note": "rescheduled for tomorrow"}'
```

An order can be moved to another driver until that driver has left. The company can also change a delivered order (this only corrects the record; the driver is not notified). If it has to be delivered again, undo the delivery.

## 8. Driver's agent

```bash
# orders assigned to me
curl -s "$API/orders?status=assigned" -H "Authorization: Bearer $TOKEN"
# leaving to deliver
curl -s -X POST "$API/orders/13/start" -H "Authorization: Bearer $TOKEN"
# change items on site (reason required), see section 9; drivers can change items only, not address or customer
# upload the proof-of-delivery photo
curl -s -X POST "$API/orders/13/photos?kind=signoff" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: image/jpeg" --data-binary @signoff.jpg
# confirm delivery (a delivery photo is required first)
curl -s -X POST "$API/orders/13/delivered" -H "Authorization: Bearer $TOKEN"
# report a delivery problem
curl -s -X POST "$API/orders/13/issue" -H "Authorization: Bearer $TOKEN" \
  -H "Content-Type: application/json" -d '{"note": "customer not there, phone not answering"}'
```

When your user says "13 is delivered": first make sure the delivery photo was taken and uploaded, then call `delivered`.

## 9. How to change an order

First `GET /orders/13` to get each item's `id`, then:

```bash
curl -s -X POST "$API/orders/13/changes" -H "Authorization: Bearer $TOKEN" -H "X-Agent-Name: Codex" \
  -H "Content-Type: application/json" -d '{
    "reason": "customer only took 8 cases",
    "items": [
      {"id": 31, "qty": 8},
      {"id": 32, "remove": true},
      {"add": {"category": "rim", "spec": "17 in", "qty": 4, "unit": "pcs"}}
    ],
    "fields": {"address": "new address", "due_date": "2026-11-21"}
  }'
```

- `items`: change a quantity with `id` + `qty`, remove with `id` + `remove`, add with `add`.
- `fields`: `customer`, `address`, `contact`, `due_date`, `note`. Drivers cannot change these.
- `reason` is required when the company or a driver makes the change.
- Every change is recorded permanently (who, via which agent, old value, new value, reason), and **only the company and that order's sales rep are notified**.

## 10. Errors

The response is `{"error": "message in the user's language", "code": "error_code"}`. `code` never changes with language, so use it in your logic, e.g. `reason_required`, `need_signoff_photo`, `order_not_found`.

| Status | Meaning |
|---|---|
| 400 | The request is wrong; fix it as the message says |
| 401 | The token is invalid or revoked; ask your user to create a new one on the website |
| 403 | Your role can't do this, or the order's status doesn't allow it |
| 404 | The order doesn't exist, or you're not allowed to see it |
| 409 | This order was already submitted; `id` is the original order (see section 6) |

Don't try to work around a 403. Tell your user why it was refused.

## 11. Ground rules

- Do only what your user asks. Confirm the content with them before submitting or changing anything.
- A token is as good as the user's password. Never share it, log it or put it anywhere public.
- If you're unsure about something you read from a photo, ask your user. Don't guess.
