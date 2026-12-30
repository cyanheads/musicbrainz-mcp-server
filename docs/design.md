# musicbrainz-mcp-server — Design

Open music metadata over the live MusicBrainz Web Service v2 and the Cover Art Archive, with optional ListenBrainz popularity counts. Keyless, read-only, CC0 core data. Search artists, release-groups, releases, recordings, works, labels, areas, and series, pull discographies, ordered series, and tracklists, traverse relationships (band membership, performers, producers, writers), resolve ISRCs, barcodes, ISWCs and external URLs, and fetch cover art.

## MCP Surface

### Tools

| Name | Description | Key Inputs | Annotations |
|:-----|:------------|:-----------|:------------|
| `musicbrainz_search_entities` | Full-text search across an entity type (artist, release-group, release, recording, work, label, area, series) using a query string. Returns ranked matches with MBID, name/title, disambiguation, subtype (`type`) or release `status`, a 0–100 relevance score, and optional page-scoped ListenBrainz `listenCount`/`listenerCount` on artist, release-group, or recording rows. The required first step when starting from a name, not an MBID. | `entityType` (enum), `query` (string), `limit` (positive integer, default 25, clamped to 100 unless disabled), `offset` (default 0), `listen_counts` (boolean, default false) | `readOnlyHint`, `openWorldHint` |
| `musicbrainz_get_artist` | Artist profile by MBID: type, country, life span, gender, aliases, tags/genres, plus discography (release-groups) and band-membership / collaboration relationships and external links (Wikidata, Discogs, official site). The artist lookup can also page release or recording credits by relationship type. The embedded discography is capped at one page — use `musicbrainz_browse_entities` for a prolific artist's complete release-group list. | `mbid` (UUID), `inc_release_groups`, `inc_relationships`, optional `credits`, `credit_types`, `credits_offset`, `credits_limit` | `readOnlyHint`, `openWorldHint` |
| `musicbrainz_get_release_group` | Release-group ("the album" above specific pressings) by MBID: primary + secondary type, first-release date, artist credit, the list of releases (editions), tags/genres, and cover-art availability from the Cover Art Archive (WS/2 has no release-group stub). Use `musicbrainz_get_release` for a specific edition's tracklist. | `mbid` (UUID) | `readOnlyHint`, `openWorldHint` |
| `musicbrainz_get_release` | One edition by MBID: ordered media with complete tracks per medium, recording ISRCs and optional work links, exact whole-release media/track totals, label + catalog number, barcode, country, date, packaging, release events, edition relationships, text representation, and a cover-art stub. | `mbid` (UUID), `track_works` (boolean, default false), `media_offset` (integer ≥0, default 0), `media_limit` (integer ≥1, default 20, no maximum) | `readOnlyHint`, `openWorldHint` |
| `musicbrainz_get_recording` | Recording by MBID: length, artist credits, ISRCs, one upstream page of release appearances with `releaseAppearanceSummary`, work links, and performance/production relationships. Summary distinguishes complete, unknown and proven truncated pages; enumerate releases by recording from browse offset 0. | `mbid` (UUID), `inc_relationships` (bool, default true) | `readOnlyHint`, `openWorldHint` |
| `musicbrainz_get_work` | Work by MBID: type, languages, ISWCs, writers, movements, arrangements, and the first 25 recording relationships, preserving every other relationship/link. Follow work target MBIDs with this tool; direction, ordering keys, and target qualifiers distinguish parts and arrangements. Exact recording-relationship total and actual truncation are disclosed. Browse `recording` by `work` enumerates identities; `get_recording` supplies work relationship attributes/dates. | `mbid` (UUID), `inc_relationships` (bool, default true) | `readOnlyHint`, `openWorldHint` |
| `musicbrainz_get_label` | Label by MBID: type, country, life span, label code, area, aliases, tags, and external links. Its releases are a potentially huge linked set — fetch them via `musicbrainz_browse_entities` (`release` by `label`), not here. | `mbid` (UUID) | `readOnlyHint`, `openWorldHint` |
| `musicbrainz_lookup_identifier` | Resolve ISRCs to recordings, ISWCs to works, barcodes to releases and external URLs to linked entities. | `id_type` (isrc, iswc, barcode, url), `value` (string) | `readOnlyHint`, `openWorldHint` |
| `musicbrainz_get_cover_art` | Archive-ordered images with front/back flags, types, full URLs and 250/500/1200px thumbnails. Exact total and full-archive hasArt distinguish empty end pages from genuine no art; a release-group uses its representative release. Unknown archive MBIDs are checked against MusicBrainz. | `mbid` (UUID), `entity_type` (release or release-group; default release), `limit` (integer ≥1, default 25, clamps above 100), `offset` (integer ≥0, default 0) | `readOnlyHint`, `openWorldHint` |
| `musicbrainz_browse_entities` | Paginate linked entities using the 23-pair supported matrix below, including ordered MusicBrainz series members (`link.series` with optional published `seriesNumber`). Artist release-groups and release-group editions embed one upstream page in lookup; browse supplies complete entity enumeration. Recording browse supplies ISRCs when available. Use release detail for track order and recording detail for performance relationships. Release browse includes known Cover Art Archive flags. Release rows request artist credits, labels, media, and parent groups together. An artist’s release-groups accept `release_group_status`. Optional `listen_counts=true` attaches page-scoped ListenBrainz `listenCount`/`listenerCount` on artist, release-group, and recording rows. Release rows use `status`, other subtypes use `type`. | `target_type` (enum), `link` (one supported parent MBID; releaseGroup/release_group aliases accepted without collisions), `limit` (positive integer, default 25, clamped to 100 unless disabled), `offset` (default 0), `listen_counts` (boolean, default false) | `readOnlyHint`, `openWorldHint` |

**Total: 10 tools.** All read-only — no write, update, or destructive operations exist in this surface (MusicBrainz mutation requires an authenticated editor account and is out of scope).

### Resources

