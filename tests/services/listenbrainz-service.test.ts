/**
 * @fileoverview Tests for ListenBrainzService: bulk popularity endpoints for
 * artist/release-group/recording, MBID lowercasing/deduplication/filtering,
 * batch `ctx.state` caching with null sentinels, chunking, error classification,
 * `AbortSignal` cancellation, isolated pacer behavior against MusicBrainz, and
 * lifecycle disposal.
 * @module tests/services/listenbrainz-service.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createInMemoryStorage,
  createMockContext,
} from '@cyanheads/mcp-ts-core/testing';
import { createPacer, type Pacer } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { resetServerConfig } from '@/config/server-config.js';
import {
  createListenBrainzPacer,
  getListenBrainzService,
  initListenBrainzService,
  ListenBrainzService,
  resetListenBrainzService,
  shutdownListenBrainzService,
} from '@/services/listenbrainz/listenbrainz-service.js';
import {
  getMusicBrainzService,
  initMusicBrainzService,
  resetMusicBrainzService,
} from '@/services/musicbrainz/musicbrainz-service.js';

const LB_BASE = 'https://lb.test/1';
const MB_BASE = 'https://mb.test/ws/2';
const RADIOHEAD = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';
const OK_COMPUTER = 'b1392450-e666-3926-a536-22c65f834433';
const KARMA_POLICE = '4a7fea2e-545b-4c63-bc9a-9943cc3a29d7';
const UNKNOWN_MBID = '00000000-0000-0000-0000-000000000001';

/** Real key-validating storage context exercising `getMany` and `setMany`. */
function realStorageContext(tenantId = 'test'): Context {
  const ctx = createMockContext({ tenantId });
  const storage = createInMemoryStorage();
  return {
    ...ctx,
    state: {
      ...ctx.state,
      get: (key, schema) => storage.get(key, ctx).then((v) => (schema ? schema.parse(v) : v)),
      set: (key, value, opts) =>
        storage.set(key, value, ctx, opts?.ttl !== undefined ? { ttl: opts.ttl } : undefined),
      getMany: (keys) => storage.getMany(keys, ctx),
      setMany: (entries, opts) =>
        storage.setMany(entries, ctx, opts?.ttl !== undefined ? { ttl: opts.ttl } : undefined),
    },
  } as Context;
}

