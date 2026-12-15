// Fails if anything that looks like a real credential is tracked, or if .env is not ignored.
import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
const patterns = [
  [/sk-ant-[A-Za-z0-9_-]{20,}/, "Anthropic key"],
  [/AIza[0-9A-Za-z_-]{35}/, "Google API key"],
  [/\bAQ\.[0-9A-Za-z_.-]{40,}/, "Google API key"],
  [/\bPK[A-Z0-9]{18,}\b/, "Alpaca key id"],
  [/eyJhbGciOi[A-Za-z0-9_-]{20,}\.[A-Za-z0-9_-]{20,}/, "JWT"],
  [/postgres(ql)?:\/\/[^:\s]+:[^@\s]{8,}@[a-z0-9.-]+neon\.tech/, "Neon connection string with password"],
  [/ghp_[A-Za-z0-9]{30,}/, "GitHub token"],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----/, "private key"],
  [/\bAK[A-Z0-9]{18,}\b/, "Alpaca live key id"],
  [/github_pat_[A-Za-z0-9_]{40,}/, "GitHub fine-grained token"],
  [/GMAIL_APP_PASSWORD\s*=\s*["']?(?!your)[a-z]{4} ?[a-z]{4} ?[a-z]{4} ?[a-z]{4}\b/, "Gmail app password"],
  [/(CRON_SECRET|ALPACA_API_SECRET|GMAIL_APP_PASSWORD|FINNHUB_API_KEY)\s*=\s*["']?(?=[A-Za-z0-9+\/_-]*\d)(?!your|long|change)[A-Za-z0-9+\/_-]{16,}/, "secret value assigned in a tracked file"],
  [/finnhub\.io[^\s"']*token=[a-z0-9]{15,}/i, "Finnhub token in a URL"],
];
const files = execSync("git ls-files --cached --others --exclude-standard", { encoding: "utf8" }).split("\n").filter(Boolean);
const bad = [];
for (const f of files) {
  if (f === "package-lock.json" || /\.(png|jpg|ico)$/.test(f)) continue;
  if (/(^|\/)\.env($|\.)/.test(f) && f !== ".env.example") bad.push(`${f}: env file is not ignored`);
  let s = "";
  try { s = readFileSync(f, "utf8"); } catch { continue; }
  for (const [re, label] of patterns) if (re.test(s)) bad.push(`${f}: ${label}`);
}
const ignored = execSync("git check-ignore .env || true", { encoding: "utf8" }).trim();
if (ignored !== ".env") bad.push(".gitignore does not ignore .env");
if (bad.length) { console.error("SECRET CHECK FAILED:\n" + bad.join("\n")); process.exit(1); }
console.log(`guard-secrets: ok (${files.length} files checked)`);
