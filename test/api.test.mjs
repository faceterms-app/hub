import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { handleApi } from "../src/api.js";
import { makeD1, applyMigrations } from "./d1shim.mjs";

const MIGRATIONS = fileURLToPath(new URL("../migrations", import.meta.url));
const TERMS = {
  ask_price: 6000, floor_price: 5000, allowed: ["food", "beverage"], banned: ["betting"],
  max_seconds: 10, platforms: ["instagram"], max_days: 30, voice: false, ask_band: { price: 500, seconds: 0 },
};
const JOIN = { handle: "riya", display_name: "Riya K", email: "riya@example.com", instagram: "riya.k", terms: TERMS };

let env;
beforeEach(() => {
  env = { DB: makeD1(), ADMIN_TOKEN: "test-admin" };
  applyMigrations(env.DB, MIGRATIONS);
});

const call = (method, path, body, token) =>
  handleApi(new Request(`https://hub.test${path}`, {
    method,
    headers: token ? { authorization: `Bearer ${token}` } : {},
    body: body === undefined ? undefined : JSON.stringify(body),
  }), env);
const joinAndVerify = async (j = JOIN) => {
  const res = await (await call("POST", "/api/creators", j)).json();
  await call("POST", `/api/admin/verify/${j.handle}`, undefined, "test-admin");
  return res;
};

test("join returns a bio code and an edit token", async () => {
  const res = await call("POST", "/api/creators", JOIN);
  assert.equal(res.status, 201);
  const body = await res.json();
  assert.match(body.bio_code, /^FT-[A-HJ-NP-Z2-9]{4}$/);
  assert.ok(body.edit_token.length >= 40);
});

test("joining with a taken handle is refused and the first creator is untouched", async () => {
  await joinAndVerify();
  const res = await call("POST", "/api/creators", { ...JOIN, display_name: "Someone Else" });
  assert.equal(res.status, 409);
  const terms = await (await call("GET", "/api/creators/riya/terms")).json();
  assert.equal(terms.display_name, "Riya K");
});

test("a name with HTML is refused", async () => {
  assert.equal((await call("POST", "/api/creators", { ...JOIN, display_name: "<b>x</b>" })).status, 400);
});

test("search shows only verified creators and never the secret price", async () => {
  await call("POST", "/api/creators", JOIN);
  assert.deepEqual(await (await call("GET", "/api/creators")).json(), []);
  await call("POST", "/api/admin/verify/riya", undefined, "test-admin");
  const res = await call("GET", "/api/creators");
  assert.equal(res.headers.get("access-control-allow-origin"), "*");
  const text = await res.text();
  assert.ok(text.includes('"riya"'));
  assert.equal(text.includes("floor_price"), false);
  assert.equal(text.includes("ask_band"), false);
});

test("search filters by category, price and platform", async () => {
  await joinAndVerify();
  const handles = async (q) => (await (await call("GET", `/api/creators?${q}`)).json()).map((c) => c.handle);
  assert.deepEqual(await handles("category=food"), ["riya"]);
  assert.deepEqual(await handles("category=betting"), []);
  assert.deepEqual(await handles("max_price=5000"), []);
  assert.deepEqual(await handles("platform=youtube"), []);
  assert.equal((await call("GET", "/api/creators?category=sexual")).status, 400);
  assert.equal((await call("GET", "/api/creators?max_price=cheap")).status, 400);
});

test("public terms: unknown and unverified creators are not found, the secret price is hidden", async () => {
  assert.equal((await call("GET", "/api/creators/nobody/terms")).status, 404);
  const { edit_token } = await (await call("POST", "/api/creators", JOIN)).json();
  assert.equal((await call("GET", "/api/creators/riya/terms")).status, 404);
  assert.equal((await call("GET", "/api/creators/riya/terms", undefined, edit_token)).status, 200);
  await call("POST", "/api/admin/verify/riya", undefined, "test-admin");
  const text = await (await call("GET", "/api/creators/riya/terms")).text();
  assert.equal(text.includes("floor_price"), false);
});

test("the owner sees full terms and can change them; others cannot", async () => {
  const { edit_token } = await joinAndVerify();
  const own = await (await call("GET", "/api/creators/riya/terms", undefined, edit_token)).json();
  assert.equal(own.terms.floor_price, 5000);
  assert.equal((await call("PUT", "/api/creators/riya/terms", { ...TERMS, ask_price: 8000 }, "wrong")).status, 401);
  assert.equal((await call("PUT", "/api/creators/riya/terms", { ...TERMS, ask_price: 8000 })).status, 401);
  assert.equal((await call("PUT", "/api/creators/riya/terms", { ...TERMS, floor_price: 9000 }, edit_token)).status, 400);
  const ok = await call("PUT", "/api/creators/riya/terms", { ...TERMS, ask_price: 8000 }, edit_token);
  assert.equal(ok.status, 200);
  assert.equal((await (await call("GET", "/api/creators/riya/terms")).json()).terms.ask_price, 8000);
});

test("only the admin token can verify", async () => {
  await call("POST", "/api/creators", JOIN);
  assert.equal((await call("POST", "/api/admin/verify/riya", undefined, "nope")).status, 401);
  assert.equal((await call("POST", "/api/admin/verify/ghost", undefined, "test-admin")).status, 404);
});

test("bad handles and bodies are refused cleanly", async () => {
  assert.equal((await call("GET", "/api/creators/Riya/terms")).status, 404);
  const res = await handleApi(new Request("https://hub.test/api/creators", { method: "POST", body: "not json" }), env);
  assert.equal(res.status, 400);
  const big = await handleApi(new Request("https://hub.test/api/creators", { method: "POST", body: "x".repeat(30000) }), env);
  assert.equal(big.status, 413);
});
