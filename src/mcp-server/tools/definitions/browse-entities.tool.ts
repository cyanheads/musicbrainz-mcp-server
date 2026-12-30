/**
 * @fileoverview musicbrainz_browse_entities — paginate the COMPLETE set of
 * entities linked to a parent MBID: every release on a label, every release-group
 * by an artist, every recording of a work or release, every release in a group.
 * Enumerates entities rather than ordered tracks or performance relationship details.
 * @module mcp-server/tools/definitions/browse-entities.tool
 */

import { tool, z } from '@cyanheads/mcp-ts-core';
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { isListenBrainzEntityType } from '@/services/listenbrainz/listenbrainz-service.js';
import { normalizeMbid } from '@/services/musicbrainz/mbid.js';
import {
  getMusicBrainzService,
  MusicBrainzService,
} from '@/services/musicbrainz/musicbrainz-service.js';
import type {
  BrowseLink,
  EntityType,
  RawArtist,
  RawLabel,
  RawRecording,
  RawRelease,
  RawReleaseGroup,
  RawSeries,
  RawSeriesRelation,
  RawWork,
  ReleaseGroupStatus,
  SeriesTargetType,
} from '@/services/musicbrainz/types.js';
import { applyPageLimit, PageLimit, pageNotice } from './_pagination.js';
import {
  artistCreditString,
  CoverArtStubSchema,
  classifyMbidError,
  enrichWithListenCounts,
  formatDuration,
  ListenCountsFieldsSchema,
  ListenCountsInput,
  MbidInput,
  normalizeArtistCredits,
  normalizeCoverArtStub,
  RecordingIsrcsSchema,
  renderCoverArtStub,
  safeText,
} from './_shared.js';
import {
  mapReleaseEdition,
  ReleaseEditionSchema,
  renderReleaseEdition,
} from './release-edition.js';

const TARGET_TYPES = ['artist', 'release-group', 'release', 'recording', 'work', 'label'] as const;

const PARENTS: Record<EntityType, readonly BrowseLink[]> = {
  artist: ['area', 'recording', 'release', 'release-group', 'work'],
  label: ['area', 'release'],
  'release-group': ['artist', 'release', 'series'],
  release: ['area', 'artist', 'label', 'recording', 'release-group', 'series', 'track_artist'],
  recording: ['artist', 'release', 'series', 'work'],
  work: ['artist', 'series'],
};

const SERIES_TARGET_KEY: Record<
  SeriesTargetType,
  'release_group' | 'release' | 'recording' | 'work'
> = {
  'release-group': 'release_group',
  release: 'release',
  recording: 'recording',
  work: 'work',
};

function isSeriesTargetType(type: EntityType): type is SeriesTargetType {
  return type === 'release-group' || type === 'release' || type === 'recording' || type === 'work';
}

/**
 * Filter series relations to membership links for `targetType` and return a
 * sorted shallow copy (ascending by finite `ordering-key`, unkeyed last, ties
 * preserving upstream order) without mutating cached `raw.relations`.
 */
function extractOrderedSeriesMembers(
  raw: RawSeries,
  targetType: SeriesTargetType,
): Array<{
  entity: RawReleaseGroup | RawRelease | RawRecording | RawWork;
  seriesNumber?: string;
}> {
  const targetKey = SERIES_TARGET_KEY[targetType];
  const expectedDirection = targetType === 'work' ? 'forward' : 'backward';
  const relations: readonly RawSeriesRelation[] = Array.isArray(raw.relations) ? raw.relations : [];
  const matched: Array<{
    entity: RawReleaseGroup | RawRelease | RawRecording | RawWork;
    orderingKey: number;
    seriesNumber?: string;
  }> = [];

  for (const rel of relations) {
    if (
      rel?.type !== 'part of' ||
      rel['target-type'] !== targetKey ||
      rel.direction !== expectedDirection
    ) {
      continue;
    }
    const entity = rel[targetKey];
    if (
      !entity ||
      typeof entity !== 'object' ||
      typeof entity.id !== 'string' ||
      !entity.id.trim()
    ) {
      continue;
    }
    const rawOrder = rel['ordering-key'];
    const orderingKey =
      typeof rawOrder === 'number' && Number.isFinite(rawOrder)
        ? rawOrder
        : Number.POSITIVE_INFINITY;
    const rawNumber = rel['attribute-values']?.number;
    const seriesNumber = typeof rawNumber === 'string' ? rawNumber.trim() : '';
    matched.push({
      entity,
      orderingKey,
      ...(seriesNumber ? { seriesNumber } : {}),
    });
  }

  matched.sort((a, b) => (a.orderingKey === b.orderingKey ? 0 : a.orderingKey - b.orderingKey));

  return matched.map(({ entity, seriesNumber }) =>
    seriesNumber ? { entity, seriesNumber } : { entity },
  );
}

