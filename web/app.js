// 订单协作 · 网页端
// 读数据直接走 Supabase（受数据库行级权限限制），写操作全部调用数据库函数；
// 只有管理员功能和 Agent 令牌走接口函数。页面内容一律用 textContent 写入，不拼接 HTML。
// 文字都在 i18n.js 里，支持中文、English、Español。
import { createClient } from "https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2.45.4/+esm";
import { LANGS, detectLang, errText, getLang, locale, savedLang, setLang, t } from "./i18n.js";

const CFG = window.ORDER_HUB_CONFIG || {};
const app = document.getElementById("app");
setLang(detectLang(null));
if (!CFG.supabaseUrl || !CFG.supabaseAnonKey) {
  app.textContent = t("missing_config");
  throw new Error("missing config");
}
const sb = createClient(CFG.supabaseUrl, CFG.supabaseAnonKey);
const API = `${CFG.supabaseUrl}/functions/v1/api`;
const LOGIN_DOMAIN = CFG.loginDomain || "users.order-hub.app";
const DOCS = {
  zh: "https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.md",
  en: "https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.en.md",
  es: "https://raw.githubusercontent.com/Looktar/order-hub/main/AGENTS.es.md",
};

const STATUS_ORDER = ["pending", "assigned", "delivering", "delivered"];
const OPEN = ["pending", "assigned", "delivering"];
const CATS = ["oil", "oil_filter", "tire", "rim"];
const ROLES = ["sales", "company", "driver", "admin"];
const isAdmin = () => !!me && (me.is_admin || me.role === "admin");
const statusLabel = (s) => t(`st_${s}`);
const catLabel = (c) => t(`cat_${c}`);
const roleLabel = (r) => t(`role_${r}`);
const defaultUnit = (c) => t(`unit_${c}`);

let me = null;          // 当前用户资料
let unread = 0;        // 没读的订单通知
let unreadMsg = 0;     // 没读的留言和公告
let pollTimer = null;
let routeSeq = 0;      // 每次换页加一；慢的旧页面回来时发现号变了就作废，不会盖掉新页面
let loadedAt = 0;      // 当前页面数据是什么时候取的
let pickerOpen = false; // 正在选照片或拍照，这时不自动刷新

// ------------------------------------------------------------------ 小工具
function h(tag, attrs = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (v === false || v == null) continue;
    if (k === "class") el.className = v;
    else if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "value") el.value = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const icon = (d, size = 18) => {
  const s = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  s.setAttribute("width", size); s.setAttribute("height", size); s.setAttribute("viewBox", "0 0 24 24");
  s.setAttribute("fill", "none"); s.setAttribute("stroke", "currentColor"); s.setAttribute("stroke-width", "2");
  s.setAttribute("stroke-linecap", "round"); s.setAttribute("stroke-linejoin", "round"); s.setAttribute("aria-hidden", "true");
  for (const part of d.split("|")) {
    const p = document.createElementNS("http://www.w3.org/2000/svg", "path"); p.setAttribute("d", part); s.append(p);
  }
  return s;
};
const I = {
  back: "M15 18l-6-6 6-6", plus: "M12 5v14M5 12h14", bell: "M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9|M10 21h4",
  cam: "M4 8h3l2-3h6l2 3h3v11H4z|M12 16.5a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z", gear: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z|M19 12a7 7 0 0 0-.1-1.2l2-1.6-2-3.4-2.4 1a7 7 0 0 0-2-1.2L14 3h-4l-.5 2.6a7 7 0 0 0-2 1.2l-2.4-1-2 3.4 2 1.6A7 7 0 0 0 5 12c0 .4 0 .8.1 1.2l-2 1.6 2 3.4 2.4-1a7 7 0 0 0 2 1.2L10 21h4l.5-2.6a7 7 0 0 0 2-1.2l2.4 1 2-3.4-2-1.6c.1-.4.1-.8.1-1.2z",
  check: "M5 12.5l4.5 4.5L19 7", logo: "M3 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0|M10 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0|M17 12a2 2 0 1 0 4 0a2 2 0 1 0-4 0|M7 12h3M14 12h3",
  people: "M16 19v-1a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v1|M9 10a3 3 0 1 0 0-6 3 3 0 0 0 0 6z|M22 19v-1a4 4 0 0 0-3-3.9|M16 4.1a3 3 0 0 1 0 5.8",
  chat: "M4 5h16v11H9l-5 4z", megaphone: "M3 10v4h3l6 4V6l-6 4z|M16 9a4 4 0 0 1 0 6",
  globe: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18z|M3 12h18|M12 3a14 14 0 0 1 0 18|M12 3a14 14 0 0 0 0 18",
};
const fmtQty = (q) => String(Number(q));
const qu = (q, unit) => `${fmtQty(q)}${/^[A-Za-zÀ-ÿ]/.test(unit || "") ? " " : ""}${unit || ""}`;
const fmtTime = (ts) => {
  if (!ts) return "";
  const d = new Date(ts), now = new Date();
  const hm = d.toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  if (d.toDateString() === now.toDateString()) return t("today_at", { t: hm });
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (d.toDateString() === y.toDateString()) return t("yesterday_at", { t: hm });
  return `${d.toLocaleDateString(locale(), { month: "short", day: "numeric" })} ${hm}`;
};
const fmtClock = (ts) => (ts ? new Date(ts).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" }) : "");
const fmtFull = (ts) => (ts ? new Date(ts).toLocaleString(locale(), { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }) : "");
const timeEl = (ts, text) => h("time", { datetime: ts, title: fmtFull(ts) }, text ?? fmtTime(ts));
const viaText = (v) => (!v || v === "本人" ? t("self") : t("via_agent", { a: v }));
const today = () => new Date().toLocaleDateString("sv-SE");
const listJoin = (arr) => arr.join(getLang() === "zh" ? "、" : ", ");
const dot = (arr) => arr.filter(Boolean).join(" · ");
// 本机的小存储（隐私模式下可能不能用，出错就当没有）
const store = {
  get(k) { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* 存不了就算了 */ } },
  del(k) { try { localStorage.removeItem(k); } catch { /* 忽略 */ } },
};
const draftKey = () => `draft:${me?.id}`;
// 要求送达日期离今天几天：负数是逾期
const dueDays = (o) => (o.due_date ? Math.round((Date.parse(o.due_date) - Date.parse(today())) / 864e5) : null);
const isOpen = (o) => OPEN.includes(o.status);
const isLate = (o) => isOpen(o) && dueDays(o) !== null && dueDays(o) < 0;
function dueChip(o) {
  const d = dueDays(o);
  if (d === null) return null;
  const date = new Date(`${o.due_date}T12:00:00`).toLocaleDateString(locale(), { month: "short", day: "numeric" });
  if (!isOpen(o)) return null;
  if (d < 0) return h("span", { class: "chip bad", title: o.due_date }, t("due_late", { n: -d }));
  if (d === 0) return h("span", { class: "chip blue", title: o.due_date }, t("due_today"));
  return h("span", { class: "chip", title: o.due_date }, d === 1 ? t("due_tomorrow") : t("due_date_short", { d: date }));
}
let toastNo = 0;
function toast(msg) {   // 同时只显示最新的一条，不叠在一起
  let box = document.querySelector(".toasts");
  if (!box) { box = h("div", { class: "toasts" }); document.body.append(box); }
  const el = h("div", { class: "toast", role: "status", "data-n": ++toastNo }, msg);
  box.replaceChildren(el); setTimeout(() => el.remove(), 3600);
}
async function rpc(fn, args) {
  const { data, error } = await sb.rpc(fn, args);
  if (error) throw error;
  return data;
}
async function api(path, opts = {}) {
  const { data: { session } } = await sb.auth.getSession();
  const res = await fetch(API + path, {
    ...opts,
    headers: { "Content-Type": "application/json", "X-Lang": getLang(), Authorization: `Bearer ${session?.access_token}`, ...(opts.headers || {}) },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
  return body;
}
function itemsText(items) {
  return items.filter((i) => !i.removed).map((i) => `${catLabel(i.category)}${i.spec ? " " + i.spec : ""} × ${qu(i.qty, i.unit)}`);
}
function statusChip(o) {
  const cls = { pending: "", assigned: "blue", delivering: "blue", delivered: "ok", cancelled: "" }[o.status];
  return h("span", { class: `chip ${cls}` }, o.status === "delivered" ? [icon(I.check, 12), statusLabel("delivered")] : statusLabel(o.status));
}
function flagChips(o) {
  return [
    o.modified_by ? h("span", { class: "chip warn" }, t("modified_by", { role: roleLabel(o.modified_by) })) : null,
    o.has_issue ? h("span", { class: "chip bad" }, t("has_issue")) : null,
  ];
}
function langSelect(onChange) {
  const sel = h("select", { class: "i", id: "langsel", onchange: (e) => onChange(e.target.value) },
    Object.entries(LANGS).map(([k, v]) => h("option", { value: k, selected: getLang() === k }, v)));
  return sel;
}

// 照片压缩：长边不超过 1600 像素，JPEG 质量 0.72，通常在 200 KB 左右
async function compress(file) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) throw { hint: "photo_unreadable" };
  const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
  const c = document.createElement("canvas");
  c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
  c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
  return await new Promise((r) => c.toBlob(r, "image/jpeg", 0.72));
}
async function uploadPhoto(orderId, kind, file) {
  const blob = await compress(file);
  const path = `${orderId}/${kind}/${crypto.randomUUID()}.jpg`;
  const { error } = await sb.storage.from("photos").upload(path, blob, { contentType: "image/jpeg" });
  if (error) throw error;
  await rpc("add_photo", { p_order: orderId, p_kind: kind, p_path: path, p_via: null });
}
async function signedUrls(paths) {
  if (!paths.length) return {};
  const { data } = await sb.storage.from("photos").createSignedUrls(paths, 3600);
  return Object.fromEntries((data || []).map((d) => [d.path, d.signedUrl]));
}
function pickPhotos(onFiles, { capture = false, multiple = true } = {}) {
  const inp = h("input", { type: "file", accept: "image/*", class: "sr", multiple, capture: capture ? "environment" : false });
  inp.addEventListener("click", () => { pickerOpen = true; });
  inp.addEventListener("cancel", () => { pickerOpen = false; });
  inp.addEventListener("change", () => { pickerOpen = false; if (inp.files.length) onFiles([...inp.files]); inp.value = ""; });
  return inp;
}

