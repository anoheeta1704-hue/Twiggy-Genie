import assert from "node:assert";
import * as c from "../src/core.js";
const u = c.users.get(c.createUser({ diet: "veg", allergens: ["dairy"], city: "Pune", budget: 500 }));
assert.throws(() => c.addToCart(u, [...c.dishes.values()].find(d => d.allergens.includes("dairy")).id, 1, "add"));
const hit = c.search(u, { limit: 1 })[0];
assert(hit, "no open restaurant right now (check the time in India)");
c.addToCart(u, hit.dish_id, 1, "add");
const id = c.preview(u).confirmation_id!;
c.addToCart(u, hit.dish_id, 1, "add");
assert.throws(() => c.place(u, id));                        // cart changed
c.addToCart(u, hit.dish_id, 40, "set");
assert(c.preview(u, true).needs_large_order_confirmation);  // first ask can't be skipped
const big = c.preview(u, true).confirmation_id!;
assert.equal(c.place(u, big).status, "PLACED");
assert.throws(() => c.place(u, big));                       // single use
c.constraints(u, "kuch spicy 300 ke andar, moongphali nahi");
assert.equal(u.cap, 300);
assert(u.avoid.has("peanut"));
assert.throws(() => c.addToCart(u, hit.dish_id, 5, "add"), /limit/);
c.constraints(u, "under 30 minutes");
assert.equal(u.cap, 300);                                    // delivery time is not a budget
console.log("all guardrail checks passed");
