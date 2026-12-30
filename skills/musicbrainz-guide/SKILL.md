---
name: musicbrainz-guide
description: Resolve music identities and follow musicbrainz_* tools across discographies, series, editions, tracklists, recordings, compositions, credits, ListenBrainz listen counts, and artwork. Use for multi-step music metadata research, ISRC/ISWC/barcode or external URL resolution, or MusicBrainz Lucene queries.
license: Apache-2.0
metadata:
  author: "cyanheads"
  version: "1.3"
---

## Scope

Use MusicBrainz for music identities, discographies, ordered series, edition metadata, credits, relationships, Cover Art Archive image links, and opt-in ListenBrainz aggregate listen counts. Access is keyless and read-only. Audio playback, audio fingerprint recognition, real-time streaming charts or sales figures, catalog editing, and licensing clearance are outside this server's surface.

## Identifiers

Choose the entity before resolving its name:

| Entity | Represents | Where its MBID comes from |
|:---|:---|:---|
| Artist | A person, group, or other credited artist | Artist search, artist credits, relationship targets |
| Release-group | An album/single across its editions | Release-group search, artist discography, release's parent group |
| Release | A specific edition | Release search, group's editions, recording's appearances, barcode lookup |
| Recording | Recorded audio that can appear on multiple releases | Recording search, release track's recording link, ISRC lookup, work relationships |
| Work | A composition, including movements or arrangements | Work search, recording's work relationships, ISWC lookup |
| Label | A music label | Label search, release label information, relationship targets |
| Area | A geographic entity used as a browse parent | Area search, artist or label area references |
| Series | An ordered collection or list of release-groups, releases, recordings, or works (such as a reissue line or ranked list) | Series search (`entityType=series`), then browse members via `link.series` |

`musicbrainz_lookup_identifier` resolves ISRCs to recordings, ISWCs to works, barcodes to releases, and external URLs to linked entities. Keep each returned MBID's entity type attached to it; identical UUID syntax does not make types interchangeable. Preserve identifiers as strings, including leading zeros.

Use an area MBID for `link.area`. Resolve a geographic name with area search, or reuse a known artist or label’s `areaId`. IPI/ISNI identify people or organizations, while a work's society attributes identify that composition in a society's catalog.

## Gates

1. Confirm the intended identity before traversing: compare credited artist, disambiguation, dates, and edition evidence. A high search score or standard identifier can still yield several candidates; do not silently choose the first.
2. Before saying “all” or “none,” establish coverage with the appropriate browse and continuation notices. Embedded discographies, editions, release appearances, and work recording relationships can be partial. A failed call or an unrequested relationship is not evidence of absence.
3. Select a release edition before attributing its date, label, barcode, track order, or artwork to the user's copy. A release-group's first-release date and representative artwork describe the group, not every edition.
4. Preserve relationship direction and attributes when reporting credits, movements, and arrangements. Browse supplies entity identities; obtain recording relationship details before making performance-specific claims.
5. Report missing catalog facts as missing. Community metadata and external links do not establish current copyright ownership or permission to reuse an image or recording.

## Core chain

Resolve a name with `musicbrainz_search_entities`, or a supplied identifier or URL with `musicbrainz_lookup_identifier`. Check the candidates, then call the matching `musicbrainz_get_*` tool. Follow returned MBIDs and typed relationships for the next hop; use `musicbrainz_browse_entities` when the task needs the linked set rather than a detail preview.

## Workflows

### Discography and editions

For an artist's albums, resolve the artist and browse release-groups by `link.artist` with `type=album`. Add `release_group_status=website-default` when the question calls for the discography shown on MusicBrainz’s artist page. Omit the filter for the full catalog, including bootleg-only groups. “Album” alone does not establish a studio album: live albums and compilations can share that primary type. Missing secondary types mean unclassified metadata, so qualify uncertain classifications. Keep the applied filters when continuing; pipe-separated type filters do not universally mean “either,” so follow the tool's category semantics.

For a particular pressing, compare the returned catalog numbers, formats, barcode, and release events across the group’s releases or a barcode search. One edition can have several country/date events. Open the matching edition with `musicbrainz_get_release`. Retrieve remaining media before reporting a complete tracklist. Recording enumeration cannot reconstruct ordered track occurrences, including repeated appearances of the same recording.

### Track credits and compositions

For a named track on an edition, start from `musicbrainz_get_release` and use the track's own artist credit. A release credit such as “Various Artists” does not identify the performer of each track. Follow its recording MBID to `musicbrainz_get_recording` for performance relationships, then the work relationship to `musicbrainz_get_work` for writers/composers, ISWCs, movements, or arrangements. A recording credit does not replace a missing edition-specific track credit, and the work's writer is not automatically its performer.

