import assert from "node:assert/strict";
import { cp, mkdir, mkdtemp, rm, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";

const root = resolve(import.meta.dir, "..");
const directory = await mkdtemp("/tmp/hopp-smoke-");
const sockets = join(directory, "sockets");
const socket = join(sockets, "3000.sock");
const origin = "http://acde.local";
await mkdir(sockets);
await mkdir(join(directory, "backend"));
await cp(join(root, "src/server.ts"), join(directory, "backend/server.ts"));
await symlink(join(root, "dist"), join(directory, "web"), "dir");

function fetchApp(path: string, init: RequestInit = {}) {
  return fetch(origin + path, { unix: socket, signal: AbortSignal.timeout(5000), ...init });
}

const child = Bun.spawn([process.execPath, join(directory, "backend/server.ts")], {
  stdout: "inherit",
  stderr: "inherit",
  env: {
    ...process.env,
    PORT: "3000",
    ACDE_APP_DATA: join(directory, "data"),
    ACDE_APP_SOCKETS: sockets,
    HOPPSCOTCH_SMOKE_TEST: "1",
  },
});

try {
  let ready: Response | undefined;
  for (let attempt = 0; attempt < 100; attempt++) {
    if (child.exitCode !== null) throw new Error(`Hoppscotch backend exited with status ${child.exitCode}`);
    try {
      ready = await fetchApp("/");
      break;
    } catch {
      await Bun.sleep(200);
    }
  }
  assert.equal(ready?.status, 200, "The request editor did not load");
  assert.match(await ready!.text(), /hoppscotch/i);
  assert.equal((await fetchApp("/admin/")).status, 200);

  const login = await fetchApp("/backend/v1/auth/local", {
    method: "POST",
    headers: { "X-Hoppscotch-Local": "1", Origin: origin },
  });
  assert.equal(login.status, 200, await login.text());
  const cookie = login.headers.getSetCookie().map((value) => value.split(";", 1)[0]).join("; ");
  assert.match(cookie, /access_token=/);

  async function graphql(query: string) {
    const response = await fetchApp("/backend/graphql", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie, Origin: origin },
      body: JSON.stringify({ query }),
    });
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.errors, undefined, JSON.stringify(result.errors));
    return result.data;
  }

  const user = await graphql("query { me { uid isAdmin } }");
  assert.equal(user.me.isAdmin, true);
  const personal = await graphql('mutation { createRESTRootUserCollection(title: "Smoke collection") { id } }');
  const collections = await graphql("query { rootRESTUserCollections(take: 20) { id title } }");
  assert.equal(collections.rootRESTUserCollections[0].id, personal.createRESTRootUserCollection.id);
  const team = await graphql('mutation { createTeam(name: "Smoke team") { id } }');
  assert.ok(team.createTeam.id);
  console.log("Verified both SPAs, local sign-in, and personal and team GraphQL operations.");
} finally {
  child.kill();
  await Promise.race([child.exited, Bun.sleep(2000)]);
  if (child.exitCode === null) child.kill("SIGKILL");
  await child.exited;
  await rm(directory, { recursive: true, force: true });
}
