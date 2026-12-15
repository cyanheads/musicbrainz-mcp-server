/**
 * @fileoverview musicbrainz_get_release — one edition's detail by MBID:
 * paged media (tracks → recordings with lengths and MBIDs), label + catalog
 * number, barcode, country, release date, format, packaging, text representation,
 * and a cover-art availability stub.
 * @module mcp-server/tools/definitions/get-release.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { getMusicBrainzService } from '@/services/musicbrainz/musicbrainz-service.js';
import type { RawRelation, RawRelease } from '@/services/musicbrainz/types.js';
import {
  ArtistCreditSchema,
  artistCreditString,
  CoverArtStubSchema,
  classifyMbidError,
  ExternalLinkSchema,
  formatDuration,
  MBID_EXAMPLE,
  MbidInput,
  normalizeArtistCredits,
  normalizeCoverArtStub,
  normalizeRelations,
  RELEASE_INCLUDES,
  RecordingIsrcsSchema,
  RelationSchema,
  renderArtistCredits,
  renderCoverArtStub,
  renderExternalLinks,
  renderRelationships,
  safeText,
} from './_shared.js';
import {
  LabelInfoSchema,
  mapLabelInfo,
  mapReleaseEvents,
  ReleaseEventSchema,
  renderLabelInfo,
  renderReleaseEvents,
} from './release-edition.js';

const TrackWorkSchema = z
  .object({
    mbid: z
      .string()
      .describe('Work MBID. Follow with musicbrainz_get_work for writers and identifiers.'),
    title: z.string().describe('Work title.'),
    attributes: z
      .array(z.string())
      .optional()
      .describe(
        'Performance modifiers in upstream order, such as cover or instrumental. Omitted when empty.',
      ),
  })
  .describe('One performance relationship from the recording to a work.');

/** A missing target makes the list unknown, even if other performances are complete. */
function performedWorks(relations: RawRelation[]) {
  const works: z.infer<typeof TrackWorkSchema>[] = [];
  for (const relation of relations) {
    if (relation.type && relation.type !== 'performance') continue;
    if (relation['target-type'] && relation['target-type'] !== 'work') continue;
    const { work, attributes } = relation;
    if (!relation.type || !relation['target-type'] || !work?.id || !work.title) return;
    works.push({
      mbid: work.id,
      title: work.title,
      ...(attributes?.length ? { attributes } : {}),
    });
  }
  return works;
}

/** A release may repeat the same recording. Index its relationships once, in WS/2 order. */
function worksByRecording(release: RawRelease) {
  const index = new Map<string, z.infer<typeof TrackWorkSchema>[]>();
  for (const medium of release.media ?? []) {
    for (const { recording } of medium.tracks ?? []) {
      if (!recording?.id || !Array.isArray(recording.relations) || index.has(recording.id))
        continue;
      const works = performedWorks(recording.relations);
      if (works) index.set(recording.id, works);
    }
  }
  return index;
}

const TrackSchema = z
  .object({
    position: z.number().optional().describe('Track position on the medium. Omitted when absent.'),
    number: z
      .string()
      .optional()
      .describe('Printed track number (may differ from position). Omitted when absent.'),
    title: z.string().describe('Track title.'),
    length: z.string().optional().describe('Track length as m:ss. Omitted when unknown.'),
    recordingId: z
      .string()
      .optional()
      .describe('Recording MBID — chain to musicbrainz_get_recording. Omitted when absent.'),
    isrcs: RecordingIsrcsSchema,
    works: z
      .array(TrackWorkSchema)
      .optional()
      .describe(
        'Performed works in relationship order. Empty when no performances are listed. Omitted when track_works is off or relationship data is unavailable.',
      ),
    artistCredit: z
      .array(ArtistCreditSchema)
      .optional()
      .describe('Track-specific artist credit. Omitted when not supplied; may be empty.'),
    artistCreditString: z
      .string()
      .optional()
      .describe(
        'Track-specific display credit with verbatim join phrases. Omitted without credited artists.',
      ),
  })
  .describe('A track on a medium, linked to its underlying recording.');

const MediumSchema = z
  .object({
    position: z
      .number()
      .optional()
      .describe('Medium position in the release (disc 1, 2, …). Omitted when absent.'),
    format: z
      .string()
      .optional()
      .describe('Medium format (CD, Vinyl, Digital Media, …). Omitted when unknown.'),
    title: z
      .string()
      .optional()
      .describe('Medium title, when the disc is named. Omitted when absent.'),
    trackCount: z
      .number()
      .optional()
      .describe('Number of tracks on the medium. Omitted when absent.'),
    tracks: z.array(TrackSchema).describe('Tracks on this medium (may be empty).'),
  })
  .describe('One physical/digital medium (disc) of the release.');

