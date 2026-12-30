/**
 * @fileoverview Browse contract tests for parent keys, pagination, and entity fields.
 * @module tests/tools/browse-entities.test
 */
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

const browse = vi.fn();
const lookupSeries = vi.fn();
const getPopularity = vi.fn();

vi.mock('@/services/musicbrainz/musicbrainz-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/musicbrainz/musicbrainz-service.js')>()),
  getMusicBrainzService: () => ({ browse, lookupSeries }),
}));
vi.mock('@/services/listenbrainz/listenbrainz-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/listenbrainz/listenbrainz-service.js')>()),
  getListenBrainzService: () => ({ getPopularity }),
}));

const { browseEntitiesTool } = await import(
  '@/mcp-server/tools/definitions/browse-entities.tool.js'
);
const MBID = 'b1392450-e666-3926-a536-22c65f834433';
afterEach(() => {
  browse.mockReset();
  lookupSeries.mockReset();
  getPopularity.mockReset();
});

describe('browse contract characterization', () => {
  it.each([
    [0, 0, [], 'No release entities'],
    [7, 7, [], 'exhausted'],
    [7, 9, [], 'exhausted'],
    [7, 2, [], 'empty page'],
    [7, 2, [{ id: MBID, title: 'Edition' }], 'offset=3'],
  ])(
    'reports paging accurately for total %s offset %s',
    async (total, offset, releases, notice) => {
      browse.mockResolvedValueOnce({ 'release-count': total, releases });
      const result = await runToolContract(browseEntitiesTool, {
        target_type: 'release',
        link: { label: MBID },
        offset,
      });
      expect(result.structuredContent).toMatchObject({
        offset,
        totalCount: total,
        notice: expect.stringContaining(notice),
      });
      expect(JSON.stringify(result.content)).toContain(notice);
      if (releases.length === 0) expect(JSON.stringify(result.content)).not.toContain('continue');
    },
  );
  it('clamps 101 and merges short-page guidance', async () => {
    browse.mockResolvedValueOnce({
      'release-count': 200,
      releases: [{ id: MBID, title: 'Edition' }],
    });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { label: MBID },
      limit: 101,
      offset: 4,
    });
    expect(result.structuredContent).toMatchObject({
      notice: expect.stringContaining('101'),
      cap: 100,
    });
    expect(JSON.stringify(result.content)).toContain('100');
    expect(JSON.stringify(result.content)).toContain('offset=5');
    expect(browse).toHaveBeenCalledWith(
      'release',
      { link: 'label', linkMbid: MBID, limit: 100, offset: 4 },
      expect.anything(),
      expect.anything(),
    );
  });
  const parents = [
    'area',
    'artist',
    'label',
    'recording',
    'release',
    'release-group',
    'series',
    'work',
  ];
  const pairs = {
    artist: ['area', 'recording', 'release', 'release-group', 'work'],
    label: ['area', 'release'],
    'release-group': ['artist', 'release', 'series'],
    release: ['area', 'artist', 'label', 'recording', 'release-group', 'series'],
    recording: ['artist', 'release', 'series', 'work'],
    work: ['artist', 'series'],
  };
  for (const target_type of [
    'artist',
    'label',
    'release-group',
    'release',
    'recording',
    'work',
  ] as const) {
    const accepted = pairs[target_type];
    it.each(parents)(`validates ${target_type} by %s independently of MBID`, async (parent) => {
      browse.mockResolvedValueOnce({ [`${target_type}-count`]: 0 });
      lookupSeries.mockResolvedValueOnce({ id: MBID, relations: [] });
      const result = await runToolContract(browseEntitiesTool, {
        target_type,
        link: { [parent]: MBID },
      });
      if (accepted.includes(parent)) {
        expect(result.isError).not.toBe(true);
        if (parent === 'series') {
          expect(lookupSeries).toHaveBeenCalledOnce();
          expect(browse).not.toHaveBeenCalled();
        } else {
          expect(browse).toHaveBeenCalledOnce();
          expect(lookupSeries).not.toHaveBeenCalled();
        }
      } else {
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_link' } },
        });
        expect(JSON.stringify(result.content)).toContain('Unsupported');
        expect(browse).not.toHaveBeenCalled();
        expect(lookupSeries).not.toHaveBeenCalled();
      }
    });
  }
  it('describes residual upstream domain rejection without blaming the UUID', async () => {
    browse.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.ValidationError, 'HTTP 400', { status: 400 }),
    );
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { label: MBID },
    });
    expect(result.structuredContent).toMatchObject({ error: { data: { reason: 'invalid_link' } } });
    expect(JSON.stringify(result.content)).toContain('rejected');
    expect(JSON.stringify(result.content)).not.toContain('Malformed');
  });
  it.each([0, 2, 4, 6])('preserves upstream totals at offset %s', async (offset) => {
    const releases = offset < 4 ? [{ id: `${offset}`, title: 'Edition', status: 'Official' }] : [];
    browse.mockResolvedValueOnce({ 'release-count': 4, releases });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { 'release-group': MBID },
      limit: 2,
      offset,
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ offset, totalCount: 4 });
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: 'text',
          text: expect.stringContaining(`Offset:** ${offset}`),
        }),
      ]),
    );
  });
});