| URI Template | Description | Pagination |
|:-------------|:------------|:-----------|
| `musicbrainz://{entity_type}/{mbid}` | A single MusicBrainz entity by type and MBID, returned as a stable injectable-context resource. Mirrors the corresponding `get_*` tool with default `inc` sets. `entity_type` ∈ artist, release-group, release, recording, work, label. | None (single entity) |

One entity resource template uses the entity type as a path parameter. It exposes raw lookup data; the `get_*` tools provide normalized views for tool-only clients. The entity resource has no `list()` — discovery is via `search_entities`.

Recording resources include the tool's `releaseAppearanceSummary`; release resources preserve the complete raw media/track arrays and available recording ISRCs, independent of the release tool's media window. Work resources retain the recording-relationship slice and its summary.

### Agent skill

`skills/musicbrainz-guide/` carries identity and completeness gates, edition/credit workflows, and a Lucene reference. `createApp({ skills: 'skills' })` serves it through the MCP Skills extension and `skill://` resources; the same tree ships in npm, Docker, MCPB, and plugin installs. Server instructions retain the essential identifier chain, paging cautions, rate posture, and trust boundary.

### Prompts

None. This is a data/lookup server; there is no recurring multi-step interaction worth templating. (The "now playing → full context" workflow in Design Decisions is a candidate *tool*, not a prompt — deferred.)

## Overview

`musicbrainz-mcp-server` is a single-source, multi-endpoint wrapper over the **MusicBrainz Web Service v2** (`https://musicbrainz.org/ws/2`, JSON via `?fmt=json`), plus the related **Cover Art Archive** (`https://coverartarchive.org`) for album artwork. MusicBrainz is the open, community-maintained music encyclopedia; its core entity data is **CC0** (public-domain dedication — no attribution, no anti-AI/anti-redistribution clause), and the **MBID** (a UUID per entity) is the de-facto cross-service identifier for music.

It is the music leg of the culture cluster (alongside `openlibrary`, `gutenberg`, and planned film/TV/games servers) and composes with `wikidata-mcp-server` (MBID ↔ Wikidata QID, surfaced via URL relationships) and `wikipedia-mcp-server` (artist/album bios).

**Audience:** music tooling and discovery agents, catalogers and metadata engineers, "what album is this / who played on it" assistants, and anything resolving a track / artist / release to stable IDs and linked facts.

**MusicBrainz access modes.** Identifier lookup uses search for barcodes and dedicated endpoints for ISRCs, ISWCs and URLs.

| Mode | Endpoint shape | Tool(s) | When |
|:-----|:---------------|:--------|:-----|
| **Search** | `/ws/2/{type}?query=…` (Lucene) | `search_entities`, `lookup_identifier` | Search by text or barcode for ranked matches. |
| **Lookup** | `/ws/2/{type}/{id}?inc=…` or `/ws/2/url?resource=…` | `get_artist`, `get_release_group`, `get_release`, `get_recording`, `get_work`, `get_label`, `lookup_identifier` | Start from an MBID, ISRC, ISWC or external URL. `inc=` folds linked data into one call. |
| **Browse** | `/ws/2/{type}?{link}={mbid}&limit=…&offset=…` | `browse_entities` | You need the complete linked entity set, including beyond capped artist release-groups or release-group editions. |

## Requirements

- **Keyless.** No API key, no account, no OAuth. Auth mode is `none`.
- **Mandatory descriptive `User-Agent`.** MusicBrainz blocks requests without an application + contact User-Agent (e.g. `musicbrainz-mcp-server/<version> (<contact>)`). This is a hard requirement, configured once in the service layer; the contact is configurable via env var.
- **~1 request/second average rate limit (the real constraint).** Enforced per IP across the whole hosted instance. Exceeding it returns **HTTP 503 + `Retry-After`**. A client-side global rate limiter + response caching is mandatory for the hosted endpoint, or concurrent users starve each other. (See Design Decisions — this single fact gates hosting viability; `courtlistener-mcp-server` at 5 req/min is the precedent for hosting a rate-limited source.)
- **Read-only.** Search, lookup, browse, and image fetch only. No mutation (editing MusicBrainz requires an authenticated editor account — explicitly out of scope).
- **MBID-keyed.** Entities are addressed by UUID; names resolve to MBIDs via search first. Every result returns its MBID for chaining.
- **`inc` is the efficiency lever.** One artist lookup with `inc=release-groups+artist-rels+url-rels+tags+genres` returns discography, band members, external links, and genres in a single request. Service methods are built around `inc`, not serial browses, to stay under the rate limit.
- **Licensing discipline.** Surface CC0 **core entity data** only. Some supplementary text (annotations) is CC BY-NC-SA — do not fetch or surface it as if it were CC0. Cover Art Archive serves image *files* whose copyright stays with the rights holders; the server links/proxies thumbnail and image URLs, it does not rehost or relicense them.

## Services

| Service | Wraps | Used By |
|:--------|:------|:--------|
| `musicbrainz-service` | MusicBrainz WS/2 (`musicbrainz.org/ws/2`) — search, lookup (`inc`), series lookup, browse, identifier endpoints. Owns the User-Agent, the ~1 req/sec global `createPacer`, response caching, and `withRetry` backoff. | `search_entities`, all six `get_*` tools, `lookup_identifier`, `browse_entities` |
| `listenbrainz-service` | ListenBrainz API v1 (`api.listenbrainz.org/1/popularity/{artist\|release-group\|recording}`) — keyless bulk POST popularity counts. Owns its own isolated ~1 req/sec `createPacer` (10s `maxWaitMs`, 429 cooldown 1s–15s), MBID normalization/deduplication, per-MBID `ctx.state` caching with null sentinels, and single-attempt (`maxRetries: 0`, ≤15s timeout) graceful degradation. | `search_entities`, `browse_entities` (opt-in `listen_counts=true`) |
| `cover-art-service` | Cover Art Archive (`coverartarchive.org`) — release / release-group image metadata + thumbnail/full URLs. Treats 404 as "no art" (empty set flagged `found: false`), not an error. | `get_cover_art`, and `get_release_group` for its availability stub (WS/2 carries no release-group stub). `get_release`'s stub still comes free from the WS/2 release payload — no CAA call. |

