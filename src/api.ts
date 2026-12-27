import express, { type Request, type Response, type NextFunction } from "express";
import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from "node:crypto";
import pg from "pg";
import * as c from "./core.js";

const db = process.env.DATABASE_URL ? new pg.Pool({ connectionString: process.env.DATABASE_URL }) : null;
type Account = { hash: string; userId: string };
const accounts = new Map<string, Account>(); // email -> account
const bearer = (req: Request) => req.headers.authorization?.replace(/^Bearer /, "") ?? "";

export async function initDb() {
  if (!db) return console.log("No DATABASE_URL: data is kept in memory only");
  await db.query(`
    create table if not exists users (id uuid primary key, token text unique not null, profile jsonb not null, cart jsonb not null, avoid jsonb not null);
    create table if not exists accounts (email text primary key, hash text not null, user_id uuid not null references users(id));
    create table if not exists orders (id uuid primary key, user_id uuid not null references users(id), total int not null, placed_at bigint not null, cancelled boolean not null);
    alter table orders add column if not exists items jsonb`);
  for (const r of (await db.query("select * from users")).rows)
    c.users.set(r.token, { id: r.id, profile: r.profile, cart: new Map(r.cart), avoid: new Set(r.avoid) });
  for (const r of (await db.query("select * from accounts")).rows) accounts.set(r.email, { hash: r.hash, userId: r.user_id });
  for (const r of (await db.query("select * from orders")).rows)
    c.orders.set(r.id, { id: r.id, user: r.user_id, total: r.total, at: Number(r.placed_at), cancelled: r.cancelled, items: r.items ?? [] });
}
async function save(token: string) {
  const u = c.users.get(token);
  if (!db || !u) return;
  await db.query("insert into users values ($1,$2,$3,$4,$5) on conflict (id) do update set token=$2, profile=$3, cart=$4, avoid=$5",
    [u.id, token, JSON.stringify(u.profile), JSON.stringify([...u.cart]), JSON.stringify([...u.avoid])]);
  for (const o of c.orders.values()) if (o.user === u.id)
    await db.query("insert into orders values ($1,$2,$3,$4,$5,$6) on conflict (id) do update set cancelled=$5", [o.id, o.user, o.total, o.at, o.cancelled, JSON.stringify(o.items)]);
}
export function persist(req: Request, res: Response, next: NextFunction) {
  res.on("finish", () => { save(bearer(req)).catch(e => console.error("save failed", e.message)); });
  next();
}

export const rest = express.Router();
const hashPw = (pw: string, salt = randomBytes(16).toString("hex")) => `${salt}:${scryptSync(pw, salt, 32).toString("hex")}`;
const matches = (pw: string, stored: string) => timingSafeEqual(Buffer.from(hashPw(pw, stored.split(":")[0])), Buffer.from(stored));