// ------------------------------------------------------------------ 外框
function shell(...content) {
  const company = me.role === "company" || me.role === "admin";
  const bell = h("a", { href: "#/notifications", class: "iconbtn", "aria-label": t("notifications_label", { n: unread }) }, icon(I.bell),
    unread ? h("span", { class: "badge", "aria-hidden": "true" }, unread > 99 ? "99+" : unread) : null);
  const top = h("header", { class: `top ${company ? "wide" : ""}` },
    h("a", { href: "#/", class: "brand", "aria-label": t("home") }, icon(I.logo, 26), h("span", { class: "t" }, t("app_name"))),
    h("span", { class: "who" }, listJoin2(me.name, roleLabel(me.role))),
    company ? searchBox(hashParams().get("q") || "") : null,
    h("span", { class: "grow" }),
    me.role === "sales" || me.role === "company" ? h("a", { href: "#/new", class: "btn primary", "aria-label": t("new_order"), "data-action": "new-order" }, icon(I.plus, 16), h("span", { class: "t" }, t("new_order"))) : null,
    h("a", { href: "#/messages", class: "iconbtn", "aria-label": t("messages_label", { n: unreadMsg }) }, icon(I.chat),
      unreadMsg ? h("span", { class: "badge", "aria-hidden": "true" }, unreadMsg > 99 ? "99+" : unreadMsg) : null),
    bell,
    isAdmin() ? h("a", { href: "#/admin", class: "iconbtn", "aria-label": t("accounts") }, icon(I.people)) : null,
    h("a", { href: "#/settings", class: "iconbtn", "aria-label": t("settings") }, icon(I.gear)),
  );
  app.replaceChildren(top, h("main", {}, ...content.flat()));
  for (const el of document.querySelectorAll("[data-scroll-end]")) el.scrollTop = el.scrollHeight;
}
const hashParams = () => new URLSearchParams(location.hash.split("?")[1] || "");
const listJoin2 = (a, b) => (getLang() === "zh" ? `${a}，${b}` : `${a}, ${b}`);
// 点按钮直接换的页面（不改网址），也要让还在路上的旧页面作废
function show(...content) { routeSeq += 1; shell(...content); }
function searchBox(q) {
  const inp = h("input", { class: "i", type: "search", name: "q", value: q, placeholder: t("search_ph"), "aria-label": t("search_orders"), enterkeyhint: "search" });
  return h("form", { class: "search", role: "search", onsubmit: (e) => {
    e.preventDefault();
    const next = `#/history?q=${encodeURIComponent(inp.value.trim())}`;
    inp.blur();
    if (location.hash === next) route(); else location.hash = next;
  } }, inp);
}
function backLink(href = "#/", text = t("back")) {
  return h("a", { href, class: "btn link", style: "padding-left:0;align-self:flex-start" }, icon(I.back, 16), text);
}

// ------------------------------------------------------------------ 登录
function loginView(msg) {
  const login = h("input", { class: "i", id: "login", autocomplete: "username", required: true });
  const pw = h("input", { class: "i", id: "pw", type: "password", autocomplete: "current-password", required: true });
  const err = h("div", { class: "err", role: "alert", hidden: !msg }, msg || "");
  const btn = h("button", { class: "btn primary big", type: "submit" }, t("sign_in"));
  const form = h("form", { class: "card", novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.hidden = true;
    if (!login.value.trim() || !pw.value) { err.textContent = t("login_failed"); err.hidden = false; return; }
    btn.disabled = true;
    const l = login.value.trim().toLowerCase();
    const email = l.includes("@") ? l : `${l}@${LOGIN_DOMAIN}`;
    const { error } = await sb.auth.signInWithPassword({ email, password: pw.value });
    btn.disabled = false;
    if (error) { err.textContent = t("login_failed"); err.hidden = false; return; }
    location.hash = "#/"; boot();
  } },
    h("div", { class: "row", style: "justify-content:space-between" },
      h("h1", { style: "font-size:22px" }, t("app_name")),
      h("label", { class: "row small muted", style: "gap:6px" }, icon(I.globe, 16), h("span", { class: "sr" }, t("language")),
        h("span", { style: "width:130px" }, langSelect((l) => { setLang(l, true); loginView(msg); })))),
    h("p", { class: "muted", style: "margin:0" }, t("login_intro")),
    err,
    h("label", { class: "f", for: "login" }, t("login_name"), login),
    h("label", { class: "f", for: "pw" }, t("password"), pw),
    btn,
  );
  app.replaceChildren(h("div", { class: "narrow", style: "padding-top:12vh" }, form));
}

// 系统里还没有管理员时，第一个登录的人设为管理员
function bootstrapView() {
  const name = h("input", { class: "i", id: "bname", required: true });
  const err = h("div", { class: "err", role: "alert", hidden: true });
  app.replaceChildren(h("div", { class: "narrow", style: "padding-top:12vh" }, h("form", { class: "card", onsubmit: async (e) => {
    e.preventDefault();
    try { await rpc("bootstrap_admin", { p_name: name.value }); boot(); } catch (ex) { err.textContent = errText(ex); err.hidden = false; }
  } },
    h("h1", { style: "font-size:22px" }, t("bootstrap_title")),
    h("p", { class: "muted", style: "margin:0" }, t("bootstrap_intro")),
    err, h("label", { class: "f", for: "bname" }, t("your_name"), name),
    h("button", { class: "btn primary big", type: "submit" }, t("become_admin")))));
}

// ------------------------------------------------------------------ 首页：按角色
const ORDER_SELECT = "id,status,customer,address,due_date,contact,note,has_issue,issue_note,modified_by,created_at,updated_at,assigned_at,started_at,delivered_at,cancelled_at,cancel_reason,sales:profiles!orders_sales_id_fkey(name),driver:profiles!orders_driver_id_fkey(id,name),order_items(category,spec,qty,unit,removed,position)";
const orderQuery = () => sb.from("orders").select(ORDER_SELECT);
// 没结束的全部取回来（不管多早下的单），已结束的只取今天送达的、还有问题的，或最近 20 张
async function loadOrders() {
  const company = me.role === "company" || me.role === "admin";
  const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
  const res = await Promise.all([
    orderQuery().in("status", OPEN).order("id", { ascending: true }).limit(1000),
    ...(company ? [
      orderQuery().eq("status", "delivered").gte("delivered_at", midnight.toISOString()).order("delivered_at", { ascending: false }).limit(300),
      orderQuery().eq("status", "delivered").eq("has_issue", true).order("id", { ascending: false }).limit(100),
    ] : [orderQuery().in("status", ["delivered", "cancelled"]).order("updated_at", { ascending: false }).limit(20)]),
  ]);
  const byId = new Map();
  for (const { data, error } of res) {
    if (error) throw error;
    for (const o of data) byId.set(o.id, o);
  }
  for (const o of byId.values()) o.order_items.sort((a, b) => a.position - b.position);
  return [...byId.values()];
}
// 急的排前面：先按要求送达日期，没写日期的排后面，再按下单先后
const byUrgency = (a, b) => (a.due_date || "9999").localeCompare(b.due_date || "9999") || a.id - b.id;

function orderCard(o) {
  const items = itemsText(o.order_items);
  const company = me.role === "company" || me.role === "admin";
  return h("a", { href: `#/order/${o.id}`, class: `ocard ${isLate(o) ? "late" : ""}` },
    h("div", { class: "meta" }, h("span", {}, `#${o.id}`), h("span", {}, t("ordered_at", { t: "" }), timeEl(o.created_at))),
    h("div", { class: "cust" }, o.customer),
    h("div", { class: "row", style: "gap:6px" }, statusChip(o), dueChip(o), flagChips(o)),
    h("div", { class: "items" }, items.slice(0, 3).map((x) => h("div", {}, x)), items.length > 3 ? h("div", { class: "muted" }, t("more_items", { n: items.length })) : null),
    company || o.driver ? h("div", { class: "tiny muted" }, dot([
      company ? (o.sales ? t("sales_is", { name: o.sales.name }) : t("company_direct")) : null,
      o.driver ? t("driver_is", { name: o.driver.name }) : null])) : null,
    stageLine(o),
  );
}
// 卡片底部：最近一个环节的时间
function stageLine(o) {
  const [key, ts] = o.cancelled_at ? ["ts_cancelled", o.cancelled_at] : o.delivered_at ? ["ts_delivered", o.delivered_at] : o.started_at ? ["ts_started", o.started_at]
    : o.assigned_at ? ["ts_assigned", o.assigned_at] : [null, null];
  const parts = [];
  if (key) parts.push(h("span", {}, t(key, { t: "" }), timeEl(ts)));
  if (new Date(o.updated_at) - new Date(ts || o.created_at) > 60000) parts.push(h("span", {}, t("updated_at_k", { t: "" }), timeEl(o.updated_at)));
  return parts.length ? h("div", { class: "tiny muted row", style: "gap:4px 10px" }, parts) : null;
}

async function homeView() {
  const [orders, ann] = await Promise.all([loadOrders(), latestAnnouncement()]);
  if (me.role === "company" || me.role === "admin") return boardView(orders, ann);
  const rank = me.role === "driver" ? { delivering: 0, assigned: 1, pending: 2 } : { pending: 0, assigned: 0, delivering: 0 };
  const active = orders.filter(isOpen).sort((a, b) => (rank[a.status] - rank[b.status]) || byUrgency(a, b));
  const done = orders.filter((o) => !isOpen(o));
  const card = me.role === "driver" ? driverCard : orderCard;
  return h("div", { class: "narrow stack" },
    h("h1", { style: "font-size:20px" }, me.role === "sales" ? t("my_orders") : t("my_deliveries")),
    announcementBar(ann),
    me.role === "sales" ? h("p", { class: "small muted", style: "margin:0" }, t("agent_hint")) : null,
    h("h2", { class: "small muted" }, t("in_progress", { n: active.length })),
    h("div", { class: "list" }, active.length ? active.map(card) : h("div", { class: "empty" }, me.role === "sales" ? t("no_active_orders") : t("no_deliveries"))),
    done.length ? [h("h2", { class: "small muted" }, t("recent_done")), h("div", { class: "list" }, done.map(orderCard)),
      h("a", { href: "#/history", class: "btn link", style: "align-self:flex-start" }, t("see_history"))] : null,
  );
}

// ------------------------------------------------------------------ 公司看板
let boardFilter = "open";
let driversCache = null;
async function boardView(orders, ann) {
  if (me.role === "company" && !driversCache) {
    const { data } = await sb.from("profiles").select("id,name").eq("role", "driver").eq("active", true).order("name");
    driversCache = data || [];
  }
  return boardNodes(orders, ann);
}
function boardNodes(orders, ann) {
  const startOfDay = new Date(); startOfDay.setHours(0, 0, 0, 0);
  const deliveredToday = (o) => o.status === "delivered" && new Date(o.delivered_at) >= startOfDay;
  const F = {
    open: ["f_open", isOpen],
    late: ["f_late", isLate],
    today: ["f_today", (o) => isOpen(o) && dueDays(o) === 0],
    issue: ["f_issue", (o) => o.has_issue],
    modified: ["f_modified", (o) => !!o.modified_by && (isOpen(o) || deliveredToday(o))],
  };
  const fn = F[boardFilter][1];
  const filters = h("nav", { class: "filterbar", "aria-label": t("filters") },
    Object.entries(F).map(([k, [label, f]]) => {
      const n = orders.filter(f).length;
      return h("button", { type: "button", "data-filter": k, class: k === "late" && n ? "late" : "", "aria-pressed": String(boardFilter === k),
        onclick: () => { boardFilter = k; show(boardNodes(orders, ann)); } }, t(label), h("span", {}, n));
    }),
    h("span", { class: "grow" }),
    h("button", { type: "button", class: "refresh", "data-refreshed": "", title: t("refresh_now"), onclick: () => route({ keep: true }) }, t("refreshed_now")));
  const cols = OPEN.map((s) => {
    const list = orders.filter((o) => o.status === s && fn(o)).sort(byUrgency);
    return h("section", { class: `bcol ${s}`, "aria-label": t(`col_${s}`) },
      h("h2", {}, s === "pending" && me.role === "admin" ? statusLabel(s) : t(`col_${s}`), h("span", {}, list.length)),
      list.length ? list.map(boardCard) : h("div", { class: "empty" }, t("no_orders")));
  });
  // 最右边：平时是今天送达的；筛"有问题"或"改过的"时，只列符合条件的已送达订单
  const sub = boardFilter === "issue" || boardFilter === "modified";
  const done = orders.filter((o) => o.status === "delivered" && (sub ? fn(o) : deliveredToday(o))).sort((a, b) => b.delivered_at.localeCompare(a.delivered_at));
  const doneCol = h("section", { class: "bcol done", "aria-label": sub ? statusLabel("delivered") : t("col_delivered") },
    h("h2", {}, sub ? statusLabel("delivered") : t("col_delivered"), h("span", {}, done.length)),
    h("div", { class: "donelist" },
      done.length ? h("ul", {}, done.map((o) => h("li", {}, h("a", { href: `#/order/${o.id}` },
        h("span", { class: "one-line" }, o.customer, o.has_issue ? h("span", { class: "chip bad", style: "margin-left:6px" }, t("has_issue")) : null),
        h("span", { class: "muted" }, `${o.driver?.name || ""} `, timeEl(o.delivered_at, deliveredToday(o) ? fmtClock(o.delivered_at) : fmtTime(o.delivered_at))))))) : h("p", { class: "small muted", style: "margin:8px 0" }, sub ? t("no_orders") : t("none_delivered_today")),
      h("a", { href: "#/history", class: "small" }, t("see_history"))));
  return [announceStrip(ann), h("div", { class: "page board-page" },
    me.role === "admin" ? h("div", { class: "info" }, t("admin_view_only")) : null,
    filters, h("div", { class: "bcols" }, cols, doneCol))];
}

