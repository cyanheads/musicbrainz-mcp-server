/**
 * @fileoverview External URL lookups through the tool, service cache and HTTP boundary.
 * @module tests/tools/lookup-url.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { logger } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetServerConfig } from '@/config/server-config.js';
import { lookupIdentifierTool as tool } from '@/mcp-server/tools/definitions/lookup-identifier.tool.js';
import {
  initMusicBrainzService,
  resetMusicBrainzService,
} from '@/services/musicbrainz/musicbrainz-service.js';
import { canonicalUrl } from '@/services/musicbrainz/url-identifier.js';

const call = runToolContract<Parameters<typeof runToolContract>[0]>;
const track = 'open.spotify.com/track/7c378mlmubSu7NGkLFa4sN';
const artist = 'open.spotify.com/artist/4Z8W4fKeB5YxbusRsdQVPb';
const album = 'open.spotify.com/album/6dVIqQ8qmQ5GBnJ9shOYGE';
const spotifyArtistFixture = {
  resource: `https://${artist}`,
  id: '6e039c97-4476-4ddc-ab54-d226e8db5fb4',
  relations: [
    {
      'target-type': 'artist',
      'source-credit': '',
      'attribute-ids': {},
      'attribute-values': {},
      direction: 'backward',
      begin: null,
      type: 'free streaming',
      attributes: [],
      ended: false,
      'target-credit': '',
      'type-id': '769085a1-c2f7-4c24-a532-2375a77693bd',
      end: null,
      artist: {
        'sort-name': 'Radiohead',
        'type-id': 'e431f5f6-b5d2-343d-8b36-72607fffb74b',
        type: 'Group',
        country: 'GB',
        name: 'Radiohead',
        id: 'a74b1b7f-71a5-4011-9441-d0b5e4122711',
        disambiguation: '',
      },
    },
  ],
};
const spotifyAlbumFixture = {
  relations: [
    {
      'type-id': '08445ccf-7b99-4438-9f9a-fb9ac18099ee',
      'attribute-values': {},
      end: null,
      'target-type': 'release',
      direction: 'backward',
      'target-credit': '',
      'source-credit': '',
      ended: false,
      release: {
        title: 'OK Computer',
        barcode: '634904078164',
        'release-events': [
          {
            area: {
              'sort-name': '[Worldwide]',
              'iso-3166-1-codes': ['XW'],
              type: null,
              id: '525d4e18-3d00-31b9-a58b-a146a916de8f',
              'type-id': null,
              disambiguation: '',
              name: '[Worldwide]',
            },
            date: '2016-04-01',
          },
        ],
        'packaging-id': null,
        date: '2016-04-01',
        packaging: null,
        id: '30702389-5c67-4438-9ea0-2351c8de0f1d',
        quality: 'normal',
        country: 'XW',
        status: null,
        'status-id': null,
        disambiguation: '',
        'text-representation': { language: 'eng', script: 'Latn' },
      },
      begin: null,
      attributes: [],
      type: 'free streaming',
      'attribute-ids': {},
    },
  ],
  id: '6816d06b-ebb4-4c1a-a2c3-912b79a9fa9c',
  resource: `https://${album}`,
};
const value = 'https://example.org/private-marker?key=private-marker';
const input = { id_type: 'url', value } as const;
const id = '4a7fea2e-545b-4c63-bc9a-9943cc3a29d7';
const recording = {
  'target-type': 'recording',
  type: 'free streaming',
  recording: { id, title: 'Airbag' },
};
let http: ReturnType<typeof createFetchMock>;
let response: () => Response;

beforeEach(() => {
  vi.stubEnv('MUSICBRAINZ_BASE_URL', 'https://mb.test/ws/2');
  vi.stubEnv('MUSICBRAINZ_RATE_LIMIT_RPS', '50');
  vi.stubEnv('MUSICBRAINZ_CACHE_TTL', '60');
  vi.stubEnv('MUSICBRAINZ_MAX_RETRIES', '0');
  resetServerConfig();
  initMusicBrainzService('0.0.0-test');
  response = () => Response.json({ relations: [recording] });
  http = createFetchMock([
    {
      match: (request) => new URL(request.url).origin === 'https://mb.test',
      respond: () => response(),
    },
  ]);
  http.install();
});

afterEach(() => {
  http.restore();
  resetMusicBrainzService();
  resetServerConfig();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

it('keeps exact identifier cache hits on the same context', async () => {
  response = () => Response.json({ recordings: [recording.recording] });
  const ctx = createMockContext({ errors: tool.errors });
  for (const code of ['GB-AYE-97-01274', 'gbaye9701274']) {
    const out = await tool.handler({ id_type: 'isrc', value: code }, ctx);
    expect(out.result).toMatchObject({
      kind: 'recordings',
      recordings: [{ mbid: id, title: 'Airbag' }],
    });
  }
  expect(http.calls.map((c) => c.request.url)).toEqual([
    'https://mb.test/ws/2/isrc/GBAYE9701274?inc=artist-credits&fmt=json',
  ]);
});

it('resolves aliases to ordered targets on both surfaces, retaining repeated links', async () => {
  const rows = [
    ['artist', 'a74b1b7f-71a5-4011-9441-d0b5e4122711', 'Radiohead', 'wikidata'],
    ['work', '41c94a08-a551-3c86-bb17-d9a52e3a618b', 'Bohemian Rhapsody', 'wikidata'],
    ['label', 'a0fb31fd-1faa-42fd-9bbe-7da22b83a42e', 'Planet E', 'discogs'],
    ['release-group', 'b1392450-e666-3926-a536-22c65f834433', 'OK Computer', 'discogs'],
    ['area', '489ce91b-6658-3307-9877-795b68554c98', 'United States', 'wikidata'],
    ['release', '1834eae1-741b-3c03-9ca5-0df3decb43ea', 'OK Computer', 'discogs'],
    ['recording', id, 'Airbag', 'free streaming'],
    ['recording', id, 'Airbag', 'purchase for download'],
  ] as const;
  response = () =>
    Response.json({
      relations: [
        { 'target-type': 'instrument', type: 'wikidata' },
        ...rows.map(([entity, mbid, name, type]) => {
          const key = entity.replace('-', '_');
          return {
            'target-type': key,
            type,
            [key]: {
              id: mbid,
              ...(['artist', 'area', 'label'].includes(entity) ? { name } : { title: name }),
            },
          };
        }),
      ],
    });
  const out = await call(tool, { type: 'url', identifier: value });
  expect(http.calls).toHaveLength(1);
  expect(out.structuredContent).toEqual({
    result: {
      kind: 'links',
      identifier: value,
      entities: rows.map(([entityType, mbid, name, relationshipType]) => ({
        entityType,
        mbid,
        name,
        relationshipType,
      })),
    },
  });
  const text = out.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
  expect(text).toContain(value);
  expect(text).toContain('links');
  const lines = text.split('\n').filter((line) => line.startsWith('- '));
  expect(lines).toHaveLength(rows.length);
  rows.forEach((row, i) => {
    for (const field of row) expect(lines[i]).toContain(field);
  });
});

it.each([
  [`http://${track}?si=one`, `https://${track}`],
  [`https://${track}?x=%2f+%20&si=abc&x=a=b&si=#frag`, `https://${track}?x=%2f+%20&x=a=b#frag`],
  [`https://${artist}?si=xyz`, `https://${artist}`],
  [`http://${album}?si=xyz`, `https://${album}`],
  [`https://open.spotify.com/intl-es/track/7c378mlmubSu7NGkLFa4sN?si=xyz`, `https://${track}`],
  [`http://open.spotify.com/intl-de/album/6dVIqQ8qmQ5GBnJ9shOYGE?si=xyz`, `https://${album}`],
  [
    `  http://OPEN.SPOTIFY.COM/intl-pt-br/artist/4Z8W4fKeB5YxbusRsdQVPb?x=%2f+%20&si=abc&y=1#frag \r\n`,
    `https://${artist}?x=%2f+%20&y=1#frag`,
  ],
  [
    `https://open.spotify.com/intl-zh-hant/track/7c378mlmubSu7NGkLFa4sN?si=a&si=b#end`,
    `https://${track}#end`,
  ],
  [`https://open.spotify.com/intl-es-419/album/6dVIqQ8qmQ5GBnJ9shOYGE?si=one`, `https://${album}`],
  [`https://open.spotify.com/INTL-es/track/7c378mlmubSu7NGkLFa4sN`, `https://${track}`],
  [`https://open.spotify.com/Intl-zh-Hant/artist/4Z8W4fKeB5YxbusRsdQVPb`, `https://${artist}`],
  [`https://${track}?`, `https://${track}?`],
  [
    'http://www.discogs.com/release/1348271-Radiohead-OK-Computer?si=a#one',
    'https://www.discogs.com/release/1348271?si=a#one',
  ],
  [
    '\thttp://www.discogs.com/release/1348271-Radiohead-OK-Computer \n',
    'https://www.discogs.com/release/1348271',
  ],
  ['https://www.discogs.com/master/21491-OK', 'https://www.discogs.com/master/21491'],
  ['http://www.discogs.com/master/21491', 'https://www.discogs.com/master/21491'],
  ['http://WWW.DISCOGS.COM/release/1348271', 'https://www.discogs.com/release/1348271'],
  ['http://www.wikidata.org/wiki/Q187745?si=abc', 'https://www.wikidata.org/wiki/Q187745?si=abc'],
  [' http://WWW.WIKIDATA.ORG/wiki/Q44190\r\n', 'https://www.wikidata.org/wiki/Q44190'],
  [
    '  https://www.example.org/path?a=1&b=%20#top \t\n',
    'https://www.example.org/path?a=1&b=%20#top',
  ],
  ...[
    'http://EXAMPLE.org:80/../%2F/path?a=1&b=%23+%20#there',
    'http://open.spotify.com.evil.test/track/7c378mlmubSu7NGkLFa4sN?si=a',
    'http://open.spotify.com.evil.test/intl-es/artist/4Z8W4fKeB5YxbusRsdQVPb?si=a',
    'http://open.spotify.com/track/bad?si=a',
    'https://open.spotify.com/track/7c378mlmubSu7NGkLFa4s?si=a',
    'https://open.spotify.com/track/7c378mlmubSu7NGkLFa4sNX?si=a',
    `http://${track}/extra?si=a`,
    `https://open.spotify.com/intl-es/artist/4Z8W4fKeB5YxbusRsdQVPb/discography?si=a`,
    'https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc',
    'https://open.spotify.com/intl-es/playlist/37i9dQZF1DXcBWIGoYBM5M?si=abc',
    'https://open.spotify.com/intl-/track/7c378mlmubSu7NGkLFa4sN?si=a',
    'https://open.spotify.com/intl-123/track/7c378mlmubSu7NGkLFa4sN?si=a',
    'https://open.spotify.com/intl-es-/track/7c378mlmubSu7NGkLFa4sN?si=a',
    'https://open.spotify.com/intl-es/intl-de/track/7c378mlmubSu7NGkLFa4sN?si=a',
    'https://open.spotify.com/TRACK/7c378mlmubSu7NGkLFa4sN?si=a',
    'https://open.spotify.com/intl-es/Album/6dVIqQ8qmQ5GBnJ9shOYGE?si=a',
    'https://open.spotify.com/ARTIST/4Z8W4fKeB5YxbusRsdQVPb?si=a',
    'http://www.discogs.com/release/12-slug/extra',
    'http://www.discogs.com/master/123abc',
    'http://www.discogs.com/artist/3840-Radiohead',
    'http://www.wikidata.org/wiki/Q0',
    'http://www.wikidata.org/wiki/Q187745A',
    'http://www.wikidata.org/wiki/../wiki/Q187745',
    'https://www.example.org',
  ].map((url) => [url, url] as const),
] as const)('sends %s as one resource parameter', async (raw, identifier) => {
  const out = await call(tool, { type: 'url', id: raw });
  expect(http.calls).toHaveLength(1);
  const request = http.calls[0]!.request;
  expect(request.method).toBe('GET');
  const url = new URL(request.url);
  expect(url.origin + url.pathname).toBe('https://mb.test/ws/2/url');
  expect([...url.searchParams]).toEqual([
    ['resource', identifier],
    [
      'inc',
      'artist-rels+label-rels+recording-rels+release-rels+release-group-rels+work-rels+area-rels',
    ],
    ['fmt', 'json'],
  ]);
  expect(out.structuredContent).toMatchObject({ result: { identifier } });
  expect(JSON.stringify(out.content)).toContain(identifier);
});

it.each([
  'not a URL',
  'ftp://example.org',
  ' ftp://example.org',
  'https:/bad',
  'https:///bad',
  'https://a b',
  ' https://a b',
  'https://a/b c',
  'https://x/%gg',
  ' https://x/%gg',
  'https://x:bad',
  'https://user@a',
  ' https://user@a',
  '\thttps://x:y@a',
  'https://x:y@a',
  'https://@a',
  'https://x\\y',
  'https://x/\na',
  ' https://x/\r\na',
  'https://example.org/\ud800',
  '\x00https://example.org',
])('rejects %s before I/O', async (raw) => {
  const out = await call(tool, { ...input, value: `${raw}/private-marker\n` });
  expect(http.calls).toHaveLength(0);
  expect(out.structuredContent).toMatchObject({
    error: {
      data: { reason: 'invalid_identifier', recovery: { hint: expect.stringContaining('HTTP') } },
    },
  });
  expect(JSON.stringify(out.content)).toContain('invalid_identifier');
  expect(JSON.stringify(out)).not.toContain('private-marker');
});

it.each(['   ', '\t\n', '\r\n'])('rejects whitespace-only URL %j before I/O', async (raw) => {
  const out = await call(tool, { id_type: 'url', value: raw });
  expect(http.calls).toHaveLength(0);
  expect(out.structuredContent).toMatchObject({
    error: {
      data: { reason: 'invalid_identifier', recovery: { hint: expect.stringContaining('HTTP') } },
    },
  });
  expect(JSON.stringify(out.content)).toContain('invalid_identifier');
});

it('resolves padded localized Spotify artist share URL using live Radiohead fixture', async () => {
  response = () => Response.json(spotifyArtistFixture);
  const out = await call(tool, {
    id_type: 'url',
    value: `  http://OPEN.SPOTIFY.COM/intl-pt-br/artist/4Z8W4fKeB5YxbusRsdQVPb?si=xyz \r\n`,
  });
  expect(http.calls).toHaveLength(1);
  expect(new URL(http.calls[0]!.request.url).searchParams.get('resource')).toBe(
    `https://${artist}`,
  );
  expect(out.structuredContent).toEqual({
    result: {
      kind: 'links',
      identifier: `https://${artist}`,
      entities: [
        {
          entityType: 'artist',
          mbid: 'a74b1b7f-71a5-4011-9441-d0b5e4122711',
          name: 'Radiohead',
          relationshipType: 'free streaming',
        },
      ],
    },
  });
  const text = out.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
  expect(text).toContain(`https://${artist}`);
  expect(text).toContain('Radiohead');
  expect(text).toContain('a74b1b7f-71a5-4011-9441-d0b5e4122711');
  expect(text).toContain('free streaming');
});

it('resolves localized Spotify album share URL using live OK Computer fixture', async () => {
  response = () => Response.json(spotifyAlbumFixture);
  const out = await call(tool, {
    id_type: 'url',
    value: `https://open.spotify.com/intl-es/album/6dVIqQ8qmQ5GBnJ9shOYGE?si=xyz`,
  });
  expect(http.calls).toHaveLength(1);
  expect(new URL(http.calls[0]!.request.url).searchParams.get('resource')).toBe(`https://${album}`);
  expect(out.structuredContent).toEqual({
    result: {
      kind: 'links',
      identifier: `https://${album}`,
      entities: [
        {
          entityType: 'release',
          mbid: '30702389-5c67-4438-9ea0-2351c8de0f1d',
          name: 'OK Computer',
          relationshipType: 'free streaming',
        },
      ],
    },
  });
  const text = out.content.map((b) => (b.type === 'text' ? b.text : '')).join('\n');
  expect(text).toContain(`https://${album}`);
  expect(text).toContain('OK Computer');
  expect(text).toContain('30702389-5c67-4438-9ea0-2351c8de0f1d');
  expect(text).toContain('free streaming');
});

describe('canonicalUrl linear-time scaling', () => {
  function measureCpuUs(fn: () => void): number {
    const start = process.threadCpuUsage();
    fn();
    const end = process.threadCpuUsage();
    return end.user - start.user + (end.system - start.system);
  }

  const shapes: [string, (n: number) => string][] = [
    [
      'repeated Spotify intl subtags (no entity)',
      (n) => `https://open.spotify.com/intl-es${'-es'.repeat(Math.ceil(n / 3))}`,
    ],
    [
      'repeated Spotify intl subtags (with track tail)',
      (n) =>
        `https://open.spotify.com/intl-es${'-ab'.repeat(Math.ceil(n / 3))}/track/7c378mlmubSu7NGkLFa4sN`,
    ],
    [
      'long Spotify query run',
      (n) =>
        `https://open.spotify.com/intl-pt-br/artist/4Z8W4fKeB5YxbusRsdQVPb?${'si=1&x=2&'.repeat(Math.ceil(n / 9))}#frag`,
    ],
    [
      'long padded line with CRLF',
      (n) =>
        `${' '.repeat(Math.ceil(n / 2))}https://open.spotify.com/intl-es/album/6dVIqQ8qmQ5GBnJ9shOYGE?si=1${'\r\n'.repeat(Math.ceil(n / 4))}`,
    ],
    ['long rejected line with LF', (n) => `https://open.spotify.com/intl-es/${'a'.repeat(n)}\nb`],
    [
      'long rejected line with CRLF',
      (n) => `https://open.spotify.com/intl-es/${'a'.repeat(n)}\r\nb`,
    ],
    [
      'long Discogs near-match slug',
      (n) => `https://www.discogs.com/release/123-${'a'.repeat(n)}/extra`,
    ],
  ];

  it.each(shapes)(
    'scales linearly from 5k to 320k for %s',
    (_label, makeInput) => {
      const small = makeInput(5_000);
      const large = makeInput(320_000);
      // Warm up JIT / regex compilation.
      canonicalUrl(small);
      canonicalUrl(large);

      const smallRuns: number[] = [];
      const largeRuns: number[] = [];
      for (let i = 0; i < 5; i++) {
        smallRuns.push(measureCpuUs(() => canonicalUrl(small)));
        largeRuns.push(measureCpuUs(() => canonicalUrl(large)));
      }
      // Compare fastest 320k run against slowest 5k run (floored to avoid
      // microsecond-quantization blowup). Across a 64x input jump, O(n) is <=64x
      // while O(n^2) explodes to ~4096x.
      const slowestSmall = Math.max(...smallRuns, 200);
      const fastestLarge = Math.min(...largeRuns);
      expect(fastestLarge / slowestSmall).toBeLessThan(512);
    },
    0,
  );
});

it.each([
  [404, 'identifier_not_found', 'canonical'],
  [200, 'identifier_not_found', 'no supported relationships'],
  [400, 'invalid_identifier', 'HTTP'],
] as const)('reports URL recovery for HTTP %i', async (status, reason, guidance) => {
  response = () => Response.json({ resource: value, relations: [] }, { status });
  const out = await call(tool, input);
  expect(http.calls).toHaveLength(1);
  expect(out.structuredContent).toMatchObject({
    error: { data: { reason, recovery: { hint: expect.stringContaining(guidance) } } },
  });
  expect(JSON.stringify(out.content)).toContain(guidance);
  expect(JSON.stringify(out)).not.toContain('private-marker');
});

it.each([
  {},
  { relations: null },
  { relations: [{}] },
  {
    relations: [
      recording,
      { 'target-type': 'artist', type: 'wikidata', artist: { id, title: 'Wrong field' } },
    ],
  },
  { relations: [{ ...recording, type: null }] },
  { relations: [{ ...recording, recording: { id: 'bad', title: 'Airbag' } }] },
])('validates %j outside retry before caching', async (bad) => {
  vi.stubEnv('MUSICBRAINZ_MAX_RETRIES', '1');
  resetServerConfig();
  initMusicBrainzService('0.0.0-test');
  const ctx = createMockContext({ errors: tool.errors });
  const info = vi.spyOn(ctx.log, 'info');
  const debug = vi.spyOn(ctx.log, 'debug');
  const good = response;
  response = () => Response.json(bad);
  const parsed = tool.input.parse(input);
  await expect(tool.handler(parsed, ctx)).rejects.toMatchObject({
    code: JsonRpcErrorCode.ServiceUnavailable,
    data: { reason: 'musicbrainz_malformed_response' },
  });
  expect(http.calls).toHaveLength(1);
  response = good;
  for (let i = 0; i < 2; i++)
    await expect(tool.handler(parsed, ctx)).resolves.toMatchObject({
      result: { kind: 'links', entities: [{ name: 'Airbag' }] },
    });
  expect(http.calls).toHaveLength(2);
  expect(debug).toHaveBeenCalled();
  expect(JSON.stringify([info.mock.calls, debug.mock.calls])).not.toContain('private-marker');
});

it.each([
  () => new Response(value, { status: 503 }),
  () => new Response(`<html>${value}`),
  () => new Response('private-marker'),
  () => Response.redirect(value, 302),
])('keeps failures private and never follows an external redirect', async (failure) => {
  const log = vi.spyOn(logger, 'error');
  const info = vi.spyOn(logger, 'info');
  response = failure;
  const out = await call(tool, input);
  expect(http.calls).toHaveLength(1);
  expect(out.isError).toBe(true);
  expect(out.structuredContent).not.toMatchObject({
    error: { data: { reason: 'identifier_not_found' } },
  });
  expect(JSON.stringify([out, log.mock.calls, info.mock.calls])).not.toContain('private-marker');
});

it('honors caller cancellation before fetch', async () => {
  const signal = AbortSignal.abort();
  await expect(
    tool.handler(tool.input.parse(input), createMockContext({ signal, errors: tool.errors })),
  ).rejects.toMatchObject({ name: 'AbortError' });
  expect(http.calls).toHaveLength(0);
});

it('propagates an in-flight cancellation without retrying or reporting a miss', async () => {
  const controller = new AbortController();
  response = () => {
    controller.abort();
    return Response.json({ relations: [] });
  };
  const ctx = createMockContext({ signal: controller.signal, errors: tool.errors });
  await expect(tool.handler(input, ctx)).rejects.toMatchObject({ name: 'AbortError' });
  expect(http.calls).toHaveLength(1);
});

it('retains the upstream 503 and Retry-After without logging a reflected resource', async () => {
  const log = vi.spyOn(logger, 'error');
  response = () => new Response(value, { status: 503, headers: { 'Retry-After': '1' } });
  const out = await runToolContract(tool, input);
  expect(http.calls).toHaveLength(1);
  expect(out.structuredContent).toMatchObject({
    error: {
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: { status: 503, retryAfter: 1 },
    },
  });
  expect(JSON.stringify(out.content)).toContain('503');
  expect(log).toHaveBeenCalled();
  expect(JSON.stringify([out, log.mock.calls])).not.toContain('private-marker');
});
