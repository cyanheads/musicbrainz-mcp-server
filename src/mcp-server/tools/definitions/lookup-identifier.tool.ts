/**
 * @fileoverview musicbrainz_lookup_identifier — resolve a standard identifier to
 * MusicBrainz entities without a name search: the deterministic path when you
 * already hold an ID. ISRC → recordings, ISWC → works, barcode → releases, URL → links. The
 * output is a discriminated union on the resolved entity type, so the agent knows
 * what it is holding.
 * @module mcp-server/tools/definitions/lookup-identifier.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { getMusicBrainzService } from '@/services/musicbrainz/musicbrainz-service.js';
import type { RawRecording, RawRelease, RawWork } from '@/services/musicbrainz/types.js';
import { canonicalUrl } from '@/services/musicbrainz/url-identifier.js';
import { URL_TARGETS } from '@/services/musicbrainz/url-relations.js';
import { artistCreditString, formatDuration, normalizeArtistCredits, safeText } from './_shared.js';
import {
  mapReleaseEdition,
  ReleaseEditionSchema,
  renderReleaseEdition,
} from './release-edition.js';

const BARCODE_LIMIT = 25;

/**
 * Classify an upstream error from a dedicated ISRC/ISWC/URL endpoint: a malformed
 * identifier returns HTTP 400 (`ValidationError`); a well-formed-but-unknown one
 * returns 404 (`NotFound`). Returns the contract reason or `null` (transient
 * failures bubble). The handler branches on the result and throws
 * `ctx.fail('<literal reason>', …)` per branch, so the error-contract lint rules
 * can read which reasons it throws.
 */
function classifyIdentifierError(
  error: unknown,
): 'invalid_identifier' | 'identifier_not_found' | null {
  if (!(error instanceof McpError)) return null;
  if (error.code === JsonRpcErrorCode.ValidationError) return 'invalid_identifier';
  if (error.code === JsonRpcErrorCode.NotFound) return 'identifier_not_found';
  return null;
}

const RecordingHitSchema = z
  .object({
    mbid: z.string().describe('Recording MBID — chain to musicbrainz_get_recording.'),
    title: z.string().describe('Recording title.'),
    artistCredit: z
      .string()
      .describe('Credited artist string; falls back to "Unknown artist" when none is recorded.'),
    length: z.string().optional().describe('Recording length as m:ss. Omitted when unknown.'),
  })
  .describe('A recording carrying the looked-up ISRC.');

const WorkHitSchema = z
  .object({
    mbid: z.string().describe('Work MBID — chain to musicbrainz_get_work.'),
    title: z.string().describe('Work title.'),
    type: z.string().optional().describe('Work type. Omitted when absent.'),
  })
  .describe('A work carrying the looked-up ISWC.');

const ReleaseHitSchema = z
  .object({
    mbid: z.string().describe('Release MBID — chain to musicbrainz_get_release.'),
    title: z.string().describe('Release title.'),
    artistCredit: z.string().describe('Credited artist string.'),
    date: z.string().optional().describe('Release date. Omitted when absent.'),
    country: z.string().optional().describe('Release country code. Omitted when absent.'),
    score: z
      .number()
      .describe('Lucene relevance score, 0–100 (barcode is a search filter; exact = 100).'),
    ...ReleaseEditionSchema.shape,
  })
  .describe('A release carrying the looked-up barcode.');