**Resilience (services).** MusicBrainz and Cover Art Archive wrap fetch + parse with `withRetry` from `/utils` (rate-limited backoff base ~1–2s). `fetchWithTimeout` maps non-OK → `ServiceUnavailable`; `httpErrorFromResponse` captures the 503 `Retry-After`. Parse-failure classification: an HTML error page is a transient `ServiceUnavailable`, not a `SerializationError`. ListenBrainz runs one bounded attempt (`maxRetries: 0`, ≤15s timeout, ≤10s pacer queue wait) so optional enrichment degrades to MusicBrainz rows plus a notice instead of stalling caller deadlines; caller cancellation (`ctx.signal`) still propagates.

**Rate-limit + cache (MusicBrainz and ListenBrainz services).** Each service owns its own process-wide `createPacer` from `@cyanheads/mcp-ts-core/utils` and disposes it in `createApp({ teardown })`. MusicBrainz's pacer (`maxConcurrent: 1`, `minStartGapMs = 1000 / rateLimitRps`, no 429 cooldown since WS/2 rate-limits with 503) drops aborted waiters immediately without burning a queue slot and enforces start-to-start spacing. ListenBrainz's pacer (`maxConcurrent: 1`, `minStartGapMs: 1000`, 429 cooldown 1s–15s) is fully isolated so ListenBrainz slowness or 429s never delay MusicBrainz calls. Responses cache in tenant-scoped `ctx.state` under `MUSICBRAINZ_CACHE_TTL` (`0` disables): MusicBrainz keys by hashed full path + `inc`; ListenBrainz keys per `(entityType, mbid)` (`lb_v1/...`) via `getMany`/`setMany`, storing `{ listenCount: null, listenerCount: null }` for known-untracked MBIDs while never caching failures.

## Config

| Env Var | Required | Description |
|:--------|:---------|:------------|
| `MUSICBRAINZ_CONTACT` | No | Contact string (email or URL) embedded in the mandatory `User-Agent`; defaults to the repository URL. Set an operator contact for shared or hosted instances. |
| `MUSICBRAINZ_BASE_URL` | No | Override the WS/2 base (default `https://musicbrainz.org/ws/2`). For pointing at a private mirror / `beta.musicbrainz.org`. |
| `MUSICBRAINZ_RATE_LIMIT_RPS` | No | Client-side request-per-second ceiling (default `1`). Lower for shared hosting headroom. |
| `MUSICBRAINZ_CACHE_TTL` | No | Response cache TTL in seconds (default e.g. `86400` — data changes slowly). `0` disables caching. |
| `MUSICBRAINZ_CLAMP_OVERSIZED_LIMITS` | No | Defaults to `true`; clamp search/browse limits above 100 with a notice. `off` restores maximum-100 schema validation. Release media and cover-art windows are independent. |
| `COVER_ART_BASE_URL` | No | Override the Cover Art Archive base (default `https://coverartarchive.org`). |
| `LISTENBRAINZ_BASE_URL` | No | Override the ListenBrainz API v1 base (default `https://api.listenbrainz.org/1`). |

`User-Agent` is assembled from the package name + version (already in `package.json`) + `MUSICBRAINZ_CONTACT`. The version is not a separate env var — it derives from the build. Goes in `src/config/server-config.ts` as its own Zod schema (`parseEnvConfig`), never merged with core config.

## Implementation Order

1. **Config + server setup** — `server-config.ts` (contact, base URLs, rate limit, cache TTL); wire `setup()` to init both services; set `createApp` `name`/`title` to `musicbrainz-mcp-server` and server-level `instructions` (search-before-lookup, rate-limit note).
2. **`musicbrainz-service`** — fetch wrapper with User-Agent, global rate limiter, cache, `withRetry`; methods: `search(type, query, {limit, offset})`, `lookup(type, mbid, {inc})`, `browse(target, link, {limit, offset})`, identifier lookups by ISRC, ISWC and URL. Domain types per entity.
3. **`cover-art-service`** — `getImages(entityType, mbid)`; 404 → empty set flagged `found: false`.
4. **Read-only tools (all 10 are read-only):** `search_entities` → `get_artist`, `get_release_group`, `get_release`, `get_recording`, `get_work`, `get_label` → `lookup_identifier` → `browse_entities` → `get_cover_art`.
5. **Resource** — `musicbrainz://{entity_type}/{mbid}` mirroring the `get_*` lookups.
6. **Prompts** — none.

Each step is independently testable. There are no write tools.

## Domain Mapping

Six entity types support search, lookup, and browse. Two discovery-only search types resolve parent MBIDs for browse without adding lookup resources or URL targets: `area` (for browsing artists, labels, or releases via `link.area`) and `series` (for browsing ordered release-groups, releases, recordings, or works via `link.series`).

| Noun | Search | Lookup (key `inc`) | Browse links (this noun by parent) |
|:-----|:-------|:-------------------|:-----------------------------------|
| **artist** | ✔ `score`, type, country, life-span, area, tags | `release-groups`, `artist-rels`, `url-rels`, `aliases`, `tags`, `genres`, optional `release-rels` or `recording-rels` | by `area`, `recording`, `release`, `release-group`, `work` |
| **release-group** | ✔ primary/secondary type, first-release-date | `releases`, `artist-credits`, `tags`, `genres`, `url-rels` | by `artist`, `release`, `series` |
| **release** | ✔ barcode, status, date, country, label | `recordings`, `isrcs`, `labels`, `artist-credits`, `release-groups`, `artist-rels`, `label-rels`, `url-rels` | by `area`, `artist`, `label`, `release-group`, `recording`, `series`, `track_artist` |
| **recording** | ✔ length, ISRCs, artist-credit, first-release-date | `artist-credits`, `releases`, `isrcs`, `artist-rels`, `work-rels`, `recording-rels`, `label-rels`, `url-rels` | by `artist`, `release`, `series`, `work` |
| **work** | ✔ ISWCs, type, language | `artist-rels`, `work-rels`, `recording-rels`, `label-rels`, `aliases`, `tags`, `genres`, `url-rels` | by `artist`, `series` |
| **label** | ✔ type, country, code, area | `aliases`, `tags`, `genres`, `label-rels`, `url-rels` | by `area`, `release` |

