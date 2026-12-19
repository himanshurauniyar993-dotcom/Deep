export default {
  async fetch(req, env) {
    const cors = { "Access-Control-Allow-Origin": "*", "Cache-Control": "no-store" };
    if (req.method === "OPTIONS") {
      return new Response(null, { headers: { ...cors, "Access-Control-Allow-Headers": "*" } });
    }
    const url = new URL(req.url);
    if (url.pathname === "/schedule") {
      const r = await fetch(
        `https://api.github.com/repos/${env.GH_REPO}/contents/data/schedule.json`,
        { headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: "application/vnd.github.raw+json", "User-Agent": "deepblue" } }
      );
      if (!r.ok) {
        return new Response(JSON.stringify({ error: "github " + r.status }),
          { status: 502, headers: { ...cors, "Content-Type": "application/json" } });
      }
      const s = await r.json();
      s.serverNow = Date.now();
      return new Response(JSON.stringify(s), { headers: { ...cors, "Content-Type": "application/json" } });
    }
    return new Response("ok", { headers: cors });
  }
};
