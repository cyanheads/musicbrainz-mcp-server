/**
 * @fileoverview Parse WS/2 URL relations into linked MusicBrainz entities.
 * @module services/musicbrainz/url-relations
 */
import { z } from '@cyanheads/mcp-ts-core';
import { serviceUnavailable } from '@cyanheads/mcp-ts-core/errors';
import type { SearchEntityType } from './types.js';

/** The requested includes also determine which targets callers can follow. */
export const URL_TARGETS = [
  'artist',
  'label',
  'recording',
  'release',
  'release-group',
  'work',
  'area',
] as const satisfies readonly SearchEntityType[];

const Relation = z.looseObject({
  'target-type': z.string().trim().min(1),
  type: z.string().min(1),
});
const Envelope = z.object({ relations: z.array(Relation) });
const Target = z.object({
  id: z.guid().refine((id) => id !== '00000000-0000-0000-0000-000000000000'),
  name: z.string().min(1).optional(),
  title: z.string().min(1).optional(),
});

/** Preserve order and repeated links. A malformed supported row invalidates the whole lookup. */
export function parseUrlRelations(raw: unknown) {
  const malformed = () =>
    serviceUnavailable('MusicBrainz returned malformed URL relationships.', {
      reason: 'musicbrainz_malformed_response',
      recovery: { hint: 'Retry later or search by name with musicbrainz_search_entities.' },
    });
  const result = Envelope.safeParse(raw);
  if (!result.success) throw malformed();
  return result.data.relations.flatMap((relation) => {
    const key = relation['target-type'];
    const type = key === 'release_group' ? 'release-group' : key;
    const entityType = URL_TARGETS.find((target) => target === type);
    if (!entityType) return [];
    const target = Target.safeParse(relation[key]);
    if (!target.success) throw malformed();
    const name =
      entityType === 'artist' || entityType === 'label' || entityType === 'area'
        ? target.data.name
        : target.data.title;
    if (!name) throw malformed();
    return [{ entityType, mbid: target.data.id, name, relationshipType: relation.type }];
  });
}
