// Fails the build if the LIVE Alpaca trading host appears anywhere in the repo.
// Allowed: the paper trading host and the market-data host. The pattern is built from parts so this file never contains it.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
const host = ["api", "alpaca", "markets"].join("\\.");
const re = new RegExp(`(^|[^A-Za-z0-9.-])${host}`, "im"); // case-insensitive: hostnames are // "paper-api..." and "data.alpaca..." do not match
const files = execSync("git ls-files --cached --others --exclude-standard", { encoding: "utf8" }).split("\n").filter(Boolean);
const bad = [];
for (const f of files) {
  if (/\.(png|jpg|jpeg|gif|ico|lock|woff2?)$/.test(f) || f === "package-lock.json") continue;
  let s = "";
  try { s = readFileSync(f, "utf8"); } catch { continue; }
  s.split("\n").forEach((line, i) => { if (re.test(line)) bad.push(`${f}:${i + 1}`); });
}
if (bad.length) { console.error("LIVE Alpaca trading host found (paper only!):\n" + bad.join("\n")); process.exit(1); }
console.log(`guard-live-host: ok (${files.length} files checked)`);