export const lookupIdentifierTool = tool('musicbrainz_lookup_identifier', {
  title: 'musicbrainz-mcp-server: lookup identifier',
  description:
    'Resolve an identifier without a name search. Exact endpoints map id_type=isrc to recordings (several can share one code) and id_type=iswc to works (compositions). id_type=barcode searches releases by UPC/EAN digits, ignoring spaces and hyphens. This ranked Lucene search returns up to 25 editions with the upstream total. Follow the notice into musicbrainz_search_entities for more. id_type=url returns links to all supported entities in source order. The server sends the URL to MusicBrainz and never visits it. Read result.kind for the match set.',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'identifier_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The identifier is unknown or a known URL has no supported relationships.',
      recovery:
        'Check the value, use the canonical URL for a link, or search by name with musicbrainz_search_entities.',
    },
    {
      reason: 'invalid_identifier',
      code: JsonRpcErrorCode.ValidationError,
      when: 'The ISRC, ISWC, barcode or URL is malformed, the URL includes credentials or uses another scheme, or the dedicated endpoint rejects the identifier with HTTP 400.',
      recovery:
        'ISRC accepts CCXXXYYNNNNN or CC-XXX-YY-NNNNN (e.g. USRC17607839), ignoring case and surrounding whitespace. ISWC accepts T plus ten digits, with optional hyphen after T, optional dots between three-digit groups, and optional hyphen/dot before the check digit. Whitespace and case are ignored (e.g. T-010.140.236-1 or T0101402361). A barcode is UPC/EAN digits (e.g. 075678164125 — spaces and hyphens ignored, wildcards rejected). Verify the format. Check digits are not repaired. Use an absolute HTTP(S) URL without credentials.',
    },
  ],

  inputAliases: { id: 'value', identifier: 'value', type: 'id_type' },
  input: z.object({
    id_type: z
      .enum(['isrc', 'iswc', 'barcode', 'url'])
      .describe(
        'Choose isrc (recording), iswc (work), barcode (release) or url (linked entities).',
      ),
    value: z
      .string()
      .min(1)
      .describe(
        'ISRC accepts compact CCXXXYYNNNNN or grouped CC-XXX-YY-NNNNN (e.g. GBAYE9701274 or GB-AYE-97-01274), case-insensitive with surrounding whitespace. ISWC accepts T plus ten digits, optional hyphen after T, optional dots between three-digit groups, optional hyphen/dot before the check digit (e.g. T-010.140.236-1 or T0101402361). Whitespace and case are ignored. Echoes canonical uppercase ISRC or T-DDD.DDD.DDD-C ISWC. Barcode accepts UPC/EAN digits, e.g. 075678164125, ignoring spaces and hyphens only. Use a public HTTP(S) URL without credentials or secrets (surrounding whitespace is trimmed). Matching is exact after HTTPS normalization for Spotify tracks, albums, and artists (stripping /intl-<locale>/ prefixes and si parameters), Discogs releases and masters (stripping title slugs), and Wikidata items.',
      )
      .meta({
        examples: [
          'GBAYE9701274',
          'GB-AYE-97-01274',
          'T-010.140.236-1',
          'T0101402361',
          '075678164125',
          'https://www.wikidata.org/wiki/Q44190',
        ],
      }),
  }),

  // The resolved entity type varies by id_type, so `result` is a discriminated
  // union on `kind`. Wrapped in an object because the tool() output slot is a
  // ZodObject; `format()` validates each union arm separately for parity.
  output: z.object({
    result: z
      .discriminatedUnion('kind', [
        z
          .object({
            kind: z.literal('recordings').describe('ISRC resolved to recordings.'),
            identifier: z.string().describe('The looked-up identifier value.'),
            recordings: z.array(RecordingHitSchema).describe('Recordings carrying this ISRC.'),
          })
          .describe('ISRC result arm: recordings carrying the ISRC.'),
        z
          .object({
            kind: z.literal('works').describe('ISWC resolved to works.'),
            identifier: z.string().describe('The looked-up identifier value.'),
            works: z.array(WorkHitSchema).describe('Works carrying this ISWC.'),
          })
          .describe('ISWC result arm: works carrying the ISWC.'),
        z
          .object({
            kind: z.literal('releases').describe('Barcode resolved to releases.'),
            identifier: z
              .string()
              .describe('The barcode digits that were searched (spaces and hyphens removed).'),
            totalCount: z.number().describe('Total barcode matches reported by MusicBrainz.'),
            releases: z
              .array(ReleaseHitSchema)
              .describe('Releases carrying this barcode (ranked).'),
          })
          .describe('Barcode result arm: releases carrying the barcode.'),
        z
          .object({
            kind: z.literal('links').describe('URL resolved to linked entities.'),
            identifier: z.string().describe('Canonical URL sent to MusicBrainz.'),
            entities: z
              .array(
                z
                  .object({
                    entityType: z.enum(URL_TARGETS).describe('MusicBrainz target type.'),
                    mbid: z
                      .string()
                      .describe(
                        'Linked entity MBID. Use area IDs with browse link.area or other IDs with the matching get tool.',
                      ),
                    name: z.string().describe('Entity name or title.'),
                    relationshipType: z.string().describe('MusicBrainz relationship to this URL.'),
                  })
                  .describe('One URL relationship.'),
              )
              .describe('All supported relationships in source order.'),
          })
          .describe('URL result arm with linked MusicBrainz entities.'),
      ])
      .describe(
        'The resolved entities, discriminated by `kind` (recordings | works | releases | links).',
      ),
  }),

  enrichment: {
    notice: z
      .string()
      .optional()
      .describe('Release search continuation when barcode matches remain.'),
  },

  async handler(input, ctx) {
    ctx.log.info('musicbrainz_lookup_identifier', { id_type: input.id_type });
    const service = getMusicBrainzService();

    if (input.id_type === 'url') {
      const identifier = canonicalUrl(input.value);
      if (!identifier)
        throw ctx.fail(
          'invalid_identifier',
          'Expected an absolute HTTP(S) URL without credentials.',
        );
      let entities: Awaited<ReturnType<typeof service.resolveUrl>>;
      try {
        entities = await service.resolveUrl(identifier, ctx, { signal: ctx.signal });
      } catch (error: unknown) {
        const reason = classifyIdentifierError(error);
        if (reason === 'invalid_identifier')
          throw ctx.fail('invalid_identifier', 'MusicBrainz rejected the URL.');
        if (reason === 'identifier_not_found')
          throw ctx.fail('identifier_not_found', 'MusicBrainz has no record of that URL.', {
            recovery: {
              hint: 'Use the canonical URL without sharing parameters or title slugs, or search by name with musicbrainz_search_entities.',
            },
          });
        throw error;
      }
      if (!entities.length)
        throw ctx.fail(
          'identifier_not_found',
          'MusicBrainz recognizes the URL but has no supported relationships for it.',
          {
            recovery: {
              hint: 'This URL has no supported relationships. Try a different link or search by name with musicbrainz_search_entities.',
            },
          },
        );
      return { result: { kind: 'links' as const, identifier, entities } };
    }

    if (input.id_type === 'isrc') {
      const supplied = input.value.trim().toUpperCase();
      if (!/^(?:[A-Z]{2}[A-Z0-9]{3}\d{7}|[A-Z]{2}-[A-Z0-9]{3}-\d{2}-\d{5})$/.test(supplied)) {
        throw ctx.fail('invalid_identifier', 'ISRC must be CCXXXYYNNNNN or CC-XXX-YY-NNNNN.');
      }
      const identifier = supplied.replaceAll('-', '');
      let envelope: { recordings?: RawRecording[] };
      try {
        envelope = await service.resolveIsrc(identifier, ctx, { signal: ctx.signal });
      } catch (error: unknown) {
        const reason = classifyIdentifierError(error);
        if (reason === 'invalid_identifier')
          throw ctx.fail('invalid_identifier', `Identifier "${input.value}" — invalid_identifier.`);
        if (reason === 'identifier_not_found')
          throw ctx.fail(
            'identifier_not_found',
            `Identifier "${input.value}" — identifier_not_found.`,
          );
        throw error;
      }
      const recordings = (envelope.recordings ?? []).map((r) => {
        const length = formatDuration(r.length);
        return {
          mbid: r.id,
          title: r.title ?? '',
          artistCredit: artistCreditString(normalizeArtistCredits(r['artist-credit'])),
          ...(length ? { length } : {}),
        };
      });
      if (recordings.length === 0) {
        throw ctx.fail('identifier_not_found', `No recording carries ISRC ${input.value}.`);
      }
      return { result: { kind: 'recordings' as const, identifier, recordings } };
    }

    if (input.id_type === 'iswc') {
      const groups = /^T-?(\d{3})\.?(\d{3})\.?(\d{3})[-.]?(\d)$/.exec(
        input.value.replace(/\s/g, '').toUpperCase(),
      );
      if (!groups) {
        throw ctx.fail(
          'invalid_identifier',
          'ISWC must be T plus ten digits with optional group punctuation, e.g. T-010.140.236-1.',
        );
      }
      const identifier = `T-${groups[1]}.${groups[2]}.${groups[3]}-${groups[4]}`;
      let envelope: { works?: RawWork[] };
      try {
        envelope = await service.resolveIswc(identifier, ctx, { signal: ctx.signal });
      } catch (error: unknown) {
        const reason = classifyIdentifierError(error);
        if (reason === 'invalid_identifier')
          throw ctx.fail('invalid_identifier', `Identifier "${input.value}" — invalid_identifier.`);
        if (reason === 'identifier_not_found')
          throw ctx.fail(
            'identifier_not_found',
            `Identifier "${input.value}" — identifier_not_found.`,
          );
        throw error;
      }
      const works = (envelope.works ?? []).map((w) => ({
        mbid: w.id,
        title: w.title ?? '',
        ...(w.type ? { type: w.type } : {}),
      }));
      if (works.length === 0) {
        throw ctx.fail('identifier_not_found', `No work carries ISWC ${input.value}.`);
      }
      return { result: { kind: 'works' as const, identifier, works } };
    }

    // barcode — Lucene search filter on releases (ranked, not a dedicated endpoint).
    // The value is interpolated into a Lucene query, so it must be pure digits:
    // anything else (`*`, `OR`, a field clause) would widen the search instead of
    // identifying a release. Printed barcodes group digits with spaces or hyphens.
    const barcode = input.value.replace(/[\s-]+/g, '');
    if (!/^\d+$/.test(barcode)) {
      throw ctx.fail(
        'invalid_identifier',
        `Barcode "${input.value}" is not a UPC/EAN — expected digits only (spaces and hyphens are ignored).`,
      );
    }
    const query = `barcode:${barcode}`;
    const envelope = await service.search(
      'release',
      query,
      { limit: BARCODE_LIMIT, offset: 0 },
      ctx,
      { signal: ctx.signal },
    );
    const releases = (envelope.releases ?? []).map((r: RawRelease) => ({
      mbid: r.id,
      title: r.title ?? '',
      artistCredit: artistCreditString(normalizeArtistCredits(r['artist-credit'])),
      ...(r.date ? { date: r.date } : {}),
      ...(r.country ? { country: r.country } : {}),
      score: typeof r.score === 'number' ? r.score : 0,
      ...mapReleaseEdition(r),
    }));
    if (releases.length === 0) {
      throw ctx.fail('identifier_not_found', `No release carries barcode ${barcode}.`);
    }
    if (envelope.count > BARCODE_LIMIT) {
      ctx.enrich.notice(
        `Showing ${releases.length} of ${envelope.count} releases. Continue with musicbrainz_search_entities (entityType=release, query=${query}, offset=${releases.length}).`,
      );
    }
    return {
      result: {
        kind: 'releases' as const,
        identifier: barcode,
        totalCount: envelope.count,
        releases,
      },
    };
  },

  format: (output) => {
    const result = output.result;
    const lines: string[] = [
      `## Identifier lookup: ${result.kind === 'links' ? `<${result.identifier}>` : safeText(result.identifier)}`,
      `**Kind:** ${safeText(result.kind)}`,
    ];
    if (result.kind === 'recordings') {
      lines.push(`**Resolved to ${result.recordings.length} recording(s):**`);
      for (const r of result.recordings) {
        lines.push(
          `- **${safeText(r.title)}** — ${safeText(r.artistCredit)}${r.length ? ` (${r.length})` : ''} — ${r.mbid}`,
        );
      }
    } else if (result.kind === 'works') {
      lines.push(`**Resolved to ${result.works.length} work(s):**`);
      for (const w of result.works) {
        lines.push(
          `- **${safeText(w.title)}**${w.type ? ` (${safeText(w.type)})` : ''} — ${w.mbid}`,
        );
      }
    } else if (result.kind === 'links') {
      for (const entity of result.entities) {
        lines.push(
          `- ${entity.entityType} — ${safeText(entity.name)} — ${entity.mbid} — ${safeText(entity.relationshipType)}`,
        );
      }
    } else {
      lines.push(`**Resolved to ${result.releases.length} release(s):**`);
      lines.push(`**Total matches:** ${result.totalCount}`);
      for (const r of result.releases) {
        const meta = [r.date, r.country].filter(Boolean).join(', ');
        lines.push(
          `- **${safeText(r.title)}** — ${safeText(r.artistCredit)}${meta ? ` (${meta})` : ''} [score ${r.score}] — ${r.mbid}`,
        );
        lines.push(...renderReleaseEdition(r));
      }
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
