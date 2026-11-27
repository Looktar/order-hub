// 测试用的"假手机推送服务"：给几个名字各生成一份推送订阅（密钥是真的），
// 然后开一个 HTTP 服务接收推送，用对应的私钥解密，把内容记到 /tmp/push-received.jsonl。
// 用法：node tests/push_receiver.mjs <对外地址，如 http://10.1.0.5:9911> 名字1 名字2 ...
// 订阅信息写到 /tmp/push-subs/<名字>.json，测试脚本拿它去调 /push/subscribe。
import http from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import ece from "http_ece";

const [base, ...names] = process.argv.slice(2);
const port = Number(new URL(base).port);
fs.mkdirSync("/tmp/push-subs", { recursive: true });
fs.writeFileSync("/tmp/push-received.jsonl", "");
const keys = {};
for (const name of names) {
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const auth = crypto.randomBytes(16);
  keys[name] = { ecdh, auth };
  fs.writeFileSync(`/tmp/push-subs/${name}.json`, JSON.stringify({
    endpoint: `${base}/push/${name}`,
    keys: { p256dh: ecdh.getPublicKey().toString("base64url"), auth: auth.toString("base64url") },
  }));
}

http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const name = decodeURIComponent((req.url || "").split("/").pop());
    const k = keys[name];
    let payload = null, error = null;
    try {
      payload = JSON.parse(ece.decrypt(Buffer.concat(chunks), { version: "aes128gcm", privateKey: k.ecdh, authSecret: k.auth }).toString("utf8"));
    } catch (e) { error = String(e.message || e); }
    fs.appendFileSync("/tmp/push-received.jsonl", JSON.stringify({
      to: name, at: new Date().toISOString(), vapid: /^vapid /.test(req.headers.authorization || ""),
      encoding: req.headers["content-encoding"], ttl: req.headers.ttl, payload, error,
    }) + "\n");
    res.writeHead(201); res.end();
  });
}).listen(port, "0.0.0.0", () => console.log(`push receiver on ${base} for ${names.join(", ")}`));