const EntityRefSchema = z
  .object({
    mbid: z.string().describe('Entity MBID — chain to the matching musicbrainz_get_* tool.'),
    name: z
      .string()
      .describe('Entity name (artist/label) or title (release-group/release/recording/work).'),
    disambiguation: z.string().optional().describe('Short qualifier. Omitted when absent.'),
    type: z.string().optional().describe('Entity subtype, where applicable. Omitted when absent.'),
    status: z
      .string()
      .optional()
      .describe(
        'Release status (e.g. Official or Bootleg). Omitted for other entity types or when absent.',
      ),
    artistCredit: z
      .string()
      .optional()
      .describe('Credited artist string, for release-group/release/recording. Omitted otherwise.'),
    date: z
      .string()
      .optional()
      .describe('First-release/release date, where applicable. Omitted when absent.'),
    country: z.string().optional().describe('Country code, where applicable. Omitted when absent.'),
    length: z
      .string()
      .optional()
      .describe('Recording length as m:ss. Omitted when not a recording / unknown.'),
    secondaryTypes: z
      .array(z.string())
      .optional()
      .describe(
        'Release-group secondary classifications in upstream order. Omitted when empty; absence does not establish a studio album.',
      ),
    firstReleaseDate: z
      .string()
      .optional()
      .describe('Recording first-release date, possibly partial. Omitted when absent.'),
    ...ReleaseEditionSchema.shape,
    isrcs: RecordingIsrcsSchema,
    coverArt: CoverArtStubSchema.optional().describe(
      'Release artwork availability from MusicBrainz. Omitted for other targets or when both artwork and count are unknown. Use musicbrainz_get_cover_art for image URLs.',
    ),
    seriesNumber: z
      .string()
      .optional()
      .describe(
        'Published entry number within the series (from MusicBrainz attribute-values.number). Omitted when not browsing a series or when unnumbered.',
      ),
    ...ListenCountsFieldsSchema.shape,
  })
  .describe('A lightweight reference to a linked entity.');