// 看板卡片：客户和日期最醒目，货品一行排开，派单直接在卡片上选
function boardCard(o) {
  const live = o.order_items.filter((i) => !i.removed);
  const totals = new Map();
  for (const i of live) totals.set(i.unit, (totals.get(i.unit) || 0) + Number(i.qty));
  const total = live.length > 1 ? t("total", { q: listJoin([...totals].map(([u, n]) => qu(Math.round(n * 100) / 100, u))) }) : null;
  const canAssign = me.role === "company" && driversCache?.length;
  const foot = h("div", { class: "bfoot" });
  if (o.status === "pending" && canAssign) foot.append(assignRow(o));
  else if (o.status === "assigned") foot.append(h("div", { class: "bdriver" }, h("span", {}, t("driver_is", { name: o.driver?.name || "" })),
    canAssign ? h("button", { type: "button", class: "btn link", "data-action": "reassign", onclick: () => { foot.replaceChildren(assignRow(o)); foot.querySelector("select").focus(); } }, t("reassign_short")) : null));
  else if (o.status === "delivering") foot.append(h("div", { class: "bdriver" }, timeEl(o.started_at, t("driver_left", { name: o.driver?.name || "", t: fmtTime(o.started_at) }))));
  return h("article", { class: `bcard ${isLate(o) ? "late" : ""}`, "data-card": o.id },
    h("div", { class: "bhead" }, h("a", { href: `#/order/${o.id}`, class: "cust" }, o.customer), dueChip(o)),
    h("div", { class: "bitems" }, live.map((i) => h("span", {}, h("span", { class: "muted" }, i.spec || catLabel(i.category)), " ", h("b", {}, qu(i.qty, i.unit))))),
    h("div", { class: "bmeta" }, h("span", {}, `#${o.id}`), h("span", {}, o.sales ? o.sales.name : t("company_direct")), total ? h("span", {}, total) : null,
      h("span", {}, t("ordered_at", { t: "" }), timeEl(o.created_at)),
      o.address ? null : h("span", { class: "chip warn" }, t("no_address_chip")),
      o.modified_by ? h("span", { class: "chip warn" }, t("modified_by", { role: roleLabel(o.modified_by) })) : null,
      o.has_issue ? h("span", { class: "chip bad" }, h("span", { class: "one-line" }, o.issue_note || t("has_issue"))) : null),
    foot);
}
// 选好司机后才出现"派单"按钮，免得手滑派错
function assignRow(o) {
  const btn = h("button", { class: "btn primary", type: "button", "data-action": "quick-assign", hidden: true, onclick: async () => {
    btn.disabled = true;
    try { await rpc("assign_driver", { p_order: o.id, p_driver: sel.value, p_via: null }); toast(t(o.sales ? "assigned_toast" : "assigned_toast_nosales")); sel.value = ""; route({ keep: true }); }
    catch (e) { toast(errText(e)); btn.disabled = false; }
  } }, t("assign"));
  const sel = h("select", { class: "i", "aria-label": `${t("quick_assign")} #${o.id}`, "data-order": o.id, onchange: () => { btn.hidden = !sel.value; } },
    h("option", { value: "" }, o.driver ? t("reassign_title") : t("choose_driver")),
    driversCache.filter((d) => d.id !== o.driver?.id).map((d) => h("option", { value: d.id }, d.name)));
  return h("div", { class: "quick-assign" }, sel, btn);
}
// 看板最上面一条公告
function announceStrip(a) {
  const post = me.role === "company" ? h("a", { href: "#/messages/announcements" }, a ? t("post_new_announcement") : t("post_announcement")) : null;
  return h("section", { class: "ann-strip", "data-section": "announcement-bar", "aria-label": t("announcement") },
    h("b", {}, t("announcement_short")),
    a ? h("a", { href: "#/messages/announcements", class: "ann-line", title: `${a.author?.name || ""} ${fmtFull(a.created_at)}` }, a.body) : h("span", { class: "ann-line" }, t("ann_none")), post);
}

// ------------------------------------------------------------------ 查以前的订单（所有角色，只查得到自己能看的）
const HISTORY_STATUS = { all: null, open: "open", delivered: "delivered", cancelled: "cancelled" };
async function historyView(params) {
  const q = params.get("q") || "", st = params.get("s") in HISTORY_STATUS ? params.get("s") : "all";
  const PAGE = 30;
  const load = async (before) => {
    const ids = await rpc("search_orders", { p_q: q, p_before: before, p_limit: PAGE, p_status: HISTORY_STATUS[st] });
    if (!ids.length) return [];
    const { data, error } = await orderQuery().in("id", ids).order("id", { ascending: false });
    if (error) throw error;
    for (const o of data) o.order_items.sort((a, b) => a.position - b.position);
    return data;
  };
  const list = h("div", { class: "list" });
  const more = h("button", { class: "btn", type: "button", "data-action": "more", onclick: async () => {
    more.disabled = true;
    try { add(await load(last)); } catch (e) { toast(errText(e)); }
    more.disabled = false;
  } }, t("load_more"));
  let last = null;
  const add = (rows) => { list.append(...rows.map(orderCard)); last = rows.at(-1)?.id ?? last; more.hidden = rows.length < PAGE; };
  const first = await load(null);
  add(first);
  if (!first.length) list.append(h("div", { class: "empty" }, q ? t("search_none", { q }) : t("no_orders")));
  const link = (k) => `#/history?q=${encodeURIComponent(q)}&s=${k}`;
  return h("div", { class: "narrow stack" }, backLink(),
    h("h1", { style: "font-size:20px" }, q ? t("search_title", { q }) : t("all_orders")),
    me.role === "sales" || me.role === "driver" ? searchBox(q) : null,
    h("nav", { class: "filterbar", "aria-label": t("filters") }, Object.keys(HISTORY_STATUS).map((k) =>
      h("a", { href: link(k), "aria-current": st === k ? "page" : null }, t(`h_${k}`)))),
    list, more);
}

// ------------------------------------------------------------------ 新建订单（销售、公司）
function itemEditor(rows, { min = 1, onChange = () => {} } = {}) {
  const box = h("div", { class: "stack" });
  const draw = () => {
    box.replaceChildren(...rows.map((r, idx) => {
      const cat = h("select", { class: "i", "aria-label": t("category"), onchange: (e) => { r.category = e.target.value; r.unit = defaultUnit(r.category); draw(); onChange(); } },
        CATS.map((k) => h("option", { value: k, selected: r.category === k }, catLabel(k))));
      return h("div", { class: "card", style: "padding:12px;gap:8px" },
        h("div", { class: "grid2" },
          h("label", { class: "f" }, t("category"), cat),
          h("label", { class: "f" }, t("spec"), h("input", { class: "i", value: r.spec, placeholder: t("spec_ph"), oninput: (e) => { r.spec = e.target.value; onChange(); } }))),
        h("div", { class: "row" },
          h("label", { class: "f", style: "flex:1 1 120px" }, t("qty"), h("input", { class: "i", type: "number", inputmode: "decimal", min: "0", step: "any", value: r.qty, oninput: (e) => { r.qty = e.target.value; r.bad = e.target.validity.badInput; onChange(); } })),
          h("label", { class: "f", style: "flex:1 1 90px" }, t("unit"), h("input", { class: "i", value: r.unit, oninput: (e) => { r.unit = e.target.value; onChange(); } })),
          rows.length > min ? h("button", { type: "button", class: "btn link danger", style: "align-self:flex-end", onclick: () => { rows.splice(idx, 1); draw(); onChange(); } }, t("delete")) : null));
    }), h("div", { class: "row", style: "gap:8px" }, h("span", { class: "small muted" }, t("add_item")), CATS.map((k) =>
      h("button", { type: "button", class: "btn", "data-add": k, onclick: () => { rows.push({ category: k, spec: "", qty: "", unit: defaultUnit(k) }); draw(); onChange(); } }, icon(I.plus, 14), catLabel(k)))));
  };
  draw();
  return box;
}
// 检查货品：空行不算；写了规格没写数量、数量不对，都指出是第几项，不会悄悄丢掉
function readRows(rows) {
  const items = [];
  for (const [i, r] of rows.entries()) {
    const spec = r.spec.trim(), qty = String(r.qty).trim();
    if (!spec && !qty && !r.bad) continue;
    const item = dotless(catLabel(r.category), spec);
    if (!qty) return { error: t(r.bad ? "row_bad_qty" : "row_no_qty", { n: i + 1, item }) };
    if (!(Number(qty) > 0)) return { error: t("row_bad_qty", { n: i + 1, item }) };
    items.push({ category: r.category, spec, qty: Number(qty), unit: r.unit.trim() });
  }
  return { items };
}
const dotless = (a, b) => `${a}${b ? " " + b : ""}`;

