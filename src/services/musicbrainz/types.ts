/**
 * @fileoverview Domain types for the MusicBrainz Web Service v2. Raw types model
 * the upstream JSON shapes as they actually arrive — sparse and optional-heavy,
 * since MusicBrainz omits fields entirely (and a field can present differently
 * between search and lookup, e.g. `life-span.ended` is `null` from search but
 * `false` from lookup). Normalization preserves absence as "unknown" rather than
 * fabricating concrete values.
 * @module services/musicbrainz/types
 */

/** Entity types supported by lookup and browse. */
export type EntityType = 'artist' | 'release-group' | 'release' | 'recording' | 'work' | 'label';

/** Area and series add name discovery without adding lookup resources or URL targets. */
export type SearchEntityType = EntityType | 'area' | 'series';

/** Entity types supported as ordered members when browsing a MusicBrainz series. */
export type SeriesTargetType = 'release-group' | 'release' | 'recording' | 'work';

/** MusicBrainz's artist release-group browse visibility filter. */
export type ReleaseGroupStatus = 'website-default' | 'all';

/** Parent link types for the browse endpoint (one parent MBID per browse call). */
export type BrowseLink =
  | 'artist'
  | 'track_artist'
  | 'label'
  | 'release-group'
  | 'release'
  | 'recording'
  | 'work'
  | 'area'
  | 'series';

// ─── Shared raw sub-shapes ───────────────────────────────────────────────────

/** A life span / date range — `ended` is tri-state across modes (null | bool). */
export interface RawLifeSpan {
  begin?: string | null;
  end?: string | null;
  ended?: boolean | null;
}

export interface RawAlias {
  locale?: string | null;
  name?: string;
  primary?: boolean | null;
  'sort-name'?: string;
  type?: string | null;
}

/** A genre or folksonomy tag with an upstream vote count. */
export interface RawTag {
  count?: number;
  name?: string;
}

export interface RawArea {
  id?: string;
  'iso-3166-1-codes'?: string[];
  name?: string;
  'sort-name'?: string;
}

/** Area search nests containment links in relation-list, unlike lookup relations. */
export interface RawAreaSearchHit extends RawArea {
  disambiguation?: string | null;
  id: string;
  'iso-3166-2-codes'?: string[] | null;
  'iso-3166-3-codes'?: string[] | null;
  'relation-list'?:
    | {
        relations?: { area?: RawArea | null; direction?: string; type?: string }[] | null;
      }[]
    | null;
  score?: number;
  type?: string | null;
}

/** One credited artist within an artist-credit array; `joinphrase` stitches collaborations. */
export interface RawArtistCredit {
  artist?: {
    id?: string;
    name?: string;
    'sort-name'?: string;
    disambiguation?: string;
  };
  joinphrase?: string;
  name?: string;
}

/**
 * A relationship in a lookup payload's `relations[]`, grouped by `target-type`.
 * The nested target entity is keyed by its type (`artist` | `url` | `work` |
 * `recording` | ...), so we model the common ones explicitly.
 */
export interface RawRelation {
  artist?: { id?: string; name?: string; disambiguation?: string | null };
  attributes?: string[];
  begin?: string | null;
  direction?: string;
  end?: string | null;
  ended?: boolean | null;
  label?: { id?: string; name?: string; disambiguation?: string | null };
  'ordering-key'?: number | null;
  recording?: { id?: string; title?: string; disambiguation?: string | null };
  release?: { id?: string; title?: string; disambiguation?: string | null };
  'target-type'?: string;
  type?: string;
  'type-id'?: string;
  url?: { id?: string; resource?: string };
  work?: { id?: string; title?: string; disambiguation?: string | null };
}

// ─── Raw entity payloads (lookup / search hits) ──────────────────────────────

export interface RawArtist {
  aliases?: RawAlias[];
  area?: RawArea | null;
  'begin-area'?: RawArea | null;
  country?: string | null;
  disambiguation?: string;
  'end-area'?: RawArea | null;
  gender?: string | null;
  genres?: RawTag[];
  id: string;
  ipis?: string[];
  isnis?: string[];
  'life-span'?: RawLifeSpan;
  name?: string;
  relations?: RawRelation[];
  'release-groups'?: RawReleaseGroup[];
  score?: number;
  'sort-name'?: string;
  tags?: RawTag[];
  type?: string | null;
  'type-id'?: string | null;
}

/**
 * A release-group. Unlike a release, the WS/2 payload carries no
 * `cover-art-archive` stub at this level — cover art comes from the Cover Art
 * Archive.
 */
export interface RawReleaseGroup {
  'artist-credit'?: RawArtistCredit[];
  disambiguation?: string;
  'first-release-date'?: string;
  genres?: RawTag[];
  id: string;
  'primary-type'?: string | null;
  'primary-type-id'?: string | null;
  relations?: RawRelation[];
  releases?: RawRelease[];
  score?: number;
  'secondary-types'?: string[];
  tags?: RawTag[];
  title?: string;
}

/** The free `cover-art-archive` stub folded into release payloads (not release-group ones). */
export interface RawCoverArtStub {
  artwork?: boolean;
  back?: boolean;
  count?: number;
  darkened?: boolean;
  front?: boolean;
}

export interface RawTrack {
  'artist-credit'?: RawArtistCredit[];
  id?: string;
  length?: number | null;
  number?: string;
  position?: number;
  recording?: RawRecording;
  title?: string;
}

export interface RawMedium {
  format?: string | null;
  'format-id'?: string | null;
  position?: number;
  title?: string;
  'track-count'?: number;
  'track-offset'?: number;
  tracks?: RawTrack[];
}

export interface RawLabelInfo {
  'catalog-number'?: string | null;
  label?: {
    id?: string;
    name?: string;
    'label-code'?: number | null;
    disambiguation?: string;
  } | null;
}

