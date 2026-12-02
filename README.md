# Hoppscotch for Dopame OS

Star Hunter port of the Hoppscotch self-hosted Community Edition. The upstream baseline is [Hoppscotch 2026.11.1](https://github.com/hoppscotch/hoppscotch/tree/f690151d3f262c97305f87ddf141c6c39699b21e), licensed under [MIT](https://github.com/hoppscotch/hoppscotch/blob/f690151d3f262c97305f87ddf141c6c39699b21e/LICENSE).

Run `sh scripts/fetch-upstream.sh` to download the pinned upstream source by commit SHA.

Run `bun scripts/test-database.ts "$(sh scripts/fetch-upstream.sh)"` to check the upstream SQL migrations, `pg_trgm`, the Prisma adapter, and reopening the persistent database.

## Build

Use Bun 1.4+, Node.js 22.12+, Corepack, and acdev 0.1.3. Run `bun install --frozen-lockfile`, then `acdev check --platform linux` and `acdev build`. The build prepares both upstream SPAs and the NestJS backend from the pinned source. Its output is `.acde/`.

The application serves the request editor at `/`, the admin dashboard at `/admin`, and the Hoppscotch API and GraphQL subscriptions under `/backend`. The embedded database lives in the Dopame application data directory.

## Local sign-in

Open Hoppscotch, choose **Sign in** and then **Sign in locally**. This uses the private app backend and the same Dopame app account in every window. The account has admin access to the bundled instance.

## Requests and sharing

The default interceptor relays HTTP requests through the private app backend. Use **Open a shared request** to paste a request link or code into a Dopame window.

For a local Mock demonstration, choose **Public** when creating the Mock server or provide its API key as `x-api-key`. Paste its generated path-based URL into the request editor, send the request, and check the Mock server's request logs.

## Star Hunter verification

1. Sign in locally and open a second Hoppscotch window from Dopame. It should open under the same account.
2. In the first window, create a personal collection and save a request into it. Check the new collection in the second window without refreshing.
3. Create a team workspace and save a collection there. Switch to the personal workspace, then back to the team, and check the collection stays in its team.
4. Save a named response example on a collection request and create a Mock server for the collection. Send the request to its path-based Mock URL. Check the example response and the call in the Mock logs.
5. Send a request and save a regular environment variable. Sign out and sign in locally again, then check the request history and the saved environment.

The Linux build runs a backend smoke test over a private Unix socket. To run it from an existing `dist/`, use `bun scripts/smoke-backend.ts`.
