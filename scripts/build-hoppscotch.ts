import { cp, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { prepareUpstream } from "./prepare-upstream";

const root = resolve(import.meta.dir, "..");
const fetched = Bun.spawnSync(["sh", "scripts/fetch-upstream.sh"], {
  cwd: root,
  stdout: "pipe",
  stderr: "inherit",
});
if (!fetched.success) throw new Error("Could not fetch the pinned Hoppscotch source");
const upstream = fetched.stdout.toString().trim();
const output = join(root, "dist");
const runtime = join(output, "backend-runtime");
const backend = join(upstream, "packages/hoppscotch-backend");
const web = join(upstream, "packages/hoppscotch-selfhost-web");
const admin = join(upstream, "packages/hoppscotch-sh-admin");
const pnpmShim = join(root, ".upstream", "bin");

await mkdir(pnpmShim, { recursive: true });
await writeFile(join(pnpmShim, "pnpm"), '#!/bin/sh\nexec corepack pnpm@10.34.9 "$@"\n', { mode: 0o755 });

const env = {
  ...process.env,
  PATH: `${pnpmShim}:${process.env.PATH}`,
  HUSKY: "0",
  DATABASE_URL: "postgresql://placeholder:placeholder@localhost:5432/placeholder",
  VITE_BASE_URL: "http://acde.local",
  VITE_ADMIN_URL: "http://acde.local/admin",
  VITE_SHORTCODE_BASE_URL: "http://acde.local",
  VITE_BACKEND_GQL_URL: "/backend/graphql",
  VITE_BACKEND_API_URL: "/backend/v1",
  VITE_BACKEND_WS_URL: "ws://acde.local/backend/graphql",
  ENABLE_SUBPATH_BASED_ACCESS: "true",
};
delete env.HOPP_ALLOW_RUNTIME_ENV;

async function run(args: string[], cwd = upstream) {
  const command = Bun.spawn(args, { cwd, env, stdout: "inherit", stderr: "inherit" });
  const status = await command.exited;
  if (status !== 0) throw new Error(`${args.join(" ")} failed with status ${status}`);
}

// The official lockfile pins the workspace tools, frontend and schema generators.
await run(["pnpm", "install", "--frozen-lockfile"]);
await prepareUpstream(upstream, root);
await run(["pnpm", "run", "build"], backend);
await run(["pnpm", "run", "build"], web);
await run(["pnpm", "run", "build", "--base", "/admin/"], admin);

await rm(output, { recursive: true, force: true });
await cp(join(web, "dist"), output, { recursive: true });
await cp(join(admin, "dist"), join(output, "admin"), { recursive: true });
await mkdir(runtime, { recursive: true });
await cp(join(backend, "prisma/migrations"), join(runtime, "migrations"), { recursive: true });
await cp(join(backend, "src/mailer/templates"), join(runtime, "mailer/templates"), { recursive: true });
await cp(join(upstream, "LICENSE"), join(output, "HOPPSCOTCH-LICENSE.txt"));

const compiled = (await readdir(join(backend, "dist"))).includes("main.js")
  ? join(backend, "dist")
  : join(backend, "dist/src");
const packed = await Bun.build({
  entrypoints: [join(compiled, "main.js")],
  outdir: runtime,
  naming: "server.cjs",
  format: "cjs",
  target: "bun",
  external: ["@electric-sql/pglite", "@electric-sql/pglite/*"],
  plugins: [{
    name: "hoppscotch-backend-alias",
    setup(build) {
      build.onResolve({ filter: /^src\// }, ({ path }) => ({
        path: join(compiled, path.slice(4) + ".js"),
      }));
    },
  }],
});
if (!packed.success) throw new AggregateError(packed.logs, "Could not bundle Hoppscotch backend");

const pgliteTarget = join(runtime, "node_modules/@electric-sql/pglite");
await mkdir(dirname(pgliteTarget), { recursive: true });
await cp(join(root, "node_modules/@electric-sql/pglite"), pgliteTarget, { recursive: true, dereference: true });
