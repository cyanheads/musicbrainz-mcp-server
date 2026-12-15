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
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetServerConfig } from '@/config/server-config.js';
import { lookupIdentifierTool as tool } from '@/mcp-server/tools/definitions/lookup-identifier.tool.js';
import {
  initMusicBrainzService,
  resetMusicBrainzService,
} from '@/services/musicbrainz/musicbrainz-service.js';

const call = runToolContract<Parameters<typeof runToolContract>[0]>;
const track = 'open.spotify.com/track/7c378mlmubSu7NGkLFa4sN';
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
  [
    'http://www.discogs.com/release/1348271-Radiohead-OK-Computer?si=a#one',
    'https://www.discogs.com/release/1348271?si=a#one',
  ],
  ['https://www.discogs.com/master/21491-OK', 'https://www.discogs.com/master/21491'],
  ['http://www.discogs.com/master/21491', 'https://www.discogs.com/master/21491'],
  ['http://www.wikidata.org/wiki/Q187745?si=abc', 'https://www.wikidata.org/wiki/Q187745?si=abc'],
  ...[
    'http://EXAMPLE.org:80/../%2F/path?a=1&b=%23+%20#there',
    'http://open.spotify.com.evil.test/track/7c378mlmubSu7NGkLFa4sN?si=a',
    'http://open.spotify.com/track/bad?si=a',
    `http://${track}/extra?si=a`,
    'http://www.discogs.com/release/12-slug/extra',
    'http://www.discogs.com/master/123abc',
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
  'https:/bad',
  'https:///bad',
  'https://a b',
  'https://a/b c',
  'https://x/%gg',
  'https://x:bad',
  'https://user@a',
  'https://x:y@a',
  'https://@a',
  'https://x\\y',
  'https://x/\na',
])('rejects %s before I/O', async (raw) => {
  const out = await call(tool, { ...input, value: `${raw}/private-marker` });
  expect(http.calls).toHaveLength(0);
  expect(out.structuredContent).toMatchObject({
    error: {
      data: { reason: 'invalid_identifier', recovery: { hint: expect.stringContaining('HTTP') } },
    },
  });
  expect(JSON.stringify(out.content)).toContain('invalid_identifier');
  expect(JSON.stringify(out)).not.toContain('private-marker');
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
      data: { status: 503, retryAfter: '1' },
    },
  });
  expect(JSON.stringify(out.content)).toContain('503');
  expect(log).toHaveBeenCalled();
  expect(JSON.stringify([out, log.mock.calls])).not.toContain('private-marker');
});
