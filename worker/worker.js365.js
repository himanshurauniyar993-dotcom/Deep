const CORS = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
const DEF_BUF = 24; // सेकंड: प्लेयर के आगे कितना वीडियो तैयार रहे
const CFO = { cf: { cacheEverything: true, cacheTtl: 86400 } };
const okU = t => { try { const x = new URL(t); return x.hostname === "huggingface.co" && x.pathname.startsWith("/datasets/") && x.pathname.endsWith(".ts"); } catch (e) { return false; } };
let SCH = { t: 0, v: null };
const EPC = new Map();

async function schedule(env) {
  if (SCH.v && Date.now() - SCH.t < 4000) return SCH.v;
  const r = await fetch(`https://api.github.com/repos/${env.GH_REPO}/contents/data/schedule.json`, {
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: "application/vnd.github.raw+json", "User-Agent": "deepblue" }
  });
  if (!r.ok) throw new Error("github " + r.status);
  SCH = { t: Date.now(), v: await r.json() };
  return SCH.v;
}

async function getText(u) {
  const r = await fetch(u, { cf: { cacheTtl: 600, cacheEverything: true } });
  if (!r.ok) throw new Error("fetch " + r.status + " " + u);
  return r.text();
}

function parseMaster(t, murl) {
  const L = t.split(/\r?\n/), out = [];
  for (let i = 0; i < L.length; i++) {
    if (!L[i].startsWith("#EXT-X-STREAM-INF")) continue;
    const res = /RESOLUTION=\d+x(\d+)/.exec(L[i]);
    let u = L.slice(i + 1).find(x => x.trim() && !x.startsWith("#"));
    if (!u) continue;
    u = new URL(u.trim(), murl).href;
    out.push({ h: res ? +res[1] : +((/v(\d{3,4})/.exec(u) || [])[1] || 0), u });
  }
  return out;
}

function parseSegs(t, url) {
  const segs = []; let d = null;
  for (const l of t.split(/\r?\n/)) {
    if (l.startsWith("#EXTINF:")) d = parseFloat(l.slice(8));
    else if (d !== null && l.trim() && !l.startsWith("#")) { segs.push({ d, u: new URL(l.trim(), url).href }); d = null; }
  }
  return segs;
}

async function episode(base, ep, T) {
  const key = ep.id + "|" + ep.playlist + "|" + T, c = EPC.get(key);
  if (c && Date.now() - c.t < 600000) return c.v;
  const murl = new URL(ep.playlist, base).href;
  const mt = await getText(murl);
  let vurl = murl, vt = mt;
  const vs = parseMaster(mt, murl);
  if (vs.length) {
    const ok = vs.filter(x => x.h <= T);
    const pick = ok.length ? ok.reduce((a, b) => b.h > a.h ? b : a) : vs.reduce((a, b) => b.h < a.h ? b : a);
    vurl = pick.u; vt = await getText(vurl);
  }
  const segs = parseSegs(vt, vurl);
  EPC.set(key, { t: Date.now(), v: segs });
  return segs;
}