function mapEntity(type: EntityType, raw: unknown): z.infer<typeof EntityRefSchema> {
  const base = raw as { id: string; disambiguation?: string };
  const disambiguation = base.disambiguation?.trim();
  const common = { mbid: base.id, ...(disambiguation ? { disambiguation } : {}) };

  if (type === 'artist' || type === 'label') {
    const e = raw as RawArtist | RawLabel;
    return {
      ...common,
      name: e.name ?? '',
      ...(e.type ? { type: e.type } : {}),
      ...(e.country ? { country: e.country } : {}),
    };
  }
  if (type === 'work') {
    const e = raw as RawWork;
    return { ...common, name: e.title ?? '', ...(e.type ? { type: e.type } : {}) };
  }
  if (type === 'recording') {
    const e = raw as RawRecording;
    const length = formatDuration(e.length);
    return {
      ...common,
      name: e.title ?? '',
      artistCredit: artistCreditString(normalizeArtistCredits(e['artist-credit'])),
      ...(length ? { length } : {}),
      ...(e.isrcs?.length ? { isrcs: e.isrcs } : {}),
      ...(e['first-release-date'] ? { firstReleaseDate: e['first-release-date'] } : {}),
    };
  }
  const e = raw as RawReleaseGroup | RawRelease;
  const isReleaseGroup = type === 'release-group';
  const date = isReleaseGroup
    ? (e as RawReleaseGroup)['first-release-date']
    : (e as RawRelease).date;
  const subtype = isReleaseGroup ? (e as RawReleaseGroup)['primary-type'] : undefined;
  const status = !isReleaseGroup ? (e as RawRelease).status : undefined;
  const art = isReleaseGroup ? undefined : (e as RawRelease)['cover-art-archive'];
  return {
    ...common,
    name: e.title ?? '',
    ...(subtype ? { type: subtype } : {}),
    ...(isReleaseGroup && (e as RawReleaseGroup)['secondary-types']?.length
      ? { secondaryTypes: (e as RawReleaseGroup)['secondary-types'] }
      : {}),
    ...(status ? { status } : {}),
    artistCredit: artistCreditString(normalizeArtistCredits(e['artist-credit'])),
    ...(date ? { date } : {}),
    ...((e as RawRelease).country ? { country: (e as RawRelease).country as string } : {}),
    ...(!isReleaseGroup ? mapReleaseEdition(e as RawRelease) : {}),
    ...(typeof art?.artwork === 'boolean' || typeof art?.count === 'number'
      ? { coverArt: normalizeCoverArtStub(art) }
      : {}),
  };
}