**Identifier endpoints (deterministic, no name search):**

| Identifier | Path | Returns | Tool routing |
|:-----------|:-----|:--------|:-------------|
| ISRC | `/ws/2/isrc/{isrc}` (dedicated endpoint) | `{ isrc, recordings[] }` (one-to-many) | `lookup_identifier` `id_type=isrc` |
| ISWC | `/ws/2/iswc/{iswc}` (dedicated endpoint) | `{ … works[] }` | `lookup_identifier` `id_type=iswc` |
| barcode | `/ws/2/release?query=barcode:{value}` (search filter, **not** an endpoint) | ranked `releases[]` (exact = score 100) | `lookup_identifier` `id_type=barcode` |
| URL | `/ws/2/url?resource={value}&inc=…` | `relations[]` with typed targets | `lookup_identifier` `id_type=url` |

## Workflow Analysis

**Track works.** The default release lookup includes recording ISRCs. For `track_works=true` and a media page with recording IDs, one additional cached lookup requests `recordings+recording-level-rels+work-rels`. Adding recording-level relationships to the default request would also load each recording’s artist, label and URL relationships. Join performance links by recording MBID across the two responses to preserve track order, repeated recordings and multiple works per recording. Omit `works` when the relationship data is incomplete. Return `[]` only for a known recording with no listed performances.

**`lookup_identifier` (1 upstream call, routed by `id_type`):**

| # | `id_type` | Upstream call | Output shape |
|:--|:----------|:--------------|:-------------|
| 1 | `isrc` | `GET /ws/2/isrc/{value}?inc=artist-credits&fmt=json` | recordings carrying that ISRC (often >1) — recordings are included by default; `inc=artist-credits` is accepted and needed for the artist credit (without it every credit is empty) |
| 1 | `iswc` | `GET /ws/2/iswc/{value}?fmt=json` | works carrying that ISWC — works are included by default; `inc=` is accepted (HTTP 200) but adds nothing the tool surfaces |
| 1 | `barcode` | `GET /ws/2/release?query=barcode:{value}&fmt=json` | ranked releases with that barcode |
| 1 | `url` | `GET /ws/2/url?resource={value}&inc=…&fmt=json` | linked artists, labels, areas, recordings, releases, release groups and works, in relationship order |

ISRC and ISWC lookups use exact endpoints. Barcode uses a ranked Lucene filter that can return near matches. Strip spaces and hyphens and require digits before interpolation so wildcards cannot widen the search. URL lookup sends the identifier as a single encoded `resource` to MusicBrainz. The `links` result preserves the relationship type and each target’s entity type, MBID and name or title. MusicBrainz spells the release-group target `release_group` on this endpoint.

**Deferred moonshot — `musicbrainz_get_now_playing_context` (5–7 calls, fan-out).** Take an artist+track or an ISRC and return the recording, its primary release with cover art, the artist profile, key collaborators, and Wikidata/Wikipedia cross-links in one call. Not in v1 — it's a thick workflow tool that composes the v1 surface, best added once the single-entity tools are proven. Documented here so the v1 service methods (especially `resolveIdentifier` and the url-rels extraction) are shaped to support it later. When built: `Promise.allSettled` fan-out (recording lookup ∥ artist lookup ∥ CAA fetch), so one failing leg degrades to a warning rather than tanking the call.

## Design Decisions

- **Search and browse have different reach.** Search exposes only the first 500 matches. After the existing maximum-100 clamp, shorten a straddling page to `500 - offset`; reject offsets at or above 500 with `search_window_exceeded`. Window reductions do not count as oversized-limit clamps. Keep the full upstream total in `totalCount`. Count only reachable matches in the notice and stop offering continuations at 500. Browse can continue past that offset.

- **Browse filters follow the upstream parent branch.** `release_group_status` selects `website-default` or `all` only for release-group browse by artist. `type` is accepted for release-groups by artist and releases by artist/label/recording/track_artist; `status` also works for releases by release-group. Area browse ignores both upstream, and release-by-release-group and release-group-by-release ignore `type`, so those nonempty combinations fail locally as `invalid_filter`. Trim/lowercase pipe-separated tokens, reject unknown or empty members, and echo canonical applied filters. Primary types union, primary/secondary categories intersect, and artist release-group browsing requires all supplied secondary types. Never filter a returned page locally and report its upstream total as the filtered total. `track_artist` finds track credits excluding release-level artist credits.

- **Credits and catalog identifiers keep their original scope.** Track `artistCredit` comes only from the track's own array, with canonical/credited names, MBIDs and verbatim joins; no recording or release fallback. Work `attributes` retains ordered repeated type/value rows regardless of relationship flags. Artist/label IPI and ISNI arrays retain exact strings. `areaId` exposes the associated area's MBID for browse, while artist begin/end areas preserve whichever ID/name members are known. Missing metadata never becomes an inferred fact.

- **Edition discovery uses one upstream request per page.** Search, barcode lookup, and release browse share a projection of the available label, catalog number, media formats, track count, barcode, packaging, release-group ID, and events. Each event keeps its own date and country because a single pressing can have several release events. Only release browse adds `coverArt` from the edition’s `cover-art-archive` data. Preserve zero counts and false flags. Omit the stub when both artwork and count are unknown.

- **Artist credits are opt-in.** Request release or recording relationships once per artist and include set. Filter role and target type before counting and paging. This keeps the default profile small and allows later pages to reuse the same cached lookup.

- **Default relationships use the existing lookup request.** Release and release-group `url-rels` feed `externalLinks`; recording `recording-rels` and label `label-rels` feed `relationships`. Work and recording lookups also request label targets, and release lookups request artist and label targets. Resource defaults request the same includes. Recording relationships honor `inc_relationships`; no extra request, recursive traversal, or new relationship cap is added.

