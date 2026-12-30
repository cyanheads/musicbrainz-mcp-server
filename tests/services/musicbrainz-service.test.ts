/**
 * @fileoverview Tests for MusicBrainzService: JSON parsing, HTML-error-page
 * detection (transient), 404 bubbling (non-transient), and response caching.
 * `fetchWithTimeout` is mocked; `withRetry` and the limiter run for real.
 * @module tests/services/musicbrainz-service.test
 */

import type { Context } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError, notFound } from '@cyanheads/mcp-ts-core/errors';
import { createInMemoryStorage, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import type { Pacer } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, describe, expect, it, vi } from 'vitest';

const fetchMock = vi.fn();

vi.mock('@cyanheads/mcp-ts-core/utils', async (importActual) => {
  const actual = await importActual<typeof import('@cyanheads/mcp-ts-core/utils')>();
  return { ...actual, fetchWithTimeout: fetchMock };
});

const { createPacer } = await import('@cyanheads/mcp-ts-core/utils');
const { MusicBrainzService } = await import('@/services/musicbrainz/musicbrainz-service.js');

const pacers: Pacer[] = [];

/** Build a service with a zero-gap pacer and no retries (so transient throws surface immediately). */
function makeService(cacheTtl = 0) {
  const pacer = createPacer({ name: 'musicbrainz', minStartGapMs: 0, maxConcurrent: 1 });
  pacers.push(pacer);
  return new MusicBrainzService(
    'https://mb.test/ws/2',
    'test@example.com',
    '0.1.0',
    pacer,
    cacheTtl,
    5000,
    0, // maxRetries = 0
  );
}

function jsonResponse(body: unknown) {
  return { text: async () => JSON.stringify(body) } as Response;
}

/**
 * A context whose `ctx.state` routes through the production `StorageService`
 * (which enforces the storage key allowlist `[a-zA-Z0-9_.\-/]` via `validateKey`)
 * instead of the permissive `Map` in `createMockContext`. Cache keys built from a
 * WS/2 path — `?`, `=`, `&`, `+`, and a `:` separator — would throw a `-32007`
 * ValidationError here if not sanitized, so this is the seam that proves the
 * cache key is storage-safe (a plain mock context masks it).
 */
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
    },
  } as Context;
}

afterEach(() => {
  for (const pacer of pacers.splice(0, pacers.length)) pacer.dispose();
  fetchMock.mockReset();
});