export const getReleaseTool = tool('musicbrainz_get_release', {
  title: 'musicbrainz-mcp-server: get release',
  description:
    'One edition by MBID: ordered media with tracks, track-specific artist credits when supplied, lengths, recording MBIDs and ISRCs, label + catalog number, barcode, release dates and countries, packaging, text representation, artist and label catalog relationships, external links, and a cover-art availability stub. media_offset (default 0) and media_limit (default 20, no maximum) select whole media in release order. Set track_works=true for performed works and attributes via one additional cached lookup; mediaTotal and trackTotal describe the full release. Follow the notice to retrieve remaining media. The release resource retains the complete raw tracklist. Track lengths are m:ss. For image URLs, call musicbrainz_get_cover_art.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'invalid_mbid',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The MBID is malformed or the all-zeros sentinel (rejected before fetch), or MusicBrainz rejects it with HTTP 400.',
      recovery: `MBID must be a 36-character UUID (e.g. ${MBID_EXAMPLE}). Use musicbrainz_search_entities (entityType=release) to find one from a title.`,
    },
    {
      reason: 'entity_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The MBID is well-formed but no release exists with it (MusicBrainz returns HTTP 404).',
      recovery:
        'No release exists with that MBID. Verify the ID, or search by title with musicbrainz_search_entities.',
    },
    {
      reason: 'track_works_unavailable',
      code: JsonRpcErrorCode.ServiceUnavailable,
      when: 'MusicBrainz returned the release but rejected the separate work lookup.',
      recovery:
        'Retry with track_works=false for the release alone, or request the works again later.',
      retryable: false,
    },
  ],

  input: z.object({
    mbid: MbidInput.describe(
      'Release MBID (hyphenated hexadecimal UUID; surrounding whitespace and uppercase accepted).',
    ),
    media_offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe('Zero-based medium offset in release order (default 0).'),
    track_works: z
      .boolean()
      .default(false)
      .describe(
        'Include performed works and relationship attributes for each track (default false). Uses one additional cached release lookup for a page with recordings.',
      ),
    media_limit: z
      .number()
      .int()
      .min(1)
      .default(20)
      .describe('Maximum whole media returned (default 20; no upper bound).'),
  }),

  output: z.object({
    mbid: z.string().describe('Release MBID.'),
    title: z.string().describe('Release title.'),
    disambiguation: z.string().optional().describe('Short qualifier. Omitted when absent.'),
    artistCredit: z.array(ArtistCreditSchema).describe('Credited artists (may be empty).'),
    artistCreditString: z
      .string()
      .describe('Display string of the artist credit with join phrases.'),
    status: z
      .string()
      .optional()
      .describe('Release status (Official, Promotion, Bootleg, …). Omitted when absent.'),
    date: z.string().optional().describe('Release date. Omitted when absent.'),
    country: z.string().optional().describe('Release country code. Omitted when absent.'),
    releaseEvents: z
      .array(ReleaseEventSchema)
      .optional()
      .describe(
        'Release dates and countries in upstream event order. Omitted when none are known.',
      ),
    barcode: z
      .string()
      .optional()
      .describe(
        'UPC/EAN when supplied. The detail lookup omits missing and explicitly empty barcodes.',
      ),
    packaging: z
      .string()
      .optional()
      .describe('Packaging type (Jewel Case, Digipak, …). Omitted when absent.'),
    language: z
      .string()
      .optional()
      .describe('Text-representation language code. Omitted when absent.'),
    script: z.string().optional().describe('Text-representation script code. Omitted when absent.'),
    releaseGroupId: z
      .string()
      .optional()
      .describe(
        'Parent release-group MBID — chain to musicbrainz_get_release_group. Omitted when absent.',
      ),
    labelInfo: z.array(LabelInfoSchema).describe('Label / catalog-number pairings (may be empty).'),
    relationships: z
      .array(RelationSchema)
      .describe(
        'Catalog relationships for this edition, such as mastering, pressing, and publishing (may be empty).',
      ),
    externalLinks: z
      .array(ExternalLinkSchema)
      .describe('External links for this edition, such as Discogs release pages (may be empty).'),
    mediaOffset: z.number().describe('Effective zero-based medium offset.'),
    mediaTotal: z.number().describe('Exact number of media in the whole normalized release.'),
    trackTotal: z
      .number()
      .describe(
        'Exact number of track occurrences in the whole normalized release, independent of upstream trackCount.',
      ),
    media: z
      .array(MediumSchema)
      .describe(
        'Selected media in release order, with complete tracklists for each medium (may be empty).',
      ),
    coverArt: CoverArtStubSchema.describe(
      'Whether cover art exists (availability stub from WS/2).',
    ),
  }),

  enrichment: {
    truncated: z.boolean().optional().describe('True when media remain after this nonempty page.'),
    shown: z.number().optional().describe('Number of media returned when more remain.'),
    cap: z.number().optional().describe('Requested media limit when more remain.'),
    notice: z.string().optional().describe('Next media_offset, exhaustion, or no-media guidance.'),
  },

  async handler(input, ctx) {
    ctx.log.info('musicbrainz_get_release', { mbid: input.mbid });
    const service = getMusicBrainzService();

    let raw: RawRelease;
    try {
      raw = await service.lookup<RawRelease>(
        'release',
        input.mbid,
        { inc: RELEASE_INCLUDES },
        ctx,
        { signal: ctx.signal },
      );
    } catch (error: unknown) {
      const reason = classifyMbidError(error);
      if (reason === 'invalid_mbid')
        throw ctx.fail('invalid_mbid', undefined, { mbid: input.mbid });
      if (reason === 'entity_not_found')
        throw ctx.fail('entity_not_found', undefined, { mbid: input.mbid });
      throw error;
    }

    const media = raw.media ?? [];
    const selected = media.slice(input.media_offset, input.media_offset + input.media_limit);
    let works: ReturnType<typeof worksByRecording> | undefined;
    if (
      input.track_works &&
      selected.some((medium) => medium.tracks?.some((track) => track.recording?.id))
    ) {
      try {
        // Adding recording-level-rels to the main read would expand every artist, URL and label relationship on every track.
        const linked = await service.lookup<RawRelease>(
          'release',
          input.mbid,
          { inc: ['recordings', 'recording-level-rels', 'work-rels'] },
          ctx,
          { signal: ctx.signal },
        );
        works = worksByRecording(linked);
      } catch (error: unknown) {
        ctx.signal.throwIfAborted();
        if (classifyMbidError(error))
          throw ctx.fail('track_works_unavailable', undefined, { mbid: input.mbid });
        throw error;
      }
    }

    const credits = normalizeArtistCredits(raw['artist-credit']);
    const { relationships, externalLinks } = normalizeRelations(raw.relations);
    const releaseEvents = mapReleaseEvents(raw);
    const page = selected.map((m) => ({
      ...(typeof m.position === 'number' ? { position: m.position } : {}),
      ...(m.format ? { format: m.format } : {}),
      ...(m.title ? { title: m.title } : {}),
      ...(typeof m['track-count'] === 'number' ? { trackCount: m['track-count'] } : {}),
      tracks: (m.tracks ?? []).map((t) => {
        const length = formatDuration(t.length ?? t.recording?.length);
        const performances = t.recording?.id ? works?.get(t.recording.id) : undefined;
        const trackCredits =
          t['artist-credit'] === undefined ? undefined : normalizeArtistCredits(t['artist-credit']);
        return {
          ...(typeof t.position === 'number' ? { position: t.position } : {}),
          ...(t.number ? { number: t.number } : {}),
          title: t.title ?? t.recording?.title ?? '',
          ...(length ? { length } : {}),
          ...(t.recording?.id ? { recordingId: t.recording.id } : {}),
          ...(t.recording?.isrcs?.length ? { isrcs: t.recording.isrcs } : {}),
          ...(performances ? { works: performances } : {}),
          ...(trackCredits ? { artistCredit: trackCredits } : {}),
          ...(trackCredits?.length ? { artistCreditString: artistCreditString(trackCredits) } : {}),
        };
      }),
    }));

    const mediaTotal = media.length;
    const trackTotal = media.reduce((total, medium) => total + (medium.tracks?.length ?? 0), 0);
    const nextOffset = input.media_offset + page.length;
    if (page.length > 0 && nextOffset < mediaTotal) {
      ctx.enrich({ truncated: true, shown: page.length, cap: input.media_limit });
      ctx.enrich.notice(
        `Showing ${page.length} of ${mediaTotal} media at media_offset=${input.media_offset}. Continue with musicbrainz_get_release (mbid=${raw.id}, media_offset=${nextOffset}, media_limit=${input.media_limit}${input.track_works ? ', track_works=true' : ''}).`,
      );
    } else if (page.length === 0) {
      ctx.enrich.notice(
        mediaTotal === 0
          ? 'No media are present in this release.'
          : `Media page exhausted at media_offset=${input.media_offset}; this release has ${mediaTotal} media and ${trackTotal} tracks.`,
      );
    }

    return {
      mbid: raw.id,
      title: raw.title ?? '',
      ...(raw.disambiguation ? { disambiguation: raw.disambiguation } : {}),
      artistCredit: credits,
      artistCreditString: artistCreditString(credits),
      ...(raw.status ? { status: raw.status } : {}),
      ...(raw.date ? { date: raw.date } : {}),
      ...(raw.country ? { country: raw.country } : {}),
      ...(releaseEvents.length ? { releaseEvents } : {}),
      ...(raw.barcode ? { barcode: raw.barcode } : {}),
      ...(raw.packaging ? { packaging: raw.packaging } : {}),
      ...(raw['text-representation']?.language
        ? { language: raw['text-representation'].language }
        : {}),
      ...(raw['text-representation']?.script ? { script: raw['text-representation'].script } : {}),
      ...(raw['release-group']?.id ? { releaseGroupId: raw['release-group'].id } : {}),
      labelInfo: mapLabelInfo(raw),
      relationships,
      externalLinks,
      mediaOffset: input.media_offset,
      mediaTotal,
      trackTotal,
      media: page,
      coverArt: normalizeCoverArtStub(raw['cover-art-archive']),
    };
  },

  format: (result) => {
    const lines = [
      `## ${safeText(result.title)}${result.disambiguation ? ` (${safeText(result.disambiguation)})` : ''}`,
    ];
    lines.push(`**MBID:** ${result.mbid}`);
    lines.push(`**Artist:** ${safeText(result.artistCreditString)}`);
    if (result.status) lines.push(`**Status:** ${safeText(result.status)}`);
    if (result.date) lines.push(`**Date:** ${result.date}`);
    if (result.country) lines.push(`**Country:** ${result.country}`);
    if (result.releaseEvents?.length) {
      lines.push(`**Release events:** ${renderReleaseEvents(result.releaseEvents)}`);
    }
    if (result.barcode) lines.push(`**Barcode:** ${safeText(result.barcode)}`);
    if (result.packaging) lines.push(`**Packaging:** ${safeText(result.packaging)}`);
    if (result.language || result.script) {
      lines.push(`**Text:** ${[result.language, result.script].filter(Boolean).join(' / ')}`);
    }
    if (result.releaseGroupId) lines.push(`**Release group:** ${result.releaseGroupId}`);
    lines.push(renderCoverArtStub(result.coverArt));
    if (result.labelInfo.length) {
      lines.push(`**Labels:** ${renderLabelInfo(result.labelInfo, '?')}`);
    }
    lines.push(...renderArtistCredits(result.artistCredit));
    lines.push(
      `**Tracklist:** ${result.mediaTotal} media, ${result.trackTotal} tracks (offset: ${result.mediaOffset}, shown: ${result.media.length})`,
    );
    for (const m of result.media) {
      const trackCount = typeof m.trackCount === 'number' ? ` (${m.trackCount} tracks)` : '';
      lines.push(
        '',
        `### Medium ${m.position ?? ''}${m.format ? ` — ${safeText(m.format)}` : ''}${m.title ? ` "${safeText(m.title)}"` : ''}${trackCount}`.trim(),
      );
      for (const t of m.tracks) {
        const posLabel = typeof t.position === 'number' ? `#${t.position}` : '';
        const num =
          t.number && t.number !== String(t.position) ? ` (printed ${safeText(t.number)})` : '';
        lines.push(
          `- ${posLabel || (t.number ? safeText(t.number) : '?')}${num}. ${safeText(t.title)}${t.artistCreditString ? ` — ${safeText(t.artistCreditString)}` : ''}${t.length ? ` (${t.length})` : ''}${t.recordingId ? ` — ${t.recordingId}` : ''}`,
        );
        if (t.artistCredit?.length) lines.push(...renderArtistCredits(t.artistCredit, 'track'));
        if (t.isrcs) lines.push(`  - ISRCs: ${t.isrcs.map(safeText).join(', ')}`);
        if (t.works?.length === 0) lines.push('  - Works: none listed');
        for (const work of t.works ?? []) {
          lines.push(
            `  - Work: ${safeText(work.title)} (${work.mbid})${work.attributes ? ` — ${work.attributes.map(safeText).join(', ')}` : ''}`,
          );
        }
      }
    }
    lines.push(...renderRelationships(result.relationships));
    lines.push(...renderExternalLinks(result.externalLinks));
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