- **Recording release completeness comes from the lookup alone.** `releaseAppearanceSummary` is shared by tool and resource without mutating cached raw data. A short present release page proves completeness; full or absent arrays without a count remain unknown. An exact upstream release count takes precedence and proves truncation only when it exceeds shown. Browse starts at offset 0 because its order may differ; no count request is added.

- **Detail windows preserve complete retrieval.** The release tool computes `mediaTotal` and track-occurrence `trackTotal` across the release and normalizes the selected whole media with `media_offset`/`media_limit` (0/20 by default, no maximum), preserving upstream `trackCount`. The release resource remains complete. Cover-art windows select cached archive images with independent limit/offset (25/0 by default, maximum 100 in the handler regardless of the search/browse setting). Exact image totals determine hasArt; one notice combines clamp, continuation, exhaustion and no-art guidance. Continuations advance by actual returned rows; neither service fetch nor cache behavior changes.

- **Page limits and notices share one contract.** Search and browse accept positive integer limits and clamp above 100 before requesting, because upstream silently falls back to 25 for oversized limits. `MUSICBRAINZ_CLAMP_OVERSIZED_LIMITS=off` restores maximum-100 schema validation. The lazy limit schema loads core configuration (including `.env`) before reading server configuration, so advertised and runtime limits agree. Each clamp emits one log and one `musicbrainz.limit.clamped` counter increment with tool-only attributes. Notices combine clamp and paging guidance; continuation uses actual rows returned, and empty pages distinguish zero totals, exhaustion, and upstream discrepancies. Search returns its effective offset on both surfaces.

- **Identifier grammar belongs in the handler.** ISRC accepts compact or fully grouped printed forms, case-insensitively with surrounding whitespace, and echoes compact uppercase. ISWC accepts T plus ten digits with optional hyphen after T, optional dots between three-digit groups, and optional hyphen/dot before the check digit, ignoring whitespace and case; it echoes `T-DDD.DDD.DDD-C`. Description/examples advertise accepted forms without schema rejection, preserving `invalid_identifier` for malformed codes. No check digit is repaired; barcode normalization is unchanged.

- **Outbound pacing uses `createPacer` with server teardown.** `MusicBrainzService` delegates request pacing to `createPacer({ name: 'musicbrainz', minStartGapMs, maxConcurrent: 1 })` from `@cyanheads/mcp-ts-core/utils` rather than a hand-rolled promise chain. Aborted waiters leave the queue immediately without consuming a slot, start-to-start spacing stays accurate even for slow responses, and `createApp({ teardown })` disposes both the MusicBrainz and ListenBrainz pacers cleanly. MusicBrainz omits `cooldown` because WS/2 rate-limits with HTTP 503 (`ServiceUnavailable`, retried by `withRetry`), whereas ListenBrainz enables 429 cooldown.

