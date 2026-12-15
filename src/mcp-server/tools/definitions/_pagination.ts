/**
 * @fileoverview Shared search/browse page limits and truthful continuation notices.
 * @module mcp-server/tools/definitions/_pagination
 */
import { type Context, z } from '@cyanheads/mcp-ts-core';
import { parseConfig } from '@cyanheads/mcp-ts-core/config';
import { createCounter } from '@cyanheads/mcp-ts-core/utils';
import { getServerConfig } from '@/config/server-config.js';

/** MusicBrainz limits full-text search to the first 500 matches. Browse is unrestricted. */
export const SEARCH_WINDOW = 500;

const clamped = createCounter(
  'musicbrainz.limit.clamped',
  'Oversized page limits clamped to the MusicBrainz maximum',
  '{calls}',
);

/** Resolve the switch after core loads .env, when the schema is first inspected. */
export const PageLimit = z
  .lazy(() => {
    parseConfig();
    const limit = z.number().int().min(1);
    return getServerConfig().clampOversizedLimits ? limit : limit.max(100);
  })
  .default(25)
  .describe(
    'Positive integer page size (default 25); values above 100 are clamped to 100 with a notice. With MUSICBRAINZ_CLAMP_OVERSIZED_LIMITS=off, maximum 100 is enforced.',
  );

/** Record the clamp once before requesting the applied page. */
export function applyPageLimit(requested: number, toolName: string, ctx: Context): number {
  const applied = Math.min(requested, 100);
  if (requested > applied) {
    ctx.log.info('MusicBrainz page limit clamped', { tool: toolName, requested, applied });
    clamped.add(1, { tool: toolName });
  }
  return applied;
}

/** Compose one notice; an empty upstream page never supplies a nonadvancing offset. */
export function pageNotice(
  total: number,
  offset: number,
  shown: number,
  requested: number,
  applied: number,
  emptyNotice: string,
  searchLimit?: number,
): string | undefined {
  const notices: string[] = [];
  const next = offset + shown;
  const windowed = searchLimit !== undefined && total > SEARCH_WINDOW;
  if (requested > applied) notices.push(`Requested limit ${requested} was clamped to ${applied}.`);
  if (searchLimit !== undefined && searchLimit < applied) {
    notices.push(
      `The search window reduced this page limit to ${searchLimit} (${SEARCH_WINDOW} matches maximum).`,
    );
  }
  if (total === 0) notices.push(emptyNotice);
  else if (shown === 0) {
    notices.push(
      offset >= total
        ? `This page is exhausted: offset=${offset} is at or beyond the total of ${total}. Request a lower offset to retrieve matches.`
        : `MusicBrainz returned an empty page at offset=${offset} despite reporting ${total} total entities. Retry later or verify the query; no advancing continuation offset is available.`,
    );
  } else if (windowed && next >= SEARCH_WINDOW) {
    notices.push(
      `The ${SEARCH_WINDOW}-match search window is exhausted. Narrow the query or use musicbrainz_browse_entities for complete linked sets.`,
    );
  } else if (next < total) {
    const remaining = (windowed ? SEARCH_WINDOW : total) - next;
    const detail = windowed
      ? `${remaining} more ${remaining === 1 ? 'match' : 'matches'} within the ${SEARCH_WINDOW}-match search window`
      : `${remaining} more entities remain`;
    notices.push(`${detail}. Call again with offset=${next} to continue paging.`);
  }
  return notices.length ? notices.join(' ') : undefined;
}
