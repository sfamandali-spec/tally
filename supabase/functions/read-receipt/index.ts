// Tally: read a receipt photo with Claude.
// Supabase Edge Function. Paste into Supabase > Edge Functions > Deploy a new
// function > Via editor, name it read-receipt, and turn off "Verify JWT".
// Needs one secret: ANTHROPIC_API_KEY (Edge Functions > Secrets).
// The app sends { gid, image } where image is a JPEG data URL. It answers
// { items: [{ n, c, q }], sub, total } with amounts in cents, or { error }.

import Anthropic from "npm:@anthropic-ai/sdk@1.17.0";

const MODEL = "claude-opus-5-5";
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
- If the photo is not a receipt or can't be read, return no items and zeros.`;

const money = { type: "number" };
const schema = {
  type: "object",
  properties: {
    items: {
      type: "array",
      items: {
        type: "object",
        properties: { name: { type: "string" }, qty: { type: "integer" }, total: money },
        required: ["name", "qty", "total"],
        additionalProperties: false,
      },
    },
    subtotal: money,
    tax: money,
    tip: money,
    total: money,
  },
  required: ["items", "subtotal", "tax", "tip", "total"],
  additionalProperties: false,
};

type Read = {
  items: { name: string; qty: number; total: number }[];
  subtotal: number;
  tax: number;
  tip: number;
  total: number;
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

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return reply({ error: "method" }, 405);
  const key = Deno.env.get("ANTHROPIC_API_KEY");
  if (!key) return reply({ error: "not_set_up" }, 503);

  let gid = "", image = "";
  try {
    ({ gid, image } = await req.json());
  } catch { /* handled below */ }
  const m = typeof image === "string" && image.match(/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/=]+)$/);
  if (typeof gid !== "string" || gid.length < 16 || gid.length > 64 || !m || m[2].length > MAX_IMAGE)
    return reply({ error: "bad_request" }, 400);
  if (!(await allowed(gid))) return reply({ error: "limit" }, 429);

  const client = new Anthropic({ apiKey: key, maxRetries: 1, timeout: 90_000 });
  try {
    const res = await client.beta.messages.create({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium", format: { type: "json_schema", schema } },
      messages: [{
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: `image/${m[1]}` as "image/jpeg", data: m[2] } },
          { type: "text", text: PROMPT },
        ],
      }],
    });
    if (res.stop_reason !== "end_turn") return reply({ error: res.stop_reason }, 502);
    const text = res.content.find((b) => b.type === "text");
    if (!text || text.type !== "text") return reply({ error: "empty" }, 502);
    const r = JSON.parse(text.text) as Read;
    const items = (r.items || [])
      .map((x) => ({ n: String(x.name || "").trim().slice(0, 60), c: cents(x.total), q: Math.max(1, Math.min(99, Math.round(x.qty) || 1)) }))
      .filter((x) => x.n && x.c)
      .slice(0, 80);
    return reply({ items, sub: cents(r.subtotal), tax: cents(r.tax), tip: cents(r.tip), total: cents(r.total) });
  } catch (e) {
    if (e instanceof Anthropic.RateLimitError) return reply({ error: "busy" }, 503);
    if (e instanceof Anthropic.AuthenticationError) return reply({ error: "bad_key" }, 503);
    if (e instanceof Anthropic.APIError) return reply({ error: "api", status: e.status }, 502);
    console.error(e);
    return reply({ error: "failed" }, 502);
  }
});
