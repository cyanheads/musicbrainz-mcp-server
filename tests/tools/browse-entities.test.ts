/**
 * @fileoverview Browse contract tests for parent keys, pagination, and entity fields.
 * @module tests/tools/browse-entities.test
 */
import { JsonRpcErrorCode, McpError } from '@cyanheads/mcp-ts-core/errors';
import { runToolContract } from '@cyanheads/mcp-ts-core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';

const browse = vi.fn();
vi.mock('@/services/musicbrainz/musicbrainz-service.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/services/musicbrainz/musicbrainz-service.js')>()),
  getMusicBrainzService: () => ({ browse }),
}));
const { browseEntitiesTool } = await import(
  '@/mcp-server/tools/definitions/browse-entities.tool.js'
);
const MBID = 'b1392450-e666-3926-a536-22c65f834433';
afterEach(() => browse.mockReset());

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
  const parents = ['area', 'artist', 'label', 'recording', 'release', 'release-group', 'work'];
  const pairs = {
    artist: ['area', 'recording', 'release', 'release-group', 'work'],
    label: ['area', 'release'],
    'release-group': ['artist', 'release'],
    release: ['area', 'artist', 'label', 'recording', 'release-group'],
    recording: ['artist', 'release', 'work'],
    work: ['artist'],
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
      const result = await runToolContract(browseEntitiesTool, {
        target_type,
        link: { [parent]: MBID },
      });
      if (accepted.includes(parent)) {
        expect(result.isError).not.toBe(true);
        expect(browse).toHaveBeenCalledOnce();
      } else {
        expect(result.structuredContent).toMatchObject({
          error: { data: { reason: 'invalid_link' } },
        });
        expect(JSON.stringify(result.content)).toContain('Unsupported');
        expect(browse).not.toHaveBeenCalled();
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