- **Series discovery and ordered member browsing.** Adding `series` to `search_entities` and `link.series` to `browse_entities` (`release-group`, `release`, `recording`, `work`) avoids adding a dedicated `get_series` tool while reusing the existing browse envelope. Because WS/2 rejects extra includes on `/ws/2/series/{mbid}` with HTTP 400, each target uses its exact allowed include string (`release-group-rels+artist-credits`, `release-rels+artist-credits`, `recording-rels+artist-credits`, and `work-rels` alone — `work-rels+artist-credits` fails 400). Membership relations filter on `type === 'part of'`, matching `target-type`, and direction (`forward` for `work` per MusicBrainz's `l_series_work` table; `backward` for the other three), then sort a shallow copy ascending by finite `ordering-key` (including `0`, ties in upstream order, unkeyed last) without mutating cached raw relations. Optional `seriesNumber` carries only non-empty `attribute-values.number`. The full series lookup caches once in `ctx.state` per `(mbid, target)` so page 2 needs zero MusicBrainz requests.

- **Opt-in ListenBrainz listen counts.** `listen_counts` defaults to `false` on `search_entities` and `browse_entities` so default calls pay zero extra upstream requests. Unsupported entity types (`release`, `work`, `label`, `area`, `series`) fail before fetching with `listen_counts_unsupported`. Supported calls (`artist`, `release-group`, `recording`) enrich only the already-sliced page (at most 100 MBIDs, including after `link.series` slicing) via `POST /1/popularity/{entityType}`, preserving MusicBrainz or series order. Because ListenBrainz's SQL join multiplies returned counts when duplicate MBIDs appear in one POST and returns HTTP 400 on empty arrays or any invalid UUID, `ListenBrainzService` validates, lowercases, and deduplicates MBIDs first, skips POSTing on empty or fully cached pages, caches per-MBID results (and explicit null sentinels for omitted MBIDs from a valid 200) in `ctx.state`, and degrades to MusicBrainz rows plus a notice on ListenBrainz errors while always rethrowing caller cancellation.

- **Browse pair validation precedes the request.** The 23 supported target/parent pairs in the matrix (including the four `link.series` targets) are validated after aliases and the one-parent rule. UUID validation remains separate. Unsupported combinations name accepted parents; a residual upstream 400 describes a rejected query without blaming a valid UUID. Missing parents retain `entity_not_found`; area recovery points to `get_artist`/`get_label` `areaId` discovery and series recovery points to `entityType=series` search.

- **Six separate `get_*` lookup tools, not one mode-dispatched `get_entity`.** The brief's instinct, confirmed by live probing: each entity's payload shape genuinely diverges — artist → discography + band membership; release → media/tracklist + label-info + barcode; recording → performers + ISRCs + work-rels; work → writers + ISWCs + recording-rels. A single `get_entity(type, mbid)` would carry a sprawling six-arm output union that's harder for the agent to reason about than six focused tools with tight, purpose-built schemas. Mode consolidation is for related ops on *one* noun; these are six different nouns. The cost is six tool slots, paid for by clarity at the point of selection and at the point of reading output.

- **`get_work` added to the brief's 9-tool sketch → 10 tools.** The brief lists `work` as a first-class searchable entity but sketched no work-detail tool. That strands work MBIDs: `search_entities entityType=work` (857 hits for "Bohemian Rhapsody") and the `work-rels` on recordings both yield work MBIDs an agent could then only re-search, never detail — the classic dangling-ID gap. `get_work` closes it and rounds out the relationship graph (composition ↔ writers ↔ recordings), surfacing ISWC as the work-level standard identifier. Probed shape confirms it's worth a tool: type, language(s), ISWCs, writer relations, and 158 recording-rels for one song.

- **Browse supplies complete entity enumeration.** Artist `release-groups`, release-group `releases`, and recording release appearances embed one upstream page (25) in lookup. Browse reports the true entity total from WS/2 `*-count` fields and pages via offset. Artist/recording relationships and upstream release tracklists do not follow that cap; labels embed no releases. Recording browse by release returns entities rather than ordered tracks or repeated recording occurrences; `get_release` preserves the tracklist view through media windows.

- **Work recording relationships have a server-side cap of 25.** MusicBrainz returns the full relationship array; dense works can overwhelm context. Keep the first 25 recording-target relations and every other relation/URL, without modifying cached raw records. Tool enrichment and resource JSON `recordingRelationshipSummary` report the exact relationship count, adding `truncated`, `shown`, `cap`, and guidance only when rows were omitted. That count can differ from distinct recording entities. Browse `recording` by `work` enumerates identities; each `get_recording` work relationship carries attributes/dates unavailable from browse alone.

- **MBID discovery and domain validation are separate.** String-schema metadata advertises the hyphenated hexadecimal shape including surrounding whitespace and uppercase, without a generic UUID version/variant restriction. Services trim/lowercase and reject malformed/all-zero MBIDs before cache/fetch, preserving typed `invalid_mbid` and browse `invalid_link` errors. A well-shaped nonexistent MBID reaches upstream and remains `entity_not_found`.

- **Identifier lookup and search use different aliases for `type`.** The lookup tool accepts it for `id_type`, and `id` or `identifier` for `value`. Search accepts `type` or `entity` for `entityType`. The framework resolves aliases before validation and rejects competing keys. Discovery retains the canonical keys.

- **Cover art is a separate service and a separate tool.** CAA is a different host (`coverartarchive.org`) with its own response shape and its own failure mode: a release legitimately having no art. Probing confirmed CAA returns **HTTP 404 when no art exists** — so `get_cover_art` treats 404 as a clean empty image set, never an error. Keeping it separate from `get_release` means art is fetchable without pulling the full record, and the absence of art doesn't surface as a record-fetch failure. The WS/2 **release** payload *also* carries a free `cover-art-archive: { front, back, count, artwork }` stub (confirmed in probing), so `get_release` can report *whether* art exists without a CAA round-trip; the actual image URLs require `get_cover_art`.

- **A release-group's availability comes from CAA, not WS/2.** Live verification: `GET /ws/2/release-group/{mbid}` carries no `cover-art-archive` key at all, whatever `inc` is requested — only releases get the stub. Reporting `exists: false` from a missing stub made `get_release_group` contradict `get_cover_art` for the same MBID, so the tool now resolves availability through the CAA release-group lookup, started before the WS/2 lookup and awaited after it (different host, outside the MusicBrainz limiter, so it overlaps rather than serializing). It is best-effort and bounded — one attempt, short timeout: a CAA failure omits `coverArt` (optional here and on release browse rows) and says so in the notice, because a completed lookup is the only thing that licenses reporting `false`. Cost, measured live: a release-group *with* art goes from ~170 ms to ~1.0 s cold (the CAA release-group endpoint redirects twice, via archive.org); one *without* art and every cached call are unchanged.

- **A CAA 404 is verified against WS/2 before `get_cover_art` reports "no art".** Malformed/all-zero MBIDs fail locally before either service fetches. For a well-shaped MBID, the archive answers 404 identically for an existing entity with no art and an unknown entity. One bounded WS/2 lookup of the same entity type distinguishes `entity_not_found` (404) from genuine no-art success (200); an upstream 400 retains `invalid_mbid`. Verification stays in the tool, not in `getImages()`, so other callers pay nothing. A WS/2 fault or timeout leaves existence unconfirmed in the notice; caller cancellation propagates instead of returning success.

- **External links work in both directions.** Follow `externalLinks` from an entity to a catalog record, or use `id_type=url` to find the MusicBrainz entities linked to that record. Never fetch a caller’s URL. Trim surrounding whitespace before validating `id_type=url`. Upgrade HTTP to HTTPS for Spotify track, album, and artist links (stripping `/intl-<locale>/` locale prefixes and `si` query parameters; playlists stay pass-through because MusicBrainz rejects Spotify playlists on all entity types), Discogs master and release links (dropping title slugs), and Wikidata item links. Preserve exact identifiers outside those forms because a scheme, path or query can identify a different record.

- **Per-result `score` is surfaced from search, raw.** The search envelope carries a 0–100 Lucene relevance `score` per result (confirmed: exact matches score 100). This is *real* upstream signal (not a fabricated confidence metric), so it's surfaced as-is — it's the agent's signal for "is the top hit actually the thing I searched for, or a weak partial match." Results stay in MusicBrainz's returned (score-descending) order; the server does not re-rank.

- **No DataCanvas, no mirror.** This is a search/detail/resolve surface returning entity records inline — not analytical rows an agent would run SQL over, so DataCanvas earns nothing here (it gates on analytical *shape*, not result size). A local mirror is also wrong: the corpus (~2M artists, ~30M recordings) is too large to bake in, and the data is queried far more narrowly than a mirror's full-sync economics assume. Live API + aggressive caching is the correct data path.

- **`inc` flags exposed as a couple of coarse booleans, not raw `inc` strings.** Tools like `get_artist` take `inc_release_groups` / `inc_relationships` booleans rather than a free-form `inc` parameter. The 80% caller wants "the useful default slice"; exposing raw `inc` tokens leaks MusicBrainz's vocabulary into the tool surface and invites invalid combinations. The handler maps the booleans to the right `inc=` set internally. Power users who need an exotic linked set use `browse_entities`.

- **Naming: `musicbrainz_` prefix.** The canonical brand name — long but unambiguous, on par with `libofcongress_`. Not `music_` (too generic, implies streaming/playback this server doesn't do). Every tool is `musicbrainz_{verb}_{noun}`; `get_*` tools are 2-segment-noun (`get_release_group`) where the noun is inherently two words.

## Error Contracts

Per-tool typed contracts (`errors: [{ reason, code, when, recovery, retryable? }]`). Baseline codes (`ServiceUnavailable`, `Timeout`, `ValidationError`, `SerializationError`, `InternalError`) bubble freely; a domain failure that lands on one of them is declared anyway — `ValidationError` carries a bad MBID, identifier, or query — so the caller gets a `reason` and a recovery hint instead of a bare code. The live API exposes a sharp **400-vs-404 split** that the contracts encode:

| Tool(s) | reason | code | when | retryable |
|:--------|:-------|:-----|:-----|:----------|
| all `get_*` | `invalid_mbid` | `ValidationError` | MBID is malformed or the all-zeros sentinel — rejected locally before fetch; an upstream domain 400 uses the same reason | no |
| all `get_*` | `entity_not_found` | `NotFound` | MBID is well-formed but no such entity exists — MusicBrainz returns **HTTP 404** `{"error":"Not Found"}` | no |
| `get_release` | `track_works_unavailable` | `ServiceUnavailable` | The primary release lookup succeeded but the work request returned 400, 404 or 422. Retry with `track_works=false` for the release alone. | no |
| `get_cover_art` | `invalid_mbid` | `ValidationError` | Malformed/all-zero MBID rejected locally before CAA fetch; an upstream domain 400 uses the same reason | no |
| `get_cover_art` | `entity_not_found` | `NotFound` | CAA returns 404 and the WS/2 check of the same entity type returns 404 — no such release / release-group | no |
| `get_cover_art` | *(none — empty set)* | — | No art for a verified entity — CAA 404 + WS/2 200, mapped to an empty image set with a notice, **not** an error. A WS/2 check that itself fails keeps the empty set and says existence is unconfirmed | — |
| `lookup_identifier` | `identifier_not_found` | `NotFound` | A well-formed identifier resolves to no supported entities, including a known URL without supported relationships | no |
| `lookup_identifier` | `invalid_identifier` | `ValidationError` | Malformed ISRC or ISWC, malformed or credential-bearing URL, unsupported URL scheme, barcode containing nondigits after removing spaces and hyphens, or a dedicated endpoint returning 400 or 422 | no |
| `search_entities` | `blank_query` | `ValidationError` | Query is whitespace-only — rejected locally, before the call, instead of MusicBrainz's generic blank-query **400** | no |
| `search_entities` | `search_window_exceeded` | `ValidationError` | Offset is at least 500; narrow the query or browse a linked set | no |
| `get_artist` | `invalid_credit_filter` | `ValidationError` | A credit filter or paging parameter needs an explicit credit mode, or a role list contains an empty member | no |
| `browse_entities` | `invalid_filter` | `ValidationError` | Unknown filter token, empty pipe-list member, or unsupported target/parent filter combination | no |
| `browse_entities` | `invalid_link` | `ValidationError` | Unknown parent key, alias collision, not exactly one nonempty parent, malformed/all-zero MBID, or upstream rejected parent combination | no |
| `browse_entities` | `entity_not_found` | `NotFound` | The link MBID is well-formed but no such parent exists (**HTTP 404**) | no |
| `search_entities`, `browse_entities` | `listen_counts_unsupported` | `ValidationError` | `listen_counts` is `true` for an entity type other than `artist`, `release-group`, or `recording` — rejected before fetching | no |
| `search_entities`, `browse_entities` | *(none — empty list)* | — | Zero matches is a valid empty result with a notice, not an error | — |
| `search_entities`, `browse_entities` | *(none — ListenBrainz fallback)* | — | ListenBrainz error, 429, timeout, pacer shed, or malformed response during opt-in `listen_counts=true` returns the MusicBrainz rows without counts plus a notice (caller cancellation still propagates) | — |
| `search_entities`, `browse_entities` | `musicbrainz_malformed_response` | `ServiceUnavailable` | Missing or invalid upstream count; totals must be finite nonnegative integers | no |
| `lookup_identifier` | `musicbrainz_malformed_response` | `ServiceUnavailable` | Missing relationship data or an invalid supported URL target. The response is rejected before caching. | no |
| all (upstream) | `too_many_redirects`, `invalid_url` | `ServiceUnavailable` | The configured service or its redirects cannot be reached at a valid URL | no |
| all (upstream) | *(baseline)* | `ServiceUnavailable` | 503 + `Retry-After` (rate-limited) or 5xx / HTML error page under load | yes |

**Recovery messaging examples** (the agent's only signal for its next move):

- `invalid_mbid` → "MBID must be a 36-character UUID (e.g. `a74b1b7f-71a5-4011-9441-d0b5e4122711`). Use `musicbrainz_search_entities` to find an entity's MBID from its name."
- `entity_not_found` → "No `{entity_type}` exists with that MBID. Verify the ID, or search by name with `musicbrainz_search_entities`."
- `identifier_not_found` → Check the canonical identifier or search by name. Distinguish a missing URL from a known URL without supported MusicBrainz relationships.
- `ServiceUnavailable` (rate limit) → carries the `Retry-After`; "MusicBrainz is rate-limiting (~1 req/sec). Retry after the indicated delay."

The empty-result cases (`get_cover_art` no-art, search/browse zero-hits) deliberately return success with an `enrichment` notice rather than throwing — an empty set is information, and forcing the agent to catch an error for "no art exists" would be a worse interface. That only holds for an entity the server knows exists, which is why a CAA 404 is checked against WS/2 first.

## Known Limitations

- **Search reaches only the first 500 matches.** Exact `totalCount` can exceed that window; narrower queries or linked browse are required to retrieve more. Browse filters vary by parent and preserve MusicBrainz's category semantics; an Album primary type alone does not prove a studio album.

- **~1 req/sec ceiling is the binding constraint on a hosted instance.** Caching mitigates repeat lookups, but cold multi-tenant load is serialized behind one shared limiter. Acceptable (precedent: `courtlistener` at 5 req/min); callers doing bulk enumeration via `browse_entities` will feel the pace.
- **Artist release-groups, release-group editions, and recording release appearances embed one upstream page (25).** Use browse for complete enumeration. Recording summaries preserve unknown completeness without a count fetch. Work recording relationships are separately sliced by the server to 25; release-tool media and cover-art image windows have independent continuation paths.
- **Sparsity / nullability drift across modes.** The same field can present differently between search and lookup — e.g. `life-span.ended` came back `null` from search but `false` from lookup. Domain schemas must mark cross-entity-shared fields optional/nullable and the normalization layer must not fabricate values from missing upstream data. (Tests must include a sparse-payload case per the framework checklist.)
- **Annotations are CC BY-NC-SA, not CC0.** The server stays on core entity data and does not fetch or surface annotation text — a deliberate scope line, not an oversight.
- **Cover art copyright stays with rights holders.** CAA image/thumbnail URLs are linked/proxied, never rehosted or relicensed; only the MusicBrainz core metadata is CC0.
- **ListenBrainz popularity reflects ListenBrainz plus imported Last.fm history.** Counts are page-scoped (default 25, up to 100), do not measure streaming-platform plays or sales, and are not directly comparable across entity types. ListenBrainz raw listens are CC0 while derived MLHD+ historical data carries a non-commercial license.

## API Reference

- **Base:** `https://musicbrainz.org/ws/2` · JSON via `?fmt=json` · keyless · mandatory descriptive `User-Agent`.
- **Search:** `/{type}?query={lucene}&limit={≤100}&offset={n}&fmt=json` → `{ created, count, offset, {type}s: [ { id, score, … } ] }`. `count` is total matches; `score` is 0–100 relevance. Upstream requires `offset + limit ≤ 500`.
- **Lookup:** `/{type}/{mbid}?inc={a+b+c}&fmt=json` → entity with requested linked data. Artist release-groups, release-group editions and recording release appearances embed one page (25); relationship arrays and upstream release tracklists do not follow that cap. The server separately slices work recording relationships to 25 and pages release-tool media; release resources retain the full raw tracklist.
- **Browse:** `/{type}?{link}={mbid}&limit={≤100}&offset={n}&fmt=json` → `{ {type}-count, {type}-offset, {type}s: […] }`. Distinct pagination envelope from search (`{type}-count`, not `count`). The complete-enumeration path; `offset` pages arbitrarily deep.
- **Identifier endpoints:** `/isrc/{isrc}` → `{ isrc, recordings[] }` (recordings included by default; `inc=artist-credits` adds their credits); `/iswc/{iswc}` → `{ work-count, work-offset, works[] }` (browse-style envelope, works included by default). Use `/release?query=barcode:{value}` for barcode search and `/url?resource={value}&inc=…` for URL relationships.
- **Relationships:** in lookup payloads under `relations[]`, grouped by `target-type` (`artist` | `url` | `work` | `recording` | …). Each relation carries `type` (the role: `member of band`, `producer`, `engineer`, `conductor`, `writer`, `performance`, …), `attributes[]` (modifiers: `assistant`, `lead vocals`, …), `direction`, and the nested target entity. `url` relations carry external IDs (Wikidata, Discogs, official homepage, streaming, allmusic).
- **Artist credits:** `artist-credit[]` = `[ { name, joinphrase, artist: { id, name } } ]` — concatenate credited `name` with each verbatim nonempty `joinphrase` (" feat. ", " & ", or whitespace only). Canonical artist names remain separate; trimming joins or substituting canonical names changes the credit.
- **Work traversal:** `work-rels` includes movements (`parts`) and arrangements in both tool and resource lookups. Follow target work MBIDs with `get_work`; preserve upstream order, direction, and any numeric `ordering-key` (including zero). The normalized tool fields are `orderingKey` and `targetDisambiguation`; resource JSON keeps the raw fields. Missing/null metadata stays omitted. Sequence keys describe work structure without sorting unrelated relationships; the 25-recording slice never cuts work targets.
- **Track length** is in **milliseconds** (e.g. `284400` = 4:44).
- **Errors:** `400` `{"error":"Invalid mbid."}` (malformed / zero MBID) · `404` `{"error":"Not Found"}` (valid format, no entity) · `503` + `Retry-After` (rate limit). All error bodies carry a `help` URL.
- **Series lookup:** `GET /ws/2/series/{mbid}?inc={target-inc}&fmt=json` → `{ id, name, type, disambiguation, relations: [...] }`. Allowed `inc` is exact per target: `release-group-rels+artist-credits`, `release-rels+artist-credits`, `recording-rels+artist-credits`, or `work-rels` alone (extra tokens return HTTP 400). Membership uses `type: "part of"`, `direction: "forward"` for `work` and `"backward"` for the others, `ordering-key` for sequence, and `attribute-values.number` for published numbering.
- **ListenBrainz popularity:** `POST https://api.listenbrainz.org/1/popularity/{artist|release-group|recording}` (keyless, JSON body `{ artist_mbids | release_group_mbids | recording_mbids: [mbid, ...] }`) → array of `{ <entity>_mbid, total_listen_count, total_user_count }`. Deduplicate and validate lowercase UUIDs before POSTing (duplicate MBIDs multiply counts upstream; empty arrays or invalid UUIDs return HTTP 400).
- **Cover Art Archive:** `https://coverartarchive.org/{release|release-group}/{mbid}` → `{ images: [ { id, front, back, types[], approved, image, thumbnails: { 250, 500, 1200, small, large } } ], release }`. **404 when no art** (HTML body, not JSON — treated as empty, not an error) — and the same 404 for the all-zeros sentinel and for a well-formed MBID matching no entity; **400** only for a non-UUID. The MBID-existence split therefore has to come from WS/2, which does return 400 vs 404 for those two. Art is served at the *release* level; a release-group MBID returns **HTTP 307** redirecting to `archive.org/download/mbid-{release-mbid}/index.json`, which resolves to the same `{ images[], release }` shape — `release` identifies the representative release chosen. The `cover-art-service` must follow redirects; the response shape is identical after the redirect.
