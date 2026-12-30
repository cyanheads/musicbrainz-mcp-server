/**
 * @fileoverview ListenBrainz API v1 popularity service. Fetches aggregate listen
 * and listener counts for MusicBrainz artist, release-group, and recording MBIDs
 * via the keyless bulk POST endpoints (`/1/popularity/{entityType}`).
 *
 * Isolates its own ~1 req/sec outbound pacer with bounded queue wait and 429
 * cooldown so ListenBrainz slowness or rate limiting never blocks MusicBrainz
 * calls. Deduplicates and lowercases valid MBIDs before POSTing (ListenBrainz
 * multiplies counts on duplicate MBIDs and fails the entire batch on any invalid
 * UUID), caches per-MBID results (including null-count sentinels) in `ctx.state`,
 * and uses a single bounded attempt (`maxRetries: 0`) so optional enrichment
 * degrades promptly instead of stalling caller deadlines.
 * @module services/listenbrainz/listenbrainz-service
 */

import { type Context, z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import {
  createPacer,
  fetchWithTimeout,
  logger,
  type Pacer,
  requestContextService,
} from '@cyanheads/mcp-ts-core/utils';

import { getServerConfig } from '@/config/server-config.js';
import { normalizeMbid } from '@/services/musicbrainz/mbid.js';
import type { CallOptions } from '@/services/musicbrainz/types.js';
import { rethrowUpstreamError } from '@/services/rethrow-upstream-error.js';

/** Entity types supported by ListenBrainz bulk popularity endpoints. */
export type ListenBrainzEntityType = 'artist' | 'release-group' | 'recording';

/** Cached and returned popularity counts for one MBID (`null` = unknown upstream). */
export interface ListenBrainzPopularity {
  listenCount: number | null;
  listenerCount: number | null;
}

/** Narrow an entity type string to one supported by ListenBrainz popularity endpoints. */
export function isListenBrainzEntityType(type: string): type is ListenBrainzEntityType {
  return type === 'artist' || type === 'release-group' || type === 'recording';
}

const MAX_BATCH_SIZE = 1_000;
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_QUEUE_WAIT_MS = 10_000;

const NullableCountSchema = z.number().int().min(0).finite().nullable();

const CachedPopularitySchema = z.object({
  listenCount: NullableCountSchema,
  listenerCount: NullableCountSchema,
});

const PopularityCountsShape = {
  total_listen_count: NullableCountSchema,
  total_user_count: NullableCountSchema,
};

interface PopularityRow {
  mbid: string;
  total_listen_count: number | null;
  total_user_count: number | null;
}

interface EndpointSpec {
  path: string;
  requestField: string;
  schema: z.ZodType<PopularityRow[]>;
}

const ENDPOINT_SPEC: Record<ListenBrainzEntityType, EndpointSpec> = {
  artist: {
    path: '/popularity/artist',
    requestField: 'artist_mbids',
    schema: z.array(
      z
        .object({ artist_mbid: z.string().min(1), ...PopularityCountsShape })
        .transform(({ artist_mbid, ...counts }) => ({ mbid: artist_mbid, ...counts })),
    ),
  },
  'release-group': {
    path: '/popularity/release-group',
    requestField: 'release_group_mbids',
    schema: z.array(
      z
        .object({ release_group_mbid: z.string().min(1), ...PopularityCountsShape })
        .transform(({ release_group_mbid, ...counts }) => ({
          mbid: release_group_mbid,
          ...counts,
        })),
    ),
  },
  recording: {
    path: '/popularity/recording',
    requestField: 'recording_mbids',
    schema: z.array(
      z
        .object({ recording_mbid: z.string().min(1), ...PopularityCountsShape })
        .transform(({ recording_mbid, ...counts }) => ({ mbid: recording_mbid, ...counts })),
    ),
  },
};

function tryNormalizeMbid(value: string): string | undefined {
  try {
    return normalizeMbid(value);
  } catch {
    return undefined;
  }
}

function popularityCacheKey(entityType: ListenBrainzEntityType, mbid: string): string {
  return `lb_v1/${entityType}/${mbid}`;
}

/**
 * Build the ListenBrainz outbound pacer: single-flight with a 1s start-to-start
 * gap and exponential cooldown on HTTP 429 (`RateLimited`), isolated from
 * MusicBrainz's pacer.
 */
export function createListenBrainzPacer(): Pacer {
  return createPacer({
    name: 'listenbrainz',
    minStartGapMs: 1_000,
    maxConcurrent: 1,
    cooldown: { baseMs: 1_000, maxMs: 15_000 },
  });
}

/**
 * Facade over the ListenBrainz bulk popularity endpoints. Single attempt per
 * batch (`maxRetries: 0`) with bounded queue wait and per-MBID `ctx.state`
 * caching.
 */
export class ListenBrainzService {
  private readonly baseUrl: string;
  private readonly userAgent: string;

  constructor(
    baseUrl: string,
    contact: string,
    version: string,
    private readonly pacer: Pacer,
    private readonly cacheTtlSeconds: number,
    private readonly timeoutMs: number,
  ) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.userAgent = `musicbrainz-mcp-server/${version} ( ${contact} )`;
  }

  /** Dispose the underlying pacer, clearing its dispatch timer and cancelling queued waiters. */
  dispose(): void {
    this.pacer.dispose();
  }

  /**
   * Fetch listen and listener counts for a list of MBIDs. Invalid or all-zero
   * IDs are skipped, duplicates are collapsed, and valid lowercase MBIDs are
   * resolved from `ctx.state` before issuing any POSTs. Returns a `Map` keyed by
   * lowercase MBID. Makes zero HTTP calls when the normalized list is empty or
   * fully cached.
   */
  async getPopularity(
    entityType: ListenBrainzEntityType,
    mbids: readonly string[],
    ctx: Context,
    options?: Pick<CallOptions, 'signal' | 'timeoutMs'>,
  ): Promise<Map<string, ListenBrainzPopularity>> {
    options?.signal?.throwIfAborted();

    const seen = new Set<string>();
    for (const raw of mbids) {
      const normalized = tryNormalizeMbid(raw);
      if (normalized) seen.add(normalized);
    }
    const uniqueMbids = [...seen];

    const results = new Map<string, ListenBrainzPopularity>();
    if (uniqueMbids.length === 0) return results;

    let uncached: string[];
    if (this.cacheTtlSeconds > 0) {
      const keys = uniqueMbids.map((mbid) => popularityCacheKey(entityType, mbid));
      const cached = await ctx.state.getMany<unknown>(keys);
      options?.signal?.throwIfAborted();
      uncached = [];
      for (const mbid of uniqueMbids) {
        const value = cached.get(popularityCacheKey(entityType, mbid));
        const hit = value !== undefined ? CachedPopularitySchema.safeParse(value) : undefined;
        if (hit?.success) {
          results.set(mbid, hit.data);
        } else {
          uncached.push(mbid);
        }
      }
    } else {
      uncached = uniqueMbids;
    }

    if (uncached.length === 0) {
      ctx.log.debug('ListenBrainz popularity cache hit', { entityType, count: uniqueMbids.length });
      return results;
    }

    const spec = ENDPOINT_SPEC[entityType];
    const url = `${this.baseUrl}${spec.path}`;
    const timeoutMs = Math.min(options?.timeoutMs ?? this.timeoutMs, this.timeoutMs);
    const maxWaitMs = Math.min(MAX_QUEUE_WAIT_MS, timeoutMs);
    const reqCtx = requestContextService.createRequestContext({
      operation: 'ListenBrainzRequest',
      parentContext: ctx,
    });

    for (let start = 0; start < uncached.length; start += MAX_BATCH_SIZE) {
      options?.signal?.throwIfAborted();
      const chunk = uncached.slice(start, start + MAX_BATCH_SIZE);
      const chunkSet = new Set(chunk);
      const body = JSON.stringify({ [spec.requestField]: chunk });

      let text: string;
      try {
        text = await this.pacer.run(
          async (attemptSignal) => {
            const response = await fetchWithTimeout(url, timeoutMs, reqCtx, {
              method: 'POST',
              headers: {
                'User-Agent': this.userAgent,
                Accept: 'application/json',
                'Content-Type': 'application/json',
              },
              body,
              signal: attemptSignal,
            });
            return await response.text();
          },
          {
            ...(options?.signal && { signal: options.signal }),
            maxWaitMs,
          },
        );
      } catch (error: unknown) {
        rethrowUpstreamError(error);
      }

      options?.signal?.throwIfAborted();
      const parsedJson = this.parseJson(text, spec.path);
      const parsed = spec.schema.safeParse(parsedJson);
      if (!parsed.success) {
        throw serviceUnavailable('ListenBrainz returned a malformed popularity response.', {
          reason: 'listenbrainz_malformed_response',
          path: spec.path,
        });
      }

      const toCache = new Map<string, ListenBrainzPopularity>();
      for (const row of parsed.data) {
        const rowMbid = tryNormalizeMbid(row.mbid);
        if (!rowMbid || !chunkSet.has(rowMbid)) continue;
        const entry: ListenBrainzPopularity = {
          listenCount: row.total_listen_count,
          listenerCount: row.total_user_count,
        };
        results.set(rowMbid, entry);
        toCache.set(popularityCacheKey(entityType, rowMbid), entry);
      }

      // Cache explicit null sentinels for requested MBIDs omitted from a valid 200 array.
      for (const mbid of chunk) {
        if (results.has(mbid)) continue;
        const sentinel: ListenBrainzPopularity = { listenCount: null, listenerCount: null };
        results.set(mbid, sentinel);
        toCache.set(popularityCacheKey(entityType, mbid), sentinel);
      }

      if (this.cacheTtlSeconds > 0) {
        await ctx.state.setMany(toCache, { ttl: this.cacheTtlSeconds });
      }
    }

    return results;
  }

  private parseJson(text: string, path: string): unknown {
    if (/^\s*<(!DOCTYPE\s+html|html[\s>])/i.test(text)) {
      throw serviceUnavailable(
        'ListenBrainz returned an HTML page instead of JSON — likely rate-limited or degraded.',
        { reason: 'listenbrainz_html_response', path },
      );
    }
    try {
      return JSON.parse(text);
    } catch (error: unknown) {
      throw serviceUnavailable(
        'ListenBrainz returned a malformed JSON response.',
        { reason: 'listenbrainz_malformed_json', path },
        { cause: error },
      );
    }
  }
}

