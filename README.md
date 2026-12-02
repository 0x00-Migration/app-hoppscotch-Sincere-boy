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
