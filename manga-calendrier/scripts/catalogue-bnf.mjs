// Catalogue des séries de manga publiées en français (data/catalogue-bnf.json, produit par import-bnf.mjs à partir de la BnF).
// Une série : { k: adresse, n: nom, e: éditeur principal, p: autres éditeurs, v: [[tome, isbn, année, libellé?], …] }
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { chargerAdulte, estAdulte } from './adulte.mjs';
import { lireDecisions, appliquerDecisions } from './isbn-ludum.mjs';

// Compléments au catalogue : data/catalogue-ajouts.json, écrit par bnf-maj.mjs et trous-combler.mjs (le fichier du catalogue, lui, vient du CSV et peut être régénéré).
// { ajouts: [{ k, n, e, t: tome, isbn, y: année, src: 'bnf' | 'google', statut: 'ok' | 'a-valider', l?: libellé }] } : seuls les ajouts « ok » entrent dans le site.
export function readAjouts(dir) {
  try { const j = JSON.parse(readFileSync(path.join(dir, 'catalogue-ajouts.json'), 'utf8')); return { ...j, ajouts: Array.isArray(j.ajouts) ? j.ajouts : [] }; } catch { return { ajouts: [] }; }
}

/** opts.tout : ne retire pas le contenu adulte (pour l'analyser et le purger). opts.brut : n'applique pas les décisions « Ludum gagne » (data/isbn-ludum.json), pour recalculer ces décisions. */
export function loadBnf(dir, opts = {}) {
  let raw;
  try { raw = JSON.parse(readFileSync(path.join(dir, 'catalogue-bnf.json'), 'utf8')); } catch { raw = { series: [] }; }
  const list = (Array.isArray(raw?.series) ? raw.series : []).filter((s) => s && /^[a-z0-9-]{1,120}$/.test(s.k || '') && s.n && Array.isArray(s.v));
  const base = new Map(list.map((s) => [s.k, { ...s, v: [...s.v] }]));
  const seen = new Set(); for (const s of base.values()) for (const v of s.v) seen.add(v[1]);
  for (const a of readAjouts(dir).ajouts) {
    if (a.statut !== 'ok' || !/^[a-z0-9-]{1,120}$/.test(a.k || '') || !/^\d{13}$/.test(a.isbn || '') || seen.has(a.isbn)) continue;
    let s = base.get(a.k);
    if (!s) { if (!a.n) continue; s = { k: a.k, n: a.n, e: a.e || '', v: [] }; base.set(a.k, s); }
    s.v.push(a.l ? [String(a.t || ''), a.isbn, Number(a.y) || 0, a.l] : [String(a.t || ''), a.isbn, Number(a.y) || 0]);
    seen.add(a.isbn);
  }
  if (!opts.brut) appliquerDecisions(base, lireDecisions(dir));
  // Une « Édition originale » qui ne fait que continuer la numérotation de la série principale y est réintégrée :
  // chez Glénat, One Piece « Édition originale » tome 114 est simplement le tome qui suit le 113. Une vraie réédition
  // (Gunnm, Ranma ½ : tomes 1, 2, 3… à nouveau) reste une série à part.
  for (const s of [...base.values()]) {
    const m = s.k.match(/^(.+)-edition-originale$/);
    const b = m && base.get(m[1]);
    if (!b || !s.v.length) continue;
    const num = (v) => Number(v[0]) || 0;
    const maxB = Math.max(0, ...b.v.map(num)), minS = Math.min(...s.v.map(num));
    if (maxB > 0 && minS === maxB + 1) { for (const v of s.v) if (!b.v.some((x) => x[1] === v[1])) b.v.push(v); base.delete(s.k); }
  }
  const adulte = opts.tout ? chargerAdulte('') : chargerAdulte(dir);
  const series = [...base.values()].filter((s) => s.v.length && (opts.tout || !estAdulte(adulte, { slug: s.k, serie: s.n, editeur: s.e }))).map((s) => { s.v = s.v.filter((v) => !adulte.isbn.has(v[1])); if (Array.isArray(s.p)) s.p = s.p.filter((e) => !estAdulte(adulte, { editeur: e })); /* « aussi publié chez » : pas de label adulte */ s.v.sort((x, y) => (Number(x[0]) || 1e6) - (Number(y[0]) || 1e6) || x[2] - y[2] || x[1].localeCompare(y[1])); return s; })
    .sort((a, b) => a.k.localeCompare(b.k));
  const byK = new Map(series.map((s) => [s.k, s]));
  const byIsbn = new Map();
  for (const s of series) for (const v of s.v) if (!byIsbn.has(v[1])) byIsbn.set(v[1], s);
  return { series, byK, byIsbn };
}

export const yearsOf = (s) => {
  const ys = s.v.map((v) => v[2]).filter(Boolean);
  return ys.length ? [Math.min(...ys), Math.max(...ys)] : [0, 0];
};