// ─── Init / Accessor ─────────────────────────────────────────────────────────

let _service: ListenBrainzService | undefined;

/** Initialize the ListenBrainz service. Call from `setup()` in createApp. */
export function initListenBrainzService(version: string): void {
  _service?.dispose();
  const config = getServerConfig();
  const pacer = createListenBrainzPacer();
  _service = new ListenBrainzService(
    config.listenBrainzBaseUrl,
    config.contact,
    version,
    pacer,
    config.cacheTtlSeconds,
    Math.min(DEFAULT_TIMEOUT_MS, config.timeoutMs),
  );
  logger.info(
    'ListenBrainz service initialized.',
    requestContextService.createRequestContext({
      operation: 'ListenBrainzInit',
      additionalContext: {
        baseUrl: config.listenBrainzBaseUrl,
        cacheTtlSeconds: config.cacheTtlSeconds,
      },
    }),
  );
}

/** Get the initialized ListenBrainz service. Throws if not initialized. */
export function getListenBrainzService(): ListenBrainzService {
  if (!_service) {
    throw new Error(
      'ListenBrainz service not initialized — call initListenBrainzService() in setup().',
    );
  }
  return _service;
}

/** Dispose the ListenBrainz service pacer. Call from `teardown()` in createApp. */
export function shutdownListenBrainzService(): void {
  _service?.dispose();
}

/** Reset the service singleton — test-only seam. */
export function resetListenBrainzService(): void {
  shutdownListenBrainzService();
  _service = undefined;
}
