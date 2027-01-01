// 按角色走查：管理员、销售、公司、司机各自把常见操作和容易出错的情况走一遍。
// 和 e2e_ui.mjs 不同，这里遇到问题不立刻停下，而是记下来继续走，最后写一份报告 screenshots/walkthrough/报告.md。
// 每一屏都截图，并自动检查：页面脚本错误、手机上横向溢出、图片显示不出来、坏掉的文字占位符。
// 前提：e2e_api.sh 已经建好账号（boss@example.com、sales-a、sales-b、office2、wang01、li02）。
import { chromium } from "playwright";
import fs from "node:fs";
import zlib from "node:zlib";

const WEB = process.env.WEB_URL || "http://127.0.0.1:8080/";
const OUT = "screenshots/walkthrough";
fs.mkdirSync(OUT, { recursive: true });
const PHOTO = "/tmp/walk-photo.png";
fs.writeFileSync(PHOTO, makePng(640, 480));

const results = [];   // { role, step, ok, detail }
const shots = [];
let role = "";
let n = 0;
const ok = (step, cond, detail = "") => { results.push({ role, step, ok: !!cond, detail }); console.log(`${cond ? "通过" : "问题"}：[${role}] ${step}${detail ? "（" + detail + "）" : ""}`); return !!cond; };

const browser = await chromium.launch();
const PHONE = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true };
const DESK = { viewport: { width: 1360, height: 900 } };

async function open(opts, login, pw, locale = "zh-CN", keepLang = false) {
  const ctx = await browser.newContext({ ...opts, locale, timezoneId: "America/Toronto" });
  const page = await ctx.newPage();
  page.errors = [];
  page.on("pageerror", (e) => page.errors.push(e.message));
  page.on("console", (m) => { if (m.type() === "error" && !/favicon|Failed to load resource/.test(m.text())) page.errors.push(m.text()); });
  page.on("dialog", (d) => d.accept(page.nextPrompt ?? undefined));
  await page.goto(WEB);
  await page.fill("#login", login);
  await page.fill("#pw", pw);
  await page.click("button[type=submit]");
  await page.waitForSelector(".top", { timeout: 15000 });
  // 前面的测试可能把这个账号切成了别的语言，走查统一用中文（除非指定）
  if (keepLang !== true) {
    await page.goto(WEB + "#/settings");
    await page.waitForSelector("#langsel");
    if ((await page.locator("#langsel").inputValue()) !== "zh") {
      await page.selectOption("#langsel", "zh");
      await page.waitForSelector("h1:has-text('设置')");
    }
    await page.goto(WEB + "#/");
    await page.waitForSelector("h1:has-text('设置')", { state: "detached" });
    await page.waitForSelector("main .bcols, main .list, main .empty");
  }
  return { ctx, page };
}

async function shot(page, name) {
  n += 1;
  await page.waitForTimeout(500);
  const file = `${String(n).padStart(2, "0")}-${role}-${name}.png`;
  await page.screenshot({ path: `${OUT}/${file}`, fullPage: true });
  shots.push(file);
  // 自动检查
  const info = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    broken: [...document.images].filter((i) => i.complete && i.getAttribute("src") && i.naturalWidth === 0).length,
    placeholders: (document.body.innerText.match(/\{[a-z_]+\}|undefined|NaN|\[object Object\]/g) || []).slice(0, 3),
    wide: window.innerWidth,
  }));
  if (info.overflow > 2) ok(`${name}：页面没有横向溢出`, false, `宽 ${info.wide}，多出 ${info.overflow}px`);
  if (info.broken) ok(`${name}：图片都能显示`, false, `${info.broken} 张显示不出来`);
  if (info.placeholders.length) ok(`${name}：没有坏掉的文字`, false, info.placeholders.join("、"));
  if (page.errors.length) { ok(`${name}：没有脚本错误`, false, page.errors.join("；").slice(0, 300)); page.errors = []; }
}

async function step(name, fn, page) {
  try { await fn(); }
  catch (e) {
    ok(name, false, "出错：" + String(e.message || e).split("\n")[0].slice(0, 200));
    if (page) await shot(page, "出错-" + name.slice(0, 12)).catch(() => {});
  }
}

const text = async (page, sel = "main") => (await page.locator(sel).first().innerText().catch(() => ""));
// 等新弹出的提示（不会读到上一条还没消失的）
const toastText = async (page, before) => {
  const start = before ?? 0;
  await page.waitForFunction((k) => Number(document.querySelector(".toast")?.dataset.n || 0) > k, start, { timeout: 5000 }).catch(() => {});
  return (await page.locator(".toast").last().innerText().catch(() => "")).trim();
};
const clickForToast = async (page, locator) => {
  const before = await page.evaluate(() => Number(document.querySelector(".toast")?.dataset.n || 0));
  await locator.click();
  return toastText(page, before);
};
const orderIdFromUrl = (page) => Number((page.url().match(/order\/(\d+)/) || [])[1]);