async function media(env, T, buf, origin) {
  const TD = Math.ceil(buf / 3), AHEAD = buf - 7, BACK = Math.max(30, buf + 10);
  const sch = await schedule(env);
  const eps = (sch.episodes || []).filter(e => e.status === "ready").sort((a, b) => a.start - b.start);
  const now = Date.now();
  const c = eps.findIndex(e => now >= e.start && now < e.start + e.duration * 1000);
  if (c < 0) return new Response("no show scheduled", { status: 404, headers: CORS });

  const cache = new Map();
  const get = async i => { if (!cache.has(i)) cache.set(i, await episode(sch.base_url, eps[i], T)); return cache.get(i); };
  const bases = []; let acc = 0;
  for (let i = 0; i < c; i++) { bases[i] = acc; acc += (await get(i)).length; }
  bases[c] = acc;

  const lo = now - BACK * 1000, hi = now + AHEAD * 1000, items = [];
  const add = async i => {
    const segs = await get(i); let t = eps[i].start;
    segs.forEach((s, k) => {
      const st = t, en = t + s.d * 1000; t = en;
      if (en > lo && st <= hi) items.push({ ...s, i, seq: bases[i] + k, st });
    });
  };
  if (c > 0 && lo < eps[c].start) await add(c - 1);
  await add(c);
  if (c + 1 < eps.length && hi >= eps[c].start + eps[c].duration * 1000) {
    bases[c + 1] = bases[c] + (await get(c)).length;
    await add(c + 1);
  }
  if (!items.length) return new Response("waiting", { status: 503, headers: CORS });

  const td = Math.max(TD, Math.ceil(Math.max(...items.map(x => x.d))));
  let o = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${td}\n#EXT-X-MEDIA-SEQUENCE:${items[0].seq}\n#EXT-X-DISCONTINUITY-SEQUENCE:${items[0].i}\n`;
  let prev = items[0].i;
  for (const s of items) {
    if (s.i !== prev) { o += "#EXT-X-DISCONTINUITY\n"; prev = s.i; }
    o += `#EXT-X-PROGRAM-DATE-TIME:${new Date(s.st).toISOString()}\n#EXTINF:${s.d.toFixed(3)},\n${origin ? origin + "/seg?u=" + encodeURIComponent(s.u) : s.u}\n`;
  }
  return new Response(o, { headers: { ...CORS, "Content-Type": "application/vnd.apple.mpegurl" } });
}

export default {
  async fetch(req, env) {
    if (req.method === "OPTIONS") return new Response(null, { headers: { ...CORS, "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" } });
    const u = new URL(req.url), p = u.pathname;
    try {
      if (p === "/schedule") {
        const s = await schedule(env);
        return new Response(JSON.stringify({ ...s, serverNow: Date.now() }), { headers: { ...CORS, "Content-Type": "application/json" } });
      }
      const b = +u.searchParams.get("buf"), buf = b >= 10 && b <= 45 ? b : DEF_BUF;
      const px = u.searchParams.get("proxy") !== "0" ? u.origin : null;
      if (p === "/seg") {
        const t = u.searchParams.get("u");
        if (!okU(t)) return new Response("bad", { status: 400, headers: CORS });
        const r = await fetch(t, CFO);
        if (!r.ok) return new Response("upstream " + r.status, { status: 502, headers: CORS });
        return new Response(r.body, { headers: { ...CORS, "Cache-Control": "public, max-age=86400", "Content-Type": "video/mp2t" } });
      }
      if (p === "/warm" && req.method === "POST") {
        const { urls = [] } = await req.json();
        const out = await Promise.all(urls.slice(0, 30).map(async t => {
          if (!okU(t)) return { st: "bad" };
          try {
            const r = await fetch(t, CFO);
            await r.arrayBuffer();
            return { st: r.ok ? (r.headers.get("cf-cache-status") || "?") : "err" + r.status };
          } catch (e) { return { st: "err" }; }
        }));
        return new Response(JSON.stringify(out), { headers: { ...CORS, "Content-Type": "application/json" } });
      }
      if (p === "/720.m3u8") return await media(env, 720, buf, px);
      if (p === "/1080.m3u8") return await media(env, 1080, buf, px);
      if (p === "/auto.m3u8") {
        return new Response(
          `#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=4800000,RESOLUTION=1920x1080\n${u.origin}/1080.m3u8${u.search}\n` +
          `#EXT-X-STREAM-INF:BANDWIDTH=2700000,RESOLUTION=1280x720\n${u.origin}/720.m3u8${u.search}\n`,
          { headers: { ...CORS, "Content-Type": "application/vnd.apple.mpegurl" } });
      }
      return new Response("ok", { headers: CORS });
    } catch (e) {
      return new Response("error: " + e.message, { status: 502, headers: CORS });
    }
  }
};