describe('MusicBrainzService', () => {
  it('separates filtered browse cache entries and preserves encoded pipe lists', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ 'release-count': 0, releases: [] }));
    const service = makeService(3600);
    const ctx = realStorageContext();
    const base = {
      link: 'track_artist' as const,
      linkMbid: 'a74b1b7f-71a5-4011-9441-d0b5e4122711',
      limit: 25,
      offset: 0,
    };
    for (const filters of [
      {},
      { type: 'audio drama|mixtape/street' },
      { type: 'audio drama|mixtape/street', status: 'official|withdrawn' },
    ]) {
      await service.browse('release', { ...base, ...filters }, ctx);
      await service.browse('release', { ...base, ...filters }, ctx);
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
    const urls = fetchMock.mock.calls.map(([url]) => new URL(url));
    expect(urls[0]!.searchParams.has('type')).toBe(false);
    expect(urls[1]!.searchParams.get('type')).toBe('audio drama|mixtape/street');
    expect(urls[1]!.searchParams.has('status')).toBe(false);
    expect(urls[2]!.searchParams.get('status')).toBe('official|withdrawn');
    for (const url of urls) expect(url.searchParams.get('track_artist')).toBe(base.linkMbid);
  });
  it('keeps release-group visibility filters separate in the browse cache', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ 'release-group-count': 388 }))
      .mockResolvedValueOnce(jsonResponse({ 'release-group-count': 28 }))
      .mockResolvedValueOnce(jsonResponse({ 'release-group-count': 388 }));
    const service = makeService(3600);
    const ctx = realStorageContext();
    const params = {
      link: 'artist' as const,
      linkMbid: 'a74b1b7f-71a5-4011-9441-d0b5e4122711',
      limit: 25,
      offset: 0,
    };
    for (const [filter, total] of [
      [undefined, 388],
      ['website-default', 28],
      ['all', 388],
      ['website-default', 28],
    ] as const) {
      const filters = filter === undefined ? {} : { release_group_status: filter };
      await expect(
        service.browse('release-group', { ...params, ...filters }, ctx),
      ).resolves.toMatchObject({ 'release-group-count': total });
    }
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });
  it.each([
    'not-a-uuid',
    '00000000-0000-0000-0000-000000000000',
    '{a74b1b7f-71a5-4011-9441-d0b5e4122711}',
  ])('rejects invalid lookup and browse MBID %s before fetch', async (mbid) => {
    fetchMock.mockResolvedValue(jsonResponse({}));
    const service = makeService();
    await expect(
      service.lookup('artist', mbid, { inc: [] }, createMockContext()),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError });
    await expect(
      service.browse(
        'release',
        { link: 'artist', linkMbid: mbid, limit: 25, offset: 0 },
        createMockContext(),
      ),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError });
    expect(fetchMock).not.toHaveBeenCalled();
  });
  it('normalizes uppercase and whitespace with arbitrary hexadecimal version/variant groups', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({}));
    await makeService().lookup(
      'artist',
      '  ABCDEF12-ABCD-0123-0123-ABCDEF123456 \n',
      { inc: [] },
      createMockContext(),
    );
    expect(fetchMock.mock.calls[0]![0]).toContain('/artist/abcdef12-abcd-0123-0123-abcdef123456?');
  });
  it.each([
    ['release', 'artist-credits+labels+media+release-groups'],
    ['release-group', 'artist-credits'],
    ['recording', 'artist-credits+isrcs'],
    ['artist', null],
    ['label', null],
    ['work', null],
  ] as const)('requests metadata includes for browse target %s', async (target, includes) => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ [`${target}-count`]: 0 }));
    await makeService().browse(
      target,
      { link: 'artist', linkMbid: 'a74b1b7f-71a5-4011-9441-d0b5e4122711', limit: 25, offset: 0 },
      createMockContext(),
    );
    const url = new URL(fetchMock.mock.calls[0]![0]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(url.origin).toBe('https://mb.test');
    expect(url.pathname).toBe(`/ws/2/${target}`);
    expect(url.searchParams.get('inc')).toBe(includes);
  });
  it('parses a JSON lookup response and sends the descriptive User-Agent', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'a74b1b7f-71a5-4011-9441-d0b5e4122711', name: 'Radiohead' }),
    );
    const ctx = createMockContext({ tenantId: 'test' });
    const result = await makeService().lookup<{ id: string; name: string }>(
      'artist',
      'a74b1b7f-71a5-4011-9441-d0b5e4122711',
      { inc: ['tags'] },
      ctx,
    );
    expect(result).toEqual({ id: 'a74b1b7f-71a5-4011-9441-d0b5e4122711', name: 'Radiohead' });
    const [url, , , options] = fetchMock.mock.calls[0]!;
    expect(url).toContain('/artist/a74b1b7f-71a5-4011-9441-d0b5e4122711');
    expect(url).toContain('inc=tags');
    expect(url).toContain('fmt=json');
    expect((options.headers as Record<string, string>)['User-Agent']).toBe(
      'musicbrainz-mcp-server/0.1.0 ( test@example.com )',
    );
  });

  it('throws ServiceUnavailable when the upstream returns an HTML error page', async () => {
    fetchMock.mockResolvedValueOnce({
      text: async () => '<!DOCTYPE html><html><body>503</body></html>',
    } as Response);
    const ctx = createMockContext({ tenantId: 'test' });
    await expect(
      makeService().lookup('artist', 'a74b1b7f-71a5-4011-9441-d0b5e4122711', { inc: [] }, ctx),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.ServiceUnavailable,
    });
  });

  it('bubbles a 404 NotFound from the fetch layer unchanged', async () => {
    fetchMock.mockRejectedValueOnce(notFound('Not Found'));
    const ctx = createMockContext({ tenantId: 'test' });
    await expect(
      makeService().lookup('artist', '11111111-1111-4111-8111-111111111111', { inc: [] }, ctx),
    ).rejects.toMatchObject({ code: JsonRpcErrorCode.NotFound });
  });

  it('serves a cached response on the second call without re-fetching', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'a74b1b7f-71a5-4011-9441-d0b5e4122711', name: 'Cached' }),
    );
    const ctx = createMockContext({ tenantId: 'test' });
    const service = makeService(3600);
    const first = await service.lookup(
      'artist',
      'a74b1b7f-71a5-4011-9441-d0b5e4122711',
      { inc: [] },
      ctx,
    );
    const second = await service.lookup(
      'artist',
      'a74b1b7f-71a5-4011-9441-d0b5e4122711',
      { inc: [] },
      ctx,
    );
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('keys the cache on the inc set (different inc → separate fetch)', async () => {
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ id: 'a74b1b7f-71a5-4011-9441-d0b5e4122711', v: 1 }))
      .mockResolvedValueOnce(jsonResponse({ id: 'a74b1b7f-71a5-4011-9441-d0b5e4122711', v: 2 }));
    const ctx = createMockContext({ tenantId: 'test' });
    const service = makeService(3600);
    await service.lookup('artist', 'a74b1b7f-71a5-4011-9441-d0b5e4122711', { inc: ['tags'] }, ctx);
    await service.lookup(
      'artist',
      'a74b1b7f-71a5-4011-9441-d0b5e4122711',
      { inc: ['genres'] },
      ctx,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('requests inc=artist-credits on the ISRC endpoint so the artist credit is populated', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({
        isrc: 'USRC17607839',
        recordings: [
          {
            id: 'rec1',
            title: 'Crazy Eyes',
            'artist-credit': [{ name: 'Daryl Hall & John Oates' }],
          },
        ],
      }),
    );
    const ctx = createMockContext({ tenantId: 'test' });
    await makeService().resolveIsrc('USRC17607839', ctx);
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toContain('/isrc/USRC17607839');
    expect(url).toContain('inc=artist-credits');
    expect(url).toContain('fmt=json');
  });

  it('builds the search path with query/limit/offset', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ count: 0, artists: [] }));
    const ctx = createMockContext({ tenantId: 'test' });
    await makeService().search('artist', 'radiohead', { limit: 10, offset: 5 }, ctx);
    const [url] = fetchMock.mock.calls[0]!;
    expect(url).toContain('/artist?');
    expect(url).toContain('query=radiohead');
    expect(url).toContain('limit=10');
    expect(url).toContain('offset=5');
  });

  it('searches series and maps pluralKey("series") to "series"', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ count: 1, series: [{ id: 's1', name: 'Tone Poet' }] }),
    );
    const ctx = createMockContext({ tenantId: 'test' });
    expect(MusicBrainzService.pluralKey('series')).toBe('series');
    const envelope = await makeService().search(
      'series',
      'Tone Poet',
      { limit: 5, offset: 0 },
      ctx,
    );
    expect(envelope.series).toEqual([{ id: 's1', name: 'Tone Poet' }]);
    const url = new URL(fetchMock.mock.calls[0]![0]);
    expect(url.pathname).toBe('/ws/2/series');
    expect(url.searchParams.get('query')).toBe('Tone Poet');
  });

  it.each([
    ['release-group', 'release-group-rels+artist-credits'],
    ['release', 'release-rels+artist-credits'],
    ['recording', 'recording-rels+artist-credits'],
    ['work', 'work-rels'],
  ] as const)('requests exact series lookup inc for %s (%s)', async (target, expectedInc) => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: '6a4b53b9-2756-4afe-93f2-306039d41910', relations: [] }),
    );
    await makeService().lookupSeries(
      '  6A4B53B9-2756-4AFE-93F2-306039D41910  ',
      target,
      createMockContext({ tenantId: 'test' }),
    );
    const url = new URL(fetchMock.mock.calls[0]![0]);
    expect(url.pathname).toBe('/ws/2/series/6a4b53b9-2756-4afe-93f2-306039d41910');
    expect(url.searchParams.get('inc')).toBe(expectedInc);
    expect(url.searchParams.get('fmt')).toBe('json');
    if (target === 'work') {
      expect(url.searchParams.get('inc')).not.toContain('artist-credits');
    }
  });

  it.each(['not-a-uuid', '00000000-0000-0000-0000-000000000000'])(
    'rejects invalid series MBID %s before fetch',
    async (mbid) => {
      fetchMock.mockResolvedValue(jsonResponse({}));
      await expect(
        makeService().lookupSeries(mbid, 'release-group', createMockContext()),
      ).rejects.toMatchObject({ code: JsonRpcErrorCode.ValidationError });
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it('caches lookupSeries per target through real key-validating storage', async () => {
    fetchMock
      .mockResolvedValueOnce(
        jsonResponse({
          id: '6a4b53b9-2756-4afe-93f2-306039d41910',
          type: 'Release group series',
          relations: [],
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          id: '6a4b53b9-2756-4afe-93f2-306039d41910',
          type: 'Release group series',
          relations: [],
        }),
      );
    const ctx = realStorageContext();
    const service = makeService(3600);
    await service.lookupSeries('6a4b53b9-2756-4afe-93f2-306039d41910', 'release-group', ctx);
    await service.lookupSeries('6a4b53b9-2756-4afe-93f2-306039d41910', 'release-group', ctx);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // Different target uses a different inc and caches separately.
    await service.lookupSeries('6a4b53b9-2756-4afe-93f2-306039d41910', 'work', ctx);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not retry a non-transient error (maxRetries=0)', async () => {
    fetchMock.mockRejectedValueOnce(new McpError(JsonRpcErrorCode.InvalidParams, 'Invalid mbid.'));
    const ctx = createMockContext({ tenantId: 'test' });
    await expect(
      makeService().lookup('artist', 'a74b1b7f-71a5-4011-9441-d0b5e4122711', { inc: [] }, ctx),
    ).rejects.toMatchObject({
      code: JsonRpcErrorCode.ValidationError,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  // Regression: the cache key is built from the WS/2 path, which carries `?`,
  // `=`, `&` (and `+` between inc tokens) plus a separator — none of which the
  // storage key allowlist permits. Caching against a real StorageService must
  // not throw a key-validation error, or every cached call fails. (The plain
  // mock context's Map-backed state skips validation and hid this.)
  it('caches a search through real key-validating storage without a key error', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ count: 1, artists: [{ id: 'a74b1b7f-71a5-4011-9441-d0b5e4122711' }] }),
    );
    const ctx = realStorageContext();
    const service = makeService(3600);
    const first = await service.search('artist', 'Radiohead', { limit: 3, offset: 0 }, ctx);
    const second = await service.search('artist', 'Radiohead', { limit: 3, offset: 0 }, ctx);
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1); // second served from cache
  });

  it('caches an inc lookup (path with + and ?) through real storage without a key error', async () => {
    fetchMock.mockResolvedValueOnce(
      jsonResponse({ id: 'a74b1b7f-71a5-4011-9441-d0b5e4122711', name: 'Radiohead' }),
    );
    const ctx = realStorageContext();
    const service = makeService(3600);
    const first = await service.lookup(
      'artist',
      'a74b1b7f-71a5-4011-9441-d0b5e4122711',
      { inc: ['release-groups', 'url-rels'] },
      ctx,
    );
    const second = await service.lookup(
      'artist',
      'a74b1b7f-71a5-4011-9441-d0b5e4122711',
      { inc: ['release-groups', 'url-rels'] },
      ctx,
    );
    expect(second).toEqual(first);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
