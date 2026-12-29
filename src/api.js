// The Hub's JSON API: creators join, brands search, creators edit their terms, admins verify.
import {
  validateJoin, validateTerms, publicTerms, HANDLE_RE, CATEGORIES, BANNED_ALWAYS, PLATFORMS,
} from "faceterms-protocol";

const MAX_BODY_BYTES = 20_000;
const BIO_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // 32 letters, no 0/O/1/I
const SEARCHABLE = CATEGORIES.filter((c) => !BANNED_ALWAYS.includes(c));

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...headers } });
const PUBLIC = { "access-control-allow-origin": "*" };

const base64url = (bytes) => btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomBytes = (n) => crypto.getRandomValues(new Uint8Array(n));

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const bearer = (request) => (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");

async function readJson(request) {
  const text = await request.text();
  if (text.length > MAX_BODY_BYTES) return { error: json({ errors: ["body too large"] }, 413) };
  try {
    return { body: JSON.parse(text) };
  } catch {
    return { error: json({ errors: ["body must be JSON"] }, 400) };
  }
}

async function isOwner(request, env, handle) {
  const token = bearer(request);
  if (!token) return false;
  const row = await env.DB.prepare("SELECT edit_token_hash FROM creators WHERE handle = ?").bind(handle).first();
  return !!row && row.edit_token_hash === (await sha256Hex(token));
}

async function join(request, env) {
  const { body, error } = await readJson(request);
  if (error) return error;
  const r = validateJoin(body);
  if (!r.ok) return json({ errors: r.errors }, 400);
  const j = r.value;
  const bioCode = "FT-" + [...randomBytes(4)].map((b) => BIO_ALPHABET[b % 32]).join("");
  const editToken = base64url(randomBytes(32));
  const now = Date.now();
  try {
    await env.DB.prepare(
      "INSERT INTO creators (handle, display_name, email, instagram, bio_code, verified, edit_token_hash, created_at) VALUES (?, ?, ?, ?, ?, 0, ?, ?)",
    ).bind(j.handle, j.display_name, j.email, j.instagram, bioCode, await sha256Hex(editToken), now).run();
  } catch (e) {
    if (String(e?.message).includes("UNIQUE")) return json({ errors: ["handle already taken"] }, 409);
    throw e;
  }
  await env.DB.prepare("INSERT INTO terms (handle, terms_json, updated_at) VALUES (?, ?, ?)")
    .bind(j.handle, JSON.stringify(j.terms), now).run();
  // shortcut: an edit token instead of a login, replace with email magic link before real users.
  return json({ handle: j.handle, bio_code: bioCode, edit_token: editToken }, 201);
}

async function search(url, env) {
  const category = url.searchParams.get("category");
  const platform = url.searchParams.get("platform");
  const maxRaw = url.searchParams.get("max_price");
  const maxPrice = maxRaw === null ? null : Number(maxRaw);
  const errors = [];
  if (category !== null && !SEARCHABLE.includes(category)) errors.push("category: unknown value");
  if (platform !== null && !PLATFORMS.includes(platform)) errors.push("platform: unknown value");
  if (maxPrice !== null && !(Number.isInteger(maxPrice) && maxPrice >= 0)) errors.push("max_price must be a whole number");
  if (errors.length) return json({ errors }, 400, PUBLIC);

  // shortcut: filters in code over at most 500 verified creators, move into SQL past a few thousand.
  const { results } = await env.DB.prepare(
    "SELECT c.handle, c.display_name, t.terms_json FROM creators c JOIN terms t ON t.handle = c.handle WHERE c.verified = 1 ORDER BY c.created_at LIMIT 500",
  ).all();
  const creators = results
    .map((row) => ({ handle: row.handle, display_name: row.display_name, verified: true, terms: publicTerms(JSON.parse(row.terms_json)) }))
    .filter(({ terms }) =>
      (category === null || terms.allowed.includes(category)) &&
      (platform === null || terms.platforms.includes(platform)) &&
      (maxPrice === null || terms.ask_price <= maxPrice));
  return json(creators, 200, PUBLIC);
}

async function getTerms(request, env, handle) {
  const row = await env.DB.prepare(
    "SELECT c.handle, c.display_name, c.verified, t.terms_json FROM creators c JOIN terms t ON t.handle = c.handle WHERE c.handle = ?",
  ).bind(handle).first();
  const owner = row && (await isOwner(request, env, handle));
  if (!row || (!row.verified && !owner)) return json({ errors: ["not found"] }, 404, PUBLIC);
  const terms = JSON.parse(row.terms_json);
  return json(
    { handle: row.handle, display_name: row.display_name, verified: !!row.verified, terms: owner ? terms : publicTerms(terms) },
    200,
    PUBLIC,
  );
}

async function putTerms(request, env, handle) {
  if (!(await isOwner(request, env, handle))) return json({ errors: ["not allowed"] }, 401);
  const { body, error } = await readJson(request);
  if (error) return error;
  const r = validateTerms(body);
  if (!r.ok) return json({ errors: r.errors }, 400);
  await env.DB.prepare("UPDATE terms SET terms_json = ?, updated_at = ? WHERE handle = ?")
    .bind(JSON.stringify(r.value), Date.now(), handle).run();
  return json({ terms: publicTerms(r.value) });
}

async function verify(request, env, handle) {
  if (!env.ADMIN_TOKEN || bearer(request) !== env.ADMIN_TOKEN) return json({ errors: ["not allowed"] }, 401);
  const { meta } = await env.DB.prepare("UPDATE creators SET verified = 1 WHERE handle = ?").bind(handle).run();
  if (!meta.changes) return json({ errors: ["not found"] }, 404);
  return json({ handle, verified: true });
}

/** Route one /api/* request. */
export async function handleApi(request, env) {
  const url = new URL(request.url);
  const [, , resource, handle, sub] = url.pathname.split("/"); // "", "api", ...
  const m = request.method;
  if (handle !== undefined && handle !== "" && !HANDLE_RE.test(handle) && resource !== "admin") {
    return json({ errors: ["not found"] }, 404, PUBLIC);
  }
  if (resource === "creators" && !handle) {
    if (m === "POST") return join(request, env);
    if (m === "GET") return search(url, env);
  }
  if (resource === "creators" && handle && sub === "terms") {
    if (m === "GET") return getTerms(request, env, handle);
    if (m === "PUT") return putTerms(request, env, handle);
  }
  if (resource === "admin" && handle === "verify" && sub && HANDLE_RE.test(sub) && m === "POST") {
    return verify(request, env, sub);
  }
  return json({ errors: ["not found"] }, 404);
}
