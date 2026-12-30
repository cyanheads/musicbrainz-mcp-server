/**
 * @fileoverview Query normalization and browse error mapping through real services and fetch.
 * @module tests/tools/query-wire.test
 */
import { z } from '@cyanheads/mcp-ts-core';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetServerConfig } from '@/config/server-config.js';
import { browseEntitiesTool } from '@/mcp-server/tools/definitions/browse-entities.tool.js';
import { lookupIdentifierTool } from '@/mcp-server/tools/definitions/lookup-identifier.tool.js';
import { searchEntitiesTool } from '@/mcp-server/tools/definitions/search-entities.tool.js';
import {
  initListenBrainzService,
  resetListenBrainzService,
} from '@/services/listenbrainz/listenbrainz-service.js';
import {
  getMusicBrainzService,
  initMusicBrainzService,
  resetMusicBrainzService,
} from '@/services/musicbrainz/musicbrainz-service.js';

let http: ReturnType<typeof createFetchMock>;
let status = 200;
let count: unknown = 200;
let releaseGroups: { id: string; title: string }[];
const parent = '1834eae1-741b-3c03-9ca5-0df3decb43ea';
const seattle = '10adc6b5-63bf-4b4e-993e-ed83b05c22fc';
beforeEach(() => {
  vi.stubEnv('MUSICBRAINZ_CACHE_TTL', '0');
  vi.stubEnv('MUSICBRAINZ_MAX_RETRIES', '0');
  resetServerConfig();
  initMusicBrainzService('0.2.0');
  status = 200;
  count = 200;
  releaseGroups = [{ id: parent, title: 'Album' }];
  http = createFetchMock([
    {
      match: () => true,
      respond: () =>
        new Response(
          JSON.stringify({
            count,
            'label-count': count,
            'release-count': count,
            'release-group-count': count,
            artists: [{ id: parent, name: 'Radiohead', score: 100 }],
            releases: [{ id: parent, title: 'Edition' }],
            'release-groups': releaseGroups,
            areas: [{ id: seattle, name: 'Seattle', score: 100, type: 'City' }],
            labels: [{ id: parent, name: 'Seattle label' }],
            recordings: [{ id: '4a7fea2e-545b-4c63-bc9a-9943cc3a29d7', title: 'Paranoid Android' }],
            works: [{ id: 'fd1aa4f2-ba26-3a05-b72d-4392c35a073c', title: 'A Day in the Life' }],
          }),
          { status, headers: { 'Content-Type': 'application/json' } },
        ),
    },
  ]);
  http.install();
});
afterEach(() => {
  http.restore();
  resetMusicBrainzService();
  resetServerConfig();
  vi.unstubAllEnvs();
});

// Wire arguments can include spellings outside the advertised schema.
const callWire = runToolContract<Parameters<typeof runToolContract>[0]>;

