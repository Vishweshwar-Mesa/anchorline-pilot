// Applies db/migrations/*.sql in order to DATABASE_URL (idempotent SQL). Usage: npm run db:migrate
import { readFileSync, readdirSync } from "node:fs";
import pg from "pg";
const url = process.env.DATABASE_URL;
if (!url) { console.error("DATABASE_URL not set"); process.exit(1); }
const client = new pg.Client({ connectionString: url, ssl: /sslmode=disable/.test(url) ? undefined : { rejectUnauthorized: true } });
await client.connect();
for (const f of readdirSync("db/migrations").filter((f) => f.endsWith(".sql")).sort()) {
  await client.query(readFileSync(`db/migrations/${f}`, "utf8"));
  console.log(`applied ${f}`);
}
const { rows } = await client.query("select count(*)::int as n from information_schema.tables where table_schema='public'");
console.log(`public tables: ${rows[0].n}`);
await client.end();
