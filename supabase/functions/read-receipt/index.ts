// Tally: read a receipt photo with Google's Gemini (free tier).
// Supabase Edge Function. Paste into Supabase > Edge Functions > Deploy a new
// function > Via editor, name it read-receipt, and turn off "Verify JWT".
// Needs one secret: GEMINI_API_KEY (free from aistudio.google.com).
// Optional secret GEMINI_MODELS: comma-separated model names to try in order.
// The app sends { gid, image } where image is a JPEG data URL. It answers
// { items: [{ n, c, q }], sub, total } with amounts in cents, or { error }.

const MODELS = (Deno.env.get("GEMINI_MODELS") || "gemini-flash-latest,gemini-flash-lite-latest")
  .split(",").map((s) => s.trim()).filter(Boolean);
const BASE = Deno.env.get("GEMINI_BASE_URL") || "https://generativelanguage.googleapis.com";
const MAX_IMAGE = 1_500_000; // characters of base64
const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};
const reply = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

const PROMPT = `This is a photo of a restaurant or shop receipt. List what was bought so people can split it.

Rules:
- One entry per line item, in the order printed. Keep the name as printed (any language), cleaned of codes and stray symbols. Put modifiers or detail lines (like "+ extra cheese" or "(no onion)") on the same item's name.
- qty is the quantity printed for that line (1 if none). total is the line's full price, not the unit price.
- Leave out headers, table or order numbers, subtotals (including a subtotal for each separate order or round), tax, tip, service charge, total, change, and payment lines.
- A discount or comp on its own line is an item with a negative total.
- subtotal, tax, tip (any tip, propina or service charge) and total are the amounts printed on the receipt; use 0 for any that are not printed.
- If the photo is not a receipt or can't be read, return no items and zeros.

Answer with JSON only: {"items":[{"name":string,"qty":integer,"total":number}],"subtotal":number,"tax":number,"tip":number,"total":number}`;

const num = { type: "NUMBER" };
const schema = {
  type: "OBJECT",
  properties: {
    items: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: { name: { type: "STRING" }, qty: { type: "INTEGER" }, total: num },
        required: ["name", "qty", "total"],
      },
    },
    subtotal: num, tax: num, tip: num, total: num,
  },
  required: ["items", "subtotal", "tax", "tip", "total"],
};

type Read = {
  items?: { name?: string; qty?: number; total?: number }[];
  subtotal?: number; tax?: number; tip?: number; total?: number;
};
const cents = (x: unknown) => (typeof x === "number" && isFinite(x) ? Math.round(x * 100) : 0);

// Only groups that exist may scan, and each group gets a daily allowance.
async function allowed(gid: string): Promise<boolean> {
  const url = Deno.env.get("SUPABASE_URL")!, key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
  const r = await fetch(`${url}/rest/v1/rpc/use_scan`, {
    method: "POST",
    headers: { "Content-Type": "application/json", apikey: key, Authorization: `Bearer ${key}` },
    body: JSON.stringify({ p_gid: gid }),
  });
  return r.ok && (await r.json()) === true;
}

// One call to Gemini. Returns the parsed receipt, or a status to decide what to try next.
async function ask(key: string, model: string, mime: string, data: string, withSchema: boolean) {
  const r = await fetch(`${BASE}/v1beta/models/${model}:generateContent`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-goog-api-key": key },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ inline_data: { mime_type: mime, data } }, { text: PROMPT }] }],
      generationConfig: { responseMimeType: "application/json", ...(withSchema ? { responseSchema: schema } : {}) },
    }),
    signal: AbortSignal.timeout(40_000),
  });
  if (!r.ok) {
    const t = await r.text();
    console.error(model, r.status, t.slice(0, 300));
    return { status: /API_KEY_INVALID|API key not valid/.test(t) ? 401 : r.status };
  }
  const d = await r.json();
  const parts = d?.candidates?.[0]?.content?.parts || [];
  const text = parts.filter((p: { thought?: boolean }) => !p.thought).map((p: { text?: string }) => p.text || "").join("");
  try {
    return { read: JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/g, "")) as Read };
  } catch {
    console.error(model, "unreadable answer", text.slice(0, 300));
    return { status: 502 };
  }
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "method" }, 405);
  const key = Deno.env.get("GEMINI_API_KEY");
  if (!key) return reply({ error: "not_set_up" }, 503);

  let gid = "", image = "";
  try {
    ({ gid, image } = await req.json());
  } catch { /* handled below */ }
  const m = typeof image === "string" && image.match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/);
  if (typeof gid !== "string" || gid.length < 16 || gid.length > 64 || !m || m[2].length > MAX_IMAGE)
    return reply({ error: "bad_request" }, 400);
  if (!(await allowed(gid))) return reply({ error: "limit" }, 429);

  // Try each model in turn: the next one if a model is missing, busy or out of free quota.
  let last = 0;
  for (const model of MODELS) {
    try {
      let a = await ask(key, model, m[1], m[2], true);
      if (a.status === 400) a = await ask(key, model, m[1], m[2], false); // schema not accepted
      // Google often answers "busy" on the free tier: wait a moment and try again.
      for (let i = 0; i < 2 && a.status && a.status >= 500; i++) {
        await new Promise((ok) => setTimeout(ok, 1500 * (i + 1)));
        a = await ask(key, model, m[1], m[2], true);
      }
      if (a.read) {
        const r = a.read;
        const items = (Array.isArray(r.items) ? r.items : [])
          .map((x) => ({
            n: String(x?.name || "").trim().slice(0, 60),
            c: cents(x?.total),
            q: Math.max(1, Math.min(99, Math.round(Number(x?.qty)) || 1)),
          }))
          .filter((x) => x.n && x.c)
          .slice(0, 80);
        return reply({ items, sub: cents(r.subtotal), tax: cents(r.tax), tip: cents(r.tip), total: cents(r.total) });
      }
      last = a.status;
      if (a.status === 401 || a.status === 403) return reply({ error: "bad_key" }, 503);
    } catch (e) {
      console.error(model, e);
      last = 504;
    }
  }
  return reply({ error: last === 429 ? "busy" : "failed", status: last }, 502);
});