async function newOrderView() {
  if (me.role !== "sales" && me.role !== "company") { location.hash = "#/"; return null; }
  const isCompany = me.role === "company";
  // 没提交完的内容存在本机，回来接着填；7 天以上的不要了
  let saved = store.get(draftKey());
  if (saved && Date.now() - saved.at > 7 * 864e5) { store.del(draftKey()); saved = null; }
  let salesSel = null;
  if (isCompany) {
    const { data: reps } = await sb.from("profiles").select("id,name").eq("role", "sales").eq("active", true).order("name");
    salesSel = h("select", { class: "i", id: "salesrep" }, h("option", { value: "" }, t("sales_owner_none")),
      (reps || []).map((r) => h("option", { value: r.id, selected: saved?.sales_id === r.id }, r.name)));
  }
  const files = [];
  const key = saved?.key || crypto.randomUUID();   // 这次提交的编号：重试时服务器认得出是同一张单
  const rows = saved?.rows?.length ? saved.rows : [{ category: "oil", spec: "", qty: "", unit: defaultUnit("oil") }];
  const thumbs = h("div", { class: "photos" });
  const drawThumbs = () => thumbs.replaceChildren(
    ...files.map((f, i) => h("div", { class: "photo-wrap" }, h("img", { class: "photo", src: URL.createObjectURL(f), alt: t("order_photo_n", { n: i + 1 }) }),
      h("button", { type: "button", "aria-label": t("remove_photo"), onclick: () => { files.splice(i, 1); drawThumbs(); } }, "×"))),
    h("label", { class: "photo-add" }, icon(I.cam, 24), files.length ? t("add_another") : t("take_photo"), pickPhotos((fs) => { files.push(...fs); drawThumbs(); })));
  drawThumbs();
  const sv = saved?.f || {};
  const f = {
    customer: h("input", { class: "i", required: true, value: sv.customer || "" }), address: h("input", { class: "i", value: sv.address || "" }),
    contact: h("input", { class: "i", placeholder: t("contact_ph"), value: sv.contact || "" }), due: h("input", { class: "i", type: "date", min: today(), value: sv.due || "" }),
    note: h("textarea", { class: "i", value: sv.note || "" }),
  };
  const saveDraft = () => {
    const vals = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
    if (Object.values(vals).some((v) => v.trim()) || rows.some((r) => r.spec.trim() || String(r.qty).trim())) {
      store.set(draftKey(), { key, at: Date.now(), rows, f: vals, sales_id: salesSel?.value || null });
    } else store.del(draftKey());
  };
  for (const el of Object.values(f)) el.addEventListener("input", saveDraft);
  salesSel?.addEventListener("change", saveDraft);

  const err = h("div", { class: "err", role: "alert", hidden: true });
  const fail = (...msg) => { err.replaceChildren(...msg); err.hidden = false; err.scrollIntoView({ block: "nearest" }); };
  const btnText = isCompany ? t("save_order") : t("send_to_company");
  const btn = h("button", { class: "btn primary big", type: "submit" }, btnText);
  const form = h("form", { class: "narrow stack", novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.hidden = true;
    if (!f.customer.value.trim()) return fail(t("need_customer"));
    const { items, error } = readRows(rows);
    if (error) return fail(error);
    if (!items.length) return fail(t("need_item"));
    btn.disabled = true; btn.textContent = t("submitting");
    let id;
    try {
      id = await rpc("submit_order", { p: {
        customer: f.customer.value.trim(), address: f.address.value.trim(), contact: f.contact.value.trim(),
        due_date: f.due.value || null, note: f.note.value.trim(), items, sales_id: salesSel?.value || null, client_key: key }, p_via: null });
    } catch (ex) {
      btn.disabled = false; btn.textContent = btnText;
      if (ex.hint === "duplicate_changed") {
        // 上次其实已经提交成功，只是没收到回应；现在内容不同，带他去改那张单
        const dup = JSON.parse(ex.details || "{}").id;
        store.del(draftKey());
        return fail(errText(ex), " ", h("a", { href: `#/order/${dup}/edit` }, t("edit_title", { id: dup })));
      }
      return fail(errText(ex));
    }
    store.del(draftKey());
    await sendPhotos(id, files, isCompany);
  } },
    backLink(),
    h("h1", { style: "font-size:20px" }, t("new_order")),
    saved ? h("div", { class: "info row", "data-section": "draft", style: "justify-content:space-between;gap:4px 12px" }, h("span", {}, t("draft_restored")),
      h("button", { type: "button", class: "btn link", onclick: () => { store.del(draftKey()); route(); } }, t("draft_clear"))) : null,
    isCompany ? h("p", { class: "small muted", style: "margin:0" }, t("phone_order_hint")) : null,
    // 销售在手机上先拍照；公司多半在电脑上录入，照片放最后、可选
    isCompany ? null : h("section", { class: "stack" }, h("h2", { class: "small muted" }, t("step_photos")), thumbs),
    h("section", { class: "stack" }, h("h2", { class: "small muted" }, isCompany ? t("step_items_c") : t("step_items")), itemEditor(rows, { onChange: saveDraft })),
    h("section", { class: "card" }, h("h2", { class: "small muted" }, isCompany ? t("step_delivery_c") : t("step_delivery")),
      isCompany ? h("label", { class: "f", for: "salesrep" }, t("sales_owner"), salesSel, h("span", { class: "tiny" }, t("sales_owner_hint"))) : null,
      h("label", { class: "f" }, t("customer_req"), f.customer), h("label", { class: "f" }, t("address"), f.address),
      h("div", { class: "grid2" }, h("label", { class: "f" }, t("contact"), f.contact), h("label", { class: "f" }, t("due_date"), f.due)),
      h("label", { class: "f" }, t("note"), f.note)),
    isCompany ? h("section", { class: "stack" }, h("h2", { class: "small muted" }, t("step_photos_c")), thumbs) : null,
    err,
    h("div", { class: "dock" }, btn),
  );
  return form;
}
// 订单已经建好，接着传照片。传不上去时只重传剩下的照片，绝不会再建一张单
async function sendPhotos(id, files, isCompany) {
  const done = () => { toast(isCompany ? t("order_saved", { id }) : t("order_sent", { id })); location.hash = `#/order/${id}`; };
  let ex = null;
  while (files.length) {
    try { await uploadPhoto(id, "order", files[0]); files.shift(); }
    catch (e) { ex = e; break; }
  }
  if (!files.length) return done();
  const retry = h("button", { class: "btn primary big", type: "button", "data-action": "retry-photos", onclick: async () => {
    retry.disabled = true; retry.textContent = t("uploading");
    await sendPhotos(id, files, isCompany);
  } }, t("retry_photos", { n: files.length }));
  show(h("div", { class: "narrow stack", "data-state": "photos-left" },
    h("h1", { style: "font-size:20px" }, t("order_created", { id })),
    h("div", { class: "err", role: "alert" }, t("photos_left", { n: files.length }), " ", errText(ex)),
    h("div", { class: "photos" }, files.map((f, i) => h("img", { class: "photo", src: URL.createObjectURL(f), alt: t("order_photo_n", { n: i + 1 }) }))),
    retry, h("a", { href: `#/order/${id}`, class: "btn" }, t("skip_photos"))));
}

// ------------------------------------------------------------------ 订单详情
async function orderView(id) {
  const d = await rpc("order_detail", { p_order: id, p_lang: getLang() });
  if (!d) return h("div", { class: "narrow stack" }, backLink(), h("div", { class: "err" }, t("not_found_order", { id })));
  const urls = await signedUrls(d.photos.map((p) => p.path));
  if (me.role === "driver") return driverView(d, urls);

  const open = !["delivered", "cancelled"].includes(d.status);
  // 公司：没取消的都能改，已送达的也能改；销售：公司处理之前
  const canEdit = (me.role === "company" && d.status !== "cancelled") || (me.role === "sales" && d.status === "pending" && d.sales?.id === me.id);
  const head = h("div", { class: "row" },
    h("span", { class: "muted small" }, `#${d.id}`), h("h1", { style: "font-size:20px" }, d.customer),
    statusChip(d), dueChip(d), flagChips(d), h("span", { class: "spacer" }),
    canEdit ? h("a", { href: `#/order/${d.id}/edit`, class: "btn" }, t("edit_order")) : null,
    me.role === "company" && d.status === "delivered" ? h("a", { href: `#/order/${d.id}/undo`, class: "btn danger", "data-action": "undo" }, t("undo_delivery")) : null,
    me.role === "company" && open ? h("a", { href: `#/order/${d.id}/cancel`, class: "btn danger", "data-action": "cancel" }, t("cancel_order")) : null);

  const actions = [];
  if (d.status === "cancelled") actions.push(h("div", { class: "err", "data-state": "cancelled" }, t("cancelled_info", { t: fmtFull(d.cancelled_at), r: d.cancel_reason })));
  const undone = undoneNote(d);
  if (undone) actions.push(undone);
  if (me.role === "company" && ["pending", "assigned"].includes(d.status)) actions.push(await assignBox(d));
  if (me.role === "company" && d.has_issue) actions.push(h("div", { class: "card" }, h("h2", {}, t("issue_title")),
    h("div", { class: "note" }, d.issue_note || t("issue_default")),
    h("button", { class: "btn", type: "button", onclick: async () => {
      try { await rpc("resolve_issue", { p_order: d.id, p_note: null, p_via: null }); toast(t("resolved")); route(); } catch (e) { toast(errText(e)); }
    } }, t("mark_resolved"))));

  return h("div", { class: "page" }, backLink(), h("div", { class: "split" },
    h("div", { class: "main" }, head, ...actions, itemsCard(d), infoCard(d), logCard(d)),
    h("aside", { class: "side" }, stepsCard(d), photosCard(d, urls))));
}
// 送达被公司撤回过、还没重新送达：把原因写在最上面
function undoneNote(d) {
  if (!["assigned", "delivering"].includes(d.status)) return null;
  const ev = d.timeline.filter((e) => e.type === "undelivered").at(-1);
  return ev ? h("div", { class: "note", "data-state": "undone" }, ev.summary) : null;
}

function itemsCard(d) {
  const modified = d.items.some((i) => Number(i.qty) !== Number(i.original_qty) || i.removed);
  return h("section", { class: "card" },
    h("div", { class: "row" }, h("h2", {}, t("items_title")), modified ? h("span", { class: "chip warn" }, t("qty_changed")) : null),
    h("div", { class: "tablewrap" }, h("table", { class: "t" },
      h("thead", {}, h("tr", {}, h("th", {}, t("item")), h("th", { style: "text-align:right" }, t("qty")))),
      h("tbody", {}, d.items.map((i) => {
        const changed = Number(i.qty) !== Number(i.original_qty);
        return h("tr", { class: i.removed ? "removed" : "" },
          h("td", {}, catLabel(i.category), i.spec ? h("div", { class: "small muted" }, i.spec) : null),
          h("td", { style: "text-align:right;white-space:nowrap" }, i.removed ? t("removed_was", { q: qu(i.original_qty, i.unit) })
            : [changed ? h("span", { class: "was" }, Number(i.original_qty) === 0 ? t("added") : qu(i.original_qty, i.unit)) : null,
               h("strong", {}, qu(i.qty, i.unit))]));
      })))));
}
function infoCard(d) {
  return h("section", { class: "card" }, h("h2", {}, t("delivery_info")), h("dl", { class: "kv" },
    h("dt", {}, t("address")), h("dd", {}, d.address || "—"), h("dt", {}, t("contact")), h("dd", {}, d.contact || "—"),
    h("dt", {}, t("due_date")), h("dd", {}, d.due_date || "—"), h("dt", {}, t("note")), h("dd", {}, d.note || "—"),
    h("dt", {}, t("sales")), h("dd", {}, d.sales?.name || t("company_direct")),
    d.created_by && d.created_by.id !== d.sales?.id ? [h("dt", {}, t("entered_by")), h("dd", {}, d.created_by.name)] : null, h("dt", {}, t("driver")), h("dd", {}, d.driver?.name || t("not_assigned")),
    h("dt", {}, t("ts_created")), h("dd", {}, timeEl(d.created_at, fmtFull(d.created_at))),
    h("dt", {}, t("ts_updated")), h("dd", {}, timeEl(d.updated_at, fmtFull(d.updated_at)))));
}
function logCard(d) {
  return h("section", { class: "card" }, h("h2", {}, t("log_title")),
    h("ol", { class: "log" }, d.timeline.map((e) => h("li", { class: e.type === "modified" ? "hl" : "" },
      h("span", { class: "tiny muted" }, `${e.by || t("system")} · ${viaText(e.via)} · `, timeEl(e.at, fmtFull(e.at))),
      h("span", {}, e.summary)))));
}
function stepsCard(d) {
  const idx = STATUS_ORDER.indexOf(d.status);
  return h("section", { class: "card" }, h("h2", {}, t("status_title")), h("ol", { class: "steps" },
    STATUS_ORDER.map((s, i) => h("li", { style: i > idx ? "color:var(--muted)" : "" },
      h("span", { class: `dot ${i < idx || (i === idx && s === "delivered") ? "done" : i === idx ? "now" : ""}` }),
      h("span", { style: "display:flex;flex-direction:column" },
        h("span", { style: i === idx ? "font-weight:700" : "" }, statusLabel(s), i === idx && s !== "delivered" ? t("current") : ""),
        stepTime(d, s) ? h("span", { class: "tiny muted" }, timeEl(stepTime(d, s), fmtFull(stepTime(d, s)))) : null)))));
}
function stepTime(d, s) {
  return { pending: d.created_at, assigned: d.assigned_at, delivering: d.started_at, delivered: d.delivered_at }[s];
}
function photosCard(d, urls) {
  const group = (kind, title) => {
    const list = d.photos.filter((p) => p.kind === kind);
    return h("div", { class: "stack", style: "gap:6px" }, h("span", { class: "small muted" }, title),
      list.length ? h("div", { class: "photos" }, list.map((p) => h("a", { href: urls[p.path] || "#", target: "_blank", rel: "noopener" },
        h("img", { class: `photo ${p.voided ? "voided" : ""}`, src: urls[p.path] || "", alt: title, loading: "lazy" }),
        p.voided ? h("span", { class: "tiny muted", style: "display:block;text-align:center" }, t("voided")) : null))) : h("span", { class: "tiny muted" }, t("none_yet")));
  };
  const canAdd = (me.role === "company" && !["delivered", "cancelled"].includes(d.status)) || (me.role === "sales" && d.status === "pending");
  return h("section", { class: "card" }, h("h2", {}, t("photos")), group("order", t("order_photos")), group("signoff", t("signoff_photos")),
    canAdd ? h("label", { class: "btn" }, icon(I.cam, 16), t("add_order_photo"), pickPhotos(async (fs) => {
      try { for (const f of fs) await uploadPhoto(d.id, "order", f); toast(t("photo_uploaded")); route(); } catch (e) { toast(errText(e)); }
    })) : null);
}
async function assignBox(d) {
  const { data: drivers } = await sb.from("profiles").select("id,name").eq("role", "driver").eq("active", true).order("name");
  const sel = h("select", { class: "i", id: "drv" }, h("option", { value: "" }, t("choose_driver")),
    (drivers || []).map((x) => h("option", { value: x.id, selected: d.driver?.id === x.id }, x.name)));
  return h("section", { class: "card" }, h("h2", {}, d.driver ? t("reassign_title") : t("assign_title")),
    h("div", { class: "row" }, h("label", { class: "sr", for: "drv" }, t("driver")), h("div", { style: "flex:1 1 200px" }, sel),
      h("button", { class: "btn primary", type: "button", "data-action": "assign", onclick: async (e) => {
        if (!sel.value) return toast(t("choose_driver_first"));
        const btn = e.currentTarget; btn.disabled = true;
        try { await rpc("assign_driver", { p_order: d.id, p_driver: sel.value, p_via: null }); toast(t(d.sales ? "assigned_toast" : "assigned_toast_nosales")); route(); }
        catch (ex) { toast(errText(ex)); btn.disabled = false; }
      } }, t("assign"))),
    (drivers || []).length ? null : h("p", { class: "small muted", style: "margin:0" }, t("no_drivers")));
}