describe('ListenBrainzService', () => {
  const pacers: Pacer[] = [];
  let http: ReturnType<typeof createFetchMock> | undefined;

  function makeService(cacheTtlSeconds = 0, timeoutMs = 15_000, pacer?: Pacer) {
    const owned =
      pacer ?? createPacer({ name: 'listenbrainz', minStartGapMs: 0, maxConcurrent: 1 });
    pacers.push(owned);
    return new ListenBrainzService(
      LB_BASE,
      'test@example.com',
      '0.5.0',
      owned,
      cacheTtlSeconds,
      timeoutMs,
    );
  }

  afterEach(() => {
    http?.restore();
    http = undefined;
    for (const pacer of pacers.splice(0, pacers.length)) pacer.dispose();
    resetListenBrainzService();
    resetMusicBrainzService();
    resetServerConfig();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it.each([
    [
      'artist',
      '/popularity/artist',
      'artist_mbids',
      [RADIOHEAD, UNKNOWN_MBID],
      [
        { artist_mbid: RADIOHEAD, total_listen_count: 136978432, total_user_count: 468562 },
        { artist_mbid: UNKNOWN_MBID, total_listen_count: null, total_user_count: null },
      ],
      {
        [RADIOHEAD]: { listenCount: 136978432, listenerCount: 468562 },
        [UNKNOWN_MBID]: { listenCount: null, listenerCount: null },
      },
    ],
    [
      'release-group',
      '/popularity/release-group',
      'release_group_mbids',
      [OK_COMPUTER, UNKNOWN_MBID],
      [
        { release_group_mbid: OK_COMPUTER, total_listen_count: 2316591, total_user_count: 31786 },
        { release_group_mbid: UNKNOWN_MBID, total_listen_count: null, total_user_count: null },
      ],
      {
        [OK_COMPUTER]: { listenCount: 2316591, listenerCount: 31786 },
        [UNKNOWN_MBID]: { listenCount: null, listenerCount: null },
      },
    ],
    [
      'recording',
      '/popularity/recording',
      'recording_mbids',
      [KARMA_POLICE, UNKNOWN_MBID],
      [
        { recording_mbid: KARMA_POLICE, total_listen_count: 0, total_user_count: 0 },
        { recording_mbid: UNKNOWN_MBID, total_listen_count: null, total_user_count: null },
      ],
      {
        [KARMA_POLICE]: { listenCount: 0, listenerCount: 0 },
        [UNKNOWN_MBID]: { listenCount: null, listenerCount: null },
      },
    ],
  ] as const)(
    'posts the exact payload and parses %s popularity responses including zero and null counts',
    async (entityType, path, requestField, mbids, payload, expected) => {
      let seenBody: unknown;
      http = createFetchMock([
        {
          match: (req) => req.url === `${LB_BASE}${path}` && req.method === 'POST',
          respond: async (req) => {
            seenBody = await req.json();
            return Response.json(payload);
          },
        },
      ]);
      http.install();

      const result = await makeService().getPopularity(entityType, mbids, createMockContext());
      expect(http.calls).toHaveLength(1);
      expect(seenBody).toEqual({ [requestField]: [...mbids] });
      expect(http.calls[0]!.request.headers.get('User-Agent')).toBe(
        'musicbrainz-mcp-server/0.5.0 ( test@example.com )',
      );
      expect(http.calls[0]!.request.headers.get('Content-Type')).toBe('application/json');
      expect(http.calls[0]!.request.headers.get('Accept')).toBe('application/json');
      expect(Object.fromEntries(result.entries())).toEqual(expected);
    },
  );

  it('lowercases, deduplicates, and filters invalid or all-zero MBIDs before POSTing', async () => {
    let seenBody: unknown;
    http = createFetchMock([
      {
        match: (req) => req.url === `${LB_BASE}/popularity/artist`,
        respond: async (req) => {
          seenBody = await req.json();
          return Response.json([
            {
              artist_mbid: RADIOHEAD.toUpperCase(),
              total_listen_count: 136978432,
              total_user_count: 468562,
            },
          ]);
        },
      },
    ]);
    http.install();

    const result = await makeService().getPopularity(
      'artist',
      [
        ` ${RADIOHEAD.toUpperCase()} `,
        RADIOHEAD,
        'not-a-uuid',
        '',
        '00000000-0000-0000-0000-000000000000',
        RADIOHEAD.toUpperCase(),
      ],
      createMockContext(),
    );

    expect(http.calls).toHaveLength(1);
    expect(seenBody).toEqual({ artist_mbids: [RADIOHEAD] });
    expect(result.get(RADIOHEAD)).toEqual({ listenCount: 136978432, listenerCount: 468562 });
    expect(result.size).toBe(1);
  });

  it('makes zero HTTP POSTs when input is empty or contains only invalid MBIDs', async () => {
    http = createFetchMock([
      {
        match: () => true,
        respond: () => new Response('should not run', { status: 500 }),
      },
    ]);
    http.install();

    const service = makeService(3600);
    const ctx = createMockContext();
    const getManySpy = vi.spyOn(ctx.state, 'getMany');

    expect((await service.getPopularity('artist', [], ctx)).size).toBe(0);
    expect(
      (
        await service.getPopularity(
          'artist',
          ['not-a-uuid', '00000000-0000-0000-0000-000000000000'],
          ctx,
        )
      ).size,
    ).toBe(0);
    expect(http.calls).toHaveLength(0);
    expect(getManySpy).not.toHaveBeenCalled();
  });

  it('chunks uncached batches over 1000 MBIDs into sequential 1000-max POSTs', async () => {
    const chunkSizes: number[] = [];
    http = createFetchMock([
      {
        match: (req) => req.url === `${LB_BASE}/popularity/recording`,
        respond: async (req) => {
          const body = (await req.json()) as { recording_mbids: string[] };
          chunkSizes.push(body.recording_mbids.length);
          return Response.json(
            body.recording_mbids.map((recording_mbid, idx) => ({
              recording_mbid,
              total_listen_count: idx,
              total_user_count: idx,
            })),
          );
        },
      },
    ]);
    http.install();

    const mbids = Array.from({ length: 1_002 }, (_, i) => {
      const hex = (i + 1).toString(16).padStart(12, '0');
      return `11111111-1111-4111-8111-${hex}`;
    });
    const result = await makeService(0).getPopularity('recording', mbids, createMockContext());
    expect(chunkSizes).toEqual([1_000, 2]);
    expect(result.size).toBe(1_002);
    expect(result.get(mbids[1_001]!)).toEqual({ listenCount: 1, listenerCount: 1 });
  });

  it('caches hits and null sentinels via ctx.state getMany/setMany and skips POST on full hit', async () => {
    const seenBatches: string[][] = [];
    http = createFetchMock([
      {
        match: (req) => req.url === `${LB_BASE}/popularity/artist`,
        respond: async (req) => {
          const body = (await req.json()) as { artist_mbids: string[] };
          seenBatches.push(body.artist_mbids);
          return Response.json(
            body.artist_mbids.map((artist_mbid) =>
              artist_mbid === RADIOHEAD
                ? { artist_mbid, total_listen_count: 136978432, total_user_count: 468562 }
                : { artist_mbid, total_listen_count: null, total_user_count: null },
            ),
          );
        },
      },
    ]);
    http.install();

    const ctx = realStorageContext();
    const service = makeService(3600);

    // First call fetches both RADIOHEAD (known) and UNKNOWN_MBID (null sentinel).
    const first = await service.getPopularity('artist', [RADIOHEAD, UNKNOWN_MBID], ctx);
    expect(first.get(RADIOHEAD)).toEqual({ listenCount: 136978432, listenerCount: 468562 });
    expect(first.get(UNKNOWN_MBID)).toEqual({ listenCount: null, listenerCount: null });
    expect(seenBatches).toEqual([[RADIOHEAD, UNKNOWN_MBID]]);

    // Second call with the same two MBIDs hits cache for both (including null sentinel) → 0 POSTs.
    const second = await service.getPopularity('artist', [RADIOHEAD, UNKNOWN_MBID], ctx);
    expect(Object.fromEntries(second.entries())).toEqual(Object.fromEntries(first.entries()));
    expect(http.calls).toHaveLength(1);

    // Third call adds one new MBID → only the uncached MBID is POSTed.
    const thirdMbid = '22222222-2222-4222-8222-222222222222';
    const third = await service.getPopularity('artist', [RADIOHEAD, UNKNOWN_MBID, thirdMbid], ctx);
    expect(seenBatches).toEqual([[RADIOHEAD, UNKNOWN_MBID], [thirdMbid]]);
    expect(third.get(RADIOHEAD)).toEqual({ listenCount: 136978432, listenerCount: 468562 });
    expect(third.get(thirdMbid)).toEqual({ listenCount: null, listenerCount: null });
  });

  it('disables caching when cacheTtlSeconds is 0', async () => {
    http = createFetchMock([
      {
        match: () => true,
        respond: () =>
          Response.json([{ artist_mbid: RADIOHEAD, total_listen_count: 10, total_user_count: 2 }]),
      },
    ]);
    http.install();

    const ctx = createMockContext();
    const getManySpy = vi.spyOn(ctx.state, 'getMany');
    const setManySpy = vi.spyOn(ctx.state, 'setMany');
    const service = makeService(0);

    await service.getPopularity('artist', [RADIOHEAD], ctx);
    await service.getPopularity('artist', [RADIOHEAD], ctx);
    expect(http.calls).toHaveLength(2);
    expect(getManySpy).not.toHaveBeenCalled();
    expect(setManySpy).not.toHaveBeenCalled();
  });

  it.each([
    [
      'HTTP 400 invalid UUID payload',
      () =>
        new Response(JSON.stringify({ code: 400, error: 'artist_mbid not-a-uuid is not valid.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      JsonRpcErrorCode.ValidationError,
    ],
    [
      'HTTP 429 rate limited',
      () => new Response('Rate limited', { status: 429, headers: { 'Retry-After': '2' } }),
      JsonRpcErrorCode.RateLimited,
    ],
    [
      'HTTP 500 server error',
      () => new Response('Internal error', { status: 500 }),
      JsonRpcErrorCode.ServiceUnavailable,
    ],
    [
      'HTTP 200 HTML error page',
      () => new Response('<!DOCTYPE html><html><body>502</body></html>', { status: 200 }),
      JsonRpcErrorCode.ServiceUnavailable,
    ],
    [
      'HTTP 200 malformed JSON',
      () => new Response('{not-json', { status: 200 }),
      JsonRpcErrorCode.ServiceUnavailable,
    ],
    [
      'HTTP 200 non-array JSON object',
      () => Response.json({ error: 'unexpected' }),
      JsonRpcErrorCode.ServiceUnavailable,
    ],
    [
      'HTTP 200 negative listen count',
      () =>
        Response.json([{ artist_mbid: RADIOHEAD, total_listen_count: -5, total_user_count: 1 }]),
      JsonRpcErrorCode.ServiceUnavailable,
    ],
    [
      'HTTP 200 non-integer listen count',
      () =>
        Response.json([{ artist_mbid: RADIOHEAD, total_listen_count: 1.5, total_user_count: 1 }]),
      JsonRpcErrorCode.ServiceUnavailable,
    ],
  ])(
    'classifies %s without retries and does not cache the failure',
    async (_label, respond, code) => {
      let fail = true;
      http = createFetchMock([
        {
          match: () => true,
          respond: () =>
            fail
              ? respond()
              : Response.json([
                  { artist_mbid: RADIOHEAD, total_listen_count: 42, total_user_count: 7 },
                ]),
        },
      ]);
      http.install();

      const ctx = realStorageContext();
      const service = makeService(3600);
      await expect(service.getPopularity('artist', [RADIOHEAD], ctx)).rejects.toMatchObject({
        code,
      });
      expect(http.calls).toHaveLength(1);

      // Subsequent healthy call succeeds because the failure was not cached.
      fail = false;
      const recovered = await service.getPopularity('artist', [RADIOHEAD], ctx);
      expect(recovered.get(RADIOHEAD)).toEqual({ listenCount: 42, listenerCount: 7 });
      expect(http.calls).toHaveLength(2);
    },
  );

  it('rejects on pre-aborted AbortSignal before touching fetch', async () => {
    http = createFetchMock([{ match: () => true, respond: () => Response.json([]) }]);
    http.install();

    const reason = new Error('already aborted');
    await expect(
      makeService().getPopularity('artist', [RADIOHEAD], createMockContext(), {
        signal: AbortSignal.abort(reason),
      }),
    ).rejects.toBe(reason);
    expect(http.calls).toHaveLength(0);
  });
});

describe('ListenBrainzService fake-timer pacing, isolation, and lifecycle', () => {
  let http: ReturnType<typeof createFetchMock> | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('MUSICBRAINZ_BASE_URL', MB_BASE);
    vi.stubEnv('LISTENBRAINZ_BASE_URL', LB_BASE);
    vi.stubEnv('MUSICBRAINZ_RATE_LIMIT_RPS', '1');
    vi.stubEnv('MUSICBRAINZ_CACHE_TTL', '0');
    vi.stubEnv('MUSICBRAINZ_MAX_RETRIES', '0');
    resetServerConfig();
    initMusicBrainzService('0.5.0');
    initListenBrainzService('0.5.0');
  });

  afterEach(() => {
    http?.restore();
    http = undefined;
    resetListenBrainzService();
    resetMusicBrainzService();
    resetServerConfig();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('isolates ListenBrainz slowness and shedding from concurrent MusicBrainz calls', async () => {
    const t0 = Date.now();
    const lbGate = Promise.withResolvers<void>();
    let mbStartedAt: number | undefined;

    http = createFetchMock([
      {
        match: (req) => req.url.startsWith(LB_BASE),
        respond: async () => {
          await lbGate.promise;
          return Response.json([
            { artist_mbid: RADIOHEAD, total_listen_count: 100, total_user_count: 10 },
          ]);
        },
      },
      {
        match: (req) => req.url.startsWith(MB_BASE),
        respond: () => {
          mbStartedAt = Date.now() - t0;
          return Response.json({ id: RADIOHEAD, name: 'Radiohead' });
        },
      },
    ]);
    http.install();

    const ctx = createMockContext({ tenantId: 't' });
    const lb = getListenBrainzService();
    const mb = getMusicBrainzService();

    // LB call 1 holds ListenBrainz's single-flight pacer slot; LB call 2 queues with maxWaitMs=10s.
    const lb1 = lb.getPopularity('artist', [RADIOHEAD], ctx);
    const lb2 = lb.getPopularity('artist', [OK_COMPUTER], ctx).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );

    // Concurrent MusicBrainz call starts immediately at t=0 without waiting on ListenBrainz!
    const mbCall = mb.lookup('artist', RADIOHEAD, { inc: [] }, ctx);
    await vi.advanceTimersByTimeAsync(0);
    await expect(mbCall).resolves.toMatchObject({ id: RADIOHEAD, name: 'Radiohead' });
    expect(mbStartedAt).toBe(0);

    // Advancing 10s sheds the queued LB waiter (`pacer_shed`), while LB call 1 finishes when released.
    await vi.advanceTimersByTimeAsync(10_000);
    const lb2Result = await lb2;
    expect(lb2Result.ok).toBe(false);
    if (!lb2Result.ok) {
      expect(lb2Result.error).toMatchObject({
        code: JsonRpcErrorCode.RateLimited,
        data: { reason: 'pacer_shed' },
      });
    }

    lbGate.resolve();
    await expect(lb1).resolves.toBeInstanceOf(Map);
  });

  it('isolates ListenBrainz 429 cooldown from concurrent MusicBrainz calls', async () => {
    const t0 = Date.now();
    let lbCalls = 0;
    let mbStartedAt: number | undefined;

    http = createFetchMock([
      {
        match: (req) => req.url.startsWith(LB_BASE),
        respond: () => {
          lbCalls++;
          if (lbCalls === 1) {
            return new Response('Too Many Requests', {
              status: 429,
              headers: { 'Retry-After': '5' },
            });
          }
          return Response.json([
            { artist_mbid: RADIOHEAD, total_listen_count: 100, total_user_count: 10 },
          ]);
        },
      },
      {
        match: (req) => req.url.startsWith(MB_BASE),
        respond: () => {
          mbStartedAt = Date.now() - t0;
          return Response.json({ id: RADIOHEAD, name: 'Radiohead' });
        },
      },
    ]);
    http.install();

    const ctx = createMockContext({ tenantId: 't' });
    const lb = getListenBrainzService();
    const mb = getMusicBrainzService();

    // First LB call hits HTTP 429, closing LB's cooldown gate for 5s.
    await expect(lb.getPopularity('artist', [RADIOHEAD], ctx)).rejects.toMatchObject({
      code: JsonRpcErrorCode.RateLimited,
    });

    // Next LB call waits behind the 5s cooldown gate; MB runs immediately at t=0.
    const lbRetry = lb.getPopularity('artist', [RADIOHEAD], ctx);
    const mbCall = mb.lookup('artist', RADIOHEAD, { inc: [] }, ctx);
    await vi.advanceTimersByTimeAsync(0);
    await expect(mbCall).resolves.toMatchObject({ id: RADIOHEAD });
    expect(mbStartedAt).toBe(0);
    expect(lbCalls).toBe(1);

    await vi.advanceTimersByTimeAsync(5_000);
    await expect(lbRetry).resolves.toBeInstanceOf(Map);
    expect(lbCalls).toBe(2);
  });

  it('aborts a stalled fetch at timeoutMs without hanging', async () => {
    vi.stubGlobal(
      'fetch',
      ((_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), {
            once: true,
          });
        })) as typeof fetch,
    );

    const pacer = createListenBrainzPacer();
    const service = new ListenBrainzService(LB_BASE, 'test@example.com', '0.5.0', pacer, 0, 5_000);
    const pending = service.getPopularity('artist', [RADIOHEAD], createMockContext()).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );

    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await pending;
    pacer.dispose();
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) {
      expect(outcome.error).toMatchObject({ code: JsonRpcErrorCode.Timeout });
    }
  });

  it('cancels queued callers and clears timers on shutdownListenBrainzService()', async () => {
    http = createFetchMock([
      {
        match: () => true,
        respond: () =>
          Response.json([
            { artist_mbid: RADIOHEAD, total_listen_count: 100, total_user_count: 10 },
          ]),
      },
    ]);
    http.install();

    const ctx = createMockContext({ tenantId: 't' });
    const lb = getListenBrainzService();

    // First call completes immediately; second queues behind the 1000ms start gap
    // (1 dispatch timer + 1 maxWaitMs wait-deadline timer = 2 active timers).
    await lb.getPopularity('artist', [RADIOHEAD], ctx);
    const queued = lb.getPopularity('artist', [OK_COMPUTER], ctx);
    expect(vi.getTimerCount()).toBe(2);

    shutdownListenBrainzService();

    await expect(queued).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(vi.getTimerCount()).toBe(0);
    // Idempotent second call.
    shutdownListenBrainzService();

    resetListenBrainzService();
    expect(() => getListenBrainzService()).toThrow(/not initialized/);
  });
});
