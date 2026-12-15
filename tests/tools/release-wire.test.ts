/**
 * @fileoverview Release reads through WS/2, including cache, cancellation and raw resources.
 * @module tests/tools/release-wire.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import {
  createFetchMock,
  createMockContext,
  runToolContract,
} from '@cyanheads/mcp-ts-core/testing';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resetServerConfig } from '@/config/server-config.js';
import { entityResource } from '@/mcp-server/resources/definitions/entity.resource.js';
import { getReleaseTool } from '@/mcp-server/tools/definitions/get-release.tool.js';
import {
  initMusicBrainzService,
  resetMusicBrainzService,
} from '@/services/musicbrainz/musicbrainz-service.js';

const mbid = '1834eae1-741b-3c03-9ca5-0df3decb43ea';
const release = {
  id: mbid,
  media: [
    { tracks: [{ recording: { id: 'rec', isrcs: ['GBAYE9701274', 'GBBKS1700107'] } }] },
    { tracks: [] },
  ],
};
let http: ReturnType<typeof createFetchMock>;
let workResponse: (request: Request) => Response;

beforeEach(() => {
  vi.stubEnv('MUSICBRAINZ_BASE_URL', 'https://mb.test/ws/2');
  vi.stubEnv('MUSICBRAINZ_RATE_LIMIT_RPS', '50');
  vi.stubEnv('MUSICBRAINZ_CACHE_TTL', '3600');
  vi.stubEnv('MUSICBRAINZ_MAX_RETRIES', '0');
  resetServerConfig();
  initMusicBrainzService('0.0.0-test');
  workResponse = () =>
    Response.json({ id: mbid, media: [{ tracks: [{ recording: { id: 'rec', relations: [] } }] }] });
  http = createFetchMock([
    {
      match: ({ url }) => {
        const parsed = new URL(url);
        return parsed.origin === 'https://mb.test' && parsed.pathname === `/ws/2/release/${mbid}`;
      },
      respond: (request) =>
        new URL(request.url).searchParams.get('inc')?.includes('work-rels')
          ? workResponse(request)
          : Response.json(release),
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

it('shares a single cached raw release between the paged tool and the complete resource', async () => {
  const ctx = createMockContext({ errors: getReleaseTool.errors });
  const result = await getReleaseTool.handler(
    getReleaseTool.input.parse({ mbid, media_limit: 1 }),
    ctx,
  );
  expect(result.media).toHaveLength(1);
  expect(await entityResource.handler({ entity_type: 'release', mbid }, ctx)).toEqual(release);
  expect(http.calls).toHaveLength(1);
  expect(new URL(http.calls[0]!.request.url).searchParams.get('inc')).toBe(
    'recordings+artist-credits+labels+release-groups+url-rels+artist-rels+label-rels+isrcs',
  );
  expect(result.media[0]?.tracks[0]).toMatchObject({ isrcs: ['GBAYE9701274', 'GBBKS1700107'] });
  expect(result.media[0]?.tracks[0]).not.toHaveProperty('works');
  const input = getReleaseTool.input.parse({ mbid, track_works: true });
  for (let i = 0; i < 2; i++) {
    const enriched = await getReleaseTool.handler(input, ctx);
    expect(enriched.media[0]?.tracks[0]).toMatchObject({ works: [] });
  }
  expect(http.calls).toHaveLength(2);
  expect(new URL(http.calls[1]!.request.url).searchParams.get('inc')).toBe(
    'recordings+recording-level-rels+work-rels',
  );
});

it.each([400, 404])('does not blame a valid release on work lookup HTTP %s', async (status) => {
  workResponse = () => Response.json({}, { status });
  const result = await runToolContract(getReleaseTool, { mbid, track_works: true });
  expect(http.calls).toHaveLength(2);
  expect(result.structuredContent).toMatchObject({
    error: {
      code: JsonRpcErrorCode.ServiceUnavailable,
      data: {
        reason: 'track_works_unavailable',
        recovery: { hint: expect.stringContaining('track_works=false') },
      },
    },
  });
  expect(JSON.stringify(result.content)).toContain('track_works_unavailable');
  expect(JSON.stringify(result.content)).toContain('track_works=false');
});

it('preserves a transient work lookup failure instead of returning partial release data', async () => {
  workResponse = () => Response.json({}, { status: 503 });
  const result = await runToolContract(getReleaseTool, { mbid, track_works: true });
  expect(http.calls).toHaveLength(2);
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.ServiceUnavailable, data: { status: 503 } },
  });
  expect(JSON.stringify(result.content)).toContain('503');
});

it('propagates cancellation during the work read', async () => {
  const controller = new AbortController();
  workResponse = (request) => {
    controller.abort();
    request.signal.throwIfAborted();
    return Response.json({});
  };
  const result = await runToolContract(
    getReleaseTool,
    { mbid, track_works: true },
    { context: { signal: controller.signal } },
  );
  expect(http.calls).toHaveLength(2);
  expect(http.calls[1]!.request.signal.aborted).toBe(true);
  expect(result.structuredContent).toMatchObject({
    error: { code: JsonRpcErrorCode.RequestCancelled },
  });
  expect(JSON.stringify(result.content)).toMatch(/cancel|abort/i);
});