// =====================================================================================
// 1. 管理员（电脑）
role = "管理员";
let { ctx, page } = await open(DESK, "boss@example.com", "boss-pass-1234");
await step("看板能打开", async () => { await page.waitForSelector(".bcols"); await shot(page, "看板"); ok("看板能打开", true); }, page);
await step("账号管理页面", async () => {
  await page.click("a[href='#/admin']");
  await page.waitForSelector("h1:has-text('账号管理')");
  const body = await text(page);
  ok("账号管理页按角色列出所有人", /销售 ·/.test(body) && /公司 ·/.test(body) && /司机 ·/.test(body) && /管理员 ·/.test(body));
  await shot(page, "账号管理");
  // 密码太短
  await page.fill("#nu-name", "测试销售三");
  await page.fill("#nu-login", "ventas03");
  await page.fill("#nu-pw", "123");
  const t1 = await clickForToast(page, page.locator("button[data-action=add-user]"));
  ok("密码太短时给出提示", /8/.test(t1), t1);
  await page.fill("#nu-pw", "pass-ventas03");
  await page.selectOption("#nu-lang", "es");
  const t2 = await clickForToast(page, page.locator("button[data-action=add-user]"));
  ok("能添加新销售账号", /ventas03/.test(t2), t2);
  await page.waitForSelector(".user-row[data-login='ventas03']");
  ok("新账号出现在销售里，语言是 Español", /Español/.test(await page.locator(".user-row[data-login='ventas03']").innerText()));
  // 同一个登录名再加一次
  await page.fill("#nu-name", "重复");
  await page.fill("#nu-login", "ventas03");
  await page.fill("#nu-pw", "pass-ventas03");
  const t3 = await clickForToast(page, page.locator("button[data-action=add-user]"));
  ok("重复的登录名会被拒绝，并用中文说明", /已经有人用了/.test(t3), t3);
  // 再建一个临时账号，用来改角色和删除
  await page.fill("#nu-name", "临时工");
  await page.fill("#nu-login", "temp09");
  await page.fill("#nu-pw", "pass-temp09");
  await page.selectOption("#nu-role", "driver");
  await clickForToast(page, page.locator("button[data-action=add-user]"));
  await page.waitForSelector("section[data-role=driver] .user-row[data-login='temp09']");
  await page.locator(".user-row[data-login='temp09'] select").selectOption("admin");
  await page.waitForSelector("section[data-role=admin] .user-row[data-login='temp09']");
  ok("在列表里直接改角色（司机改成管理员）", true);
  await shot(page, "改角色后");
  await page.locator(".user-row[data-login='temp09'] button[data-action=toggle-active]").click();
  await page.waitForTimeout(1200);
  ok("能停用账号", /已停用/.test(await page.locator(".user-row[data-login='temp09']").innerText()));
  const t4 = await clickForToast(page, page.locator(".user-row[data-login='temp09'] button[data-action=delete-user]"));
  ok("没有订单记录的账号能直接删除", /已删除/.test(t4), t4);
  await page.waitForTimeout(800);
  ok("删除后列表里没有了", (await page.locator(".user-row[data-login='temp09']").count()) === 0);
  ok("自己那一行没有停用和删除按钮", (await page.locator(".user-row:has-text('你自己') [data-action]").count()) === 0);
  await shot(page, "删除账号后");
}, page);
await step("保存 Agent 接收网址（跨域 PUT）", async () => {
  await page.goto(WEB + "#/settings");
  await page.waitForSelector("#whurl");
  await page.fill("#whurl", "https://example.com/hook");
  const t5 = await clickForToast(page, page.locator("button[data-action=save-webhook]"));
  ok("网页上能保存接收网址", /已保存/.test(t5), t5);
  await page.waitForSelector("button:has-text('发一条测试')");
  await page.locator("[data-section=webhook] button:has-text('删除')").click();
  await page.waitForSelector("button:has-text('发一条测试')", { state: "detached" });
}, page);
await step("自己改密码", async () => {
  const change = async (a, b) => { await page.fill("#pw-cur", a); await page.fill("#pw-new", b); await page.click("[data-section=password] button[type=submit]"); };
  await change("not-my-password", "boss-pass-5678");
  await page.waitForSelector("[data-section=password] .err:not([hidden])");
  ok("现在的密码不对会提示", /不对/.test(await page.locator("[data-section=password] .err").innerText()));
  await change("boss-pass-1234", "boss-pass-5678");
  await page.waitForSelector(".toast:has-text('密码已改好')");
  await page.waitForTimeout(500);
  await change("boss-pass-5678", "boss-pass-1234");
  await page.waitForFunction(() => document.querySelector("#pw-cur").value === "");
  ok("能自己改密码，改完不会被退出", (await page.locator("h1:has-text('设置')").count()) === 1);
}, page);
await step("令牌生成与作废", async () => {
  await page.click("a[href='#/settings']");
  await page.waitForSelector("#tlabel");
  await page.fill("#tlabel", "测试Agent");
  await page.click("button:has-text('生成令牌')");
  await page.waitForSelector(".code");
  const code = await page.locator(".code").innerText();
  ok("生成令牌后显示接口地址和令牌", /oh_[0-9a-f]{20,}/.test(code) && /functions\/v1\/api/.test(code));
  await shot(page, "生成令牌");
  await page.reload(); await page.waitForSelector("text=我的 Agent 令牌");
  const before = await page.locator("button:has-text('作废')").count();
  await page.locator("button:has-text('作废')").first().click();
  await page.waitForTimeout(1500);
  ok("令牌能作废", (await page.locator("button:has-text('作废')").count()) === before - 1);
}, page);
await ctx.close();