export const signup = (parse: (b: any) => any) => async (req: Request, res: Response) => {
  try {
    const email = String(req.body.email ?? "").trim().toLowerCase(), pw = String(req.body.password ?? "");
    if (!email.includes("@") || pw.length < 8) throw new Error("Enter an email and a password of 8 or more characters");
    if (accounts.has(email)) throw new Error("That email already has an account. Log in instead.");
    const token = c.createUser({ ...parse(req.body), address: String(req.body.address ?? "").slice(0, 200) });
    const account = { hash: hashPw(pw), userId: c.users.get(token).id };
    accounts.set(email, account);
    await save(token);
    await db?.query("insert into accounts values ($1,$2,$3)", [email, account.hash, account.userId]);
    res.json({ token });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
};
rest.post("/login", async (req, res) => {
  const a = accounts.get(String(req.body.email ?? "").trim().toLowerCase());
  if (!a || !matches(String(req.body.password ?? ""), a.hash)) return void res.status(401).json({ error: "Wrong email or password" });
  const [old, u] = [...c.users].find(([, v]) => v.id === a.userId)!;
  const token = randomUUID(); // a new login replaces the previous token
  c.users.delete(old); c.users.set(token, u);
  await save(token);
  res.json({ token });
});

const route = (run: (u: any, req: Request) => any) => (req: Request, res: Response) => {
  const u = c.users.get(bearer(req));
  if (!u) return void res.status(401).json({ error: "Invalid bearer token" });
  try { res.json(run(u, req)); }
  catch (e: any) { if (!(e instanceof c.Refusal)) throw e; res.status(400).json({ error: e.message }); }
};
const num = (v: unknown) => v === undefined || v === "" ? undefined : Number(v);
rest.get("/search", route((u, { query: q }) => c.search(u, { query: q.query, cuisine: q.cuisine, max_price: num(q.max_price),
  min_rating: num(q.min_rating), max_eta: num(q.max_eta), limit: Math.min(num(q.limit) ?? 10, 30) })));
rest.get("/restaurants/:id/menu", route((u, r) => c.menu(u, String(r.params.id))));
rest.post("/cart", route((u, r) => {
  const q = Number(r.body.quantity ?? 1);
  if (!Number.isInteger(q) || q < 0 || q > 50) throw new c.Refusal("quantity must be 0 to 50");
  return c.addToCart(u, String(r.body.dish_id), q, r.body.mode === "set" ? "set" : "add");
}));
rest.post("/orders/preview", route((u, r) => c.preview(u, r.body?.confirm_large_order === true)));
rest.post("/orders", route((u, r) => c.place(u, String(r.body.confirmation_id))));
rest.get("/orders/:id/stream", (req, res) => {
  const u = c.users.get(bearer(req)), id = String(req.params.id);
  if (!u || c.orders.get(id)?.user !== u.id) return void res.status(404).end();
  res.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-cache" });
  let last = "";
  const tick = () => {
    const { status } = c.track(u, id);
    if (status !== last) res.write(`data: ${JSON.stringify({ status: (last = status) })}\n\n`);
    if (status === "DELIVERED" || status === "CANCELLED") { clearInterval(timer); res.end(); }
  };
  const timer = setInterval(tick, 2000);
  res.on("close", () => clearInterval(timer));
  tick();
});
rest.get("/orders/:id", route((u, r) => c.track(u, String(r.params.id))));
rest.post("/orders/:id/cancel", route((u, r) => c.cancel(u, String(r.params.id))));

// Group orders: a link lets friends add to the host's cart. Only the host can preview or place.
const groups = new Map<string, { token: string; expires: number }>();
rest.post("/group", route((u, req) => {
  if (!u.cart.size) throw new c.Refusal("Add one dish first, so friends know the restaurant");
  const code = randomUUID();
  groups.set(code, { token: bearer(req), expires: Date.now() + 3_600_000 });
  return { code };
}));
function host(code: string) {
  const g = groups.get(code), u = g && g.expires > Date.now() ? c.users.get(g.token) : undefined;
  if (!u?.cart.size) throw new c.Refusal("This group order is closed");
  return { u, token: g!.token, restaurant: c.dishes.get([...u.cart.keys()][0]!)!.restaurant_id as string };
}
rest.get("/group/:code", (req, res) => {
  try { const h = host(String(req.params.code)), m = c.menu(h.u, h.restaurant);
    res.json({ restaurant: m.restaurant, dishes: m.dishes.filter(d => d.allowed) }); // no host details beyond this
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
rest.post("/group/:code", async (req, res) => {
  try { const h = host(String(req.params.code)), d = c.dishes.get(String(req.body.dish_id));
    const avoid = String(req.body.allergies ?? "").toLowerCase();
    const guest = { ...h.u, avoid: new Set<string>(h.u.avoid) };
    c.constraints(guest, avoid.split(",").map(a => "no " + a.trim()).join(". "));
    if (!d || d.restaurant_id !== h.restaurant) throw new c.Refusal("Pick a dish from this menu");
    if (c.verdict(guest, d).length) throw new c.Refusal("Not safe for you: " + c.verdict(guest, d).join(", "));
    c.addToCart(h.u, d.id, 1, "add");
    await save(h.token);
    res.json({ added: d.name });
  } catch (e: any) { res.status(400).json({ error: e.message }); }
});
