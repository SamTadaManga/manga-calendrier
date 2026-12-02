// Outils partagés entre le build (scripts/api.mjs) et le Worker (worker/api.js) : même découpage en fichiers.
export const NB_SERIES_FICHIERS = 128;
export const NB_ISBN_FICHIERS = 64;
export function hash32(s) {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}
export const fichierSerie = (slug) => `_api/s/${hash32(slug) % NB_SERIES_FICHIERS}.json`;
export const fichierIsbn = (isbn) => `_api/i/${hash32(isbn) % NB_ISBN_FICHIERS}.json`;
export const sansAccent = (s) => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