// =====================================================================================
// 2. 销售（手机）
role = "销售";
({ ctx, page } = await open(PHONE, "sales-a", "pass-sales-a"));
let newOrder = 0;
await step("首页", async () => { await shot(page, "我的订单"); ok("首页显示我的订单", /我的订单/.test(await text(page))); }, page);
await step("新建订单的检查", async () => {
  await page.click("a[href='#/new']");
  await page.waitForSelector("h1:has-text('新建订单')");
  await page.click("button:has-text('发回公司')");
  ok("不填客户时用网站语言提示", /客户/.test(await page.locator(".err").innerText()));
  await page.getByLabel("客户 *").fill("走查汽修");
  await page.locator("input[type=number]").first().fill("");
  await page.click("button:has-text('发回公司')");
  ok("不填数量时提示", /货品|数量/.test(await page.locator(".err").innerText()));
  await shot(page, "新建订单-提示");
}, page);
await step("提交完整订单", async () => {
  await page.setInputFiles("label.photo-add input[type=file]", [PHOTO, PHOTO]);
  await page.locator("input[placeholder*='5W-30']").first().fill("5W-30 4L");
  await page.locator("input[type=number]").first().fill("10");
  await page.getByRole("button", { name: "轮胎" }).click();
  await page.locator("input[placeholder*='5W-30']").nth(1).fill("225/65R17");
  await page.locator("input[type=number]").nth(1).fill("4");
  await page.getByLabel("送货地址").fill("88 Walk Rd, Markham");
  await page.getByLabel("收货人").fill("陈先生 905-222-3333");
  await page.getByLabel("要求送达日期").fill(new Date(Date.now() + 86400000).toLocaleDateString("sv-SE"));
  await page.getByLabel("备注").fill("后门卸货");
  await shot(page, "新建订单-填好");
  await page.click("button:has-text('发回公司')");
  await page.waitForURL(/#\/order\/\d+$/, { timeout: 20000 });
  newOrder = orderIdFromUrl(page);
  await page.waitForSelector("text=货品清单");
  const body = await text(page);
  ok("提交后进入订单详情", newOrder > 0);
  ok("详情里有下单时间", /下单时间/.test(body) && /\d{4}/.test(body));
  ok("两张订单照片都上传了", (await page.locator("img.photo").count()) >= 2);
  ok("执行状态里显示下单的具体时间", (await page.locator("ol.steps time").count()) >= 1);
  await shot(page, "订单详情");
}, page);
await step("草稿和照片重传", async () => {
  await page.goto(WEB + "#/new");
  await page.waitForSelector("h1:has-text('新建订单')");
  await page.getByLabel("客户 *").fill("断网汽修");
  await page.locator("input[placeholder*='5W-30']").first().fill("5W-20");
  await page.click("button:has-text('发回公司')");
  ok("写了规格没写数量会指出是哪一项", /第 1 项（机油 5W-20）没有填数量/.test(await page.locator(".err").innerText()));
  await page.locator("input[type=number]").first().fill("2");
  await page.goto(WEB + "#/"); await page.waitForSelector("h1:has-text('我的订单')");
  await page.goto(WEB + "#/new"); await page.waitForSelector("[data-section=draft]");
  ok("没提交的内容会留着", (await page.getByLabel("客户 *").inputValue()) === "断网汽修");
  await page.setInputFiles("label.photo-add input[type=file]", PHOTO);
  const block = (r) => r.abort();
  await ctx.route("**/storage/v1/object/photos/**", block);
  await page.click("button:has-text('发回公司')");
  await page.waitForSelector("[data-state=photos-left]");
  ok("照片没传上时说明订单已提交", /订单已经提交成功/.test(await text(page)));
  await shot(page, "照片重传");
  await ctx.unroute("**/storage/v1/object/photos/**", block);
  await page.click("button[data-action=retry-photos]");
  await page.waitForURL(/#\/order\/\d+$/, { timeout: 20000 });
  await page.waitForSelector("text=货品清单");
  ok("重传后照片都在", (await page.locator("img.photo").count()) === 1);
  await page.goto(WEB + "#/"); await page.waitForSelector(".ocard");
  ok("没有变成两张单", (await page.locator(".ocard:has-text('断网汽修')").count()) === 1);
}, page);
let cancelOrder = 0;
await step("再下一张单（后面公司会取消）", async () => {
  await page.goto(WEB + "#/new");
  await page.waitForSelector("h1:has-text('新建订单')");
  await page.locator("input[type=number]").first().fill("3");
  await page.getByLabel("客户 *").fill("要取消的汽修");
  await page.getByLabel("送货地址").fill("1 Cancel St, Markham");
  await page.click("button:has-text('发回公司')");
  await page.waitForURL(/#\/order\/\d+$/, { timeout: 20000 });
  cancelOrder = orderIdFromUrl(page);
  ok("第二张单提交成功", cancelOrder > 0);
  await page.goto(WEB + `#/order/${newOrder}`);
  await page.waitForSelector("text=货品清单");
}, page);
await step("公司处理前销售自己改单", async () => {
  await page.click("a:has-text('修改订单')");
  await page.waitForSelector("text=修改原因");
  await page.locator("input.qtyin").first().fill("12");
  await shot(page, "修改订单");
  await page.click("button:has-text('保存修改')");
  await page.waitForURL(/#\/order\/\d+$/);
  await page.waitForSelector("text=货品清单");
  ok("销售不写原因也能改自己的待处理订单", /12/.test(await text(page)));
  await shot(page, "修改后详情");
}, page);
await step("看不到别人的订单", async () => {
  await page.goto(WEB + "#/order/2");
  await page.waitForSelector(".err");
  ok("打开别的销售的订单会提示无权查看", /无权/.test(await page.locator(".err").innerText()));
}, page);
await ctx.close();

// =====================================================================================
// 3. 公司（电脑）
role = "公司";
({ ctx, page } = await open(DESK, "office2", "pass-office2"));
await step("看板和筛选", async () => {
  await page.waitForSelector(".bcols");
  ok("新订单出现在待公司处理", /走查汽修/.test(await page.locator(".bcol.pending").innerText()));
  ok("看板卡片上有下单时间", (await page.locator(".bcard time").count()) > 0);
  ok("没写地址的单在看板上有提醒", (await page.locator(".bcard .chip:has-text('没有地址')").count()) > 0);
  await shot(page, "看板");
  await page.click("button[data-filter=today]");
  await shot(page, "筛选-今天要送");
  ok("明天要送的单不在“今天要送”里", !/走查汽修/.test(await page.locator(".bcols").innerText()));
  await page.click("button[data-filter=open]");
  await page.fill(".top .search input", "走查");
  await page.keyboard.press("Enter");
  await page.waitForSelector("h1:has-text('搜索“走查”')");
  ok("搜客户名能搜到订单", /走查汽修/.test(await text(page)));
  await shot(page, "搜索");
  await page.goto(WEB + "#/");
  await page.waitForSelector(".bcols");
}, page);
await step("公司在电脑上录电话订单", async () => {
  await page.goto(WEB + "#/");
  await page.waitForSelector(".bcols");
  ok("看板上方有“新建订单”按钮", (await page.locator("a[data-action=new-order]").count()) === 1);
  await page.click("a[data-action=new-order]");
  await page.waitForSelector("h1:has-text('新建订单')");
  ok("公司下单页有“所属销售”选项", (await page.locator("#salesrep").count()) === 1);
  ok("公司下单页照片放在最后、可选", /订单照片（可选）/.test(await text(page)));
  await page.locator("input[placeholder*='5W-30']").first().fill("0W-20");
  await page.locator("input[type=number]").first().fill("8");
  await page.selectOption("#salesrep", { label: "销售甲" });
  await page.getByLabel("客户 *").fill("电话订单汽修");
  await page.getByLabel("送货地址").fill("7 Phone Rd, Markham");
  await shot(page, "公司录电话订单");
  await page.click("button:has-text('保存订单')");
  await page.waitForURL(/#\/order\/\d+$/, { timeout: 20000 });
  await page.waitForSelector("text=货品清单");
  const body = await text(page);
  ok("保存后进入订单详情，可以直接派单", (await page.locator("#drv").count()) === 1);
  ok("详情里显示所属销售和录单人", /销售甲/.test(body) && /录单人/.test(body));
  await shot(page, "电话订单详情");
  await page.goto(WEB + "#/");
  await page.waitForSelector(".bcols");
}, page);
await step("派单与改派", async () => {
  await page.click(`a[href='#/order/${newOrder}']`);
  await page.waitForSelector("text=派给司机");
  ok("没选司机就派单会提示", /司机/.test(await clickForToast(page, page.locator("button[data-action=assign]"))));
  await page.selectOption("#drv", { label: "司机老李" });
  await page.click("button[data-action=assign]");
  await page.waitForSelector("text=改派司机");
  await page.waitForTimeout(3500);
  await page.selectOption("#drv", { label: "司机老王" });
  await page.click("button[data-action=assign]");
  await page.waitForTimeout(1500);
  const body = await text(page);
  ok("改派后司机显示为老王", /司机老王/.test(body));
  ok("执行状态里有派单时间", (await page.locator("ol.steps time").count()) >= 2);
  await shot(page, "派单后详情");
}, page);
await step("在看板上直接把第二张单派给老王", async () => {
  await page.goto(WEB + "#/");
  await page.waitForSelector(".bcols");
  const sel = page.locator(`select[data-order='${cancelOrder}']`);
  ok("待处理的卡片上有派单下拉框", (await sel.count()) === 1);
  await sel.selectOption({ label: "司机老王" });
  await shot(page, "看板直接派单");
  await page.locator(".bcard", { has: sel }).locator("button[data-action=quick-assign]").click();
  await page.waitForSelector(`.bcol.assigned a[href='#/order/${cancelOrder}']`, { timeout: 10000 });
  ok("派单后卡片移到“已派，没出发”一栏", true);
  ok("已派的卡片上有“改派”", (await page.locator(`[data-card='${cancelOrder}'] [data-action=reassign]`).count()) === 1);
  await page.goto(WEB + `#/order/${newOrder}`);
  await page.waitForSelector("text=修改与通知记录");
}, page);
await step("公司改单", async () => {
  await page.click("a:has-text('修改订单')");
  await page.waitForSelector("text=修改原因");
  const addr = page.locator("label:has-text('送货地址') input");
  await addr.fill("99 New Rd, Markham");
  await page.click("button:has-text('保存修改')");
  ok("公司改单不写原因会提示", /原因/.test(await page.locator(".err").innerText()));
  await page.fill("#reason", "客户换了收货地址");
  await page.click("button:has-text('保存修改')");
  await page.waitForURL(/#\/order\/\d+$/);
  await page.waitForSelector("text=修改与通知记录");
  const body = await text(page);
  ok("地址已更新", /99 New Rd/.test(body));
  ok("修改记录里有原因", /客户换了收货地址/.test(body));
  ok("显示“公司已修改”标记", /公司已修改/.test(body));
  await shot(page, "改单后详情");
}, page);
await step("手机宽度下的看板", async () => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(WEB + "#/");
  await page.waitForSelector(".bcols");
  await shot(page, "看板-手机宽度");
  await page.setViewportSize({ width: 1360, height: 900 });
}, page);
await ctx.close();

// =====================================================================================
// 4. 司机（手机）
role = "司机";
({ ctx, page } = await open(PHONE, "li02", "pass-li02"));
await step("被改派的司机", async () => {
  await page.click("a[href='#/notifications']");
  await page.waitForSelector(".notice");
  ok("老李收到“已改派”通知", /改派/.test(await text(page)));
  await page.goto(WEB + `#/order/${newOrder}`);
  await page.waitForSelector(".err");
  ok("老李打不开已改派走的订单", /无权/.test(await page.locator(".err").innerText()));
  await shot(page, "改派后");
}, page);
await ctx.close();

({ ctx, page } = await open(PHONE, "wang01", "pass-wang01"));
await step("在列表上直接出发", async () => {
  const card = page.locator(".ocard", { hasText: "要取消的汽修" });
  ok("列表卡片上有导航按钮", (await card.locator("a:has-text('导航')").count()) === 1);
  await shot(page, "我的送货单");
  await card.locator("button[data-action=start]").click();
  await page.waitForTimeout(1500);
  const card2 = page.locator(".ocard", { hasText: "要取消的汽修" });
  ok("列表上点出发后，卡片变成送货中", /送货中/.test(await card2.innerText()));
  ok("送货中的卡片上直接有“拍照确认送达”", (await card2.locator("[data-action=photo-deliver]").count()) === 1);
  ok("送货中的排在最前面", /要取消的汽修/.test(await page.locator(".ocard").first().innerText()));
  await shot(page, "列表上出发后");
}, page);
await step("送货单", async () => {
  await page.click(`a[href='#/order/${newOrder}']`);
  await page.waitForSelector(`h1:has-text('送货单 #${newOrder}')`);
  const body = await text(page);
  ok("送货单上有派单时间", /派单/.test(body));
  ok("有导航和打电话按钮", (await page.locator("a:has-text('导航')").count()) === 1 && (await page.locator("a:has-text('打电话')").count()) === 1);
  ok("显示公司改过这张单", /改过这张单/.test(body));
  ok("显示备注", /后门卸货/.test(body));
  await shot(page, "送货单-出发前");
  await page.click("button[data-action=start]");
  await page.waitForSelector("button[data-action=start]", { state: "detached" });
  ok("出发后显示出发时间", /出发/.test(await text(page)));
  await shot(page, "送货单-出发后");
}, page);
await step("现场改单", async () => {
  await page.click("a[data-action=edit]");
  await page.waitForSelector("text=修改原因");
  ok("司机改单页面没有送货信息可改", (await page.locator("label:has-text('送货地址')").count()) === 0);
  for (let k = 0; k < 3; k++) await page.locator(".stepper button[aria-label='减少']").first().click();
  ok("用减号把 12 减到 9", (await page.locator("input.qtyin").first().inputValue()) === "9");
  await page.click("button:has-text('保存修改')");
  ok("司机不写原因会提示", /原因/.test(await page.locator(".err").innerText()));
  await page.click(".chip-btn:has-text('客户少要了')");
  ok("点常用原因会填进原因框", (await page.inputValue("#reason")) === "客户少要了");
  await page.locator("input.qtyin").first().fill("");
  await page.click("button:has-text('保存修改')");
  ok("数量空着不会被当成 0", /数量是空的/.test(await page.locator(".err").innerText()));
  await page.locator("input.qtyin").first().fill("9");
  await page.click("button[data-add=rim]");
  await page.locator(".card input[type=number]").last().fill("4");
  await page.fill("#reason", "客户少要了，另加 4 个轮毂");
  await shot(page, "现场改单");
  await page.click("button:has-text('保存修改')");
  await page.waitForURL(/#\/order\/\d+$/);
  await page.waitForSelector("text=要送的货");
  const body = await text(page);
  ok("改后数量是 9", /9\s*箱/.test(body));
  ok("新增的轮毂出现在要送的货里", /轮毂/.test(body));
  await shot(page, "改单后送货单");
}, page);
await step("报告问题", async () => {
  await page.click("button[data-action=issue]");
  await page.waitForSelector("#issue");
  ok("问题不写内容会提示", (await clickForToast(page, page.locator("button:has-text('发送')"))).length > 0);
  await page.click(".chip-btn:has-text('客户不在')");
  await page.click("button:has-text('发送')");
  await page.waitForSelector("text=已报告问题");
  await shot(page, "报告问题后");
}, page);
await step("签收与送达", async () => {
  ok("没拍签收照片时没有单独的“确认送达”按钮", (await page.locator("button[data-action=delivered]").count()) === 0);
  const block = (r) => r.abort();
  await ctx.route("**/storage/v1/object/photos/**", block);
  await page.setInputFiles("label[data-action=photo-deliver] input[type=file]", PHOTO);
  await page.waitForSelector("[data-state=signoff-left]");
  ok("没信号时说明还没送达，照片留着", /还没有确认送达/.test(await text(page)) && (await page.locator("img.photo").count()) === 1);
  await shot(page, "签收照片没传上");
  await ctx.unroute("**/storage/v1/object/photos/**", block);
  await page.click("button[data-action=retry-signoff]");
  await page.waitForSelector("[data-state=delivered]", { timeout: 20000 });
  ok("拍完签收照片直接送达，不用再点确认", true);
  ok("送达后显示送达时间", /送达/.test(await text(page)));
  ok("送达后不再显示操作按钮", (await page.locator("[data-action]").count()) === 0);
  await shot(page, "已送达");
}, page);
await step("公司撤回送达，司机重新送", async () => {
  const c = await open(DESK, "office2", "pass-office2");
  const pg = c.page;
  await pg.goto(WEB + `#/order/${newOrder}`);
  await pg.waitForSelector("a[data-action=undo]");
  ok("已送达的单，公司有“修改订单”和“撤回送达”", (await pg.locator("a:has-text('修改订单')").count()) === 1);
  await pg.click("a:has-text('修改订单')");
  await pg.waitForSelector("text=这张单已经送达");
  await pg.locator("label:has-text('备注') textarea").fill("后门卸货，客户要发票");
  await pg.click(".chip-btn:has-text('客户要求')");
  await pg.click("button:has-text('保存修改')");
  await pg.waitForSelector("text=货品清单");
  ok("公司改了已送达的单，状态还是已送达", /客户要发票/.test(await text(pg)) && /已送达/.test(await text(pg)));
  await pg.click("a[data-action=undo]");
  await pg.waitForSelector("button[data-action=confirm-undo]");
  await pg.click("button[data-action=confirm-undo]");
  ok("撤回送达要写原因", /原因/.test(await pg.locator(".err").innerText()));
  await pg.click(".chip-btn:has-text('签收照片不对')");
  await shot(pg, "公司撤回送达");
  await pg.click("button[data-action=confirm-undo]");
  await pg.waitForSelector("[data-state=undone]");
  ok("撤回后旧签收照片标着已作废", (await pg.locator("img.voided").count()) === 1);
  ok("撤回后公司能改派、能取消", (await pg.locator("#drv").count()) === 1 && (await pg.locator("a[data-action=cancel]").count()) === 1);
  await shot(pg, "公司撤回后");
  await c.ctx.close();
  await page.goto(WEB + "#/");
  await page.goto(WEB + `#/order/${newOrder}`);
  await page.waitForSelector("[data-state=undone]");
  ok("司机看到撤回原因，要重新拍照", /签收照片不对/.test(await text(page)) && (await page.locator("[data-action=photo-deliver]").count()) === 1);
  await shot(page, "被撤回的送货单");
  await page.click("button[data-action=start]");
  await page.waitForSelector("button[data-action=start]", { state: "detached" });
  await page.setInputFiles("label[data-action=photo-deliver] input[type=file]", PHOTO);
  await page.waitForSelector("[data-state=delivered]", { timeout: 20000 });
  ok("重新拍照后再次送达", true);
}, page);
await step("司机切换西班牙语", async () => {
  await page.click("a[href='#/settings']");
  await page.selectOption("#langsel", "es");
  await page.waitForSelector("h1:has-text('Ajustes')");
  await page.goto(WEB + `#/order/${newOrder}`);
  await page.waitForSelector("text=Entrega #" + newOrder);
  ok("西班牙语送货单正常", /Entregado/.test(await text(page)));
  await shot(page, "西班牙语送货单");
}, page);
await ctx.close();

// =====================================================================================
// 5. 公司处理问题；销售看结果
role = "公司";
({ ctx, page } = await open(DESK, "office2", "pass-office2"));
await step("处理送货问题", async () => {
  await page.click("button[data-filter=issue]");
  await shot(page, "筛选-送货有问题");
  await page.goto(WEB + `#/order/${newOrder}`);
  await page.waitForSelector("text=修改与通知记录");
  const btn = page.locator("button:has-text('标记为已处理')");
  if (await btn.count()) { await btn.click(); await page.waitForTimeout(1500); }
  ok("问题处理后不再显示问题标记", !/送货有问题/.test(await page.locator("main .row").first().innerText()));
  await shot(page, "订单最终-公司");
}, page);
await ctx.close();

role = "公司";
({ ctx, page } = await open(DESK, "office2", "pass-office2"));
await step("取消订单", async () => {
  await page.goto(WEB + `#/order/${cancelOrder}`);
  await page.waitForSelector("h1:has-text('要取消的汽修')");
  await page.click("a[data-action=cancel]");
  await page.waitForSelector("button[data-action=confirm-cancel]");
  await page.click("button[data-action=confirm-cancel]");
  ok("不写原因不能取消", /原因/.test(await page.locator(".err").innerText()));
  await page.click(".chip-btn:has-text('客户不要了')");
  await shot(page, "取消订单");
  await page.click("button[data-action=confirm-cancel]");
  await page.waitForSelector("[data-state=cancelled]");
  const body = await text(page);
  ok("取消后显示取消时间和原因", /已于[\s\S]*取消[\s\S]*客户不要了/.test(body));
  ok("取消后不再显示修改、派单、取消按钮", (await page.locator("a:has-text('修改订单'), #drv, a[data-action=cancel]").count()) === 0);
  await shot(page, "取消后详情");
  await page.goto(WEB + "#/");
  await page.waitForSelector(".bcols");
  ok("已取消的单不在看板上", !/要取消的汽修/.test(await page.locator(".bcols").innerText()));
  await page.click("a[href='#/history']");
  await page.waitForSelector("h1:has-text('全部订单')");
  await page.click(".filterbar a:has-text('已取消')");
  await page.waitForSelector(".filterbar a[aria-current=page]:has-text('已取消')");
  ok("“查以前的订单”里能看到已取消的", /要取消的汽修/.test(await text(page)));
  await shot(page, "筛选-已取消");
}, page);
await step("留言板：公司发公告、回复销售", async () => {
  await page.goto(WEB + "#/");
  await page.waitForSelector("[data-section=announcement-bar]");
  ok("看板上方有公告条和发公告按钮", (await page.locator("[data-section=announcement-bar] > a").last().innerText()).includes("公告"));
  ok("顶栏有留言按钮", (await page.locator(".top a[href='#/messages']").count()) === 1);
  await page.locator("[data-section=announcement-bar] > a").last().click();
  await page.waitForSelector("#msg-input");
  await page.fill("#msg-input", "走查公告：圣诞节 25、26 日不送货");
  const t1 = await clickForToast(page, page.locator("form.composer button[type=submit]"));
  ok("公告发出去了", /已发送/.test(t1), t1);
  await page.waitForSelector("text=走查公告：圣诞节");
  await page.click("a.who-row:has-text('销售甲')");
  await page.waitForSelector("[data-section=thread]");
  ok("公司能看到销售甲的留言", /Dixie 明天上午/.test(await text(page)));
  ok("对话标着只有公司和销售甲能看到", /只有公司和销售甲能看到/.test(await text(page)));
  await page.fill("#msg-input", "走查回复：已经排好了");
  await clickForToast(page, page.locator("form.composer button[type=submit]"));
  await page.waitForSelector("text=走查回复：已经排好了");
  await shot(page, "留言-回复销售");
  await page.goto(WEB + "#/");
  await page.waitForSelector("[data-section=announcement-bar]");
  ok("看板上的公告条显示最新公告", /走查公告：圣诞节/.test(await page.locator("[data-section=announcement-bar]").innerText()));
  await shot(page, "看板-公告条");
}, page);
await ctx.close();

role = "司机";
({ ctx, page } = await open(PHONE, "wang01", "pass-wang01"));
await step("订单被取消", async () => {
  await page.click("a[href='#/notifications']");
  await page.waitForSelector(".notice");
  ok("司机收到取消通知", /取消/.test(await text(page)));
  await page.goto(WEB + `#/order/${cancelOrder}`);
  await page.waitForSelector("[data-state=cancelled]");
  ok("被取消的送货单上没有任何操作按钮", (await page.locator("[data-action]").count()) === 0);
  await shot(page, "被取消的送货单");
}, page);
await ctx.close();

role = "销售";
({ ctx, page } = await open(PHONE, "sales-a", "pass-sales-a"));
await step("看通知和最终结果", async () => {
  await page.click("a[href='#/notifications']");
  await page.waitForSelector(".notice");
  const body = await text(page);
  ok("收到公司改单通知", /被公司/.test(body));
  ok("收到司机改单通知", /被司机/.test(body));
  ok("收到送货问题通知", /送货有问题/.test(body));
  ok("收到已送达通知", /已送达/.test(body));
  ok("收到撤回送达通知", /送达已被公司/.test(body));
  ok("收到取消通知", /已被公司[\s\S]*取消/.test(body));
  ok("收到公司替自己接的电话订单通知", /电话订单汽修/.test(body));
  ok("没有收到“已改派”这种司机才需要的通知", !/改派给其他司机/.test(body));
  await shot(page, "通知");
  await page.goto(WEB + `#/order/${newOrder}`);
  await page.waitForSelector("text=执行状态");
  ok("执行状态四个环节都有时间", (await page.locator("ol.steps time").count()) === 4);
  ok("划线的原数量是销售更正后的 12 箱，不是更正前的 10 箱", (await page.locator("table.t .was").first().innerText()).includes("12"));
  await shot(page, "订单最终-销售");
}, page);
await step("留言板：销售看到公告和公司回复", async () => {
  await page.goto(WEB + "#/");
  await page.waitForSelector("[data-section=announcement-bar]");
  ok("首页最上面有公司公告", /走查公告：圣诞节/.test(await page.locator("[data-section=announcement-bar]").innerText()));
  ok("顶栏留言按钮上有未读数", (await page.locator(".top a[href='#/messages'] .badge").count()) === 1);
  await shot(page, "首页-公告");
  await page.click(".top a[href='#/messages']");
  await page.waitForSelector("[data-section=thread]");
  const body = await text(page);
  ok("留言页能看到公司的回复", /走查回复：已经排好了/.test(body));
  ok("留言页标着别人看不到", /别的销售和司机看不到/.test(body));
  await page.fill("#msg-input", "走查留言：谢谢");
  await clickForToast(page, page.locator("form.composer button[type=submit]"));
  await page.waitForSelector("text=走查留言：谢谢");
  ok("看过留言后未读数清零", (await page.locator(".top a[href='#/messages'] .badge").count()) === 0);
  await shot(page, "留言");
}, page);
await ctx.close();

role = "管理员角色";
({ ctx, page } = await open(DESK, "admin02", "pass-admin02"));
await step("管理员角色只能看订单", async () => {
  await page.waitForSelector(".bcols");
  ok("管理员看到全部订单的看板和提示", /不能|need a company/.test(await text(page)) || /派单、改单、取消要用公司账号/.test(await text(page)));
  ok("管理员的看板卡片上没有派单下拉框", (await page.locator("select[data-order]").count()) === 0);
  await shot(page, "看板只读");
  await page.goto(WEB + `#/order/${newOrder}`);
  await page.waitForSelector("text=修改与通知记录");
  ok("管理员打开订单没有修改、派单、取消按钮", (await page.locator("a:has-text('修改订单'), #drv, a[data-action=cancel], a[data-action=undo]").count()) === 0);
  ok("顶部有账号管理入口", (await page.locator("a[href='#/admin']").count()) === 1);
  await shot(page, "订单只读");
}, page);
await ctx.close();

role = "新销售";
({ ctx, page } = await open(PHONE, "ventas03", "pass-ventas03", "zh-CN", true));
await step("新开的西班牙语账号", async () => {
  ok("新账号第一次登录就是西班牙语", /Mis pedidos/.test(await text(page)));
  await shot(page, "首页");
}, page);
await ctx.close();

await browser.close();

// =====================================================================================
const bad = results.filter((r) => !r.ok);
const lines = [
  `# 按角色走查报告`, ``,
  `共检查 ${results.length} 项，发现问题 ${bad.length} 项。`, ``,
  bad.length ? `## 问题` : `## 没有发现问题`,
  ...bad.map((r) => `- [${r.role}] ${r.step}${r.detail ? "：" + r.detail : ""}`), ``,
  `## 全部检查`,
  ...results.map((r) => `- ${r.ok ? "✓" : "✗"} [${r.role}] ${r.step}${r.detail && !r.ok ? "：" + r.detail : ""}`), ``,
  `## 截图`, ...shots.map((s) => `- ${s}`),
];
fs.writeFileSync(`${OUT}/报告.md`, lines.join("\n"));
console.log(`WALKTHROUGH ${results.length} checks, ${bad.length} issues`);
process.exit(bad.length ? 1 : 0);

function makePng(w, h) {
  const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
  const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const o = y * (w * 3 + 1) + 1 + x * 3; raw[o] = 235; raw[o + 1] = 225 - (x % 60); raw[o + 2] = 200; }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}
