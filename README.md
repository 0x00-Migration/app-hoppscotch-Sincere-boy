# Hoppscotch for Dopame OS

Star Hunter port of the Hoppscotch self-hosted Community Edition. The upstream baseline is [Hoppscotch 2026.11.1](https://github.com/hoppscotch/hoppscotch/tree/f690151d3f262c97305f87ddf141c6c39699b21e), licensed under [MIT](https://github.com/hoppscotch/hoppscotch/blob/f690151d3f262c97305f87ddf141c6c39699b21e/LICENSE).

Run `sh scripts/fetch-upstream.sh` to download the pinned upstream source by commit SHA.

Run `bun scripts/test-database.ts "$(sh scripts/fetch-upstream.sh)"` to check the upstream SQL migrations, `pg_trgm`, the Prisma adapter, and reopening the persistent database.

The current starter page is a packaging baseline while the Hoppscotch UI and backend are being connected.
