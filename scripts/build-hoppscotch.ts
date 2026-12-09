import { cp, mkdir, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { delimiter, dirname, join, resolve } from "node:path";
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
const node = (process.env.PATH ?? "").split(delimiter)
  .map((directory) => join(directory, "node"))
  .find((candidate) => {
    if (!Bun.which(candidate)) return false;
    const probe = Bun.spawnSync([candidate, "-p", "process.versions.bun ? 'bun' : 'node'"]);
    return probe.success && probe.stdout.toString().trim() === "node";
  });
if (!node) throw new Error("Node.js is required to build the upstream workspace");
await rm(join(pnpmShim, "node"), { force: true });
await symlink(node, join(pnpmShim, "node"));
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

async function run(args: string[], cwd = upstream, extraEnv = {}) {
  const command = Bun.spawn(args, { cwd, env: { ...env, ...extraEnv }, stdout: "inherit", stderr: "inherit" });
  const status = await command.exited;
  if (status !== 0) throw new Error(`${args.join(" ")} failed with status ${status}`);
}

// Build the app packages explicitly. The upstream CLI's V8 addon is not used by either SPA.
await run(["pnpm", "install", "--frozen-lockfile", "--ignore-scripts"]);
await prepareUpstream(upstream, root);
await run(["pnpm", "exec", "prisma", "generate"], backend);
await run(["pnpm", "run", "build"], backend);
const compiled = (await readdir(join(backend, "dist"))).includes("main.js")
  ? join(backend, "dist")
  : join(backend, "dist/src");
const schema = join(upstream, "gql-gen/backend-schema.gql");
await run(["node", join(compiled, "main.js")], backend, {
  GENERATE_GQL_SCHEMA: "true",
  GQL_SCHEMA_EMIT_LOCATION: schema,
});
if (!(await Bun.file(schema).exists())) throw new Error("Hoppscotch did not generate its GraphQL schema");

await run(["node", "--input-type=module", "--eval", `
  import { rollup } from "rollup";
  import definition from "./rollup.config.js";
  const { output, ...input } = definition;
  const bundle = await rollup(input);
  try {
    for (const format of output) await bundle.write(format);
  } finally {
    await bundle.close();
  }
  process.exit(0);
`], join(upstream, "packages/codemirror-lang-graphql"));
for (const component of ["data", "js-sandbox", "kernel"]) {
  await run(["pnpm", "run", "build"], join(upstream, "packages/hoppscotch-" + component));
}
for (const component of ["common", "selfhost-web", "sh-admin"]) {
  await run(["pnpm", "run", "gql-codegen"], join(upstream, "packages/hoppscotch-" + component));
}
await run(["pnpm", "run", "build"], web);
await run(["pnpm", "run", "build", "--base", "/admin/"], admin);

await rm(output, { recursive: true, force: true });
await cp(join(web, "dist"), output, { recursive: true });
await cp(join(admin, "dist"), join(output, "admin"), { recursive: true });
await mkdir(runtime, { recursive: true });
await cp(join(backend, "prisma/migrations"), join(runtime, "migrations"), { recursive: true });
await cp(join(backend, "src/mailer/templates"), join(runtime, "mailer/templates"), { recursive: true });
await cp(join(upstream, "LICENSE"), join(output, "HOPPSCOTCH-LICENSE.txt"));

const packed = await Bun.build({
  entrypoints: [join(compiled, "main.js")],
  outdir: runtime,
  naming: "server.cjs",
  format: "cjs",
  target: "bun",
  external: [
    // Keep PGlite beside its WASM and extension archives. Nest resolves the
    // optional transports, federation and ORM adapters only when enabled.
    "@electric-sql/pglite",
    "@electric-sql/pglite/*",
    "@nestjs/microservices",
    "@nestjs/microservices/*",
    "@nestjs/websockets/*",
    "@nestjs/sequelize/*",
    "@nestjs/typeorm/*",
    "@nestjs/mongoose",
    "@mikro-orm/core",
    "@as-integrations/fastify",
    "@apollo/subgraph",
    "@apollo/subgraph/*",
    "@apollo/gateway",
    "ts-morph",
  ],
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

// argon2 and bcrypt load their addon with node-gyp-build(__dirname), and
// Bun.build inlines that __dirname as the package's absolute path on the build
// machine, which does not exist where the app is installed. Ship each
// package's prebuilt addon for this platform beside server.cjs and point the
// inlined __dirname there.
const serverFile = join(runtime, "server.cjs");
let server = await Bun.file(serverFile).text();
for (const name of ["argon2", "bcrypt"]) {
  const inlined = [...server.matchAll(new RegExp(`var __dirname = "([^"]*/node_modules/${name})";`, "g"))];
  if (inlined.length !== 1) throw new Error(`Expected one inlined __dirname for ${name}, found ${inlined.length}`);
  const [statement, packageDir] = inlined[0];
  const platform = `${process.platform}-${process.arch}`;
  await cp(join(packageDir, "prebuilds", platform), join(runtime, "native", name, "prebuilds", platform), { recursive: true });
  server = server.replace(statement, `var __dirname = require("path").join(__filename, "..", "native", "${name}");`);
}
await Bun.write(serverFile, server);

const pgliteTarget = join(runtime, "node_modules/@electric-sql/pglite");
await mkdir(dirname(pgliteTarget), { recursive: true });
await cp(join(root, "node_modules/@electric-sql/pglite"), pgliteTarget, { recursive: true, dereference: true });

if (process.env.CI === "true") {
  await run([process.execPath, "scripts/smoke-backend.ts"], root);
}