export interface RawRelease {
  'artist-credit'?: RawArtistCredit[];
  barcode?: string | null;
  country?: string | null;
  'cover-art-archive'?: RawCoverArtStub;
  date?: string;
  disambiguation?: string;
  id: string;
  'label-info'?: RawLabelInfo[];
  media?: RawMedium[];
  packaging?: string | null;
  'packaging-id'?: string | null;
  relations?: RawRelation[];
  'release-events'?: { date?: string | null; area?: RawArea | null }[];
  'release-group'?: RawReleaseGroup;
  score?: number;
  status?: string | null;
  'status-id'?: string | null;
  'text-representation'?: { language?: string | null; script?: string | null };
  title?: string;
  'track-count'?: number;
}

export interface RawRecording {
  'artist-credit'?: RawArtistCredit[];
  disambiguation?: string;
  'first-release-date'?: string;
  id: string;
  isrcs?: string[];
  length?: number | null;
  relations?: RawRelation[];
  'release-count'?: number;
  releases?: RawRelease[];
  score?: number;
  title?: string;
  video?: boolean | null;
}

export interface RawWork {
  aliases?: RawAlias[];
  attributes?: { type?: string; value?: string; 'type-id'?: string }[];
  disambiguation?: string;
  genres?: RawTag[];
  id: string;
  iswcs?: string[];
  language?: string | null;
  languages?: string[];
  relations?: RawRelation[];
  score?: number;
  tags?: RawTag[];
  title?: string;
  type?: string | null;
  'type-id'?: string | null;
}

export interface RawLabel {
  aliases?: RawAlias[];
  area?: RawArea | null;
  country?: string | null;
  disambiguation?: string;
  genres?: RawTag[];
  id: string;
  ipis?: string[];
  isnis?: string[];
  'label-code'?: number | null;
  'life-span'?: RawLifeSpan;
  name?: string;
  relations?: RawRelation[];
  score?: number;
  'sort-name'?: string;
  tags?: RawTag[];
  type?: string | null;
  'type-id'?: string | null;
}

/** A series relationship entry returned by `/ws/2/series/{mbid}?inc=...-rels`. */
export interface RawSeriesRelation {
  'attribute-values'?: Record<string, string> | null;
  direction?: string;
  'ordering-key'?: number | null;
  recording?: RawRecording | null;
  release?: RawRelease | null;
  release_group?: RawReleaseGroup | null;
  'target-type'?: string;
  type?: string;
  'type-id'?: string;
  work?: RawWork | null;
}

/** A MusicBrainz series returned by search or `/ws/2/series/{mbid}`. */
export interface RawSeries {
  disambiguation?: string | null;
  id: string;
  name?: string;
  relations?: RawSeriesRelation[];
  score?: number;
  type?: string | null;
  'type-id'?: string | null;
}

// ─── Envelopes ───────────────────────────────────────────────────────────────

/**
 * Search response envelope. The entity array is keyed by the pluralized type
 * (`areas`, `artists`, `release-groups`, `releases`, `recordings`, `works`, `labels`, `series`).
 * `count` is total matches; per-result `score` is 0–100 Lucene relevance.
 */
export interface SearchEnvelope {
  areas?: RawAreaSearchHit[];
  artists?: RawArtist[];
  count?: number;
  created?: string;
  labels?: RawLabel[];
  offset?: number;
  recordings?: RawRecording[];
  'release-groups'?: RawReleaseGroup[];
  releases?: RawRelease[];
  series?: RawSeries[];
  works?: RawWork[];
}

/**
 * Browse response envelope — distinct from search: the total lives under
 * `{type}-count` (e.g. `release-count`), not `count`. `offset` pages arbitrarily
 * deep. Identifier endpoints (`/iswc`) share this browse-style shape.
 */
export interface BrowseEnvelope {
  'artist-count'?: number;
  'artist-offset'?: number;
  artists?: RawArtist[];
  'label-count'?: number;
  'label-offset'?: number;
  labels?: RawLabel[];
  'recording-count'?: number;
  'recording-offset'?: number;
  recordings?: RawRecording[];
  'release-count'?: number;
  'release-group-count'?: number;
  'release-group-offset'?: number;
  'release-groups'?: RawReleaseGroup[];
  'release-offset'?: number;
  releases?: RawRelease[];
  'work-count'?: number;
  'work-offset'?: number;
  works?: RawWork[];
}

/** ISRC endpoint response: `{ isrc, recordings[] }` (one ISRC → many recordings). */
export interface IsrcEnvelope {
  isrc?: string;
  recordings?: RawRecording[];
}

/** Cover Art Archive response shape (identical before and after the release-group 307 redirect). */
export interface RawCoverArtResponse {
  images?: RawCoverArtImage[];
  release?: string;
}

export interface RawCoverArtImage {
  approved?: boolean;
  back?: boolean;
  comment?: string;
  edit?: number;
  front?: boolean;
  id?: string | number;
  image?: string;
  thumbnails?: {
    '250'?: string;
    '500'?: string;
    '1200'?: string;
    small?: string;
    large?: string;
  };
  types?: string[];
}

/**
 * Per-call options threaded through service requests: cancellation, plus bounds a
 * best-effort secondary lookup uses to cap its cost. Each bound can only tighten
 * the configured value (`MUSICBRAINZ_TIMEOUT_MS` / `MUSICBRAINZ_MAX_RETRIES`) —
 * a larger value is ignored.
 */
export interface CallOptions {
  /** Retry attempts for this call on a transient failure (`0` = a single attempt). */
  maxRetries?: number;
  signal?: AbortSignal;
  /** Per-attempt HTTP timeout for this call, in milliseconds. */
  timeoutMs?: number;
}