describe('browse parent and release fields', () => {
  it.each([
    [
      { artwork: true, count: 43, front: false, back: false },
      { exists: true, count: 43, front: false, back: false },
      'exists: yes, count: 43, front: no, back: no',
    ],
    [
      { artwork: false, count: 0, front: false, back: false },
      { exists: false, count: 0, front: false, back: false },
      'exists: no, count: 0, front: no, back: no',
    ],
    [{ artwork: false, count: 2 }, { exists: true, count: 2 }, 'exists: yes, count: 2'],
    [{ count: 0 }, { exists: false, count: 0 }, 'exists: no, count: 0'],
    [{ artwork: true }, { exists: true }, 'exists: yes'],
    [{ front: true }, undefined, undefined],
    [{}, undefined, undefined],
    [undefined, undefined, undefined],
  ] as const)('keeps edition art evidence %j on its own row', async (stub, expected, rendered) => {
    browse.mockResolvedValueOnce({
      'release-count': 2,
      releases: [
        { id: MBID, title: 'One', 'cover-art-archive': stub },
        { id: 'other', title: 'Two' },
      ],
    });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { artist: MBID },
    });
    const rows = (result.structuredContent as { entities: { coverArt?: object }[] }).entities;
    const lines = result.content.flatMap((block) =>
      block.type === 'text' ? block.text.split('\n') : [],
    );
    expect(rows[1]).not.toHaveProperty('coverArt');
    if (expected) {
      expect(rows[0]?.coverArt).toEqual(expected);
      expect(lines[lines.findIndex((line) => line.includes('**One**')) + 1]).toBe(
        `  - **Cover art:** ${rendered}`,
      );
    } else {
      expect(rows[0]).not.toHaveProperty('coverArt');
      expect(lines.join('\n')).not.toContain('Cover art');
    }
    expect(browse).toHaveBeenCalledOnce();
  });
  it.each(['artist', 'release', 'work'])(
    'keeps recording ISRCs in order by %s without edition art',
    async (parent) => {
      browse.mockResolvedValueOnce({
        'recording-count': 2,
        recordings: [
          {
            id: MBID,
            title: 'First',
            isrcs: ['GBBKS1700107', 'GBAYE9701274'],
            'cover-art-archive': { count: 3 },
          },
          { id: 'other', title: 'Second', isrcs: [] },
        ],
      });
      const result = await runToolContract(browseEntitiesTool, {
        target_type: 'recording',
        link: { [parent]: MBID },
      });
      const rows = (result.structuredContent as { entities: object[] }).entities;
      expect(rows[0]).toMatchObject({ isrcs: ['GBBKS1700107', 'GBAYE9701274'] });
      expect(rows[0]).not.toHaveProperty('coverArt');
      expect(rows[1]).not.toHaveProperty('isrcs');
      const text = JSON.stringify(result.content);
      expect(text).toContain('GBBKS1700107, GBAYE9701274');
      expect(text).not.toContain('Cover art');
      expect(browse).toHaveBeenCalledOnce();
    },
  );
  it('returns edition metadata without inventing an incomplete media total', async () => {
    browse.mockResolvedValueOnce({
      'release-count': 2,
      releases: [
        {
          id: MBID,
          title: 'Shellac edition',
          barcode: '',
          packaging: null,
          media: [
            { format: 'Shellac', 'track-count': 2 },
            { format: 'Vinyl', 'track-count': 4 },
          ],
          'label-info': [{ 'catalog-number': '14', label: null }],
        },
        {
          id: 'sparse-edition',
          title: 'Sparse edition',
          barcode: null,
          media: [{ format: 'Vinyl', 'track-count': 5 }, { format: null }],
          'release-events': [{ date: '1939', area: { 'iso-3166-1-codes': ['US'] } }],
        },
      ],
    });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { label: MBID },
    });
    const entities = (result.structuredContent as { entities: object[] }).entities;
    expect(entities[0]).toMatchObject({
      barcode: '',
      formats: ['Shellac', 'Vinyl'],
      trackCount: 6,
      labelInfo: [{ catalogNumber: '14' }],
    });
    expect(entities[0]).not.toHaveProperty('packaging');
    expect(entities[1]).toMatchObject({
      formats: ['Vinyl'],
      releaseEvents: [{ date: '1939', country: 'US' }],
    });
    expect(entities[1]).not.toHaveProperty('barcode');
    expect(entities[1]).not.toHaveProperty('trackCount');
    const text = JSON.stringify(result.content);
    for (const value of [
      'None (confirmed)',
      'Shellac, Vinyl',
      'Track count:** 6',
      'cat# 14',
      '1939 (US)',
    ]) {
      expect(text).toContain(value);
    }
  });

  it.each([
    [
      'release-group',
      'release-groups',
      { 'secondary-types': ['Compilation', 'Live'] },
      { secondaryTypes: ['Compilation', 'Live'] },
      ['Compilation', 'Live'],
    ],
    ['release-group', 'release-groups', { 'secondary-types': [] }, {}, []],
    [
      'recording',
      'recordings',
      { 'first-release-date': '1997' },
      { firstReleaseDate: '1997' },
      ['1997'],
    ],
    ['recording', 'recordings', {}, {}, []],
  ] as const)(
    'preserves sparse %s browse metadata %j',
    async (target_type, key, raw, expected, textValues) => {
      browse.mockResolvedValueOnce({
        [`${target_type}-count`]: 1,
        [key]: [{ id: MBID, title: 'Title', ...raw }],
      });
      const result = await runToolContract(browseEntitiesTool, {
        target_type,
        link: { artist: MBID },
      });
      expect((result.structuredContent as { entities: object[] }).entities[0]).toEqual({
        mbid: MBID,
        name: 'Title',
        artistCredit: 'Unknown artist',
        ...expected,
      });
      for (const value of textValues) expect(JSON.stringify(result.content)).toContain(value);
    },
  );
  it.each(['release-group', 'release', 'recording'] as const)(
    'renders credited %s results on both surfaces',
    async (target_type) => {
      const key = target_type === 'release-group' ? 'release-groups' : `${target_type}s`;
      browse.mockResolvedValueOnce({
        [`${target_type}-count`]: 1,
        [key]: [
          {
            id: MBID,
            title: 'Title',
            'artist-credit': [{ artist: { id: MBID, name: 'Radiohead' }, name: 'Radiohead' }],
          },
        ],
      });
      const result = await runToolContract(browseEntitiesTool, {
        target_type,
        link: { artist: MBID },
      });
      expect(result.structuredContent).toMatchObject({ entities: [{ artistCredit: 'Radiohead' }] });
      expect(JSON.stringify(result.content)).toContain('Radiohead');
    },
  );
  it('preserves the unknown-credit fallback when upstream omits credits', async () => {
    browse.mockResolvedValueOnce({
      'recording-count': 1,
      recordings: [{ id: MBID, title: 'Title' }],
    });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'recording',
      link: { work: MBID },
    });
    expect(result.structuredContent).toMatchObject({
      entities: [{ artistCredit: 'Unknown artist' }],
    });
    expect(JSON.stringify(result.content)).toContain('Unknown artist');
  });
  it.each(['release-group', 'releaseGroup', 'release_group'])('accepts %s', async (key) => {
    browse.mockResolvedValueOnce({
      'release-count': 1,
      releases: [{ id: MBID, title: 'Edition', status: 'Official' }],
    });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { [key]: MBID },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      linkType: 'release-group',
      entities: [{ status: 'Official' }],
    });
    expect((result.structuredContent as { entities: object[] }).entities[0]).not.toHaveProperty(
      'type',
    );
    expect(result.content).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ text: expect.stringContaining('Official') }),
      ]),
    );
  });
  it('accepts a release parent for recording enumeration', async () => {
    browse.mockResolvedValueOnce({ 'recording-count': 0, recordings: [] });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'recording',
      link: { release: MBID },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({ linkType: 'release', totalCount: 0 });
  });
  it.each([
    [{ releaseGroup: MBID, 'release-group': MBID }, 'collision'],
    [{ releaseGroup: MBID, release_group: MBID }, 'collision'],
    [{ misspelled: MBID }, 'misspelled'],
    [{ artist: MBID, misspelled: MBID }, 'misspelled'],
    [{}, 'exactly one'],
    [{ artist: MBID, label: MBID }, 'exactly one'],
  ])('rejects invalid parents %j', async (link, detail) => {
    const result = await runToolContract(browseEntitiesTool, { target_type: 'release', link });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.ValidationError, data: { reason: 'invalid_link' } },
    });
    expect(JSON.stringify(result.content)).toContain(detail);
    expect(browse).not.toHaveBeenCalled();
  });
});