// 常用原因：点一下填进输入框
function reasonChips(target, keys) {
  return h("div", { class: "row", style: "gap:8px" }, h("span", { class: "tiny muted" }, t("quick_reasons")),
    keys.map((k) => h("button", { type: "button", class: "chip-btn", onclick: () => { target.value = t(k); target.dispatchEvent(new Event("input")); target.focus(); } }, t(k))));
}

// 拍签收照片后直接确认送达
async function deliverWithPhoto(orderId, file, btn) {
  if (btn) { btn.classList.add("busy"); btn.setAttribute("aria-busy", "true"); }
  toast(t("uploading"));
  try { await uploadPhoto(orderId, "signoff", file); }
  catch (e) {
    // 没信号时把拍好的照片留着，信号恢复后点一下就行，不用重拍
    const retry = h("button", { class: "btn primary big", type: "button", "data-action": "retry-signoff", onclick: () => deliverWithPhoto(orderId, file, retry) }, t("retry_signoff"));
    return show(h("div", { class: "narrow stack", "data-hold": "", "data-state": "signoff-left" },
      h("h1", { style: "font-size:20px" }, t("delivery_no", { id: orderId })),
      h("div", { class: "err", role: "alert" }, t("signoff_failed"), " ", errText(e)),
      h("div", { class: "photos" }, h("img", { class: "photo", src: URL.createObjectURL(file), alt: t("signoff_photos") })),
      retry, h("button", { class: "btn", type: "button", onclick: () => route() }, t("back_to_delivery"))));
  }
  try { await rpc("confirm_delivered", { p_order: orderId, p_via: null }); toast(t("delivered_toast")); }
  catch (e) { toast(errText(e)); }
  route();
}
function photoDeliverButton(d, primary = true) {
  const lbl = h("label", { class: `btn big ${primary ? "primary" : ""}`, "data-action": "photo-deliver" }, icon(I.cam, 22), t("photo_deliver"));
  lbl.append(pickPhotos((fs) => deliverWithPhoto(d.id, fs[0], lbl), { capture: true, multiple: false }));
  return lbl;
}

