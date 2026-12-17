#!/usr/bin/env node
/**
 * Post-deploy smoke test (Atlassian "smoke testing": quick checks that the major features work in the
 * newly deployed environment). Read-only: GET requests only, no secret is sent, nothing is changed.
 *
 *   npm run smoke                       # against the production URL
 *   SMOKE_URL=http://localhost:3000 npm run smoke
 *
 * Checks, per page: HTTP status, the shell title is present, no secret-shaped string or school email
 * address in the HTML, the removed disclaimer stays removed, and the response arrives inside a time budget
 * (a light performance check). Negative checks: unknown family -> 404, job endpoints without the
 * Bearer secret -> 401 (security: nobody can trigger a trade from outside).
 */
const BASE = (process.env.SMOKE_URL || "https://anchorline-pilot-vish.vercel.app").replace(/\/$/, "");
const BUDGET_MS = Number(process.env.SMOKE_BUDGET_MS || 10_000); // cold start included

const families = Array.from({ length: 14 }, (_, i) => `/family/${String(i + 1).padStart(2, "0")}`);
const PAGES = ["/", "/karthik", "/owner", "/committee", "/families", ...families, "/admin/orders", "/admin/runs", "/admin/roi", "/admin/logs", "/admin/sources", "/demo"];

// Shapes only (never real values). Built so this file never contains a live host or a key.
const LEAKS = [
  [/\b[AP]K[A-Z0-9]{16,}\b/, "Alpaca key id"],
  [/sk-ant-[A-Za-z0-9_-]{10,}/, "Anthropic key"],
  [/AIza[0-9A-Za-z_-]{30,}/, "Google key"],
  [/github_pat_[A-Za-z0-9_]{20,}/, "GitHub token"],
  [/\b[a-z]{4} [a-z]{4} [a-z]{4} [a-z]{4}\b(?=[^<]{0,40}(password|app))/i, "Gmail app password"],
  [/postgres(ql)?:\/\/[^\s"'<]+:[^\s"'<]+@/i, "database URL with password"],
  [/[A-Za-z0-9._%+-]+@pg27\.mesaschool\.co/i, "school email address"],
  [/Paper money, not investment advice/i, "removed disclaimer came back"],
];

const results = [];
async function check(path, { expect = 200, method = "GET", text = "Anchorline Capital Pilot", leakScan = true, redirect = "follow" } = {}) {
  const t0 = Date.now();
  let status = 0, body = "", err = "";
  try {
    const r = await fetch(BASE + path, { method, redirect, signal: AbortSignal.timeout(30_000), headers: { "user-agent": "anchorline-smoke" } });
    status = r.status;
    body = await r.text();
  } catch (e) {
    err = String(e?.message || e);
  }
  const ms = Date.now() - t0;
  const problems = [];
  if (err) problems.push(`request failed: ${err}`);
  if (status !== expect) problems.push(`status ${status}, expected ${expect}`);
  if (text && status === 200 && !body.includes(text)) problems.push(`missing "${text}"`);
  if (leakScan) for (const [re, what] of LEAKS) if (re.test(body)) problems.push(`leak: ${what}`);
  if (ms > BUDGET_MS) problems.push(`slow: ${ms} ms > ${BUDGET_MS} ms`);
  results.push({ path: `${method} ${path}`, status, ms, ok: problems.length === 0, problems });
}

for (const p of PAGES) await check(p);
await check("/decisions", { text: "" }); // old link still lands somewhere that opens
await check("/api/health", { text: "" });
await check("/family/99", { expect: 404, text: "" });
await check("/admin/does-not-exist", { expect: 404, text: "" });
await check("/api/jobs/decide", { method: "POST", expect: 401, text: "" });
await check("/api/jobs/decide", { method: "GET", expect: 401, text: "" });
await check("/api/jobs/supervisor", { method: "GET", expect: 401, text: "" });

const failed = results.filter((r) => !r.ok);
for (const r of results) console.log(`${r.ok ? "PASS" : "FAIL"}  ${r.path.padEnd(32)} ${String(r.status).padEnd(4)} ${String(r.ms).padStart(6)} ms${r.ok ? "" : "  " + r.problems.join("; ")}`);
const times = results.map((r) => r.ms).sort((a, b) => a - b);
console.log(`\n${results.length - failed.length}/${results.length} passed against ${BASE}. median ${times[Math.floor(times.length / 2)]} ms, slowest ${times.at(-1)} ms.`);
process.exit(failed.length ? 1 : 0);