describe('browse_entities — series members (#59)', () => {
  const SERIES_MBID = '6a4b53b9-2756-4afe-93f2-306039d41910';
  const ID1 = '11111111-1111-4111-8111-111111111111';
  const ID2 = '22222222-2222-4222-8222-222222222222';
  const ID3 = '33333333-3333-4333-8333-333333333333';
  const ID4 = '44444444-4444-4444-8444-444444444444';
  const ID5 = '55555555-5555-4555-8555-555555555555';

  it('filters membership relations, sorts a frozen copy (0, ties, unkeyed last), and renders escaped seriesNumber', async () => {
    const rawRelations = Object.freeze([
      // Non-membership and sub-series / wrong-direction / missing-id noise — all filtered out.
      {
        type: 'part of',
        'target-type': 'series',
        direction: 'backward',
        'ordering-key': 0,
        series: { id: 'sub-series', name: 'Sub' },
      },
      {
        type: 'dedicated to',
        'target-type': 'release_group',
        direction: 'backward',
        'ordering-key': 0,
        release_group: { id: 'wrong-rel-type', title: 'Wrong rel type' },
      },
      {
        type: 'part of',
        'target-type': 'release_group',
        direction: 'forward',
        'ordering-key': 0,
        release_group: { id: 'wrong-dir', title: 'Wrong dir' },
      },
      {
        type: 'part of',
        'target-type': 'release_group',
        direction: 'backward',
        'ordering-key': 0,
        release_group: { id: '' },
      },
      // Valid members out of order: unkeyed, tie(2) A, ordering-key 0, tie(2) B, unkeyed B.
      {
        type: 'part of',
        'target-type': 'release_group',
        direction: 'backward',
        'ordering-key': null,
        'attribute-values': { number: '  ' },
        release_group: { id: ID4, title: 'Unkeyed First' },
      },
      {
        type: 'part of',
        'target-type': 'release_group',
        direction: 'backward',
        'ordering-key': 2,
        'attribute-values': { number: '2A' },
        release_group: { id: ID2, title: 'Tie A' },
      },
      {
        type: 'part of',
        'target-type': 'release_group',
        direction: 'backward',
        'ordering-key': 0,
        'attribute-values': { number: 'BWV 0 [special]\n## FAKE' },
        release_group: {
          id: ID1,
          title: 'Zero Key Album',
          'first-release-date': '1971-05-21',
          'artist-credit': [{ name: 'Marvin Gaye', artist: { id: MBID, name: 'Marvin Gaye' } }],
        },
      },
      {
        type: 'part of',
        'target-type': 'release_group',
        direction: 'backward',
        'ordering-key': 2,
        release_group: { id: ID3, title: 'Tie B Unnumbered' },
      },
      {
        type: 'part of',
        'target-type': 'release_group',
        direction: 'backward',
        release_group: { id: ID5, title: 'Unkeyed Second' },
      },
    ]);
    const frozenSeries = Object.freeze({
      id: SERIES_MBID,
      type: 'Release group series',
      relations: rawRelations,
    });
    lookupSeries.mockResolvedValueOnce(frozenSeries);

    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release-group',
      link: { series: SERIES_MBID },
      limit: 10,
    });
    expect(result.isError).not.toBe(true);
    const structured = result.structuredContent as {
      totalCount: number;
      entities: Array<{ mbid: string; name: string; seriesNumber?: string }>;
    };
    expect(structured.totalCount).toBe(5);
    expect(structured.entities.map((e) => e.mbid)).toEqual([ID1, ID2, ID3, ID4, ID5]);
    expect(structured.entities[0]).toMatchObject({
      mbid: ID1,
      name: 'Zero Key Album',
      artistCredit: 'Marvin Gaye',
      date: '1971-05-21',
      seriesNumber: 'BWV 0 [special]\n## FAKE',
    });
    expect(structured.entities[1]?.seriesNumber).toBe('2A');
    // Unnumbered items never invent seriesNumber from ordering-key or index.
    expect(structured.entities[2]).not.toHaveProperty('seriesNumber');
    expect(structured.entities[3]).not.toHaveProperty('seriesNumber');
    expect(structured.entities[4]).not.toHaveProperty('seriesNumber');

    const text = result.content
      .map((block) => (block.type === 'text' ? block.text : ''))
      .join('\n');
    expect(text).toContain('Series number: BWV 0 \\[special\\] ## FAKE');
    expect(text).not.toMatch(/\n##\s*FAKE/);
    expect(text).toContain('Series number: 2A');
    expect(text).not.toContain('Wrong rel type');
    expect(text).not.toContain('Wrong dir');
  });

  it('uses direction="forward" for work series and ignores backward work relations', async () => {
    lookupSeries.mockResolvedValueOnce({
      id: SERIES_MBID,
      type: 'Work series',
      relations: [
        {
          type: 'part of',
          'target-type': 'work',
          direction: 'backward',
          'ordering-key': 1,
          work: { id: ID5, title: 'Wrong Direction Work', type: 'Song' },
        },
        {
          type: 'part of',
          'target-type': 'work',
          direction: 'forward',
          'ordering-key': 2,
          'attribute-values': { number: '2' },
          work: { id: ID2, title: 'happy? part 2. a dim Light', type: 'Song' },
        },
        {
          type: 'part of',
          'target-type': 'work',
          direction: 'forward',
          'ordering-key': 1,
          'attribute-values': { number: '1' },
          work: { id: ID1, title: 'happy? part 1. The LOUDEST', type: 'Song' },
        },
      ],
    });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'work',
      link: { series: SERIES_MBID },
    });
    expect(result.isError).not.toBe(true);
    expect(lookupSeries).toHaveBeenCalledWith(
      SERIES_MBID,
      'work',
      expect.anything(),
      expect.anything(),
    );
    expect(result.structuredContent).toMatchObject({
      totalCount: 2,
      entities: [
        { mbid: ID1, name: 'happy? part 1. The LOUDEST', type: 'Song', seriesNumber: '1' },
        { mbid: ID2, name: 'happy? part 2. a dim Light', type: 'Song', seriesNumber: '2' },
      ],
    });
    const text = JSON.stringify(result.content);
    expect(text).toContain('Series number: 1');
    expect(text).not.toContain('Wrong Direction Work');
  });

  it.each([
    [
      'release',
      'release',
      { id: ID1, title: 'A Caddy for Daddy', country: 'XW', date: '2023-07-07' },
    ],
    ['recording', 'recording', { id: ID1, title: 'FolkMadness - 1 of 13', length: 601000 }],
  ] as const)(
    'browses %s series members with backward direction and slices offset/limit cleanly',
    async (target_type, targetKey, entity) => {
      lookupSeries.mockResolvedValueOnce({
        id: SERIES_MBID,
        relations: [
          {
            type: 'part of',
            'target-type': targetKey,
            direction: 'backward',
            'ordering-key': 2,
            'attribute-values': { number: '2' },
            [targetKey]: { ...entity, id: ID2, title: 'Second' },
          },
          {
            type: 'part of',
            'target-type': targetKey,
            direction: 'backward',
            'ordering-key': 1,
            'attribute-values': { number: '1' },
            [targetKey]: entity,
          },
        ],
      });
      const result = await runToolContract(browseEntitiesTool, {
        target_type,
        link: { series: SERIES_MBID },
        limit: 1,
        offset: 0,
      });
      expect(result.structuredContent).toMatchObject({
        totalCount: 2,
        truncated: true,
        shown: 1,
        cap: 1,
        entities: [{ mbid: ID1, seriesNumber: '1' }],
        notice: expect.stringContaining('offset=1'),
      });
    },
  );

  it('names the upstream series type in the empty notice when target_type mismatches', async () => {
    lookupSeries.mockResolvedValueOnce({
      id: SERIES_MBID,
      type: 'Release group series',
      relations: [],
    });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release',
      link: { series: SERIES_MBID },
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      entities: [],
      totalCount: 0,
      notice: expect.stringContaining('Release group series'),
    });
    expect(JSON.stringify(result.content)).toContain('Release group series');
  });

  it('preserves exact totalCount and exhaustion notice when offset is past the end of a series', async () => {
    lookupSeries.mockResolvedValueOnce({
      id: SERIES_MBID,
      type: 'Work series',
      relations: [
        {
          type: 'part of',
          'target-type': 'work',
          direction: 'forward',
          'ordering-key': 1,
          work: { id: ID1, title: 'One' },
        },
      ],
    });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'work',
      link: { series: SERIES_MBID },
      offset: 5,
    });
    expect(result.structuredContent).toMatchObject({
      entities: [],
      totalCount: 1,
      notice: expect.stringContaining('exhausted'),
    });
    expect(result.structuredContent).not.toHaveProperty('truncated');
  });

  it.each([
    ['release-group', { type: 'album' }],
    ['release', { type: 'album' }],
    ['release', { status: 'official' }],
    ['release-group', { release_group_status: 'website-default' }],
    ['release-group', { release_group_status: 'all' }],
  ] as const)(
    'rejects unsupported filter %j on %s by series as invalid_filter before fetch',
    async (target_type, filter) => {
      const result = await runToolContract(browseEntitiesTool, {
        target_type,
        link: { series: SERIES_MBID },
        ...filter,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_filter' } },
      });
      expect(lookupSeries).not.toHaveBeenCalled();
    },
  );

  it('maps series HTTP 404 to entity_not_found with entityType=series recovery hint', async () => {
    lookupSeries.mockRejectedValueOnce(new McpError(JsonRpcErrorCode.NotFound, 'Not Found'));
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release-group',
      link: { series: SERIES_MBID },
    });
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: {
        data: {
          reason: 'entity_not_found',
          recovery: { hint: expect.stringContaining('entityType=series') },
        },
      },
    });
  });

  it.each(['not-a-uuid', '00000000-0000-0000-0000-000000000000'])(
    'rejects malformed or nil series MBID %s as invalid_link before fetch',
    async (badMbid) => {
      const result = await runToolContract(browseEntitiesTool, {
        target_type: 'release-group',
        link: { series: badMbid },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: { data: { reason: 'invalid_link' } },
      });
      expect(lookupSeries).not.toHaveBeenCalled();
    },
  );
});

