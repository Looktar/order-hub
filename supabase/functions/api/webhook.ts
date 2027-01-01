// 主动通知各自的 Agent：把通知 POST 到用户登记的接收网址（Webhook），带 HMAC-SHA256 签名
import type postgres from "npm:postgres@3.4.5";
import { type Lang, pickLang } from "./messages.ts";

const SITE = "https://looktar.github.io/order-hub/";
const ALLOW_HTTP = Deno.env.get("ALLOW_HTTP_WEBHOOKS") === "1"; // 只在测试环境打开

// 只接受公网 https 地址（测试环境可以用 http 和内网地址）
export function validWebhookUrl(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw.trim()); } catch { return null; }
  if (raw.length > 500) return null;
  if (ALLOW_HTTP) return /^https?:$/.test(u.protocol) ? u.toString() : null;
  if (u.protocol !== "https:") return null;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) &&
    (/^(127|10|0)\./.test(host) || /^192\.168\./.test(host) || /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[01])\./.test(host) || /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host))) return null;
  // 带冒号的才是 IPv6 地址；fcm.example.com 这样的正常域名不受影响
  if (host.includes(":") && (/^::1?$/.test(host) || /^::ffff:/.test(host) || /^f[cd]/.test(host) || /^fe[89ab]/.test(host))) return null;
  return u.toString();
}

async function sign(secret: string, body: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(body));
  return "sha256=" + Array.from(new Uint8Array(sig)).map((b) => b.toString(16).padStart(2, "0")).join("");
}

export async function postWebhook(sql: postgres.Sql, w: { user_id: string; url: string; secret: string }, payload: Record<string, unknown>) {
  const body = JSON.stringify(payload);
  try {
    const res = await fetch(w.url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "User-Agent": "OrderHub-Webhook/1",
        "X-OrderHub-Event": String(payload.type ?? ""),
        "X-OrderHub-Signature": await sign(w.secret, body),
      },
      body,
      signal: AbortSignal.timeout(10000),
    });
    await res.body?.cancel();
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    await sql`update public.agent_webhooks set last_ok_at = now(), failures = 0, last_error = null where user_id = ${w.user_id}`;
    return { ok: true, status: res.status };
  } catch (e) {
    const msg = String((e as Error).message || e).slice(0, 200);
    await sql`update public.agent_webhooks set failures = failures + 1, last_error = ${msg} where user_id = ${w.user_id}`;
    return { ok: false, error: msg };
  }
}

// 把这些通知发给登记了 Webhook 的接收人（只发还没读的；每个人用自己的语言）
export async function dispatchWebhooks(sql: postgres.Sql, eventIds: number[], functionsUrl: string) {
  if (!eventIds.length) return { sent: 0, total: 0 };
  const rows = await sql`
    select e.id as event_id, e.order_id, e.message_id, e.type, e.summary, e.summary_i18n, e.via, e.created_at,
           p.lang, p.name, p.role, w.user_id, w.url, w.secret, a.name as actor_name
      from public.event_recipients r
      join public.events e on e.id = r.event_id
      join public.profiles p on p.id = r.user_id and p.active and p.deleted_at is null
      join public.agent_webhooks w on w.user_id = r.user_id
      left join public.profiles a on a.id = e.actor_id
     where r.event_id = any(${eventIds}::bigint[]) and r.read_at is null
     order by e.id`;
  let sent = 0;
  for (const r of rows) {
    const lang: Lang = pickLang(r.lang);
    const res = await postWebhook(sql, r as unknown as { user_id: string; url: string; secret: string }, {
      event_id: r.event_id,
      type: r.type,
      order_id: r.order_id,
      summary: (r.summary_i18n && r.summary_i18n[lang]) || r.summary,
      summary_i18n: r.summary_i18n,
      lang,
      by: r.actor_name, via: r.via,
      at: r.created_at,
      recipient: { name: r.name, role: r.role },
      ...(r.order_id ? {
        order_url: `${SITE}#/order/${r.order_id}`,
        api_order_url: `${functionsUrl}/orders/${r.order_id}`,
      } : {
        message_id: r.message_id,
        messages_url: `${SITE}#/messages`,
        api_messages_url: `${functionsUrl}/messages`,
      }),
      mark_read: `${functionsUrl}/notifications/read`,
    });
    if (res.ok) sent++;
  }
  return { sent, total: rows.length };
}
