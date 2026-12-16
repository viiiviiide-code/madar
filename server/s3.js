// کلاینت کوچک S3 (امضای AWS Signature V4) — بدون هیچ پکیج اضافه.
// فقط همان چهار کاری که لازم است: PUT، HEAD، GET (با Range) و DELETE.
// با هر سرویس سازگار با S3 کار می‌کند (آروان، MinIO، AWS و …).
const fs = require("fs");
const http = require("http");
const https = require("https");
const crypto = require("crypto");
const { pipeline } = require("stream");

const hex = (s) => crypto.createHash("sha256").update(s).digest("hex");
const hmac = (key, s) => crypto.createHmac("sha256", key).update(s).digest();
const encode = (s) => encodeURIComponent(s).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/* سرآیند Authorization برای یک درخواست. headers باید شامل host و x-amz-date و x-amz-content-sha256 باشد. */
function authorization({ method, path, headers, accessKey, secretKey, region }) {
  const names = Object.keys(headers).map((h) => h.toLowerCase()).sort();
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).trim()]));
  const signed = names.join(";");
  const canonical = [method, path, "", names.map((n) => `${n}:${lower[n]}\n`).join(""), signed, lower["x-amz-content-sha256"]].join("\n");
  const stamp = lower["x-amz-date"], day = stamp.slice(0, 8);
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, hex(canonical)].join("\n");
  const key = hmac(hmac(hmac(hmac("AWS4" + secretKey, day), region), "s3"), "aws4_request");
  return `AWS4-HMAC-SHA256 Credential=${accessKey}/${scope},SignedHeaders=${signed},Signature=${hmac(key, toSign).toString("hex")}`;
}

function create({ endpoint, region = "us-east-1", bucket, accessKey, secretKey, pathStyle = true }) {
  const base = new URL(endpoint);
  const lib = base.protocol === "http:" ? http : https;
  const agent = new lib.Agent({ keepAlive: true });
  const host = pathStyle ? base.host : `${bucket}.${base.host}`;
  const hostname = pathStyle ? base.hostname : `${bucket}.${base.hostname}`;
  const prefix = base.pathname.replace(/\/+$/, "") + (pathStyle ? "/" + encode(bucket) : "");
  const pathOf = (key) => prefix + "/" + key.split("/").map(encode).join("/");

  /* پاسخ را برمی‌گرداند (بدنه خوانده نشده). keepTimeout=false → بعد از رسیدن سرآیندها مهلت برداشته می‌شود
     (برای پخش ویدئو: وقتی کاربر مکث می‌کند اتصال نباید قطع شود). */
  function request(method, key, { headers = {}, file, size, signal, keepTimeout = true } = {}) {
    return new Promise((resolve, reject) => {
      const path = pathOf(key);
      const amzDate = new Date().toISOString().replace(/[-:]|\.\d{3}/g, "");
      const h = {
        host, "x-amz-date": amzDate,
        "x-amz-content-sha256": file ? "UNSIGNED-PAYLOAD" : hex(""),
        ...headers,
      };
      h.authorization = authorization({ method, path, headers: h, accessKey, secretKey, region });
      if (file) h["content-length"] = size;
      const req = lib.request({ protocol: base.protocol, hostname, port: base.port || undefined, method, path, headers: h, agent, signal }, (res) => {
        if (!keepTimeout) req.setTimeout(0);
        resolve(res);
      });
      req.setTimeout(60000, () => req.destroy(new Error("S3: پاسخی نرسید (timeout)")));
      req.on("error", reject);
      if (file) pipeline(fs.createReadStream(file), req, (err) => { if (err) reject(err); });
      else req.end();
    });
  }

  async function fail(res, what) {
    let body = "";
    for await (const c of res) { body += c; if (body.length > 4000) break; }
    const code = /<Code>([^<]*)<\/Code>/.exec(body)?.[1] || "";
    const msg = /<Message>([^<]*)<\/Message>/.exec(body)?.[1] || "";
    const e = new Error(`S3 ${what}: HTTP ${res.statusCode} ${code} ${msg}`.trim());
    e.status = res.statusCode;
    throw e;
  }
  const ok = (res) => res.statusCode >= 200 && res.statusCode < 300;

  async function put(key, file, contentType) {
    const size = fs.statSync(file).size;
    const res = await request("PUT", key, { file, size, headers: { "content-type": contentType || "application/octet-stream" } });
    if (!ok(res)) await fail(res, "PUT " + key);
    res.resume();
  }
  async function head(key) {
    const res = await request("HEAD", key);
    res.resume();
    if (res.statusCode === 404) return null;
    if (!ok(res)) { const e = new Error(`S3 HEAD ${key}: HTTP ${res.statusCode}`); e.status = res.statusCode; throw e; }
    // etag برای آپلود تک‌تکه همان MD5 محتواست (برای --verify)
    return { size: Number(res.headers["content-length"]), etag: String(res.headers.etag || "").replace(/"/g, "").toLowerCase() };
  }
  // پاسخ خام: ۲۰۰ / ۲۰۶ / ۴۱۶ / ۴۰۴ — تصمیم با فراخواننده
  const get = (key, { range, signal, keepTimeout } = {}) => request("GET", key, { headers: range ? { range } : {}, signal, keepTimeout });
  async function download(key, dest) {
    const res = await get(key);
    if (!ok(res)) await fail(res, "GET " + key);
    await new Promise((resolve, reject) => pipeline(res, fs.createWriteStream(dest), (e) => (e ? reject(e) : resolve())));
  }
  async function del(key) {
    const res = await request("DELETE", key);
    if (!ok(res) && res.statusCode !== 404) await fail(res, "DELETE " + key);
    res.resume();
  }

  return { put, head, get, download, del };
}

module.exports = { create, authorization };