describe('browse_entities — ListenBrainz listen_counts (#58 + #59)', () => {
  const SERIES_MBID = '6a4b53b9-2756-4afe-93f2-306039d41910';
  const ID1 = '11111111-1111-4111-8111-111111111111';
  const ID2 = '22222222-2222-4222-8222-222222222222';
  const ID3 = '33333333-3333-4333-8333-333333333333';

  it.each([
    ['release', { artist: MBID }],
    ['release', { series: SERIES_MBID }],
    ['work', { artist: MBID }],
    ['work', { series: SERIES_MBID }],
    ['label', { area: MBID }],
  ] as const)(
    'rejects listen_counts=true on %s by %j with listen_counts_unsupported before any fetch',
    async (target_type, link) => {
      const result = await runToolContract(browseEntitiesTool, {
        target_type,
        link,
        listen_counts: true,
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: {
          code: JsonRpcErrorCode.ValidationError,
          data: { reason: 'listen_counts_unsupported' },
        },
      });
      expect(browse).not.toHaveBeenCalled();
      expect(lookupSeries).not.toHaveBeenCalled();
      expect(getPopularity).not.toHaveBeenCalled();
    },
  );

  it('slices a large series BEFORE calling ListenBrainz so only the page MBIDs are enriched', async () => {
    const relations = Array.from({ length: 150 }, (_, i) => {
      const hex = (i + 1).toString(16).padStart(12, '0');
      const id = `11111111-1111-4111-8111-${hex}`;
      return {
        type: 'part of',
        'target-type': 'release_group',
        direction: 'backward',
        'ordering-key': i + 1,
        'attribute-values': { number: String(i + 1) },
        release_group: { id, title: `Album ${i + 1}` },
      };
    });
    lookupSeries.mockResolvedValueOnce({
      id: SERIES_MBID,
      type: 'Release group series',
      relations,
    });
    const firstId = '11111111-1111-4111-8111-000000000001';
    const secondId = '11111111-1111-4111-8111-000000000002';
    const thirdId = '11111111-1111-4111-8111-000000000003';
    getPopularity.mockResolvedValueOnce(
      new Map([
        [firstId, { listenCount: 9999, listenerCount: 888 }],
        [secondId, { listenCount: 0, listenerCount: 0 }],
        [thirdId, { listenCount: null, listenerCount: null }],
      ]),
    );

    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release-group',
      link: { series: SERIES_MBID },
      limit: 3,
      offset: 0,
      listen_counts: true,
    });
    expect(result.isError).not.toBe(true);
    // Crucial: only 3 sliced MBIDs sent to ListenBrainz, NEVER all 150!
    expect(getPopularity).toHaveBeenCalledExactlyOnceWith(
      'release-group',
      [firstId, secondId, thirdId],
      expect.anything(),
      expect.anything(),
    );
    const entities = (result.structuredContent as { entities: Record<string, unknown>[] }).entities;
    expect(entities[0]).toMatchObject({
      mbid: firstId,
      seriesNumber: '1',
      listenCount: 9999,
      listenerCount: 888,
    });
    expect(entities[1]).toMatchObject({
      mbid: secondId,
      seriesNumber: '2',
      listenCount: 0,
      listenerCount: 0,
    });
    expect(entities[2]).toMatchObject({ mbid: thirdId, seriesNumber: '3' });
    expect(entities[2]).not.toHaveProperty('listenCount');
    expect(entities[2]).not.toHaveProperty('listenerCount');
    const notice = (result.structuredContent as { notice?: string }).notice;
    expect(notice).toContain('offset=3');
    expect(notice).toContain(
      'Listen counts apply only to the 3 rows on this page; use limit=100 to compare more matches.',
    );
    const text = JSON.stringify(result.content);
    expect(text).toContain('Series number: 1');
    expect(text).toContain('Listens: 9999 · Listeners: 888');
    expect(text).toContain('Listens: 0 · Listeners: 0');
  });

  it('skips ListenBrainz on empty or exhausted series pages', async () => {
    lookupSeries.mockResolvedValueOnce({
      id: SERIES_MBID,
      type: 'Recording series',
      relations: [
        {
          type: 'part of',
          'target-type': 'recording',
          direction: 'backward',
          'ordering-key': 1,
          recording: { id: ID1, title: 'Track 1' },
        },
      ],
    });
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'recording',
      link: { series: SERIES_MBID },
      offset: 5,
      listen_counts: true,
    });
    expect(result.isError).not.toBe(true);
    expect(getPopularity).not.toHaveBeenCalled();
  });

  it('composes clamp, pagination, filter, and page-scope listen notices on standard browse', async () => {
    browse.mockResolvedValueOnce({
      'release-group-count': 200,
      'release-groups': [
        { id: ID1, title: 'Album 1' },
        { id: ID2, title: 'Album 2' },
      ],
    });
    getPopularity.mockResolvedValueOnce(
      new Map([
        [ID1, { listenCount: 1000, listenerCount: 100 }],
        [ID2, { listenCount: 2000, listenerCount: 200 }],
      ]),
    );
    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release-group',
      link: { artist: MBID },
      type: 'album',
      limit: 101,
      listen_counts: true,
    });
    const notice = (result.structuredContent as { notice?: string }).notice;
    const text = JSON.stringify(result.content);
    for (const detail of [
      'Requested limit 101 was clamped to 100.',
      'offset=2',
      'Preserve applied filters: type=album.',
      'Listen counts apply only to the 2 rows on this page; use limit=100 to compare more matches.',
    ]) {
      expect(notice).toContain(detail);
      expect(text).toContain(detail);
    }
  });

  it('degrades gracefully when ListenBrainz fails while preserving MusicBrainz rows and seriesNumber', async () => {
    lookupSeries.mockResolvedValueOnce({
      id: SERIES_MBID,
      type: 'Recording series',
      relations: [
        {
          type: 'part of',
          'target-type': 'recording',
          direction: 'backward',
          'ordering-key': 1,
          'attribute-values': { number: '1' },
          recording: { id: ID3, title: 'Track 1' },
        },
      ],
    });
    getPopularity.mockRejectedValueOnce(
      new McpError(JsonRpcErrorCode.RateLimited, 'ListenBrainz pacer shed', {
        reason: 'pacer_shed',
      }),
    );

    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'recording',
      link: { series: SERIES_MBID },
      listen_counts: true,
    });
    expect(result.isError).not.toBe(true);
    expect(result.structuredContent).toMatchObject({
      entities: [{ mbid: ID3, name: 'Track 1', seriesNumber: '1' }],
      notice: expect.stringContaining('ListenBrainz listen counts were unavailable'),
    });
    expect(JSON.stringify(result.content)).toContain('Series number: 1');
    expect(JSON.stringify(result.content)).toContain('ListenBrainz listen counts were unavailable');
  });

  it('emits page-scope listen notice on the final page of a series when offset > 0', async () => {
    lookupSeries.mockResolvedValueOnce({
      id: SERIES_MBID,
      type: 'Release group series',
      relations: [
        {
          type: 'part of',
          'target-type': 'release_group',
          direction: 'backward',
          'ordering-key': 1,
          release_group: { id: ID1, title: 'Album 1' },
        },
        {
          type: 'part of',
          'target-type': 'release_group',
          direction: 'backward',
          'ordering-key': 2,
          release_group: { id: ID2, title: 'Album 2' },
        },
      ],
    });
    getPopularity.mockResolvedValueOnce(new Map([[ID2, { listenCount: 25, listenerCount: 5 }]]));

    const result = await runToolContract(browseEntitiesTool, {
      target_type: 'release-group',
      link: { series: SERIES_MBID },
      limit: 1,
      offset: 1,
      listen_counts: true,
    });
    expect(result.isError).not.toBe(true);
    expect((result.structuredContent as { notice?: string }).notice).toContain(
      'Listen counts apply only to the 1 row on this page; use limit=100 to compare more matches.',
    );
  });

  it('propagates caller AbortSignal cancellation during browse ListenBrainz enrichment', async () => {
    const controller = new AbortController();
    browse.mockResolvedValueOnce({
      'artist-count': 1,
      artists: [{ id: ID1, name: 'Radiohead' }],
    });
    getPopularity.mockImplementationOnce(async () => {
      controller.abort(new Error('caller cancelled'));
      throw controller.signal.reason;
    });

    const result = await runToolContract(
      browseEntitiesTool,
      { target_type: 'artist', link: { area: MBID }, listen_counts: true },
      { context: { signal: controller.signal } },
    );
    expect(result.isError).toBe(true);
    expect(result.structuredContent).toMatchObject({
      error: { code: JsonRpcErrorCode.RequestCancelled },
    });
  });
});
