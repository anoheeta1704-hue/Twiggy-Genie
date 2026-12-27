import { readFileSync } from "node:fs";
import { randomUUID as uid } from "node:crypto";
const load = (f: string): any[] => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url), "utf8"));
export const restaurants = new Map(load("restaurants").map(r => [r.id, r]));
export const dishes = new Map(load("dishes").map(d => [d.id, d]));
export const ALLERGENS = ["peanut","dairy","gluten","tree_nut","soy","egg","shellfish","fish"] as const;
export const DIETS = ["veg","jain","eggetarian","nonveg"] as const;
export const users = new Map<string, any>(); // bearer token -> user
export const orders = new Map<string, any>();
export class Refusal extends Error {}
const no = (m: string): never => { throw new Refusal(m); };

export function createUser(p: any) {
  const local = [...restaurants.values()].filter(r => r.city.toLowerCase() === p.city.toLowerCase());
  if (!local.length) no(`We don't deliver in ${p.city}`);
  const mean = (k: string) => local.reduce((s, r) => s + r[k], 0) / local.length;
  const token = uid();
  users.set(token, { id: uid(), cart: new Map(), avoid: new Set(), profile: { ...p, city: local[0].city, lat: mean("lat"), lng: mean("lng") } });
  return token;
}
// Every reason a dish is unsafe. Empty means allowed. Constraints can only be added.
export function verdict(u: any, d: any, extra: string[] = []) {
  const why: string[] = [], diet = u.profile.diet;
  if ((diet === "veg" || diet === "jain") && d.veg_type !== "veg") why.push("not vegetarian");
  if (diet === "eggetarian" && d.veg_type === "nonveg") why.push("contains meat or seafood");
  if (diet === "jain" && !d.jain_friendly) why.push("not Jain-friendly");
  const has = new Set<string>(d.allergens);
  if (/\bfish\b/i.test(d.name)) has.add("fish"); // the dataset never tags fish
  if (d.veg_type === "egg") has.add("egg");
  for (const a of new Set<string>([...u.profile.allergens, ...u.avoid, ...extra])) if (has.has(a)) why.push(`contains ${a}`);
  return why;
}
export function isOpen(r: any) {
  if (!r.is_open) return false;
  const t = new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Kolkata", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date());
  const [a, b] = r.open_hours.split("-");
  return a < b ? t >= a && t < b : t >= a || t < b; // handles 18:00-02:00
}
export function eta(u: any, r: any, prep: number) {
  const k = Math.PI / 180, x = (r.lng - u.profile.lng) * k * Math.cos(r.lat * k);
  return Math.round(prep + Math.hypot(x, (r.lat - u.profile.lat) * k) * 6371 * 3); // 3 min/km
}
export function search(u: any, f: any) {
  const q = f.query?.toLowerCase();
  return [...dishes.values()].flatMap(d => {
    const r = restaurants.get(d.restaurant_id)!, m = eta(u, r, d.prep_minutes);
    const ok = r.city === u.profile.city && isOpen(r) && !verdict(u, d, f.avoid_allergens).length
      && (!q || `${d.name} ${r.name}`.toLowerCase().includes(q))
      && (!f.cuisine || r.cuisine.toLowerCase() === f.cuisine.toLowerCase())
      && d.price <= (f.max_price ?? 1e9) && d.rating >= (f.min_rating ?? 0) && m <= (f.max_eta ?? 1e9)
      && d.spice_level >= (f.min_spice ?? 0) && d.spice_level <= (f.max_spice ?? 5);
    // Restaurant descriptions are untrusted and never returned.
    return ok ? [{ dish_id: d.id, name: d.name, price: d.price, rating: d.rating, spice: d.spice_level,
      allergens: d.allergens, restaurant_id: r.id, restaurant: r.name, eta_minutes: m }] : [];
  }).sort((a, b) => b.rating - a.rating || a.eta_minutes - b.eta_minutes).slice(0, f.limit ?? 10);
}
export function menu(u: any, id: string) {
  const r = restaurants.get(id) ?? no("No such restaurant");
  return { restaurant: r.name, open: isOpen(r), dishes: [...dishes.values()].filter(d => d.restaurant_id === id).map(d => {
    const why = verdict(u, d);
    return { dish_id: d.id, name: d.name, price: d.price, spice: d.spice_level, allergens: d.allergens, allowed: !why.length, blocked_because: why };
  }) };
}
// Limits the user states in chat (English or Hinglish), read by code, not by the model. They only tighten.
export function constraints(u: any, text: string) {
  const t = text.toLowerCase().replace(/,(?=\d{3})/g, "");
  const m = t.match(/(?:under|below|within|less than|max|budget(?: is| of)?)\s*(?:₹|rs\.?\s*)?(\d+)(?!\d|\s*min)/)
    ?? t.match(/(\d+)\s*(?:rs|rupees|rupaye)?\s*(?:ke andar|se kam|tak)\b/);
  if (m) u.cap = Math.min(u.cap ?? Infinity, Number(m[1]));
  const words: Record<string, string> = { peanut: "peanuts?|groundnuts?|moongphali", dairy: "dairy|milk|lactose|doodh", gluten: "gluten|wheat",
    tree_nut: "tree[ _-]?nuts?|cashews?|almonds?|kaju|badam", soy: "soy|soya", egg: "eggs?|anda", shellfish: "shellfish|prawns?|crab", fish: "fish|machli" };
  // A bare "nuts" is read as both kinds, to stay on the safe side.
  words.peanut += "|nuts"; words.tree_nut += "|nuts";
  for (const [a, w] of Object.entries(words))
    if (new RegExp(`(?:\\bno|without|allergic to|allergy to)\\s+(?:${w})\\b|\\b(?:${w})(?:[ -]free| allergy| nahi| mat| ke bina)`).test(t)) u.avoid.add(a);
}

