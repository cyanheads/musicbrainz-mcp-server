/**
 * @fileoverview High-level service for the MusicBrainz Web Service v2. Owns the
 * mandatory descriptive User-Agent, a process-wide ~1 req/sec outbound pacer (so
 * concurrent tool calls serialize and never exceed MusicBrainz's per-IP ceiling),
 * a response cache keyed on the full request (MBIDs are stable, data changes
 * slowly), and `withRetry` backoff over the full fetch + parse pipeline.
 *
 * Supports search (including barcode filters), lookup by MBID, browse and
 * dedicated ISRC, ISWC and external URL lookups.
 * @module services/musicbrainz/musicbrainz-service
 */

import { createHash } from 'node:crypto';

import type { Context } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  fetchWithTimeout,
  logger,
  type Pacer,
  requestContextService,
  withRetry,
} from '@cyanheads/mcp-ts-core/utils';

import { getServerConfig } from '@/config/server-config.js';
import { rethrowUpstreamError } from '@/services/rethrow-upstream-error.js';
import { normalizeMbid } from './mbid.js';
import type {
  BrowseEnvelope,
  BrowseLink,
  CallOptions,
  EntityType,
  IsrcEnvelope,
  RawSeries,
  ReleaseGroupStatus,
  SearchEntityType,
  SearchEnvelope,
  SeriesTargetType,
} from './types.js';
import { parseUrlRelations, URL_TARGETS } from './url-relations.js';

const URL_INCLUDES = URL_TARGETS.map((type) => `${type}-rels`).join('+');

/**
 * Build a `ctx.state`-safe cache key from a request path. The storage key
 * validator allows only `[a-zA-Z0-9_.\-/]`, so neither the raw WS/2 path (which
 * carries `?`, `=`, `&`) nor a `:` namespace separator is usable. The path is
 * hashed to a stable hex digest and joined to the prefix with `_`. Same path →
 * same key, so cache hits still land; the digest is always pattern-safe and
 * fixed-length regardless of query content.
 */
function cacheKey(prefix: string, path: string): string {
  return `${prefix}_${createHash('sha256').update(path).digest('hex')}`;
}

/** Pluralized search/browse array keys, by entity type. */
const ENTITY_PLURAL = {
  area: 'areas',
  artist: 'artists',
  'release-group': 'release-groups',
  release: 'releases',
  recording: 'recordings',
  work: 'works',
  label: 'labels',
  series: 'series',
} as const satisfies Record<SearchEntityType, keyof SearchEnvelope>;

/**
 * Exact WS/2 `inc` strings for series lookups by target type. WS/2 rejects
 * extra includes (`work-rels+artist-credits`, `release-rels+labels`, etc.) with
 * HTTP 400.
 */
const SERIES_INCLUDES: Record<SeriesTargetType, string> = {
  'release-group': 'release-group-rels+artist-credits',
  release: 'release-rels+artist-credits',
  recording: 'recording-rels+artist-credits',
  work: 'work-rels',
};

export interface SearchParams {
  limit: number;
  offset: number;
}

export interface LookupParams {
  /** Pre-resolved `inc` tokens (e.g. `['release-groups', 'artist-rels']`). Empty = bare entity. */
  inc: string[];
}

export interface BrowseParams {
  limit: number;
  link: BrowseLink;
  linkMbid: string;
  offset: number;
  /** Website visibility filter for release-group browse by artist. */
  release_group_status?: ReleaseGroupStatus;
  /** Canonical upstream pipe-separated release statuses. */
  status?: string;
  /** Canonical upstream pipe-separated release types. */
  type?: string;
}

/**
 * Build the MusicBrainz outbound pacer: single-flight with a start-to-start gap
 * matching `rateLimitRps`. `cooldown` is omitted because MusicBrainz signals
 * rate limits with HTTP 503 + `Retry-After` (handled by `withRetry`), not 429.
 */