For a track-by-track list of compositions, request `track_works: true` on each release page. One additional cached lookup covers all recordings on the page. Keep each performance with its track, including repeated recordings and medleys. An empty `works` list means no performances are listed. If the field is absent, leave the work unknown. Follow the work MBID for writers and ISWCs. For a list of recording IDs and ISRCs without track order, browse recordings by release.

For performances of a composition, resolve the work, browse its recordings, and retrieve recording details where the question needs performance dates or relationship attributes. For classical parts, follow work targets and retain ordering keys and direction; do not sort movements by title or treat an arrangement as the same work without checking the relationship.

For an engineer or producer’s credits, resolve the artist and request `credits=release` or `credits=recording` with `musicbrainz_get_artist`. Use `credit_types=producer|engineer|mix` to limit roles. Page the filtered results before reporting the artist’s credited catalog. For the reverse lookup, inspect the selected edition’s relationships for mastering, design, pressing, and label credits. Work relationships identify cataloged publishers, and recording relationships can identify a phonographic copyright credit.

For society registrations, inspect work attributes, then follow the writer/composer's artist MBID for IPI/ISNI. Preserve repeated society entries and their string values. These are catalog identifiers, not a determination of current ownership or licensing authority.

For labels or artists in a named city, search `entityType=area` with a query such as `area:portland`. Use `partOf`, area type, disambiguation, and any ISO codes to choose the intended place. Pass its MBID as `link.area` to browse.

### Series and ordered lists

For a reissue line, anthology, or ranked list, search `musicbrainz_search_entities` with `entityType=series` (for example `series:"Tone Poet"` or `type:"Release series"`). Read the series `type` (`Release group series`, `Release series`, `Recording series`, or `Work series`, plus MusicBrainz subtypes such as `Catalogue` for works or `* award` such as `Release group award`) to pick the matching `target_type` in `musicbrainz_browse_entities` with `link.series`. Members return in series order with optional published `seriesNumber` (absent when unnumbered; never infer it from page position). `type`, `status`, and `release_group_status` filters do not apply to `link.series`, and `artist`/`label` (as well as event, tour, or festival series) have no series browse target on this server. If `target_type` does not match the series type, the empty notice reports MusicBrainz's classification so you can retry with the right target.

### Popularity and ListenBrainz listen counts

Pass `listen_counts=true` on `artist`, `release-group`, or `recording` calls to `musicbrainz_search_entities` or `musicbrainz_browse_entities` (including `link.series` for release-groups and recordings) when comparing relative listening activity. Five rules apply:

- Counts cover only the returned page while keeping MusicBrainz or series order; use `limit=100` when comparing a larger set, and page through before claiming a top entry.
- Counts reflect ListenBrainz submissions plus imported Last.fm history, not streaming-platform totals or sales.
- Omitted or tiny counts do not prove an artist, album, or track is unpopular — they can reflect sparse ListenBrainz tracking or an unlinked MBID.
- Compare counts only within one entity type (never mix artist, release-group, and recording counts), and rank songs by `recording` rather than `work` or `release`.
- If ListenBrainz is unavailable, the call returns MusicBrainz rows without counts plus a notice instead of failing; treat missing counts as unavailable, not zero.

### Artwork and external identities

When comparing editions, look for `coverArt.front` on release browse rows if the task needs a front cover. An edition can have dozens of scans and no front image. Treat missing flags as unknown. Use `musicbrainz_get_cover_art` for the selected release's image URLs. Use group artwork only when representative artwork satisfies the task. Inspect full-archive availability and notices before treating an empty image page as no artwork.

Starting from a Spotify track, album, or artist URL (including `/intl-<locale>/` share links with `si` parameters), a Discogs master or release page, or a Wikidata item, pass the public URL to `musicbrainz_lookup_identifier` with `id_type=url`. Spotify playlist links are not normalized because MusicBrainz does not accept Spotify playlists on entities. Read the relationship and target type before following the MBID. For example, Discogs master 21491 points to the *OK Computer* release group, while release 1348271 identifies a Japanese CD. A missing link says nothing about whether the music is cataloged. Try the canonical URL, then search by title and artist.

Follow returned external links for cross-database identities. Keep the originating entity attached: an album group and one edition can link to different external records. Do not manufacture a Discogs identifier or Wikidata QID from a title match.

## References

- [Lucene query syntax and entity-specific examples](references/query-syntax.md)