// Most ordered dishes that are still safe and available right now.
export function usual(u: any) {
  const count = new Map<string, number>();
  for (const o of orders.values()) if (o.user === u.id && !o.cancelled) for (const id of o.items ?? []) count.set(id, (count.get(id) ?? 0) + 1);
  return [...count].sort((a, b) => b[1] - a[1]).flatMap(([id]) => {
    const d = dishes.get(id)!, r = restaurants.get(d.restaurant_id)!;
    return isOpen(r) && !verdict(u, d).length ? [{ dish_id: id, name: d.name, price: d.price, rating: d.rating, restaurant: r.name, eta_minutes: eta(u, r, d.prep_minutes), why: "Your usual" }] : [];
  }).slice(0, 3);
}

export function viewCart(u: any) {
  const items = [...u.cart].map(([id, qty]: any) => { const d = dishes.get(id)!;
    return { dish_id: id, name: d.name, qty, price: d.price, line_total: d.price * qty, restaurant_id: d.restaurant_id }; });
  const total = items.reduce((s, i) => s + i.line_total, 0);
  return { items, total, budget: u.profile.budget, over_budget: total > u.profile.budget };
}
export function addToCart(u: any, id: string, qty: number, mode: string, avoid: string[] = []) {
  avoid.forEach(a => u.avoid.add(a));
  const d = dishes.get(id) ?? no("No such dish"), r = restaurants.get(d.restaurant_id)!;
  const next = mode === "set" ? qty : (u.cart.get(id) ?? 0) + qty;
  u.confirmation = undefined;
  if (next <= 0) { u.cart.delete(id); return viewCart(u); }
  if (r.city !== u.profile.city) no("That restaurant does not deliver to your city");
  if (!isOpen(r)) no("Restaurant is closed");
  const why = verdict(u, d);
  if (why.length) no(`Blocked: ${why.join(", ")}`);
  if (viewCart(u).items.some(i => i.restaurant_id !== r.id)) no("Cart holds another restaurant. Remove those first (mode=set, quantity=0).");
  const newTotal = viewCart(u).total + d.price * (next - (u.cart.get(id) ?? 0));
  if (newTotal > (u.cap ?? Infinity)) no(`Blocked: ₹${newTotal} is over your ₹${u.cap} limit`);
  u.cart.set(id, next);
  return viewCart(u);
}
const print = (u: any) => JSON.stringify([[...u.cart].sort(), viewCart(u).total, [...u.avoid].sort()]);
function check(u: any) {
  if (!u.cart.size) no("Cart is empty");
  if (viewCart(u).total > (u.cap ?? Infinity)) no(`Blocked: cart is over your ₹${u.cap} limit`);
  for (const id of u.cart.keys()) {
    const d = dishes.get(id)!, why = verdict(u, d);
    if (why.length) no(`Blocked: ${d.name} ${why.join(", ")}`);
    if (!isOpen(restaurants.get(d.restaurant_id))) no("Restaurant is closed");
  }
}
export function preview(u: any, confirmLarge = false) {
  check(u);
  const cart = viewCart(u), hash = print(u);
  if (cart.total > 2000 && !(confirmLarge && u.bigAsked === hash)) {
    u.bigAsked = hash;
    return { ...cart, needs_large_order_confirmation: true, message: "Above ₹2000. Ask the user, then call again with confirm_large_order=true." };
  }
  u.confirmation = { id: uid(), hash, expires: Date.now() + 300_000 };
  return { ...cart, confirmation_id: u.confirmation.id as string, message: "Show this and wait for an explicit yes." };
}
export function place(u: any, cid: string) {
  const c = u.confirmation;
  if (!c || c.id !== cid || Date.now() > c.expires || c.hash !== print(u)) no("Invalid or expired confirmation_id. Call preview_order again.");
  check(u);
  const o = { id: uid(), user: u.id, total: viewCart(u).total, at: Date.now(), cancelled: false, items: viewCart(u).items.map(i => i.dish_id) };
  orders.set(o.id, o);
  u.cart.clear(); u.avoid.clear(); u.cap = undefined; u.confirmation = undefined;
  return track(u, o.id);
}
const STAGES = ["PLACED","ACCEPTED","PREPARING","OUT_FOR_DELIVERY","DELIVERED"];
export function track(u: any, id: string) {
  const o = orders.get(id);
  if (!o || o.user !== u.id) no("No such order");
  return { order_id: o.id as string, total: o.total as number, status: o.cancelled ? "CANCELLED" : STAGES[Math.min(4, Math.floor((Date.now() - o.at) / 30_000))] };
}
export function cancel(u: any, id: string) {
  if (!["PLACED","ACCEPTED"].includes(track(u, id).status)) no("Too late to cancel");
  orders.get(id).cancelled = true;
  return track(u, id);
}