export function createMusicBrainzPacer(rateLimitRps: number): Pacer {
  return createPacer({
    name: 'musicbrainz',
    minStartGapMs: rateLimitRps > 0 ? 1000 / rateLimitRps : 0,
    maxConcurrent: 1,
  });
}

/**
 * Facade over the MusicBrainz WS/2 endpoints. Every public method runs through
 * the shared outbound pacer, the cache, and the retry wrapper.
 */
export class MusicBrainzService {
  private readonly userAgent: string;

  constructor(
    private readonly baseUrl: string,
    contact: string,
    version: string,
    private readonly pacer: Pacer,
    private readonly cacheTtlSeconds: number,
    private readonly timeoutMs: number,
    private readonly maxRetries: number,
  ) {
    this.userAgent = `musicbrainz-mcp-server/${version} ( ${contact} )`;
  }

  /** Dispose the underlying pacer, clearing its dispatch timer and cancelling queued waiters. */
  dispose(): void {
    this.pacer.dispose();
  }

  /** Full-text Lucene search over an entity type. Returns the raw search envelope. */
  search(
    type: SearchEntityType,
    query: string,
    params: SearchParams,
    ctx: Context,
    options?: CallOptions,
  ): Promise<SearchEnvelope & { count: number }> {
    const search = new URLSearchParams({
      query,
      limit: String(params.limit),
      offset: String(params.offset),
      fmt: 'json',
    });
    return this.request<SearchEnvelope & { count: number }>(
      `/${type}?${search.toString()}`,
      ctx,
      options,
      { validate: (envelope) => this.validateCount(envelope.count) },
    );
  }

  /** Look up one entity by MBID with the requested `inc` sub-resources folded in. */
  async lookup<T>(
    type: EntityType,
    mbid: string,
    params: LookupParams,
    ctx: Context,
    options?: CallOptions,
  ): Promise<T> {
    const normalizedMbid = normalizeMbid(mbid);
    const search = new URLSearchParams({ fmt: 'json' });
    if (params.inc.length > 0) search.set('inc', params.inc.join('+'));
    return await this.request<T>(`/${type}/${normalizedMbid}?${search.toString()}`, ctx, options);
  }

  /**
   * Look up a MusicBrainz series with target-specific membership relations.
   * Routes through the shared cache so subsequent pages over the same series
   * require no additional upstream requests.
   */
  async lookupSeries(
    mbid: string,
    target: SeriesTargetType,
    ctx: Context,
    options?: CallOptions,
  ): Promise<RawSeries> {
    const normalizedMbid = normalizeMbid(mbid);
    const search = new URLSearchParams({ inc: SERIES_INCLUDES[target], fmt: 'json' });
    return await this.request<RawSeries>(
      `/series/${normalizedMbid}?${search.toString()}`,
      ctx,
      options,
    );
  }

  /** Paginate the complete set of `target` entities linked to one parent MBID. */
  async browse<T extends EntityType>(
    target: T,
    params: BrowseParams,
    ctx: Context,
    options?: CallOptions,
  ): Promise<BrowseEnvelope & Record<`${T}-count`, number>> {
    const search = new URLSearchParams({
      [params.link]: normalizeMbid(params.linkMbid),
      limit: String(params.limit),
      offset: String(params.offset),
      fmt: 'json',
    });
    if (target === 'release') {
      search.set('inc', 'artist-credits+labels+media+release-groups');
    } else if (target === 'recording') {
      search.set('inc', 'artist-credits+isrcs');
    } else if (target === 'release-group') {
      search.set('inc', 'artist-credits');
    }
    if (params.type) search.set('type', params.type);
    if (params.status) search.set('status', params.status);
    if (params.release_group_status) {
      search.set('release-group-status', params.release_group_status);
    }
    return await this.request<BrowseEnvelope & Record<`${T}-count`, number>>(
      `/${target}?${search.toString()}`,
      ctx,
      options,
      { validate: (envelope) => this.validateCount(envelope[`${target}-count`]) },
    );
  }

