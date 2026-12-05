// 测试用的"Agent 接收端"：收到 hub 发来的 Webhook 就记到 /tmp/webhooks.jsonl。
// 路径最后一段当作名字，比如 http://host:9922/hook/sales-a 收到的就记成 sales-a。
// 签名用 /tmp/webhook-secrets/<名字> 里的密钥验证（测试脚本登记网址后把返回的 secret 写进去）。
// 用法：node tests/webhook_receiver.mjs 9922
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";

const port = Number(process.argv[2] || 9922);
fs.mkdirSync("/tmp/webhook-secrets", { recursive: true });
fs.writeFileSync("/tmp/webhooks.jsonl", "");
http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const name = decodeURIComponent((req.url || "").split("/").pop());
    let secret = "";
    try { secret = fs.readFileSync(`/tmp/webhook-secrets/${name}`, "utf8").trim(); } catch { /* 没有密钥 */ }
    const expect = "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
    let body = null;
    try { body = JSON.parse(raw); } catch { /* 不是 JSON */ }
    fs.appendFileSync("/tmp/webhooks.jsonl", JSON.stringify({
      to: name, signature_ok: !!secret && req.headers["x-orderhub-signature"] === expect,
      event: req.headers["x-orderhub-event"], body,
    }) + "\n");
    res.writeHead(name === "broken" ? 500 : 200); res.end("ok");
  });
}).listen(port, "0.0.0.0", () => console.log(`webhook receiver on :${port}`));
