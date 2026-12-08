/** Shared short-lived admin filter catalog cache. */
const filterCache = new Map<string, { data: any; expiry: number }>();

export const FILTER_CACHE_TTL_MS = 60 * 1000;

export function getCachedFilters(key: string, now = Date.now()) {
  const cached = filterCache.get(key);
  return cached && now < cached.expiry ? cached.data : null;
}

export function setCachedFilters(key: string, data: any, expiry: number) {
  filterCache.set(key, { data, expiry });
}

export function invalidateFilterCache() {
  filterCache.clear();
}