describe('query wire paths', () => {
  it('advertises only canonical search and identifier keys', () => {
    const search = z.toJSONSchema(searchEntitiesTool.input, { io: 'input' });
    const lookup = z.toJSONSchema(lookupIdentifierTool.input, { io: 'input' });
    expect(Object.keys(search.properties ?? {}).sort()).toEqual([
      'entityType',
      'limit',
      'listen_counts',
      'offset',
      'query',
    ]);
    expect(search.required).toEqual(['entityType', 'query']);
    expect(Object.keys(lookup.properties ?? {}).sort()).toEqual(['id_type', 'value']);
    expect(lookup.required).toEqual(['id_type', 'value']);
  });

  it('accepts case-folded keys and preserves the exact search window boundary', async () => {
    count = 500;
    const result = await callWire(searchEntitiesTool, {
      entity_type: 'artist',
      query: 'radiohead',
    });
    const notice = '499 more entities remain. Call again with offset=1 to continue paging.';
    expect(result.structuredContent).toMatchObject({
      entityType: 'artist',
      totalCount: 500,
      notice,
    });
    expect(JSON.stringify(result.content)).toContain(notice);
    expect(new URL(http.calls[0]!.request.url).pathname).toBe('/ws/2/artist');
  });

  it.each(['entity', 'type'])('accepts %s for the search entity type', async (key) => {
    const query = 'artist:radiohead';
    const result = await callWire(searchEntitiesTool, { [key]: 'artist', query });
    expect(result.structuredContent).toMatchObject({
      entityType: 'artist',
      results: [{ name: 'Radiohead' }],
    });
    const canonical = await runToolContract(searchEntitiesTool, { entityType: 'artist', query });
    expect(result.structuredContent).toEqual(canonical.structuredContent);
    expect(result.content).toEqual(canonical.content);
    expect(http.calls).toHaveLength(2);
    expect(http.calls[0]!.request.url).toBe(http.calls[1]!.request.url);
  });

  it.each([
    [{ type: 'isrc', id: ' GB-AYE-97-01274 ' }, 'isrc', 'GBAYE9701274'],
    [{ idType: 'iswc', identifier: 't0101402361' }, 'iswc', 'T-010.140.236-1'],
    [{ type: 'barcode', identifier: '075-678164125' }, 'barcode', '075678164125'],
  ] as const)(
    'normalizes aliased lookup %j just like the canonical request',
    async (args, id_type, value) => {
      const result = await callWire(lookupIdentifierTool, args);
      expect(result.structuredContent).toMatchObject({ result: { identifier: value } });
      const canonical = await runToolContract(lookupIdentifierTool, { id_type, value });
      expect(result.structuredContent).toEqual(canonical.structuredContent);
      expect(result.content).toEqual(canonical.content);
      expect(http.calls).toHaveLength(2);
      expect(http.calls[0]!.request.url).toBe(http.calls[1]!.request.url);
    },
  );

  it.each([
    [
      searchEntitiesTool,
      { entityType: 'artist', entity: 'label', query: 'x' },
      'entity is an alias of entityType',
    ],
    [searchEntitiesTool, { entity: 'artist', type: 'artist', query: 'x' }, 'entityType'],
    [searchEntitiesTool, { entity_type: 'artist', type: 'label', query: 'x' }, 'entityType'],
    [searchEntitiesTool, { entityType: 'artist', query: 'x', entities: 'label' }, 'entities'],
    [
      lookupIdentifierTool,
      { id_type: 'isrc', type: 'iswc', value: 'GBAYE9701274' },
      'type is an alias of id_type',
    ],
    [
      lookupIdentifierTool,
      { id_type: 'isrc', value: 'GBAYE9701274', id: 'GBAYE9701274' },
      'id is an alias of value',
    ],
    [
      lookupIdentifierTool,
      { type: 'isrc', id: 'GBAYE9701274', identifier: 'USVT10300001' },
      'value',
    ],
    [lookupIdentifierTool, { isrc: 'GBAYE9701274' }, 'isrc'],
  ] as const)(
    'rejects competing or unknown keys on %s for %j before I/O',
    async (tool, args, detail) => {
      const result = await callWire(tool, args);
      expect(result.structuredContent).toMatchObject({
        error: { code: -32602, data: { reason: 'invalid_arguments' } },
      });
      expect(JSON.stringify(result.structuredContent)).toContain(detail);
      expect(JSON.stringify(result.content)).toContain(detail);
      expect(http.calls).toHaveLength(0);
    },
  );

  it('counts a short area page within the window alongside both limit notices', async () => {
    count = 2000;
    const result = await runToolContract(searchEntitiesTool, {
      entityType: 'area',
      query: 'seattle',
      limit: 101,
      offset: 490,
    });
    expect(new URL(http.calls[0]!.request.url).searchParams.get('limit')).toBe('10');
    expect(result.structuredContent).toMatchObject({ totalCount: 2000 });
    for (const detail of [
      'clamped to 100',
      'page limit to 10',
      '9 more matches within the 500-match search window',
      'offset=491',
      'link.area',
    ]) {
      expect(result.structuredContent).toMatchObject({ notice: expect.stringContaining(detail) });
      expect(JSON.stringify(result.content)).toContain(detail);
    }
  });

  it('continues deep browse past the search window', async () => {
    count = 1200;
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { area: parent },
      offset: 800,
    });
    const notice = '399 more entities remain. Call again with offset=801 to continue paging.';
    expect(result.structuredContent).toMatchObject({ totalCount: 1200, notice });
    expect(JSON.stringify(result.content)).toContain(notice);
  });

  it.each(['on', 'off'])(
    'preserves the oversized-limit switch %s before the search window',
    async (setting) => {
      vi.stubEnv('MUSICBRAINZ_CLAMP_OVERSIZED_LIMITS', setting);
      // The lazy limit schema resolves once per process; emulate a fresh startup.
      vi.resetModules();
      const { searchEntitiesTool: freshTool } = await import(
        '@/mcp-server/tools/definitions/search-entities.tool.js'
      );
      const { initMusicBrainzService: initialize, resetMusicBrainzService: reset } = await import(
        '@/services/musicbrainz/musicbrainz-service.js'
      );
      initialize('0.2.0');
      const result = await runToolContract(freshTool, {
        entityType: 'artist',
        query: 'radiohead',
        offset: 490,
        limit: 101,
      });
      reset();
      if (setting === 'off') {
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_arguments' } },
        });
        expect(http.calls).toHaveLength(0);
      } else {
        expect(new URL(http.calls[0]!.request.url).searchParams.get('limit')).toBe('10');
        expect(JSON.stringify(result.content)).toContain('clamped to 100');
        expect(JSON.stringify(result.content)).toContain('page limit to 10');
      }
    },
  );
  it('preserves query bytes and deep unfiltered browse offsets', async () => {
    const query = '  artist:"A + B" AND country:GB  ';
    await runToolContract(searchEntitiesTool, {
      entityType: 'artist',
      query,
      offset: 400,
      limit: 100,
    });
    expect(new URL(http.calls[0]!.request.url).searchParams.get('query')).toBe(query);
    await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { area: parent },
      offset: 800,
    });
    expect(new URL(http.calls[1]!.request.url).searchParams.get('offset')).toBe('800');
  });
  it('leaves artist release-group browse unfiltered by release-group status by default', async () => {
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release-group',
      link: { artist: parent },
      type: 'album',
    });
    expect(result.structuredContent).toMatchObject({ type: 'album', totalCount: 200 });
    expect(result.structuredContent).not.toHaveProperty('release_group_status');
    const url = new URL(http.calls[0]!.request.url);
    expect(url.searchParams.get('inc')).toBe('artist-credits');
    expect(url.searchParams.has('release-group-status')).toBe(false);
  });
  it.each(['website-default', 'all'])('forwards artist release-group status %s', async (value) => {
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release-group',
      link: { artist: parent },
      type: 'album',
      release_group_status: value,
      offset: 2,
      limit: 1,
    });
    expect(result.structuredContent).toMatchObject({
      type: 'album',
      release_group_status: value,
      totalCount: 200,
      notice: expect.stringContaining(`release_group_status=${value}`),
    });
    expect(JSON.stringify(result.content)).toContain(`release_group_status=${value}`);
    const url = new URL(http.calls[0]!.request.url);
    expect(url.searchParams.get('release-group-status')).toBe(value);
    expect(url.searchParams.get('type')).toBe('album');
    expect(url.searchParams.get('offset')).toBe('2');
  });
  it.each([
    [0, 0, 'No release-group entities'],
    [5, 6, 'exhausted'],
  ])('reports filtered release groups at total %s and offset %s', async (total, offset, notice) => {
    count = total;
    releaseGroups = [];
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release-group',
      link: { artist: parent },
      release_group_status: 'website-default',
      offset,
    });
    expect(result.structuredContent).toMatchObject({
      totalCount: total,
      entities: [],
      release_group_status: 'website-default',
      notice: expect.stringContaining(notice),
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('Release-group status filter:** website-default');
    expect(text).toContain(notice);
    expect(text).not.toContain('continue');
  });
  it.each([
    ['release-group', 'release', 'website-default'],
    ['release', 'artist', 'all'],
    ['release-group', 'artist', 'bootleg'],
    ['release-group', 'artist', ''],
  ] as const)('rejects release-group status for %s by %s with %j', async (target, link, value) => {
    const result = await runToolContract(browseEntitiesTool, {
      target_type: target,
      link: { [link]: parent },
      release_group_status: value,
    });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: 'invalid_filter' } },
    });
    expect(JSON.stringify(result.content)).toContain('website-default');
    expect(http.calls).toHaveLength(0);
  });
  it.each([
    ['   ', 0, 'blank_query'],
    ['area:seattle', 500, 'search_window_exceeded'],
  ])('rejects area search query %j at offset %s with %s', async (query, offset, reason) => {
    const result = await runToolContract(searchEntitiesTool, { entityType: 'area', query, offset });
    expect(result.structuredContent).toMatchObject({ error: { data: { reason } } });
    expect(JSON.stringify(result.content)).toContain('Recovery:');
    expect(http.calls).toHaveLength(0);
  });
  it('reuses the area from search as a label browse parent', async () => {
    const search = await runToolContract(searchEntitiesTool, {
      entityType: 'area',
      query: 'area:seattle',
    });
    expect(search.structuredContent).toMatchObject({
      results: [{ mbid: seattle, name: 'Seattle', score: 100, type: 'City' }],
    });
    const results = (search.structuredContent as { results: { mbid: string }[] }).results;
    const browse = await runToolContract(browseEntitiesTool, {
      target_type: 'label',
      link: { area: results[0]!.mbid },
    });
    expect(browse.structuredContent).toMatchObject({
      linkType: 'area',
      linkMbid: seattle,
      entities: [{ mbid: parent, name: 'Seattle label' }],
    });
    expect(JSON.stringify(browse.content)).toContain('Seattle label');
    const [searchUrl, browseUrl] = http.calls.map(({ request }) => new URL(request.url));
    expect(searchUrl?.pathname).toBe('/ws/2/area');
    expect(searchUrl?.searchParams.get('query')).toBe('area:seattle');
    expect(browseUrl?.pathname).toBe('/ws/2/label');
    expect(browseUrl?.searchParams.get('area')).toBe(seattle);
  });
  it.each([0, 400, 490, 499])('respects search window at offset %s', async (offset) => {
    count = 2000;
    const result = await runToolContract(searchEntitiesTool, {
      entityType: 'artist',
      query: ' radiohead ',
      offset,
      limit: 100,
    });
    const limit = Math.min(100, 500 - offset);
    expect(new URL(http.calls[0]!.request.url).searchParams.get('limit')).toBe(String(limit));
    expect(result.structuredContent).toMatchObject({ totalCount: 2000 });
    const text = JSON.stringify(result.content);
    if (offset === 499) {
      expect(text).toContain('500');
      expect(text).not.toContain('offset=500');
    }
    if (offset >= 490) expect(text).toContain('search window');
  });
  it.each([500, 501, 1000])('rejects search offset %s locally with recovery', async (offset) => {
    const result = await runToolContract(searchEntitiesTool, {
      entityType: 'artist',
      query: 'radiohead',
      offset,
    });
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'search_window_exceeded',
          recovery: { hint: expect.stringContaining('musicbrainz_browse_entities') },
        },
      },
    });
    expect(JSON.stringify(result.content)).toContain('musicbrainz_browse_entities');
    expect(http.calls).toHaveLength(0);
  });
  it('normalizes and echoes filters on every continuation', async () => {
    for (const offset of [0, 1, 200, 201]) {
      const result = await runToolContract(browseEntitiesTool, {
        target_type: 'release',
        link: { track_artist: parent },
        type: ' Album | Live ',
        status: ' OFFICIAL | Bootleg ',
        offset,
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).toMatchObject({
        type: 'album|live',
        status: 'official|bootleg',
        totalCount: 200,
      });
      const text = JSON.stringify(result.content);
      expect(text).toContain('album|live');
      expect(text).toContain('official|bootleg');
      const url = new URL(http.calls.at(-1)!.request.url);
      expect(url.searchParams.get('track_artist')).toBe(parent);
      expect(url.searchParams.get('type')).toBe('album|live');
      expect(url.searchParams.get('status')).toBe('official|bootleg');
      if (offset === 0) expect(text).toContain('offset=1');
      if (offset >= 200) expect(text).not.toContain('No release');
    }
  });
  it.each([
    ['release', 'area', 'type', 'album'],
    ['release', 'area', 'status', 'official'],
    ['release', 'release-group', 'type', 'album'],
    ['release-group', 'release', 'type', 'album'],
    ['recording', 'artist', 'status', 'official'],
    ['release', 'artist', 'type', 'album||live'],
    ['release', 'artist', 'type', 'unknown'],
    ['release', 'artist', 'status', 'offical'],
  ] as const)(
    'rejects ignored or malformed %s by %s %s=%s',
    async (target_type, link, field, value) => {
      const result = await runToolContract(browseEntitiesTool, {
        target_type,
        link: { [link]: parent },
        [field]: value,
      });
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_filter' } },
      });
      expect(JSON.stringify(result.content)).toContain('Recovery:');
      expect(JSON.stringify(result.content)).not.toContain('Malformed');
      expect(http.calls).toHaveLength(0);
    },
  );
  it('provides truthful area discovery recovery', async () => {
    status = 404;
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'label',
      link: { area: parent },
    });
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'entity_not_found',
          recovery: { hint: expect.stringContaining('entityType=area') },
        },
      },
    });
    expect(JSON.stringify(result.content)).toContain('entityType=area');
  });
  it.each([
    [
      'type',
      'album|single|ep|broadcast|other|audio drama|audiobook|compilation|demo|dj-mix|field recording|interview|live|mixtape/street|remix|soundtrack|spokenword',
    ],
    ['status', 'official|promotion|bootleg|pseudo-release|withdrawn|cancelled'],
  ])('encodes every canonical %s token without changing pipe semantics', async (field, value) => {
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { artist: parent },
      [field]: value,
    });
    expect(result.isError).not.toBe(true);
    expect(new URL(http.calls[0]!.request.url).searchParams.get(field)).toBe(value);
    expect(result.structuredContent).toHaveProperty(field, value);
    expect(JSON.stringify(result.content)).toContain(value);
  });
  it.each([
    ['release-group', 'artist', 'type', 'album|live'],
    ['release', 'artist', 'type', 'album'],
    ['release', 'label', 'type', 'album'],
    ['release', 'recording', 'type', 'album'],
    ['release', 'track_artist', 'type', 'album'],
    ['release', 'artist', 'status', 'official'],
    ['release', 'label', 'status', 'official'],
    ['release', 'recording', 'status', 'official'],
    ['release', 'release-group', 'status', 'official'],
    ['release', 'track_artist', 'status', 'official'],
  ] as const)('forwards supported %s by %s %s', async (target_type, link, field, value) => {
    // The fixture only includes release totals; release-group uses its own zero-result envelope.
    if (target_type === 'release-group') {
      http.restore();
      http = createFetchMock([
        {
          match: () => true,
          respond: () => Response.json({ 'release-group-count': 0, 'release-groups': [] }),
        },
      ]);
      http.install();
    }
    const result = await runToolContract(browseEntitiesTool, {
      target_type,
      link: { [link]: parent },
      [field]: value,
    });
    expect(result.isError).not.toBe(true);
    expect(new URL(http.calls[0]!.request.url).searchParams.get(field)).toBe(value);
    expect(result.structuredContent).toHaveProperty(field, value);
    if (target_type === 'release-group') {
      expect(result.structuredContent).toMatchObject({ totalCount: 0, entities: [] });
      expect(JSON.stringify(result.content)).toContain('No release-group');
    }
  });
  it.each(['', '   ', '\t\n'])(
    'ignores empty optional filters %j even on unsupported pairs',
    async (value) => {
      const result = await runToolContract(browseEntitiesTool, {
        target_type: 'release',
        link: { area: parent },
        type: value,
        status: value,
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent).not.toHaveProperty('type');
      expect(result.structuredContent).not.toHaveProperty('status');
      const url = new URL(http.calls[0]!.request.url);
      expect(url.searchParams.has('type')).toBe(false);
      expect(url.searchParams.has('status')).toBe(false);
    },
  );
  it.each(['artist', 'release-group', 'recording', 'work', 'label'] as const)(
    'rejects track_artist for %s before fetching',
    async (target_type) => {
      const result = await runToolContract(browseEntitiesTool, {
        target_type,
        link: { track_artist: parent },
      });
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_link' } },
      });
      expect(http.calls).toHaveLength(0);
    },
  );
  it.each([400, 404])('maps track_artist HTTP %s as an artist parent error', async (code) => {
    status = code;
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { track_artist: parent },
    });
    expect(result.structuredContent).toMatchObject({
      error: { data: { reason: code === 400 ? 'invalid_link' : 'entity_not_found' } },
    });
    expect(JSON.stringify(result.content)).toContain('musicbrainz_get_artist');
  });
  describe.each(['search', 'browse'] as const)('%s upstream totals', (mode) => {
    it('does not cache malformed totals and accepts a corrected next response', async () => {
      vi.stubEnv('MUSICBRAINZ_CACHE_TTL', '3600');
      resetServerConfig();
      initMusicBrainzService('0.2.0');
      const service = getMusicBrainzService();
      const ctx = createMockContext();
      const query = () =>
        mode === 'search'
          ? service.search('artist', 'radiohead', { limit: 25, offset: 2 }, ctx)
          : service.browse(
              'release',
              { link: 'label', linkMbid: parent, limit: 25, offset: 2 },
              ctx,
            );
      count = undefined;
      await expect(query()).rejects.toMatchObject({
        code: -32000,
        data: { reason: 'musicbrainz_malformed_response' },
      });
      expect(http.calls).toHaveLength(1);
      count = 200;
      await expect(query()).resolves.toMatchObject({
        [mode === 'search' ? 'count' : 'release-count']: 200,
      });
      expect(http.calls).toHaveLength(2);
      await expect(query()).resolves.toMatchObject({
        [mode === 'search' ? 'count' : 'release-count']: 200,
      });
      expect(http.calls).toHaveLength(2);
    });
    it.each([undefined, null, '200', -1, 1.5])(
      'rejects malformed count %s as upstream data',
      async (value) => {
        count = value;
        const result =
          mode === 'search'
            ? await runToolContract(searchEntitiesTool, {
                entityType: 'artist',
                query: 'radiohead',
                offset: 2,
              })
            : await runToolContract(browseEntitiesTool, {
                target_type: 'release',
                link: { label: parent },
                offset: 2,
              });
        expect(result.isError).toBe(true);
        expect(result.structuredContent).toMatchObject({
          error: {
            code: -32000,
            data: {
              reason: 'musicbrainz_malformed_response',
              recovery: { hint: 'Retry this query later; MusicBrainz returned an invalid total.' },
            },
          },
        });
        expect(result.structuredContent).not.toHaveProperty('totalCount');
        expect(JSON.stringify(result.content)).toContain('nonnegative integer');
        expect(JSON.stringify(result.content)).toContain(
          'Recovery: Retry this query later; MusicBrainz returned an invalid total.',
        );
        expect(http.calls).toHaveLength(1);
      },
    );
  });
  it.each([
    ['isrc', ' GB-AYE-97-01274 ', 'GBAYE9701274', 'recordings'],
    ['iswc', ' t0101402361 ', 'T-010.140.236-1', 'works'],
  ] as const)(
    'normalizes %s before the actual service request',
    async (id_type, value, identifier, kind) => {
      const result = await runToolContract(lookupIdentifierTool, { id_type, value });
      expect(result.structuredContent).toMatchObject({ result: { identifier, kind } });
      expect(JSON.stringify(result.content)).toContain(identifier);
      expect(http.calls).toHaveLength(1);
      expect(new URL(http.calls[0]!.request.url).pathname).toBe(`/ws/2/${id_type}/${identifier}`);
    },
  );
  it('advertises identifier examples without a rejecting schema pattern', () => {
    const field = z.toJSONSchema(lookupIdentifierTool.input).properties?.value;
    expect(field).toMatchObject({
      examples: expect.arrayContaining(['T-010.140.236-1', 'GB-AYE-97-01274']),
    });
    expect(field).not.toHaveProperty('pattern');
    expect(
      lookupIdentifierTool.input.safeParse({ id_type: 'iswc', value: 'malformed' }).success,
    ).toBe(true);
  });
  it.each([400, 404, 503])('keeps supported browse pair HTTP %s truthful', async (code) => {
    status = code;
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'label',
      link: { release: parent },
    });
    expect(result.isError).toBe(true);
    const error = (
      result.structuredContent as { error: { code: number; data?: { reason?: string } } }
    ).error;
    expect(error.code).toBe(code === 400 ? -32007 : code === 404 ? -32001 : -32000);
    expect(error.data?.reason).toBe(
      code === 400 ? 'invalid_link' : code === 404 ? 'entity_not_found' : undefined,
    );
    expect(JSON.stringify(result.content)).not.toContain('Malformed');
    expect(http.calls).toHaveLength(1);
  });
  it.each(['search', 'browse'] as const)(
    'clamps %s before actual request and preserves continuation',
    async (mode) => {
      const result =
        mode === 'search'
          ? await runToolContract(searchEntitiesTool, {
              entityType: 'artist',
              query: 'radiohead',
              limit: 101,
              offset: 2,
            })
          : await runToolContract(browseEntitiesTool, {
              target_type: 'release',
              link: { label: parent },
              limit: 101,
              offset: 2,
            });
      expect(http.calls).toHaveLength(1);
      expect(new URL(http.calls[0]!.request.url).searchParams.get('limit')).toBe('100');
      expect(result.structuredContent).toMatchObject({
        notice: expect.stringContaining('offset=3'),
      });
      expect(JSON.stringify(result.content)).toContain('Requested limit 101 was clamped to 100.');
    },
  );
});