  /** Require an exact upstream total only on search and browse responses. */
  private validateCount(count: unknown): void {
    if (
      typeof count !== 'number' ||
      !Number.isFinite(count) ||
      !Number.isInteger(count) ||
      count < 0
    ) {
      throw serviceUnavailable(
        'MusicBrainz returned a malformed response: the total count must be a finite nonnegative integer.',
        {
          reason: 'musicbrainz_malformed_response',
          recovery: { hint: 'Retry this query later; MusicBrainz returned an invalid total.' },
        },
      );
    }
  }

  /**
   * Resolve a standard identifier to entities. ISRC and ISWC are dedicated
   * deterministic endpoints; barcode is a release search filter
   * (`?query=barcode:...`), so the caller routes that through {@link search}
   * instead. The ISRC endpoint omits artist credits by default, so request
   * `inc=artist-credits` — otherwise every recording falls back to the
   * "Unknown artist" placeholder.
   */
  resolveIsrc(value: string, ctx: Context, options?: CallOptions): Promise<IsrcEnvelope> {
    return this.request<IsrcEnvelope>(
      `/isrc/${encodeURIComponent(value)}?inc=artist-credits&fmt=json`,
      ctx,
      options,
    );
  }

  resolveIswc(value: string, ctx: Context, options?: CallOptions): Promise<BrowseEnvelope> {
    // ISWC endpoint returns a browse-style envelope: { work-count, work-offset, works[] }.
    return this.request<BrowseEnvelope>(
      `/iswc/${encodeURIComponent(value)}?fmt=json`,
      ctx,
      options,
    );
  }

  /** Look up the resource as data on WS/2. Never dereference it or follow redirects. */
  resolveUrl(resource: string, ctx: Context, options?: CallOptions) {
    const search = new URLSearchParams({ resource, inc: URL_INCLUDES, fmt: 'json' });
    return this.request(`/url?${search}`, ctx, options, { decode: parseUrlRelations });
  }

  /** Pluralized array key for an entity type — for handlers reading search/browse envelopes. */
  static pluralKey<T extends SearchEntityType>(type: T): (typeof ENTITY_PLURAL)[T] {
    return ENTITY_PLURAL[type];
  }

  /**
   * Core request pipeline: cache check → rate-limited, retried fetch + parse →
   * endpoint validation → cache store. Malformed totals neither retry nor cache.
   * `path` is the full WS/2 path with query string (already
   * `fmt=json`). `fetchWithTimeout` maps upstream HTTP 400 to `InvalidParams`,
   * but that code is reserved for malformed JSON-RPC parameter shape; this
   * service reclassifies the upstream domain rejection to `ValidationError`.
   * A 404 remains `NotFound`. Both fail fast without burning retries; a 503 /
   * 5xx / HTML error page is transient and retried. `options.timeoutMs` /
   * `options.maxRetries` tighten the configured per-attempt timeout and retry
   * count for this call only.
   */
  private async request<T>(
    path: string,
    ctx: Context,
    options?: CallOptions,
    policy: { validate?: (result: T) => void; decode?: (raw: unknown) => T } = {},
  ): Promise<T> {
    const resourceLookup = path.startsWith('/url?');
    const diagnosticPath = resourceLookup ? '/url' : path;
    options?.signal?.throwIfAborted();
    const key = cacheKey('mb', path);
    if (this.cacheTtlSeconds > 0) {
      const cached = await ctx.state.get<T>(key);
      options?.signal?.throwIfAborted();
      if (cached !== null) {
        ctx.log.debug('MusicBrainz cache hit', { path: diagnosticPath });
        return cached;
      }
    }

    const url = `${this.baseUrl}${path}`;
    const reqCtx = requestContextService.createRequestContext({
      operation: 'MusicBrainzRequest',
      parentContext: ctx,
    });
    const timeoutMs = Math.min(options?.timeoutMs ?? this.timeoutMs, this.timeoutMs);
    const maxRetries = Math.min(options?.maxRetries ?? this.maxRetries, this.maxRetries);

    let raw: T;
    try {
      raw = await withRetry<T>(
        ({ signal }) =>
          this.pacer.run(
            async (attemptSignal) => {
              const response = await fetchWithTimeout(url, timeoutMs, reqCtx, {
                headers: { 'User-Agent': this.userAgent, Accept: 'application/json' },
                signal: attemptSignal,
                // Error bodies may reflect the entire resource, including query secrets.
                ...(resourceLookup && { redirect: 'manual', errorBodyLimit: 0 }),
              });
              const text = await response.text();
              return this.parse<T>(text, diagnosticPath);
            },
            { signal },
          ),
        {
          operation: 'musicbrainzRequest',
          context: reqCtx,
          baseDelayMs: 1500, // rate-limited tier — 503 carries Retry-After
          maxRetries,
          ...(resourceLookup && { deadlineMs: 50_000 }),
          ...(options?.signal && { signal: options.signal }),
        },
      );
    } catch (error: unknown) {
      rethrowUpstreamError(error);
    }

    options?.signal?.throwIfAborted();
    const result = policy.decode ? policy.decode(raw) : raw;
    policy.validate?.(result);
    if (this.cacheTtlSeconds > 0) {
      await ctx.state.set(key, result, { ttl: this.cacheTtlSeconds });
    }
    return result;
  }

