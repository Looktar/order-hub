// 手机推送（Web Push）：密钥第一次用到时自动生成，存在数据库 app.config 里
import webpush from "npm:web-push@3.6.7";
import type postgres from "npm:postgres@3.4.5";
import { type Lang, pickLang, t } from "./messages.ts";

const SUBJECT = "https://looktar.github.io/order-hub/";

export type Sub = { id?: number; endpoint: string; p256dh: string; auth: string; site_url?: string };

export async function vapidKeys(sql: postgres.Sql) {
  let rows = await sql`select key, value from app.config where key in ('vapid_public', 'vapid_private')`;
  if (rows.length < 2) {
    const k = webpush.generateVAPIDKeys();
    await sql`insert into app.config (key, value) values ('vapid_public', ${k.publicKey}), ('vapid_private', ${k.privateKey})
              on conflict (key) do nothing`;
    rows = await sql`select key, value from app.config where key in ('vapid_public', 'vapid_private')`;
  }
  const m = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return { publicKey: m.vapid_public as string, privateKey: m.vapid_private as string };
}

// 记下接口函数自己的地址，数据库触发器用它来调 /push/dispatch
export async function rememberFunctionsUrl(sql: postgres.Sql, supabaseUrl: string) {
  const url = `${supabaseUrl.replace(/\/+$/, "")}/functions/v1/api`;
  await sql`insert into app.config (key, value) values ('functions_url', ${url})
            on conflict (key) do update set value = excluded.value where app.config.value <> excluded.value`;
}

export async function checkDispatchSecret(sql: postgres.Sql, given: string | null) {
  if (!given) return false;
  const r = await sql`select value from app.config where key = 'dispatch_secret'`;
  return r.length === 1 && r[0].value === given;
}

async function sendOne(sql: postgres.Sql, keys: { publicKey: string; privateKey: string }, s: Sub, payload: unknown) {
  try {
    // web-push 只负责加密和签名，发送用 fetch（Deno 里更可靠）
    const d = webpush.generateRequestDetails(
      { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
      JSON.stringify(payload),
      { vapidDetails: { subject: SUBJECT, publicKey: keys.publicKey, privateKey: keys.privateKey }, TTL: 6 * 3600, urgency: "high" },
    );
    const res = await fetch(d.endpoint, { method: d.method, headers: d.headers as Record<string, string>, body: d.body as unknown as BodyInit,
      signal: AbortSignal.timeout(10000) });
    await res.body?.cancel();
    if (!res.ok) throw Object.assign(new Error(`HTTP ${res.status}`), { statusCode: res.status });
    await sql`update public.push_subscriptions set last_ok_at = now(), failures = 0 where endpoint = ${s.endpoint}`;
    return true;
  } catch (e) {
    const code = (e as { statusCode?: number }).statusCode;
    if (code === 404 || code === 410) {
      // 设备已经取消订阅：删掉
      await sql`delete from public.push_subscriptions where endpoint = ${s.endpoint}`;
    } else {
      await sql`update public.push_subscriptions set failures = failures + 1 where endpoint = ${s.endpoint}`;
      await sql`delete from public.push_subscriptions where endpoint = ${s.endpoint} and failures >= 5`;
      console.error("push failed", code, (e as Error).message);
    }
    return false;
  }
}

// 把这些通知推给它们的接收人（只推还没读的；每个人用自己的语言）
export async function dispatch(sql: postgres.Sql, eventIds: number[]) {
  if (!eventIds.length) return { sent: 0 };
  const keys = await vapidKeys(sql);
  const rows = await sql`
    select e.order_id, e.message_id, e.type, e.summary, e.summary_i18n, p.lang,
           s.endpoint, s.p256dh, s.auth, s.site_url
      from public.event_recipients r
      join public.events e on e.id = r.event_id
      join public.profiles p on p.id = r.user_id and p.active and p.deleted_at is null
      join public.push_subscriptions s on s.user_id = r.user_id
     where r.event_id = any(${eventIds}::bigint[]) and r.read_at is null`;
  let sent = 0;
  await Promise.all(rows.map(async (r) => {
    const lang: Lang = pickLang(r.lang);
    const body = (r.summary_i18n && r.summary_i18n[lang]) || r.summary;
    const ok = await sendOne(sql, keys, r as unknown as Sub, {
      title: r.order_id ? t(lang, "push_title", { id: r.order_id })
        : t(lang, r.type === "announcement" ? "push_title_announcement" : "push_title_message"),
      body,
      url: r.order_id ? `${r.site_url || SUBJECT}#/order/${r.order_id}` : `${r.site_url || SUBJECT}#/messages`,
      tag: r.order_id ? `order-${r.order_id}` : `message-${r.message_id}`,
      type: r.type,
    });
    if (ok) sent++;
  }));
  return { sent, total: rows.length };
}

export async function sendTest(sql: postgres.Sql, userId: string, lang: Lang) {
  const keys = await vapidKeys(sql);
  const subs = await sql`select endpoint, p256dh, auth, site_url from public.push_subscriptions where user_id = ${userId}`;
  let sent = 0;
  for (const s of subs) {
    if (await sendOne(sql, keys, s as unknown as Sub, {
      title: t(lang, "push_test_title"), body: t(lang, "push_test_body"), url: `${s.site_url || SUBJECT}#/`, tag: "test",
    })) sent++;
  }
  return { sent, total: subs.length };
}

export { pickLang };
