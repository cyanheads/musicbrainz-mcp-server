# Changelog

All notable changes to this project. Each entry links to its full per-version file in [changelog/](changelog/).

## [0.4.2](changelog/0.4.x/0.4.2.md) — 2026-12-30

Add opt-in ListenBrainz listen counts and ordered MusicBrainz series browsing, replace the rate limiter with createPacer, and normalize Spotify share URLs.

## [0.4.1](changelog/0.4.x/0.4.1.md) — 2026-12-14

Find the works performed on each release track and resolve external URLs to MusicBrainz IDs.

## [0.4.0](changelog/0.4.x/0.4.0.md) — 2026-11-21 · ⚠️ Breaking

Identify release editions and explore MusicBrainz credits and areas.

## [0.3.0](changelog/0.3.x/0.3.0.md) — 2026-11-03

Music metadata, filtered browsing, and an agent guide.

## [0.2.1](changelog/0.2.x/0.2.1.md) — 2026-10-22

Music metadata fidelity and paged detail

## [0.2.0](changelog/0.2.x/0.2.0.md) — 2026-10-13 · ⚠️ Breaking

Bound work recording relationships and correct browse contracts.

## [0.1.9](changelog/0.1.x/0.1.9.md) — 2026-10-08

Moves to mcp-ts-core 0.13.14: error results drop stack traces, request context, and root causes and carry a request id, more mis-typed arguments are repaired before validation, and the Docker image installs dependencies in a build-platform stage.

## [0.1.8](changelog/0.1.x/0.1.8.md) — 2026-09-22

Cover-art availability now resolves through the Cover Art Archive, with typed rejections for blank search queries and malformed barcodes.

## [0.1.7](changelog/0.1.x/0.1.7.md) — 2026-09-20 · ⚠️ Breaking

Adopt mcp-ts-core ^0.13.6 (InvalidParams argument rejections, recovery hints, error.data URL redaction), declare stateless session mode (#13), and refresh README, plugin metadata, and skill tooling.

## [0.1.6](changelog/0.1.x/0.1.6.md) — 2026-08-21

Adopt mcp-ts-core ^0.12.3 and MCP SDK v2, align MusicBrainz validation contracts and request context with the framework, and refresh build, bundle, and project tooling.

## [0.1.5](changelog/0.1.x/0.1.5.md) — 2026-06-20

Adopt mcp-ts-core ^0.10.9 — devcheck now validates plugin marketplace manifests and rejects floating dependency specifiers (latest/dist-tags) in package.json + bun.lock.

## [0.1.4](changelog/0.1.x/0.1.4.md) — 2026-06-19

Adopt mcp-ts-core ^0.10.8 (SQL-gate invalid_sql classification, DuckdbProvider.describe() filter fix, devcheck fresh-scaffold guards, biome 2.5); drop websiteUrl from createApp() so the server manifest emits name+title only.

## [0.1.3](changelog/0.1.x/0.1.3.md) — 2026-06-19

Fix get_work false truncation, add the real get_release_group editions cap signal, populate ISRC artist credits, and correct the ISWC example.

## [0.1.2](changelog/0.1.x/0.1.2.md) — 2026-06-15

Public hosted endpoint at https://musicbrainz.caseyjhand.com/mcp; install badges (Claude Desktop, Cursor, VS Code).

## [0.1.1](changelog/0.1.x/0.1.1.md) — 2026-06-14

Scope the README title to the published package name @cyanheads/musicbrainz-mcp-server.

## [0.1.0](changelog/0.1.x/0.1.0.md) — 2026-06-13

Initial release: 10 read-only tools over MusicBrainz WS/2 + Cover Art Archive — search, six entity lookups, identifier resolution, browse, cover art — with a ~1 req/sec limiter and response cache.