export const browseEntitiesTool = tool('musicbrainz_browse_entities', {
  title: 'musicbrainz-mcp-server: browse entities',
  description:
    'Paginate entities linked to one parent MBID. Accepted parents by target: artist → area, recording, release, release-group, work; label → area, release; release-group → artist, release, series; release → area, artist, label, recording, release-group, series, track_artist; recording → artist, release, series, work; work → artist, series. link.series returns members in series order with optional published seriesNumber (cached after the first page); type, status, and release_group_status filters do not apply to series. track_artist enumerates releases crediting an artist on tracks but not at release level. Artist release-groups and release-group editions embed one upstream page in get_* lookups; use browse for the complete linked set. Recording browse returns identities; use musicbrainz_get_recording for work relationships and musicbrainz_get_release for ordered tracks. offset pages to any depth; totalCount is the exact filtered upstream total (or total matching series members). Preserve supported type, status and release_group_status filters on continuation. For artist discographies use release_group_status=website-default to match the website overview. Release rows carry status, edition metadata and coverArt availability, release-groups include secondaryTypes, and recordings include firstReleaseDate and ISRCs when available. Set listen_counts=true on artist, release-group, or recording browses to attach opt-in ListenBrainz listenCount and listenerCount for the current page (keeps MusicBrainz or series order; use limit=100 to compare more matches; missing or tiny counts do not mean unpopular; compare within one entity type and rank songs by recording; reflects ListenBrainz plus older Last.fm history, not streams or sales).',
  annotations: { readOnlyHint: true, idempotentHint: true, openWorldHint: true },

  errors: [
    {
      reason: 'invalid_filter',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A nonempty type/status filter has an unknown token or empty pipe-list member, release_group_status has an unsupported value, or an applied filter is unsupported for the target and parent.',
      recovery:
        'Use type only for release-group by artist or release by artist/label/recording/track_artist; use status only for release by artist/label/recording/release-group/track_artist. Separate valid type/status tokens with |. Types: album, single, ep, broadcast, other, audio drama, audiobook, compilation, demo, dj-mix, field recording, interview, live, mixtape/street, remix, soundtrack, spokenword. Statuses: official, promotion, bootleg, pseudo-release, withdrawn, cancelled. Use release_group_status (website-default or all) only for release-group by artist. Omit unsupported filters.',
    },
    {
      reason: 'invalid_link',
      code: JsonRpcErrorCode.ValidationError,
      when: 'A parent key is unknown, aliases collide, not exactly one nonempty parent is supplied, or the MBID/parent combination is invalid.',
      recovery:
        'Provide exactly one parent key with a nonzero hexadecimal UUID MBID. Accepted parents by target: artist → area, recording, release, release-group, work; label → area, release; release-group → artist, release, series; release → area, artist, label, recording, release-group, series, track_artist; recording → artist, release, series, work; work → artist, series. releaseGroup and release_group alias release-group; never combine aliases. track_artist uses an artist MBID; verify it with musicbrainz_get_artist.',
    },
    {
      reason: 'entity_not_found',
      code: JsonRpcErrorCode.NotFound,
      when: 'The link MBID is well-formed but no such parent entity exists (HTTP 404).',
      recovery:
        'No parent entity exists with that MBID. For area links, call musicbrainz_search_entities with entityType=area and use the result MBID, or use areaId from a known artist or label. For series links, call musicbrainz_search_entities with entityType=series and use the result MBID. For track_artist links, verify the artist with musicbrainz_get_artist or musicbrainz_search_entities. For other parents, verify the ID with the matching musicbrainz_get_* tool or musicbrainz_search_entities.',
    },
    {
      reason: 'listen_counts_unsupported',
      code: JsonRpcErrorCode.ValidationError,
      when: 'listen_counts is true for an entity type other than artist, release-group, or recording.',
      recovery:
        'Set listen_counts to false or omit it for this entity type, or query artist, release-group, or recording rows.',
    },
  ],

  input: z.object({
    target_type: z.enum(TARGET_TYPES).describe('The entity type to enumerate (the children).'),
    link: z
      .object({
        artist: MbidInput.optional().describe(
          'Parent artist MBID (e.g. release-groups/recordings/releases by this artist).',
        ),
        track_artist: MbidInput.optional().describe(
          'Artist MBID for release-only browse: releases crediting the artist on tracks but not at release level.',
        ),
        label: MbidInput.optional().describe('Parent label MBID (releases on this label).'),
        'release-group': MbidInput.optional().describe(
          'Parent release-group MBID (releases in this group).',
        ),
        release: MbidInput.optional().describe(
          'Parent release MBID (artists, labels, release-groups, or recording entities in this edition; recordings are not ordered tracks).',
        ),
        releaseGroup: MbidInput.optional().describe(
          'Alias for release-group; use only one spelling.',
        ),
        release_group: MbidInput.optional().describe(
          'Alias for release-group; use only one spelling.',
        ),
        recording: MbidInput.optional().describe(
          'Parent recording MBID (artists or releases linked to this recording).',
        ),
        work: MbidInput.optional().describe(
          'Parent work MBID (artists or recordings linked to this work).',
        ),
        area: MbidInput.optional().describe(
          'Parent area MBID for artists, labels, or releases. Resolve it with musicbrainz_search_entities using entityType=area.',
        ),
        series: MbidInput.optional().describe(
          'Parent series MBID for release-group, release, recording, or work members in series order. Resolve it with musicbrainz_search_entities using entityType=series.',
        ),
      })
      .catchall(z.unknown())
      .describe(
        'Exactly one parent MBID. The valid key depends on target_type (see the description).',
      ),
    type: z
      .string()
      .optional()
      .describe(
        'Pipe-separated release types: album, single, ep, broadcast, other, audio drama, audiobook, compilation, demo, dj-mix, field recording, interview, live, mixtape/street, remix, soundtrack, spokenword. Supported for release-group by artist and release by artist/label/recording/track_artist. Primary types union; primary and secondary categories intersect; release-group by artist requires all secondary types. Tokens are trimmed/lowercased; blank means absent.',
      ),
    status: z
      .string()
      .optional()
      .describe(
        'Pipe-separated statuses for release by artist/label/recording/release-group/track_artist: official, promotion, bootleg, pseudo-release, withdrawn, cancelled. Tokens are trimmed/lowercased and unioned; blank means absent.',
      ),
    release_group_status: z
      .string()
      .optional()
      .describe(
        'Release-group visibility, only for release-group by artist. website-default excludes groups with only promotional, bootleg or pseudo-releases; all includes every group. Omit for the upstream default (all).',
      ),
    limit: PageLimit,
    offset: z
      .number()
      .int()
      .min(0)
      .default(0)
      .describe('Result offset for deep pagination (0-based).'),
    listen_counts: ListenCountsInput,
  }),

  output: z.object({
    targetType: z.string().describe('The entity type that was enumerated.'),
    linkType: z
      .string()
      .describe(
        'The parent link type used (artist, track_artist, label, release-group, release, recording, work, area, or series).',
      ),
    linkMbid: z.string().describe('The parent MBID that was browsed.'),
    entities: z
      .array(EntityRefSchema)
      .describe(
        'This page of linked entities, in upstream order (or series order for link.series).',
      ),
    offset: z.number().describe('The offset used for this page.'),
    type: z
      .string()
      .optional()
      .describe('Canonical applied pipe-separated type filter; preserve on continuation.'),
    status: z
      .string()
      .optional()
      .describe('Canonical applied pipe-separated status filter; preserve on continuation.'),
    release_group_status: z
      .enum(['website-default', 'all'])
      .optional()
      .describe('Explicit artist release-group visibility filter; preserve on continuation.'),
  }),

  enrichment: {
    totalCount: z
      .number()
      .describe(
        'True total number of linked entities upstream (the {type}-count field, or total matching members for link.series).',
      ),
    truncated: z
      .boolean()
      .optional()
      .describe(
        'True when more entities remain beyond this page (offset + shown < totalCount). Absent when the page is complete.',
      ),
    shown: z
      .number()
      .optional()
      .describe('Number of entities returned in this page. Absent when not truncated.'),
    cap: z
      .number()
      .optional()
      .describe('The page size that was applied. Absent when not truncated.'),
    notice: z
      .string()
      .optional()
      .describe(
        'How to page further when results remain, guidance when empty (including series type mismatch), or ListenBrainz listen-count scope/availability notices.',
      ),
  },

  async handler(input, ctx) {
    ctx.log.info('musicbrainz_browse_entities', { target: input.target_type });
    const service = getMusicBrainzService();

    const acceptedKeys = [
      'artist',
      'track_artist',
      'label',
      'release-group',
      'release',
      'recording',
      'work',
      'area',
      'series',
    ];
    const aliases = ['releaseGroup', 'release_group'];
    const unknownKeys = Object.keys(input.link).filter(
      (key) => !acceptedKeys.includes(key) && !aliases.includes(key),
    );
    if (unknownKeys.length) {
      throw ctx.fail(
        'invalid_link',
        `Unknown link key(s): ${unknownKeys.join(', ')}. Accepted keys: ${acceptedKeys.join(', ')}.`,
      );
    }
    const groupKeys = ['release-group', ...aliases].filter((key) => Object.hasOwn(input.link, key));
    if (groupKeys.length > 1) {
      throw ctx.fail(
        'invalid_link',
        `release-group alias collision: ${groupKeys.join(', ')}. Supply only one spelling.`,
      );
    }
    const normalizedLink = Object.fromEntries(
      Object.entries(input.link).map(([key, value]) => [
        aliases.includes(key) ? 'release-group' : key,
        value,
      ]),
    );
    const linkEntries = Object.entries(normalizedLink).filter(
      ([, v]) => typeof v === 'string' && v.length > 0,
    ) as [BrowseLink, string][];
    const first = linkEntries[0];
    if (linkEntries.length !== 1 || !first) {
      throw ctx.fail(
        'invalid_link',
        `Provide exactly one link MBID — received ${linkEntries.length}.`,
      );
    }
    const [linkType, suppliedMbid] = first;
    if (!PARENTS[input.target_type].includes(linkType)) {
      throw ctx.fail(
        'invalid_link',
        `Unsupported browse pair: ${input.target_type} by ${linkType}. Accepted parents for ${input.target_type}: ${PARENTS[input.target_type].join(', ')}.`,
      );
    }
    const filters: { type?: string; status?: string; release_group_status?: ReleaseGroupStatus } =
      {};
    const releaseGroupStatus = input.release_group_status;
    if (releaseGroupStatus !== undefined) {
      if (input.target_type !== 'release-group' || linkType !== 'artist') {
        throw ctx.fail(
          'invalid_filter',
          'release_group_status applies only to release-group browse by artist.',
        );
      }
      if (releaseGroupStatus !== 'website-default' && releaseGroupStatus !== 'all') {
        throw ctx.fail('invalid_filter', 'release_group_status must be website-default or all.');
      }
      filters.release_group_status = releaseGroupStatus;
    }
    for (const field of ['type', 'status'] as const) {
      const supplied = input[field]?.trim();
      if (!supplied) continue;
      const releaseParents =
        field === 'type'
          ? ['artist', 'label', 'recording', 'track_artist']
          : ['artist', 'label', 'recording', 'release-group', 'track_artist'];
      const supported =
        (input.target_type === 'release' && releaseParents.includes(linkType)) ||
        (field === 'type' && input.target_type === 'release-group' && linkType === 'artist');
      if (!supported) {
        throw ctx.fail(
          'invalid_filter',
          `${field} is not supported for ${input.target_type} by ${linkType}; omit this filter.`,
        );
      }
      const tokens = supplied.split('|').map((token) => token.trim().toLowerCase());
      const vocabulary =
        field === 'type'
          ? [
              'album',
              'single',
              'ep',
              'broadcast',
              'other',
              'audio drama',
              'audiobook',
              'compilation',
              'demo',
              'dj-mix',
              'field recording',
              'interview',
              'live',
              'mixtape/street',
              'remix',
              'soundtrack',
              'spokenword',
            ]
          : ['official', 'promotion', 'bootleg', 'pseudo-release', 'withdrawn', 'cancelled'];
      if (tokens.some((token) => !vocabulary.includes(token))) {
        throw ctx.fail(
          'invalid_filter',
          `Invalid ${field} filter: use nonempty pipe-separated tokens from ${vocabulary.join(', ')}.`,
        );
      }
      filters[field] = tokens.join('|');
    }
    let linkMbid: string;
    try {
      linkMbid = normalizeMbid(suppliedMbid);
    } catch (error: unknown) {
      if (classifyMbidError(error) === 'invalid_mbid') {
        throw ctx.fail(
          'invalid_link',
          'Malformed link MBID: supply a nonzero hyphenated hexadecimal UUID.',
        );
      }
      throw error;
    }

    if (input.listen_counts && !isListenBrainzEntityType(input.target_type)) {
      throw ctx.fail(
        'listen_counts_unsupported',
        `ListenBrainz listen counts are not supported for target_type=${input.target_type}.`,
      );
    }

    const limit = applyPageLimit(input.limit, 'musicbrainz_browse_entities', ctx);
    let entities: z.infer<typeof EntityRefSchema>[];
    let total: number;
    let emptyNotice = `No ${input.target_type} entities are linked to ${linkType} ${linkMbid}.`;

    try {
      if (linkType === 'series' && isSeriesTargetType(input.target_type)) {
        const rawSeries = await service.lookupSeries(linkMbid, input.target_type, ctx, {
          signal: ctx.signal,
        });
        const ordered = extractOrderedSeriesMembers(rawSeries, input.target_type);
        total = ordered.length;
        const page = ordered.slice(input.offset, input.offset + limit);
        entities = page.map(({ entity, seriesNumber }) => {
          const mapped = mapEntity(input.target_type, entity);
          return seriesNumber ? { ...mapped, seriesNumber } : mapped;
        });
        const seriesType = typeof rawSeries.type === 'string' ? rawSeries.type.trim() : '';
        if (seriesType) {
          emptyNotice = `No ${input.target_type} entities are linked to series ${linkMbid}. MusicBrainz classifies this series as "${seriesType}"; verify target_type matches its members.`;
        }
      } else {
        const envelope = await service.browse(
          input.target_type,
          { link: linkType, linkMbid, limit, offset: input.offset, ...filters },
          ctx,
          { signal: ctx.signal },
        );
        const key = MusicBrainzService.pluralKey(input.target_type);
        const rawEntities: readonly unknown[] = envelope[key] ?? [];
        entities = rawEntities.map((e) => mapEntity(input.target_type, e));
        total = envelope[`${input.target_type}-count`];
      }
    } catch (error: unknown) {
      const reason = classifyMbidError(error);
      if (error instanceof McpError && error.code === JsonRpcErrorCode.ValidationError) {
        throw ctx.fail(
          'invalid_link',
          `MusicBrainz rejected the browse query ${input.target_type} by ${linkType}; verify the parent type and MBID.`,
        );
      }
      if (reason === 'entity_not_found') {
        throw ctx.fail('entity_not_found', `No ${linkType} exists with MBID ${linkMbid}.`);
      }
      throw error;
    }

    let listenNotice: string | undefined;
    if (input.listen_counts && isListenBrainzEntityType(input.target_type)) {
      const isPartialPage = input.offset > 0 || input.offset + entities.length < total;
      const enriched = await enrichWithListenCounts(
        input.target_type,
        entities,
        isPartialPage,
        ctx,
      );
      entities = enriched.rows;
      listenNotice = enriched.notice;
    }

    ctx.enrich.total(total);
    const remaining = total - (input.offset + entities.length);
    if (remaining > 0) ctx.enrich.truncated({ shown: entities.length, cap: limit });
    const paging = pageNotice(
      total,
      input.offset,
      entities.length,
      input.limit,
      limit,
      emptyNotice,
    );
    const filterNotice = Object.entries(filters)
      .map(([key, value]) => `${key}=${value}`)
      .join('; ');
    const baseNotice = paging
      ? filterNotice
        ? `${paging} Preserve applied filters: ${filterNotice}.`
        : paging
      : undefined;
    const notice = [baseNotice, listenNotice].filter(Boolean).join(' ');
    if (notice) ctx.enrich.notice(notice);

    return {
      targetType: input.target_type,
      linkType,
      linkMbid,
      entities,
      offset: input.offset,
      ...filters,
    };
  },

  format: (result) => {
    const lines = [
      `## Browse ${result.targetType} by ${result.linkType}`,
      `**Parent:** ${result.linkMbid} | **Offset:** ${result.offset} | **This page:** ${result.entities.length}`,
    ];
    if (result.type) lines.push(`**Type filter:** ${safeText(result.type)}`);
    if (result.status) lines.push(`**Status filter:** ${safeText(result.status)}`);
    if (result.release_group_status) {
      lines.push(`**Release-group status filter:** ${result.release_group_status}`);
    }
    for (const e of result.entities) {
      const meta = [
        e.seriesNumber ? `Series number: ${safeText(e.seriesNumber)}` : null,
        e.type ? safeText(e.type) : null,
        e.status ? safeText(e.status) : null,
        e.artistCredit ? safeText(e.artistCredit) : null,
        e.date,
        e.country,
        e.length,
        e.secondaryTypes?.map(safeText).join(', '),
        e.firstReleaseDate ? `First release: ${safeText(e.firstReleaseDate)}` : null,
        e.listenCount !== undefined ? `Listens: ${e.listenCount}` : null,
        e.listenerCount !== undefined ? `Listeners: ${e.listenerCount}` : null,
      ]
        .filter(Boolean)
        .join(' · ');
      lines.push(
        `- **${safeText(e.name)}**${e.disambiguation ? ` (${safeText(e.disambiguation)})` : ''}${meta ? ` — ${meta}` : ''} — ${e.mbid}`,
      );
      lines.push(...renderReleaseEdition(e));
      if (e.coverArt) lines.push(`  - ${renderCoverArtStub(e.coverArt)}`);
      if (e.isrcs) lines.push(`  - ISRCs: ${e.isrcs.map(safeText).join(', ')}`);
    }
    return [{ type: 'text', text: lines.join('\n') }];
  },
});
