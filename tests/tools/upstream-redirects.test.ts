/**
 * @fileoverview Redirects through the real service and tool error boundaries.
 * @module tests/tools/upstream-redirects.test
 */
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { resetServerConfig } from '@/config/server-config.js';
import { getArtistTool } from '@/mcp-server/tools/definitions/get-artist.tool.js';
import { getCoverArtTool } from '@/mcp-server/tools/definitions/get-cover-art.tool.js';
import {
  initCoverArtService,
  resetCoverArtService,
} from '@/services/cover-art/cover-art-service.js';
import {
  initMusicBrainzService,
  resetMusicBrainzService,
} from '@/services/musicbrainz/musicbrainz-service.js';

const mbid = 'a74b1b7f-71a5-4011-9441-d0b5e4122711';

beforeAll(() => {
  vi.stubEnv('MUSICBRAINZ_BASE_URL', 'https://mb.test/ws/2');
  vi.stubEnv('COVER_ART_BASE_URL', 'https://caa.test');
  vi.stubEnv('MUSICBRAINZ_RATE_LIMIT_RPS', '50');
  vi.stubEnv('MUSICBRAINZ_CACHE_TTL', '0');
  vi.stubEnv('MUSICBRAINZ_MAX_RETRIES', '1');
  resetServerConfig();
  initMusicBrainzService('0.0.0-test');
  initCoverArtService();
});

afterAll(() => {
  resetMusicBrainzService();
  resetCoverArtService();
  resetServerConfig();
  vi.unstubAllEnvs();
});

describe.each([
  ['https://mb.test', getArtistTool],
  ['https://caa.test', getCoverArtTool],
] as const)('%s redirects', (origin, tool) => {
  it.each([
    ['too_many_redirects', 128],
    ['invalid_url', 1],
  ] as const)('reports %s without retrying or blaming the MBID', async (reason, requests) => {
    const http = createFetchMock([
      {
        match: (request) => new URL(request.url).origin === origin,
        respond: (request) =>
          Response.redirect(reason === 'invalid_url' ? 'ftp://other.test/' : request.url, 307),
      },
    ]);
    http.install();
    try {
      const result = await runToolContract(tool, { mbid });
      expect(http.calls).toHaveLength(requests);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ServiceUnavailable,
          data: {
            reason,
            retryable: false,
            recovery: { hint: 'Ask the server operator to check the upstream URL and redirects.' },
          },
        },
      });
      expect(result.content).toContainEqual({
        type: 'text',
        text: expect.stringContaining(`(reason ${reason} · not retryable)`),
      });
      expect(result.content).toContainEqual({
        type: 'text',
        text: expect.stringContaining(
          'Recovery: Ask the server operator to check the upstream URL and redirects.',
        ),
      });
    } finally {
      http.restore();
    }
  });
});
