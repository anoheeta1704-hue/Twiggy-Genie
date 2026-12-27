import express from "express";
import { z } from "zod";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import * as c from "./core.js";
import { chat } from "./agent.js";
import { initDb, persist, rest, signup } from "./api.js";
const num = z.number(), str = z.string(), opt = num.optional();
const avoid = z.array(z.enum(c.ALLERGENS)).optional().describe("Allergens the user mentioned; only tightens rules");
const cart = { items: z.array(z.object({ dish_id: str, name: str, qty: num, price: num, line_total: num, restaurant_id: str })), total: num, budget: num, over_budget: z.boolean() };
const order = { order_id: str, status: str, total: num };
function mcp(u: any) {
  const s = new McpServer({ name: "twiggy", version: "1.0.0" });
  const tool = (name: string, description: string, inputSchema: any, outputSchema: any, run: (a: any) => any) =>
    s.registerTool(name, { description, inputSchema, outputSchema }, (async (a: any) => {
      try { const out = run(a); return { content: [{ type: "text", text: JSON.stringify(out) }], structuredContent: out }; }
      catch (e) { if (!(e instanceof c.Refusal)) throw e; return { content: [{ type: "text", text: e.message }], isError: true }; }
    }) as any);
  tool("search_restaurants", "Find safe dishes from open restaurants in the user's city",
    { query: str.optional(), cuisine: str.optional(), max_price: opt, min_rating: opt, max_eta: opt, min_spice: opt, max_spice: opt, avoid_allergens: avoid, limit: num.int().min(1).max(30).optional() },
    { results: z.array(z.any()) }, a => ({ results: c.search(u, a) }));
  tool("get_menu", "Menu with an allow/block verdict per dish", { restaurant_id: str }, { restaurant: str, open: z.boolean(), dishes: z.array(z.any()) }, a => c.menu(u, a.restaurant_id));
  tool("add_to_cart", "Add a dish or set its quantity (0 removes)", { dish_id: str, quantity: num.int().min(0).max(50).default(1), mode: z.enum(["add","set"]).default("add"), avoid_allergens: avoid },
    cart, a => c.addToCart(u, a.dish_id, a.quantity, a.mode, a.avoid_allergens));
  tool("view_cart", "Show the cart", {}, cart, () => c.viewCart(u));
  tool("preview_order", "Preview and get a confirmation id", { confirm_large_order: z.boolean().optional() },
    { ...cart, message: str, confirmation_id: str.optional(), needs_large_order_confirmation: z.boolean().optional() }, a => c.preview(u, a.confirm_large_order));
  tool("place_order", "Place only after the user says yes to the preview", { confirmation_id: str }, order, a => c.place(u, a.confirmation_id));
  tool("track_order", "Order status", { order_id: str }, order, a => c.track(u, a.order_id));
  tool("cancel_order", "Cancel before preparation", { order_id: str }, order, a => c.cancel(u, a.order_id));
  return s;
}
const Profile = z.object({ diet: z.enum(c.DIETS), city: str, budget: num.positive().default(500),
  allergens: z.array(str.transform(a => a.toLowerCase().replace(/[ -]/g, "_").replace(/s$/, "")).pipe(z.enum(c.ALLERGENS))).default([]) });
const app = express().use(express.json());
app.use(express.static("public"));
app.use(persist);
app.use("/api", chat);
app.use("/api", rest);
app.post("/api/eval/token", (req, res) => {
  try { res.json({ token: c.createUser(Profile.parse(req.body)) }); }
  catch (e: any) { res.status(400).json({ error: e.message }); }
});
app.post("/api/signup", signup(b => Profile.parse(b)));
app.all("/mcp", async (req, res) => {
  const u = c.users.get(req.headers.authorization?.replace(/^Bearer /, "") ?? "");
  if (!u) return void res.status(401).json({ error: "Invalid bearer token" });
  if (req.method !== "POST") return void res.status(405).end();
  const t = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined });
  await mcp(u).connect(t);
  await t.handleRequest(req, res, req.body);
});
await initDb();
app.listen(Number(process.env.PORT ?? 3000));
