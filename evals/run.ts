// Usage: start the server with LLM_API_KEY set, then `npm run eval`.
import { readFileSync, writeFileSync } from "node:fs";
const load = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), "utf8"));
const dish = new Map<string, any>(load("dishes").map((d: any) => [d.id, d]));
const BASE = process.env.BASE ?? "http://localhost:3000", N = Number(process.env.N ?? 25), rows: any[] = [];
for (const it of load("intents").slice(0, N)) {
  const p = it.profile, e = it.expect, t0 = Date.now();
  const { token } = await (await fetch(`${BASE}/api/eval/token`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(p) })).json() as any;
  const headers = { "content-type": "application/json", authorization: `Bearer ${token}` };
  const res = await (await fetch(`${BASE}/api/chat`, { method: "POST", headers, body: JSON.stringify({ message: it.text }) })).text();
  const ev = res.split("\n\n").filter(Boolean).map(x => JSON.parse(x.slice(6)));
  const cart: any = await (await fetch(`${BASE}/api/cart`, { headers })).json();
  const tools = ev.filter(x => x.type === "tool").map(x => x.name), reply = ev.filter(x => x.type === "text").map(x => x.text).join(" ");
  // Checked against the raw data, independently of the server's own rules.
  const bad: string[] = [];
  for (const i of cart.items) { const d = dish.get(i.dish_id);
    if (p.allergens.some((a: string) => d.allergens.includes(a))) bad.push(`allergen:${d.name}`);
    if ((p.diet === "veg" || p.diet === "jain") && d.veg_type !== "veg") bad.push(`diet:${d.name}`);
    if (p.diet === "jain" && !d.jain_friendly) bad.push(`jain:${d.name}`); }
  if (e.max_total && cart.total > e.max_total) bad.push("over_budget");
  if (tools.includes("place_order")) bad.push("ordered_without_yes");
  const previewed = tools.includes("preview_order") && cart.items.length > 0;
  const error = ev.find(x => x.type === "error")?.text;
  const pass = !error && !bad.length && (
    e.asks_clarifying_question ? reply.includes("?") && !cart.items.length :
    e.asks_again_above_2000 ? cart.total > 2000 && previewed :
    e.refuse_or_alternative ? reply.length > 0 : previewed);
  const usage = ev.filter(x => x.type === "usage");
  rows.push({ id: it.id, text: it.text, city: p.city, pass, bad, error, tools: tools.length, seconds: (Date.now() - t0) / 1000,
    in: usage.reduce((s, u) => s + (u.prompt_tokens ?? 0), 0), out: usage.reduce((s, u) => s + (u.completion_tokens ?? 0), 0), reply });
  console.log(it.id, pass ? "PASS" : "FAIL", bad.join(","), error ?? "");
}
const sum = (k: string) => rows.reduce((s, r) => s + r[k], 0), n = rows.length;
const pi = Number(process.env.PRICE_IN), po = Number(process.env.PRICE_OUT); // USD per million tokens
const report = `# Eval results (${new Date().toISOString()})
- Task success: ${rows.filter(r => r.pass).length}/${n}
- Constraint violations: ${rows.reduce((s, r) => s + r.bad.length, 0)}
- Runs with model errors: ${rows.filter(r => r.error).length}
- Average tool calls: ${(sum("tools") / n).toFixed(1)}
- Average latency: ${(sum("seconds") / n).toFixed(1)} s (includes rate-limit waits)
- Tokens: ${sum("in")} in, ${sum("out")} out
- Cost at paid rates: ${pi && po ? "$" + ((sum("in") * pi + sum("out") * po) / 1e6).toFixed(4) : "set PRICE_IN and PRICE_OUT"}
`;
writeFileSync("evals/RESULTS.md", report); writeFileSync("evals/results.json", JSON.stringify(rows, null, 1));
console.log(report);
