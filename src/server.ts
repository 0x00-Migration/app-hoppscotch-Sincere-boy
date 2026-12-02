import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const dataDirectory = process.env.ACDE_APP_DATA;
if (!dataDirectory) throw new Error("Dopame did not provide the application data directory.");

await mkdir(dataDirectory, { recursive: true, mode: 0o700 });
const keyFile = join(dataDirectory, "encryption-key");
try {
  await writeFile(keyFile, randomBytes(24).toString("base64"), { mode: 0o600, flag: "wx" });
} catch (error) {
  if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
}

const assets = fileURLToPath(new URL("../web/", import.meta.url));
const origin = "http://acde.local";
Object.assign(process.env, {
  PRODUCTION: "true",
  DATA_ENCRYPTION_KEY: await readFile(keyFile, "utf8"),
  VITE_BASE_URL: origin,
  VITE_SHORTCODE_BASE_URL: origin,
  VITE_ADMIN_URL: origin + "/admin",
  VITE_BACKEND_API_URL: origin + "/backend/v1",
  VITE_BACKEND_GQL_URL: origin + "/backend/graphql",
  WHITELISTED_ORIGINS: origin,
  ENABLE_SUBPATH_BASED_ACCESS: "true",
  VITE_ALLOWED_AUTH_PROVIDERS: "LOCAL",
  PROXY_APP_URL: origin + "/backend/proxy",
  HOPPSCOTCH_DOPAME_ASSETS: assets,
});

await import(new URL("backend-runtime/server.cjs", new URL("../web/", import.meta.url)).href);