// 司机首页的卡片：不用点进去就能导航、出发、拍照送达
function driverCard(o) {
  const items = itemsText(o.order_items);
  const tel = ((o.contact || "").match(/[+\d][\d\s()-]{6,}/) || [])[0];
  const act = [];
  if (o.address) act.push(h("a", { class: "btn", target: "_blank", rel: "noopener", href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(o.address)}` }, t("navigate")));
  if (tel) act.push(h("a", { class: "btn", href: `tel:${tel.replace(/[^\d+]/g, "")}` }, t("call")));
  if (o.status === "assigned") act.push(h("button", { class: "btn primary", type: "button", "data-action": "start", onclick: async (e) => {
    e.currentTarget.disabled = true;
    try { await rpc("start_delivery", { p_order: o.id, p_via: null }); toast(t("started_toast")); } catch (ex) { toast(errText(ex)); }
    route();
  } }, t("go")));
  if (o.status === "delivering") act.push(photoDeliverButton(o));
  return h("div", { class: `ocard ${isLate(o) ? "late" : ""}` },
    h("div", { class: "meta" }, h("span", {}, `#${o.id}`), statusChip(o)),
    h("a", { href: `#/order/${o.id}`, class: "cust", style: "color:var(--text);text-decoration:none;font-size:17px" }, o.customer, " ›"),
    o.address ? h("div", {}, o.address) : null,
    h("div", { class: "items" }, items.map((x) => h("div", {}, x))),
    h("div", { class: "row", style: "gap:6px" }, dueChip(o), flagChips(o)),
    o.note ? h("div", { class: "info small" }, t("note_is", { n: o.note })) : null,
    act.length ? h("div", { class: "card-actions" }, act) : null);
}

// ------------------------------------------------------------------ 司机送货单
function driverView(d, urls) {
  const active = ["assigned", "delivering"].includes(d.status);
  const signoffs = d.photos.filter((p) => p.kind === "signoff" && !p.voided);
  const dock = h("div", { class: "dock" });
  const act = (fn, msg) => async () => { try { await fn(); toast(msg); route(); } catch (e) { toast(errText(e)); } };
  if (d.status === "assigned") dock.append(h("button", { class: "btn primary big", type: "button", "data-action": "start",
    onclick: act(() => rpc("start_delivery", { p_order: d.id, p_via: null }), t("started_toast")) }, t("start_delivery")));
  if (active) {
    // 已经有签收照片（比如 Agent 传的）就直接确认；否则拍照即送达
    if (signoffs.length) dock.append(h("button", { class: "btn primary big", type: "button", "data-action": "delivered",
      onclick: act(() => rpc("confirm_delivered", { p_order: d.id, p_via: null }), t("delivered_toast")) }, icon(I.check, 22), t("confirm_delivered")));
    else dock.append(photoDeliverButton(d, d.status === "delivering"));
    dock.append(h("div", { class: "grid2" },
      h("a", { href: `#/order/${d.id}/edit`, class: "btn", "data-action": "edit" }, t("edit_items")),
      h("button", { class: "btn", type: "button", "data-action": "issue", onclick: () => issueDialog(d) }, t("report_issue"))));
  }
  const tel = (d.contact.match(/[+\d][\d\s()-]{6,}/) || [])[0];
  return h("div", { class: "narrow stack" },
    backLink("#/", t("my_deliveries")),
    h("div", { class: "row" }, h("h1", { style: "font-size:20px" }, t("delivery_no", { id: d.id })), statusChip(d), dueChip(d), flagChips(d)),
    undoneNote(d),
    h("div", { class: "tiny muted row", style: "gap:4px 12px" },
      d.assigned_at ? h("span", {}, t("ts_assigned", { t: "" }), timeEl(d.assigned_at, fmtFull(d.assigned_at))) : null,
      d.started_at ? h("span", {}, t("ts_started", { t: "" }), timeEl(d.started_at, fmtFull(d.started_at))) : null),
    h("section", { class: "card" }, h("h2", { class: "small muted" }, t("where_to")),
      h("div", { style: "font-size:18px;font-weight:700" }, d.customer),
      h("div", {}, d.address || t("no_address")), h("div", { class: "muted" }, t("recipient_is", { c: d.contact || t("not_given") })),
      d.due_date ? h("div", { class: "muted" }, t("due_is", { d: d.due_date })) : null,
      d.note ? h("div", { class: "info" }, t("note_is", { n: d.note })) : null,
      h("div", { class: "grid2" },
        d.address ? h("a", { class: "btn", target: "_blank", rel: "noopener", href: `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(d.address)}` }, t("navigate")) : null,
        tel ? h("a", { class: "btn", href: `tel:${tel.replace(/[^\d+]/g, "")}` }, t("call")) : null)),
    h("section", { class: "card" }, h("h2", { class: "small muted" }, t("to_deliver")),
      d.items.filter((i) => !i.removed).map((i) => h("div", { class: "row", style: "justify-content:space-between;min-height:40px;border-bottom:1px solid var(--line2)" },
        h("span", {}, `${catLabel(i.category)}${i.spec ? " · " + i.spec : ""}`),
        h("strong", {}, Number(i.qty) !== Number(i.original_qty) ? h("span", { class: "was" }, Number(i.original_qty) === 0 ? t("added") : fmtQty(i.original_qty)) : null, qu(i.qty, i.unit)))),
      d.modified_by ? h("div", { class: "note" }, t("driver_changed_note", { role: roleLabel(d.modified_by) })) : null),
    d.has_issue ? h("div", { class: "err" }, t("issue_reported_is", { n: d.issue_note })) : null,
    signoffs.length ? h("section", { class: "card" }, h("h2", { class: "small muted" }, t("signoff_photos")),
      h("div", { class: "photos" }, signoffs.map((p) => h("img", { class: "photo", src: urls[p.path] || "", alt: t("signoff_photos") })))) : null,
    d.status === "delivered" ? h("div", { class: "info", "data-state": "delivered" }, t("delivered_at", { t: fmtTime(d.delivered_at) })) : null,
    d.status === "cancelled" ? h("div", { class: "err", "data-state": "cancelled" }, t("cancelled_info", { t: fmtFull(d.cancelled_at), r: d.cancel_reason })) : null,
    dock);
}
function issueDialog(d) {
  const ta = h("textarea", { class: "i", id: "issue", placeholder: t("issue_ph") });
  show(h("div", { class: "narrow stack", "data-hold": "" }, h("button", { type: "button", class: "btn link", style: "padding-left:0;align-self:flex-start", onclick: () => route() }, icon(I.back, 16), t("back_to_delivery")),
    h("h1", { style: "font-size:20px" }, t("issue_page_title", { id: d.id })),
    h("label", { class: "f", for: "issue" }, t("issue_question"), ta),
    reasonChips(ta, ["r_not_home", "r_wrong_address", "r_refused", "r_damaged"]),
    h("button", { class: "btn primary big", type: "button", onclick: async () => {
      try { await rpc("report_issue", { p_order: d.id, p_note: ta.value, p_via: null }); toast(t("issue_sent")); route(); }
      catch (e) { toast(errText(e)); }
    } }, t("send"))));
}

// 数量加减：手机上不用弹键盘
function stepper(i) {
  const inp = h("input", { class: "i qtyin", id: `q${i.id}`, type: "number", inputmode: "decimal", min: "0", step: "any", value: i.newQty, disabled: i.remove, oninput: (e) => (i.newQty = e.target.value) });
  const bump = (dlt) => () => { const v = Math.max(0, (Number(inp.value) || 0) + dlt); inp.value = String(v); i.newQty = String(v); };
  return h("span", { class: "stepper" },
    h("button", { type: "button", class: "iconbtn", "aria-label": t("decrease"), disabled: i.remove, onclick: bump(-1) }, "−"),
    inp,
    h("button", { type: "button", class: "iconbtn", "aria-label": t("increase"), disabled: i.remove, onclick: bump(1) }, "+"));
}

// ------------------------------------------------------------------ 修改订单
async function editView(id) {
  const d = await rpc("order_detail", { p_order: id, p_lang: getLang() });
  if (!d) { location.hash = "#/"; return null; }
  const isDriver = me.role === "driver";
  const items = d.items.filter((i) => !i.removed).map((i) => ({ ...i, newQty: fmtQty(i.qty), remove: false }));
  const adds = [];
  const fields = { customer: d.customer, address: d.address, contact: d.contact, due_date: d.due_date || "", note: d.note };
  const fieldInputs = {};
  const reason = h("textarea", { class: "i", id: "reason", placeholder: isDriver ? t("reason_ph_driver") : t("reason_ph_company") });
  const err = h("div", { class: "err", role: "alert", hidden: true });

  const itemRows = h("div", { class: "stack" });
  const drawItems = () => itemRows.replaceChildren(
    ...items.map((i) => h("div", { class: "row", style: `justify-content:space-between;${i.remove ? "opacity:.5" : ""}` },
      h("span", { style: "flex:1 1 160px" }, `${catLabel(i.category)}${i.spec ? " · " + i.spec : ""}`),
      h("label", { class: "sr", for: `q${i.id}` }, t("qty")),
      stepper(i),
      h("span", { class: "muted", style: "min-width:24px" }, i.unit),
      h("button", { type: "button", class: "btn link danger", onclick: () => { i.remove = !i.remove; drawItems(); } }, i.remove ? t("restore") : t("delete")))),
    addBox);
  const addBox = itemEditor(adds, { min: 0 });
  drawItems();

  const save = h("button", { class: "btn primary big", type: "button", onclick: async () => {
    err.hidden = true;
    const ch = { items: [], fields: {} };
    const fail = (m) => { err.textContent = m; err.hidden = false; err.scrollIntoView({ block: "nearest" }); };
    for (const i of items) {
      if (i.remove) { ch.items.push({ id: i.id, remove: true }); continue; }
      // 数量空着不当成 0：要么填数字，要么点删除
      if (String(i.newQty).trim() === "" || !(Number(i.newQty) >= 0)) return fail(t("qty_empty", { item: dotless(catLabel(i.category), i.spec) }));
      if (Number(i.newQty) !== Number(i.qty)) ch.items.push({ id: i.id, qty: Number(i.newQty) });
    }
    const added = readRows(adds);
    if (added.error) return fail(added.error);
    for (const a of added.items) ch.items.push({ add: a });
    if (!isDriver) for (const [k, el] of Object.entries(fieldInputs)) if (el.value.trim() !== (fields[k] || "")) ch.fields[k] = el.value.trim();
    if (!ch.items.length && !Object.keys(ch.fields).length) return fail(t("nothing_changed"));
    if (me.role !== "sales" && !reason.value.trim()) return fail(t("need_reason"));
    save.disabled = true;
    try {
      const n = await rpc("modify_order", { p_order: d.id, p_changes: ch, p_reason: reason.value.trim() || null, p_via: null });
      toast(t("saved_toast", { n }));
      location.hash = `#/order/${d.id}`;
    } catch (e) { err.textContent = errText(e); err.hidden = false; save.disabled = false; }
  } }, t("save_changes"));

  for (const [k, label] of [["customer", "customer"], ["address", "address"], ["contact", "contact"], ["due_date", "due_date"], ["note", "note"]]) {
    fieldInputs[k] = k === "note" ? h("textarea", { class: "i", value: fields[k] }) : h("input", { class: "i", type: k === "due_date" ? "date" : "text", value: fields[k] });
    fieldInputs[k].dataset.label = t(label);
  }
  return h("div", { class: "narrow stack" }, backLink(`#/order/${d.id}`, t("cancel")),
    h("h1", { style: "font-size:20px" }, t("edit_title", { id: d.id })),
    d.status === "delivered" ? h("div", { class: "note" }, t("edit_delivered_notice")) : null,
    h("div", { class: "info" }, t("edit_notice")),
    h("section", { class: "card" }, h("h2", {}, t("items")), itemRows),
    isDriver ? null : h("section", { class: "card" }, h("h2", {}, t("delivery_info")),
      Object.values(fieldInputs).map((el) => h("label", { class: "f" }, el.dataset.label, el))),
    h("section", { class: "card" }, h("label", { class: "f", for: "reason" }, me.role === "sales" ? t("reason_optional") : t("reason_required"), reason),
      me.role === "driver" ? reasonChips(reason, ["r_customer_less", "r_customer_more", "r_out_of_stock", "r_damaged"])
        : me.role === "company" ? reasonChips(reason, ["r_out_of_stock", "r_customer_request", "r_entry_error"]) : null),
    err, h("div", { class: "dock" }, save));
}

// ------------------------------------------------------------------ 取消订单、撤回送达（公司）：都要写原因
const REASON_PAGES = {
  cancel: { rpc: "cancel_order", need: "cancel_reason_required", back: "keep_order", title: "cancel_title", notice: "cancel_notice", label: "cancel_reason",
    chips: ["r_not_wanted", "r_duplicate", "r_out_of_stock", "r_reschedule"], ok: "confirm_cancel", toast: "cancelled_toast" },
  undo: { rpc: "undo_delivery", need: "undo_reason_required", back: "keep_delivered", title: "undo_title", notice: "undo_notice", label: "undo_reason",
    chips: ["r_tapped_wrong", "r_wrong_place", "r_short", "r_bad_photo"], ok: "confirm_undo", toast: "undone_toast" },
};
async function reasonView(kind, id) {
  const P = REASON_PAGES[kind];
  const d = await rpc("order_detail", { p_order: id, p_lang: getLang() });
  if (!d || me.role !== "company") { location.hash = "#/"; return null; }
  const err = h("div", { class: "err", role: "alert", hidden: true });
  const ta = h("textarea", { class: "i", id: "creason", oninput: () => { err.hidden = true; } });
  return h("div", { class: "narrow stack" }, backLink(`#/order/${id}`, t(P.back)),
    h("h1", { style: "font-size:20px" }, t(P.title, { id })),
    h("div", { class: "card" }, h("strong", {}, d.customer), h("div", { class: "small muted" }, listJoin(itemsText(d.items)))),
    h("div", { class: "note" }, t(P.notice)),
    h("label", { class: "f", for: "creason" }, t(P.label), ta),
    reasonChips(ta, P.chips),
    err,
    h("button", { class: "btn primary big", type: "button", "data-action": `confirm-${kind}`, style: "background:var(--bad);border-color:var(--bad)", onclick: async (e) => {
      const btn = e.currentTarget;
      err.hidden = true;
      if (!ta.value.trim()) { err.textContent = errText({ hint: P.need }); err.hidden = false; return; }
      btn.disabled = true;
      try { await rpc(P.rpc, { p_order: id, p_reason: ta.value.trim(), p_via: null }); toast(t(P.toast)); location.hash = `#/order/${id}`; }
      catch (ex) { err.textContent = errText(ex); err.hidden = false; btn.disabled = false; }
    } }, t(P.ok)));
}

// ------------------------------------------------------------------ 通知
async function notificationsView() {
  const list = (await rpc("my_notifications", { p_unread_only: false, p_limit: 100, p_lang: getLang() })).filter((n) => !n.message_id);
  const unreadIds = list.filter((n) => !n.read_at).map((n) => n.event_id);
  return h("div", { class: "narrow stack" },
    h("div", { class: "row" }, h("h1", { style: "font-size:20px" }, t("notifications")), h("span", { class: "spacer" }),
      unreadIds.length ? h("button", { class: "btn", type: "button", onclick: async () => { await rpc("mark_read", { p_event_ids: unreadIds }); await refreshUnread(); route(); } }, t("mark_all_read")) : null),
    h("div", { class: "list" }, list.length ? list.map((n) => h("a", {
      href: `#/order/${n.order_id}`, class: `notice ${n.read_at ? "" : "unread"}`,
      onclick: () => { if (!n.read_at) rpc("mark_read", { p_event_ids: [n.event_id] }).then(refreshUnread); },
    }, h("span", {}, n.summary), h("span", { class: "tiny muted" }, `${n.actor_name || ""} · ${viaText(n.via)} · `, timeEl(n.created_at))))
      : h("div", { class: "empty" }, t("no_notifications"))));
}
async function refreshUnread() {
  try {
    const list = await rpc("my_notifications", { p_unread_only: true, p_limit: 200, p_lang: getLang() });
    const setBadge = (href, label, n) => {
      const b = document.querySelector(`.top a[href='${href}']`);
      if (b) { b.querySelector(".badge")?.remove(); b.setAttribute("aria-label", t(label, { n })); if (n) b.append(h("span", { class: "badge", "aria-hidden": "true" }, n > 99 ? "99+" : n)); }
    };
    const n = list.filter((x) => !x.message_id).length, m = list.filter((x) => x.message_id).length;
    if (n !== unread) { unread = n; setBadge("#/notifications", "notifications_label", n); }
    if (m !== unreadMsg) { unreadMsg = m; setBadge("#/messages", "messages_label", m); }
    document.title = n + m ? `(${n + m}) ${t("app_name")}` : t("app_name");   // 电脑上开着别的标签页也看得到
  } catch { /* 网络不好时下次再试 */ }
}

// ------------------------------------------------------------------ 留言板
const MSG_SELECT = "id,kind,body,via,created_at,thread_user,author:profiles!messages_author_id_fkey(id,name,role)";
async function latestAnnouncement() {
  const { data } = await sb.from("messages").select(MSG_SELECT).eq("kind", "announcement").order("created_at", { ascending: false }).limit(1);
  return data?.[0] || null;
}
// 销售、司机首页最上面的公告
function announcementBar(a) {
  if (!a) return unreadMsg ? h("a", { href: "#/messages", class: "info", "data-section": "announcement-bar" }, t("msg_unread_link", { n: unreadMsg })) : null;
  return h("section", { class: "ann-bar", "data-section": "announcement-bar", "aria-labelledby": "ann-h" },
    h("div", { class: "ann-text" },
      h("h2", { id: "ann-h" }, t("announcement")),
      h("p", { class: "ann-body" }, a.body), h("span", { class: "tiny muted" }, `${a.author?.name || ""} · ${viaText(a.via)} · `, timeEl(a.created_at)),
      unreadMsg ? h("a", { href: "#/messages", class: "small" }, t("msg_unread_link", { n: unreadMsg })) : null));
}
// 一条对话：取最新的 200 条，再按先后排好
async function loadThread(uid) {
  const { data, error } = await sb.from("messages").select(MSG_SELECT).eq("thread_user", uid).order("id", { ascending: false }).limit(200);
  if (error) throw error;
  return data.reverse();
}
const threadBox = (rows) => h("div", { class: "thread", "data-section": "thread", "data-scroll-end": "" },
  rows.length >= 200 ? h("div", { class: "tiny muted", style: "text-align:center" }, t("msg_recent_only")) : null,
  rows.length ? rows.map(msgBubble) : h("div", { class: "empty" }, t("msg_none_yet")));
function msgBubble(x) {
  const mine = x.author?.id === me.id || (me.role === "company" && x.author?.role === "company");
  return h("div", { class: `msg ${mine ? "mine" : ""}` },
    h("span", { class: "msg-body" }, x.body),
    h("span", { class: "tiny muted" }, `${x.author?.id === me.id ? t("me") : x.author?.name || ""} · ${viaText(x.via)} · `, timeEl(x.created_at)));
}
function annItem(x) {
  return h("div", { class: "notice" }, h("span", { class: "msg-body" }, x.body),
    h("span", { class: "tiny muted" }, `${x.author?.name || ""} · ${viaText(x.via)} · `, timeEl(x.created_at)));
}
function composer(labelText, btnText, send) {
  const ta = h("textarea", { class: "i", id: "msg-input", rows: "3", maxlength: "2000" });
  const err = h("div", { class: "err", role: "alert", hidden: true });
  const btn = h("button", { class: "btn primary", type: "submit" }, btnText);
  return h("form", { class: "stack composer", onsubmit: async (e) => {
    e.preventDefault();
    if (!ta.value.trim()) { err.textContent = t("msg_write_first"); err.hidden = false; return; }
    btn.disabled = true; err.hidden = true;
    try { await send(ta.value.trim()); toast(t("msg_sent")); route(); }
    catch (ex) { err.textContent = errText(ex); err.hidden = false; btn.disabled = false; }
  } }, h("label", { class: "f", for: "msg-input" }, labelText), ta, err, h("div", { class: "row", style: "justify-content:flex-end" }, btn));
}
async function messagesView(sub) {
  const company = me.role === "company" || me.role === "admin";
  if (!company) {
    const [{ data: anns }, mine] = await Promise.all([
      sb.from("messages").select(MSG_SELECT).eq("kind", "announcement").order("created_at", { ascending: false }).limit(20),
      loadThread(me.id),
    ]);
    if (unreadMsg) { await rpc("mark_messages_read", { p_thread: null, p_announcements: false }); await refreshUnread(); }
    return h("div", { class: "narrow stack" }, backLink("#/", t("back")),
      h("h1", { style: "font-size:20px" }, t("messages")),
      h("h2", { class: "small muted" }, t("announcement")),
      h("div", { class: "list" }, anns?.length ? anns.map(annItem) : h("div", { class: "empty" }, t("ann_none"))),
      h("div", { class: "row", style: "justify-content:space-between" }, h("h2", { class: "small muted" }, t("me_and_company")), h("span", { class: "chip" }, t("private_to_company"))),
      threadBox(mine),
      composer(t("write_to_company"), t("send"), (body) => rpc("post_message", { p_body: body, p_to: null, p_announcement: false, p_via: null })),
      h("p", { class: "tiny muted", style: "margin:0" }, t("msg_agent_hint")));
  }
  const threads = await rpc("message_threads", {});
  const pick = sub || "announcements";
  const sel = threads.find((x) => x.user_id === pick);
  const nav = h("nav", { class: "threads", "aria-label": t("messages") },
    h("a", { href: "#/messages/announcements", class: "who-row", "aria-current": pick === "announcements" ? "page" : null },
      h("span", { class: "avatar blue" }, icon(I.megaphone, 18)),
      h("span", { class: "who-text" }, h("b", {}, t("announcement")), h("span", { class: "small muted" }, t("ann_everyone")))),
    h("span", { class: "tiny muted", style: "padding:8px 12px 0" }, t("direct_hint")),
    threads.map((x) => h("a", { href: `#/messages/${x.user_id}`, class: "who-row", "aria-current": pick === x.user_id ? "page" : null },
      h("span", { class: "avatar" }, (x.name || "?").slice(0, 1)),
      h("span", { class: "who-text" },
        h("span", { class: "row", style: "justify-content:space-between;gap:8px;flex-wrap:nowrap" }, h("b", { class: "one-line" }, x.name, x.active === false ? h("span", { class: "tiny muted", style: "font-weight:400" }, ` (${t("disabled_badge")})`) : null), x.last_at ? h("span", { class: "tiny muted", style: "flex:none" }, timeEl(x.last_at)) : null),
        h("span", { class: "small muted one-line" }, x.last_body || roleLabel(x.role))),
      x.unread && x.user_id !== pick ? h("span", { class: "count" }, x.unread) : null)));
  let panel;
  if (!sel) {
    const { data: anns } = await sb.from("messages").select(MSG_SELECT).eq("kind", "announcement").order("created_at", { ascending: false }).limit(50);
    await rpc("mark_messages_read", { p_thread: null, p_announcements: true });
    panel = h("section", { class: "card thread-card", "aria-labelledby": "th-h" },
      h("div", { class: "row" }, h("h2", { id: "th-h", style: "font-size:16px" }, t("announcement")), h("span", { class: "chip blue" }, t("ann_everyone"))),
      me.role === "company" ? composer(t("post_announcement_label"), t("post_announcement"), (body) => rpc("post_message", { p_body: body, p_to: null, p_announcement: true, p_via: null })) : null,
      h("div", { class: "list" }, anns?.length ? anns.map(annItem) : h("div", { class: "empty" }, t("ann_none"))));
  } else {
    const rows = await loadThread(sel.user_id);
    if (sel.unread) await rpc("mark_messages_read", { p_thread: sel.user_id, p_announcements: false });
    panel = h("section", { class: "card thread-card", "aria-labelledby": "th-h" },
      h("div", { class: "row" }, h("h2", { id: "th-h", style: "font-size:16px" }, sel.name), h("span", { class: "chip" }, t("private_between", { name: sel.name }))),
      threadBox(rows),
      sel.active === false ? h("div", { class: "info" }, t("msg_user_inactive")) : me.role === "company" ? composer(t("reply_to", { name: sel.name }), t("send_to", { name: sel.name }),
        (body) => rpc("post_message", { p_body: body, p_to: sel.user_id, p_announcement: false, p_via: null }))
        : h("div", { class: "info" }, t("admin_messages_read_only")));
  }
  await refreshUnread();
  return h("div", { class: "page stack" }, h("h1", { style: "font-size:20px" }, t("messages")), h("div", { class: "split" }, h("div", { class: "side thread-nav" }, nav), h("div", { class: "main" }, panel)));
}

// ------------------------------------------------------------------ 设置：语言、Agent 令牌、账号管理
async function settingsView() {
  const tokens = await api("/tokens");
  const tokenBox = h("div", { class: "stack" });
  const label = h("input", { class: "i", id: "tlabel", placeholder: t("agent_name_ph") });
  const sec = [
    h("section", { class: "card" }, h("h2", {}, h("label", { for: "langsel" }, t("my_language"))),
      langSelect(async (l) => {
        setLang(l, true);
        try { await rpc("set_my_lang", { p_lang: l }); me.lang = l; } catch (e) { toast(errText(e)); }
        route();
      }),
      h("p", { class: "small muted", style: "margin:0" }, t("language_hint"))),
    h("section", { class: "card" }, h("h2", {}, t("my_tokens")),
      h("p", { class: "small muted", style: "margin:0" }, t("tokens_intro")),
      tokens.length ? h("div", { class: "list" }, tokens.map((tk) => h("div", { class: "row", style: "justify-content:space-between" },
        h("span", {}, tk.label, h("span", { class: "tiny muted" }, ` · ${t("created_at", { t: fmtTime(tk.created_at) })} · ${tk.last_used_at ? t("last_used", { t: fmtTime(tk.last_used_at) }) : t("never_used")}`)),
        h("button", { class: "btn link danger", type: "button", onclick: async () => { await api(`/tokens/${tk.id}`, { method: "DELETE" }); toast(t("revoked")); route(); } }, t("revoke")))))
        : h("span", { class: "small muted" }, t("no_tokens")),
      h("div", { class: "row" }, h("label", { class: "sr", for: "tlabel" }, t("agent_name")), h("div", { style: "flex:1 1 200px" }, label),
        h("button", { class: "btn primary", type: "button", onclick: async () => {
          try {
            const r = await api("/tokens", { method: "POST", body: JSON.stringify({ label: label.value || "Agent" }) });
            const docs = DOCS[getLang()];
            tokenBox.replaceChildren(h("div", { class: "note" }, r.message),
              h("div", { class: "code" }, t("token_block", { api: API, token: r.token, docs })),
              h("button", { class: "btn", type: "button", onclick: () => navigator.clipboard.writeText(t("copy_text", { api: API, token: r.token, docs })).then(() => toast(t("copied"))) }, t("copy_for_agent")));
          } catch (e) { toast(errText(e)); }
        } }, t("create_token"))),
      tokenBox),
  ];
  sec.push(await webhookSection());
  if (isAdmin()) sec.push(h("a", { href: "#/admin", class: "btn" }, icon(I.people, 16), t("accounts")));
  sec.push(passwordSection());
  // 只退出这台设备；在别的手机、电脑上还登着的不受影响
  sec.push(h("button", { class: "btn", type: "button", "data-action": "sign-out", onclick: async () => {
    store.del(draftKey()); await sb.auth.signOut({ scope: "local" }); me = null; loginView(); } }, t("sign_out")));
  return h("div", { class: "narrow stack" }, h("h1", { style: "font-size:20px" }, t("settings")), ...sec);
}

// 自己改密码：先用现在的密码确认是本人
function passwordSection() {
  const field = (id, ac) => h("input", { class: "i", id, type: "password", autocomplete: ac, required: true });
  const cur = field("pw-cur", "current-password"), next = field("pw-new", "new-password");
  const err = h("div", { class: "err", role: "alert", hidden: true });
  const btn = h("button", { class: "btn primary", type: "submit", style: "align-self:flex-start" }, t("save_password"));
  const fail = (m) => { err.textContent = m; err.hidden = false; btn.disabled = false; };
  return h("form", { class: "card", "data-section": "password", novalidate: true, onsubmit: async (e) => {
    e.preventDefault(); err.hidden = true;
    if (next.value.length < 8) return fail(t("password_short"));
    btn.disabled = true;
    const { data: { session } } = await sb.auth.getSession();
    const r = await sb.auth.signInWithPassword({ email: session?.user?.email, password: cur.value });
    if (r.error) return fail(/invalid/i.test(r.error.message) ? t("password_wrong") : errText(r.error));
    const { error } = await sb.auth.updateUser({ password: next.value });
    if (error) return fail(/different|same/i.test(error.message) ? t("password_same") : errText(error));
    cur.value = ""; next.value = ""; btn.disabled = false; toast(t("password_changed"));
  } }, h("h2", {}, t("change_password")), err,
    h("label", { class: "f", for: "pw-cur" }, t("current_password"), cur),
    h("label", { class: "f", for: "pw-new" }, t("new_password"), next), btn);
}

// Agent 接收网址（Webhook）
async function webhookSection() {
  const wh = await api("/webhook").catch(() => ({ url: null }));
  const url = h("input", { class: "i", id: "whurl", type: "url", inputmode: "url", placeholder: "https://…", value: wh.url || "" });
  const status = wh.url ? h("p", { class: "tiny muted", style: "margin:0" },
    wh.last_error ? t("webhook_last_error", { e: wh.last_error }) : wh.last_ok_at ? t("webhook_last_ok", { t: fmtTime(wh.last_ok_at) }) : t("webhook_none_yet")) : null;
  const run = (fn) => async (e) => { const b = e.currentTarget; b.disabled = true; try { await fn(); } catch (ex) { toast(errText(ex)); } b.disabled = false; };
  return h("section", { class: "card", "data-section": "webhook" },
    h("h2", {}, t("webhook_title")),
    h("p", { class: "small muted", style: "margin:0" }, t("webhook_intro")),
    h("label", { class: "f", for: "whurl" }, t("webhook_url"), url),
    h("div", { class: "row" },
      h("button", { class: "btn primary", type: "button", "data-action": "save-webhook", onclick: run(async () => {
        const r = await api("/webhook", { method: "PUT", body: JSON.stringify({ url: url.value }) }); toast(r.message); route(); }) }, t("save")),
      wh.url ? h("button", { class: "btn", type: "button", "data-action": "test-webhook", onclick: run(async () => {
        const r = await api("/webhook/test", { method: "POST" }); toast(r.message); }) }, t("send_test")) : null,
      wh.url ? h("button", { class: "btn link danger", type: "button", onclick: run(async () => {
        const r = await api("/webhook", { method: "DELETE" }); toast(r.message); route(); }) }, t("remove")) : null),
    status,
    wh.secret ? h("details", {}, h("summary", { class: "tiny muted" }, t("webhook_secret")), h("div", { class: "code" }, wh.secret)) : null);
}

async function adminView() {
  if (!isAdmin()) { location.hash = "#/"; return null; }
  driversCache = null;  // 司机名单可能会变，回看板时重新读
  const users = await api("/admin/users");
  const f = { name: h("input", { class: "i", id: "nu-name" }), login: h("input", { class: "i", id: "nu-login", placeholder: t("login_ph") }),
    pw: h("input", { class: "i", id: "nu-pw", type: "text", placeholder: t("password_ph") }),
    role: h("select", { class: "i", id: "nu-role" }, ROLES.map((k) => h("option", { value: k }, roleLabel(k)))),
    lang: h("select", { class: "i", id: "nu-lang" }, Object.entries(LANGS).map(([k, v]) => h("option", { value: k, selected: getLang() === k }, v))) };
  const patch = async (u, body, okMsg) => {
    try { const r = await api(`/admin/users/${u.id}`, { method: "PATCH", body: JSON.stringify(body) }); toast(okMsg || r.message); }
    catch (e) { toast(errText(e)); }
    route();
  };
  const row = (u) => {
    const self = u.id === me.id;
    const roleSel = h("select", { class: "i", "aria-label": t("role"), "data-user": u.login || u.id, onchange: async (e) => {
      const role = e.target.value;
      if (!confirm(t("change_role_confirm", { name: u.name, role: roleLabel(role) }))) { e.target.value = u.role; return; }
      await patch(u, { role }, t("role_changed", { name: u.name, role: roleLabel(role) }));
    } }, ROLES.map((k) => h("option", { value: k, selected: u.role === k }, roleLabel(k))));
    return h("div", { class: "user-row", "data-login": u.login || "", style: u.active ? "" : "opacity:.6" },
      h("div", { class: "user-main" },
        h("strong", {}, u.name, self ? h("span", { class: "tiny muted" }, ` (${t("you")})`) : null),
        h("span", { class: "tiny muted" }, [u.login, LANGS[u.lang], u.active ? t("active_badge") : t("disabled_badge"),
          u.tokens ? t("tokens_n", { n: u.tokens }) : null].filter(Boolean).join(" · "))),
      h("div", { class: "user-role" }, roleSel,
        u.role === "company" ? h("label", { class: "row tiny", style: "gap:6px;min-height:32px" },
          h("input", { type: "checkbox", checked: u.is_admin, disabled: self, onchange: (e) => patch(u, { is_admin: e.target.checked }) }), t("can_manage")) : null),
      h("div", { class: "user-actions" },
        h("button", { class: "btn link", type: "button", onclick: async () => {
          const pw = prompt(t("new_password_prompt", { name: u.name })); if (!pw) return;
          try { await api(`/admin/users/${u.id}/password`, { method: "POST", body: JSON.stringify({ password: pw }) }); toast(t("password_reset")); } catch (e) { toast(errText(e)); }
        } }, t("reset_password")),
        u.tokens ? h("button", { class: "btn link", type: "button", onclick: async () => {
          await api(`/admin/users/${u.id}/tokens/reset`, { method: "POST" }); toast(t("tokens_revoked")); route(); } }, t("revoke_tokens")) : null,
        self ? null : h("button", { class: "btn link", type: "button", "data-action": "toggle-active", onclick: () => patch(u, { active: !u.active }) }, u.active ? t("disable") : t("enable")),
        self ? null : h("button", { class: "btn link danger", type: "button", "data-action": "delete-user", onclick: async () => {
          if (!confirm(t("delete_confirm", { name: u.name }))) return;
          try { const r = await api(`/admin/users/${u.id}`, { method: "DELETE" }); toast(r.message); } catch (e) { toast(errText(e)); }
          route();
        } }, t("delete_account"))));
  };
  const groups = ROLES.map((r) => {
    const list = users.filter((u) => u.role === r);
    return h("section", { class: "card", "data-role": r },
      h("h2", {}, `${roleLabel(r)} · ${list.length}`),
      r === "admin" ? h("p", { class: "tiny muted", style: "margin:0" }, t("role_hint_admin")) : null,
      list.length ? h("div", { class: "user-list" }, list.map(row)) : h("span", { class: "tiny muted" }, t("none_yet")));
  });
  return h("div", { class: "narrow stack", style: "max-width:860px" },
    h("h1", { style: "font-size:20px" }, t("accounts")),
    h("p", { class: "small muted", style: "margin:0" }, t("accounts_intro")),
    ...groups,
    h("section", { class: "card", "data-section": "add-account" }, h("h2", {}, t("add_account")),
      h("div", { class: "grid2" }, h("label", { class: "f", for: "nu-name" }, t("name"), f.name), h("label", { class: "f", for: "nu-role" }, t("role"), f.role),
        h("label", { class: "f", for: "nu-login" }, t("login"), f.login), h("label", { class: "f", for: "nu-pw" }, t("initial_password"), f.pw),
        h("label", { class: "f", for: "nu-lang" }, t("user_lang"), f.lang)),
      h("p", { class: "tiny muted", style: "margin:0" }, t("no_email_hint")),
      h("button", { class: "btn primary", type: "button", "data-action": "add-user", onclick: async () => {
        try {
          const r = await api("/admin/users", { method: "POST", body: JSON.stringify({ name: f.name.value, role: f.role.value, login: f.login.value, password: f.pw.value, lang: f.lang.value }) });
          toast(r.message); route();
        } catch (e) { toast(errText(e)); }
      } }, t("add"))));
}

// ------------------------------------------------------------------ 路由与启动
const isHome = (hash) => !/^#\/(new|order|notifications|messages|settings|admin|history)/.test(hash);
function viewFor(hash) {
  let m;
  if (hash === "#/new") return newOrderView();
  if ((m = hash.match(/^#\/order\/(\d+)\/edit$/))) return editView(Number(m[1]));
  if ((m = hash.match(/^#\/order\/(\d+)\/(cancel|undo)$/))) return reasonView(m[2], Number(m[1]));
  if ((m = hash.match(/^#\/order\/(\d+)$/))) return orderView(Number(m[1]));
  if (hash === "#/notifications") return notificationsView();
  if ((m = hash.match(/^#\/messages(?:\/([\w-]+))?$/))) return messagesView(m[1] || null);
  if (hash === "#/settings") return settingsView();
  if (hash === "#/admin") return adminView();
  if (/^#\/history(\?|$)/.test(hash)) return historyView(hashParams());
  return homeView();
}
// 每个页面函数返回内容，由这里统一显示。点得快时，先点的那页如果回来得晚就丢掉。
// keep：原地刷新，不滚回顶部；quiet：后台自动刷新，内容没变就不动，正在操作时也不动。
async function route({ keep = false, quiet = false } = {}) {
  if (!me) return;
  const seq = quiet ? routeSeq : ++routeSeq;
  const hash = location.hash || "#/";
  let view;
  try { view = await viewFor(hash); }
  catch (e) {
    if (quiet) { markRefreshed(false); return; }
    view = h("div", { class: "narrow stack" }, backLink(), h("div", { class: "err" }, t("error_prefix") + errText(e)),
      h("button", { class: "btn", type: "button", onclick: () => route() }, t("try_again")));
  }
  if (!me || seq !== routeSeq || view == null) return;
  loadedAt = Date.now();
  if (quiet) {
    if (busy()) return;
    const next = h("main", {}, ...[view].flat()), cur = app.querySelector("main");
    if (cur && cur.innerHTML === next.innerHTML) return markRefreshed(true);
  }
  const y = window.scrollY;
  shell(...[view].flat());
  window.scrollTo(0, keep || quiet ? y : 0);
}
// 正在填东西、选司机、拍照或提交时，不要自动刷新
function busy() {
  if (pickerOpen || document.querySelector("main .busy, main [disabled], main [data-hold]")) return true;
  const a = document.activeElement;
  if (a && a.closest?.("main") && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName)) return true;
  return [...document.querySelectorAll("main select[data-order]")].some((x) => x.value);
}
function markRefreshed(ok) {
  const el = document.querySelector("[data-refreshed]");
  if (el) el.textContent = ok ? t("refreshed_now") : t("refresh_failed", { t: fmtClock(loadedAt) });
}
// 首页每分钟自动更新一次；切回这个页面时也更新（订单详情只在切回来时更新）
async function tick(back = false) {
  await refreshUnread();
  if (!me || document.hidden || busy() || Date.now() - loadedAt < 15000) return;
  const hash = location.hash || "#/";
  if (isHome(hash) || (back && /^#\/order\/\d+$/.test(hash))) await route({ quiet: true });
}

async function boot() {
  const { data: { session } } = await sb.auth.getSession();
  if (!session) return loginView();
  const { data, error } = await sb.from("profiles").select("id,name,role,is_admin,active,lang").eq("id", session.user.id).maybeSingle();
  if (!error && !data && (await rpc("needs_bootstrap", {}).catch(() => false))) return bootstrapView();
  if (error) return loginView(errText(error));   // 网络不好不等于账号有问题
  if (!data || !data.active) { await sb.auth.signOut({ scope: "local" }); return loginView(t("account_not_ready")); }
  me = data;
  setLang(detectLang(me.lang));
  // 在登录页选过语言的，同步到账号上，这样 Agent 收到的回复也是这个语言
  const saved = savedLang();
  if (saved && saved !== me.lang && ["zh", "en", "es"].includes(saved)) rpc("set_my_lang", { p_lang: saved }).then(() => (me.lang = saved)).catch(() => {});
  await refreshUnread();
  clearInterval(pollTimer);
  pollTimer = setInterval(tick, 60000);
  route();
}

window.addEventListener("hashchange", () => route());
document.addEventListener("visibilitychange", () => { if (!document.hidden && me) tick(true); });
sb.auth.onAuthStateChange((ev) => { if (ev === "SIGNED_OUT") { me = null; loginView(); } });
boot();
