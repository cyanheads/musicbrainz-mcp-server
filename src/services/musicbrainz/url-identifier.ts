/**
 * @fileoverview Validate external identifiers and normalize only recognized share URLs.
 * @module services/musicbrainz/url-identifier
 */

const URL_PARTS = /^https?:\/\/([^/?#]+)([^?#]*)(.*)/is;
const SPOTIFY_PATH =
  /^(?:\/[iI][nN][tT][lL]-[A-Za-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,3})?(\/(?:track|album|artist)\/[A-Za-z0-9]{22})$/;

/**
 * Use the URL parser to validate, never to serialize. Even a path with dot segments
 * or an empty query can be a distinct WS/2 resource.
 */
export function canonicalUrl(value: string): string | undefined {
  const trimmed = value.trim();
  const [, authority, path = '', suffix = ''] = URL_PARTS.exec(trimmed) ?? [];
  if (
    !authority ||
    authority.includes('@') ||
    /[\s\p{Cc}\\<>"`]|%(?![\da-f]{2})/iu.test(trimmed) ||
    !trimmed.isWellFormed() ||
    !URL.canParse(trimmed)
  )
    return undefined;

  const host = authority.toLowerCase();

  if (host === 'www.wikidata.org' && /^\/wiki\/Q[1-9]\d*$/.test(path)) {
    return `https://${host}${path}${suffix}`;
  }
  if (host === 'www.discogs.com') {
    const route = /^(\/(?:release|master)\/[1-9]\d*)(?:-[^/]+)?$/.exec(path);
    if (route) return `https://${host}${route[1]}${suffix}`;
  }
  if (host !== 'open.spotify.com') return trimmed;

  const spotify = SPOTIFY_PATH.exec(path);
  if (!spotify) return trimmed;

  const base = `https://${host}${spotify[1]}`;
  if (!suffix.startsWith('?')) return base + suffix;
  const hash = suffix.indexOf('#');
  const query = hash < 0 ? suffix.slice(1) : suffix.slice(1, hash);
  // URLSearchParams would rewrite unrelated values, including %20 and %2f.
  const kept = query.split('&').filter((field) => field !== 'si' && !field.startsWith('si='));
  return `${base}${kept.length ? `?${kept.join('&')}` : ''}${hash < 0 ? '' : suffix.slice(hash)}`;
}