describe('series and listen_counts wire paths', () => {
  const SERIES_MBID = '6a4b53b9-2756-4afe-93f2-306039d41910';
  const WORK_SERIES_MBID = '5105fa76-1037-4aab-86bb-82565b585242';
  const RG1 = '11111111-1111-4111-8111-111111111111';
  const RG2 = '22222222-2222-4222-8222-222222222222';
  const RG3 = '33333333-3333-4333-8333-333333333333';
  const RG4 = '44444444-4444-4444-8444-444444444444';
  const W1 = '80de0552-535a-442c-9c2b-fecdefaa31e4';
  const REC1 = '4a7fea2e-545b-4c63-bc9a-9943cc3a29d7';

  let wireHttp: ReturnType<typeof createFetchMock> | undefined;

  beforeEach(() => {
    vi.stubEnv('MUSICBRAINZ_BASE_URL', 'https://mb.wire/ws/2');
    vi.stubEnv('LISTENBRAINZ_BASE_URL', 'https://lb.wire/1');
    vi.stubEnv('MUSICBRAINZ_RATE_LIMIT_RPS', '50');
    vi.stubEnv('MUSICBRAINZ_CACHE_TTL', '3600');
    vi.stubEnv('MUSICBRAINZ_MAX_RETRIES', '0');
    resetServerConfig();
    initMusicBrainzService('0.5.0');
    initListenBrainzService('0.5.0');
  });

  afterEach(() => {
    wireHttp?.restore();
    wireHttp = undefined;
    resetListenBrainzService();
    resetMusicBrainzService();
    resetServerConfig();
    vi.unstubAllEnvs();
  });

  it('caches series lookup across pages (0 extra MB fetches) and enriches only the sliced page via ListenBrainz', async () => {
    const lbBatches: string[][] = [];
    const mbPaths: string[] = [];
    wireHttp = createFetchMock([
      {
        match: (req) => req.url.startsWith('https://mb.wire/ws/2/series/'),
        respond: (req) => {
          const url = new URL(req.url);
          mbPaths.push(`${url.pathname}?inc=${url.searchParams.get('inc')}`);
          return Response.json({
            id: SERIES_MBID,
            type: 'Release group series',
            relations: [
              {
                type: 'part of',
                'target-type': 'release_group',
                direction: 'backward',
                'ordering-key': 3,
                'attribute-values': { number: '3' },
                release_group: { id: RG3, title: 'Third' },
              },
              {
                type: 'part of',
                'target-type': 'release_group',
                direction: 'backward',
                'ordering-key': 1,
                'attribute-values': { number: '1' },
                release_group: {
                  id: RG1,
                  title: "What's Going On",
                  'artist-credit': [
                    { name: 'Marvin Gaye', artist: { id: parent, name: 'Marvin Gaye' } },
                  ],
                },
              },
              {
                type: 'part of',
                'target-type': 'release_group',
                direction: 'backward',
                'ordering-key': 4,
                'attribute-values': { number: '4' },
                release_group: { id: RG4, title: 'Fourth' },
              },
              {
                type: 'part of',
                'target-type': 'release_group',
                direction: 'backward',
                'ordering-key': 2,
                'attribute-values': { number: '2' },
                release_group: { id: RG2, title: 'Second' },
              },
            ],
          });
        },
      },
      {
        match: (req) => req.url === 'https://lb.wire/1/popularity/release-group',
        respond: async (req) => {
          const body = (await req.json()) as { release_group_mbids: string[] };
          lbBatches.push(body.release_group_mbids);
          return Response.json(
            body.release_group_mbids.map((release_group_mbid, idx) => ({
              release_group_mbid,
              total_listen_count: (idx + 1) * 1000,
              total_user_count: (idx + 1) * 100,
            })),
          );
        },
      },
    ]);
    wireHttp.install();

    const sharedCtx = createMockContext({ tenantId: 'wire', errors: browseEntitiesTool.errors });
    const page1 = await browseEntitiesTool.handler(
      browseEntitiesTool.input.parse({
        target_type: 'release-group',
        link: { series: SERIES_MBID },
        limit: 2,
        offset: 0,
        listen_counts: true,
      }),
      sharedCtx,
    );
    expect(page1.entities).toMatchObject([
      {
        mbid: RG1,
        name: "What's Going On",
        seriesNumber: '1',
        listenCount: 1000,
        listenerCount: 100,
      },
      { mbid: RG2, name: 'Second', seriesNumber: '2', listenCount: 2000, listenerCount: 200 },
    ]);
    const page1Text = browseEntitiesTool.format!(page1)
      .map((b) => (b.type === 'text' ? b.text : ''))
      .join('\n');
    expect(page1Text).toContain('Series number: 1');
    expect(page1Text).toContain('Listens: 1000 · Listeners: 100');

    // Page 2 shares ctx.state → 0 extra MusicBrainz requests; ListenBrainz only fetches [RG3, RG4]!
    const page2 = await browseEntitiesTool.handler(
      browseEntitiesTool.input.parse({
        target_type: 'release-group',
        link: { series: SERIES_MBID },
        limit: 2,
        offset: 2,
        listen_counts: true,
      }),
      sharedCtx,
    );
    expect(page2.entities).toMatchObject([
      { mbid: RG3, name: 'Third', seriesNumber: '3', listenCount: 1000, listenerCount: 100 },
      { mbid: RG4, name: 'Fourth', seriesNumber: '4', listenCount: 2000, listenerCount: 200 },
    ]);
    expect(mbPaths).toEqual([`/ws/2/series/${SERIES_MBID}?inc=release-group-rels+artist-credits`]);
    expect(lbBatches).toEqual([
      [RG1, RG2],
      [RG3, RG4],
    ]);
  });

  it('requests work-rels without artist-credits for work series and reads forward direction live', async () => {
    wireHttp = createFetchMock([
      {
        match: (req) => req.url.startsWith(`https://mb.wire/ws/2/series/${WORK_SERIES_MBID}`),
        respond: () =>
          Response.json({
            id: WORK_SERIES_MBID,
            type: 'Work series',
            relations: [
              {
                type: 'part of',
                'target-type': 'work',
                direction: 'forward',
                'ordering-key': 1,
                'attribute-values': { number: '1' },
                work: { id: W1, title: 'happy? part 1. The LOUDEST', type: 'Song' },
              },
            ],
          }),
      },
    ]);
    wireHttp.install();

    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'work',
      link: { series: WORK_SERIES_MBID },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      totalCount: 1,
      entities: [{ mbid: W1, name: 'happy? part 1. The LOUDEST', seriesNumber: '1' }],
    });
    const url = new URL(wireHttp.calls[0]!.request.url);
    expect(url.searchParams.get('inc')).toBe('work-rels');
  });

  it('wires search_entities with listen_counts=true through real MB + LB services and degrades on LB 500', async () => {
    let lbFail = false;
    wireHttp = createFetchMock([
      {
        match: (req) => req.url.startsWith('https://mb.wire/ws/2/recording'),
        respond: () =>
          Response.json({
            count: 50,
            recordings: [{ id: REC1, title: 'Karma Police', score: 100 }],
          }),
      },
      {
        match: (req) => req.url === 'https://lb.wire/1/popularity/recording',
        respond: () =>
          lbFail
            ? new Response('Upstream error', { status: 500 })
            : Response.json([
                { recording_mbid: REC1, total_listen_count: 1948188, total_user_count: 215277 },
              ]),
      },
    ]);
    wireHttp.install();

    const ok = await runToolContract(searchEntitiesTool, {
      entityType: 'recording',
      query: 'recording:"Karma Police"',
      limit: 5,
      listen_counts: true,
    });
    expect(ok.isError).not.toBe(true);
    expect(ok.structuredContent).toMatchObject({
      results: [{ mbid: REC1, name: 'Karma Police', listenCount: 1948188, listenerCount: 215277 }],
      notice: expect.stringContaining('Listen counts apply only to the 1 row on this page'),
    });
    expect(JSON.stringify(ok.content)).toContain('**Listens:** 1948188 | **Listeners:** 215277');
    expect(wireHttp.calls).toHaveLength(2);

    // Degrade gracefully when ListenBrainz fails on a fresh context.
    lbFail = true;
    const degraded = await runToolContract(searchEntitiesTool, {
      entityType: 'recording',
      query: 'recording:"Karma Police"',
      limit: 5,
      listen_counts: true,
    });
    expect(degraded.isError).not.toBe(true);
    expect(degraded.structuredContent).toMatchObject({
      results: [{ mbid: REC1, name: 'Karma Police' }],
      notice: expect.stringContaining('ListenBrainz listen counts were unavailable'),
    });
    expect((degraded.structuredContent as { results: object[] }).results[0]).not.toHaveProperty(
      'listenCount',
    );
  });
});
