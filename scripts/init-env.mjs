/* Writes the two local env files a fresh clone needs, with new random secrets:
 * one for the app, one for migrations and the seed script. A file that exists
 * is left alone. Run it with: pnpm init:env */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const root = new URL("../", import.meta.url);
const example = readFileSync(new URL(".env.example", root), "utf8");

const fill = (text, values) =>
  Object.entries(values).reduce((t, [k, v]) => t.replace(new RegExp(`^${k}=.*$`, "m"), () => `${k}=${v}`), text);

const app = fill(example, {
  AUTH_SECRET: randomBytes(32).toString("base64"),
  TOKEN_ENCRYPTION_KEY: randomBytes(32).toString("base64"),
});

// the database scripts need to know the database and the owner, nothing secret
const DB_KEYS = ["DATABASE_URL", "INSTANCE_CONFIG", "OWNER_EMAIL", "OWNER_NAME"];
const db = app
  .split("\n")
  .filter((line) => DB_KEYS.some((k) => line.startsWith(`${k}=`)))
  .join("\n");

for (const [path, text] of [
  ["apps/web/.env.local", app],
  ["packages/db/.env", db + "\n"],
]) {
  const url = new URL(path, root);
  if (existsSync(url)) {
    console.log(`kept    ${path} (already there)`);
    continue;
  }
  writeFileSync(url, text, { mode: 0o600 });
  console.log(`created ${path}`);
}