  /**
   * Parse a JSON response body. MusicBrainz occasionally serves an HTML error
   * page under load with a 200 — detect it and throw transient
   * `ServiceUnavailable` (retryable) rather than a non-transient parse error.
   */
  private parse<T>(text: string, path: string): T {
    if (/^\s*<(!DOCTYPE\s+html|html[\s>])/i.test(text)) {
      throw serviceUnavailable(
        'MusicBrainz returned an HTML page instead of JSON — likely rate-limited or degraded.',
        { reason: 'musicbrainz_html_response', path },
      );
    }
    try {
      return JSON.parse(text) as T;
    } catch (error: unknown) {
      // A non-HTML body that won't parse is rare; treat as transient (the
      // upstream may have truncated mid-response under load).
      throw serviceUnavailable(
        'MusicBrainz returned a malformed JSON response.',
        { reason: 'musicbrainz_malformed_json', path },
        // SyntaxError messages can quote a fragment of the supplied resource.
        path === '/url' ? undefined : { cause: error },
      );
    }
  }
}

// ─── Init / Accessor ─────────────────────────────────────────────────────────

let _service: MusicBrainzService | undefined;

/** Initialize the MusicBrainz service. Call from `setup()` in createApp. */
export function initMusicBrainzService(version: string): void {
  _service?.dispose();
  const config = getServerConfig();
  const pacer = createMusicBrainzPacer(config.rateLimitRps);
  _service = new MusicBrainzService(
    config.baseUrl,
    config.contact,
    version,
    pacer,
    config.cacheTtlSeconds,
    config.timeoutMs,
    config.maxRetries,
  );
  logger.info(
    'MusicBrainz service initialized.',
    requestContextService.createRequestContext({
      operation: 'MusicBrainzInit',
      additionalContext: {
        baseUrl: config.baseUrl,
        rateLimitRps: config.rateLimitRps,
        cacheTtlSeconds: config.cacheTtlSeconds,
      },
    }),
  );
}

/** Get the initialized MusicBrainz service. Throws if not initialized. */
export function getMusicBrainzService(): MusicBrainzService {
  if (!_service) {
    throw new Error(
      'MusicBrainz service not initialized — call initMusicBrainzService() in setup().',
    );
  }
  return _service;
}

/** Dispose the MusicBrainz service pacer. Call from `teardown()` in createApp. */
export function shutdownMusicBrainzService(): void {
  _service?.dispose();
}

/** Reset the service singleton — test-only seam. */
export function resetMusicBrainzService(): void {
  shutdownMusicBrainzService();
  _service = undefined;
}
