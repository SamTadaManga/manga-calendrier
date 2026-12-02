// API publique en lecture seule : fichiers JSON générés au build (dist/_api/), servis par le Worker sous /api/v1/ (worker/api.js).
// Seules des données factuelles sont publiées (séries, numéros de tomes, éditeurs, dates, ISBN, prix). Ni couvertures, ni résumés.
import { fichierSerie, fichierIsbn, NB_SERIES_FICHIERS, NB_ISBN_FICHIERS, sansAccent } from '../worker/api-lib.js';

/**
 * @param {{series: Array, catalogue: Array, eps: Array, base: string, today: string, genere: string, siteName: string}} c
 *   series : { k, name, editeur, rows (calendrier), sortis: [[tome, isbn, annee]] } ; catalogue : { k, n, e, sortis }
 * @returns {Map<string,string>} chemin relatif à dist → contenu JSON
 */
export function construireApi({ series, catalogue, eps = [], base, today, genere, siteName }) {
  const out = new Map();
  const num = (t) => (t ? Number(t) || String(t) : null);
  const fiches = new Map();
  const ajouter = (k, nom, editeur, rows, sortis) => {
    const tomes = new Map();
    for (const r of rows) {
      const cle = r.isbn || `t${r.tome}|${r.date}`;
      tomes.set(cle, { tome: num(r.tome), isbn: r.isbn || null, editeur: r.editeur || editeur || null, date: r.date || null, annee: r.date ? Number(r.date.slice(0, 4)) : null, statut: r.date >= today ? (r.statut === 'confirme' ? 'confirme' : 'estime') : 'paru', prix_eur: r.prix != null ? r.prix : null });
    }
    for (const v of sortis) {
      if (v[1] && tomes.has(v[1])) continue;
      tomes.set(v[1] || `c${v[0]}`, { tome: num(v[0]), isbn: v[1] || null, editeur: editeur || null, date: null, annee: v[2] || null, statut: 'paru', prix_eur: null });
    }
    const liste = [...tomes.values()].sort((a, b) => (typeof a.tome === 'number' && typeof b.tome === 'number' ? a.tome - b.tome : String(a.tome).localeCompare(String(b.tome))) || String(a.date).localeCompare(String(b.date)));
    const prochain = liste.filter((t) => t.date && t.date >= today).sort((a, b) => a.date.localeCompare(b.date))[0] || null;
    fiches.set(k, { slug: k, nom, editeur: editeur || null, page: `${base}/serie/${k}/`, nb_tomes_parus: liste.filter((t) => t.statut === 'paru').length, prochain, tomes: liste });
  };
  for (const S of series) ajouter(S.k, S.name, S.editeur, S.rows, S.sortis || []);
  for (const c of catalogue) if (!fiches.has(c.k)) ajouter(c.k, c.n, c.e, [], c.sortis || []);

  // Index léger : [slug, nom, éditeur, nb tomes parus, date du prochain tome, nom sans accent]
  const index = [...fiches.values()].sort((a, b) => a.nom.localeCompare(b.nom, 'fr')).map((f) => [f.slug, f.nom, f.editeur, f.nb_tomes_parus, f.prochain ? f.prochain.date : null, sansAccent(f.nom)]);
  out.set('_api/series-index.json', JSON.stringify(index));

  const parts = Array.from({ length: NB_SERIES_FICHIERS }, () => ({}));
  const isbns = Array.from({ length: NB_ISBN_FICHIERS }, () => ({}));
  for (const f of fiches.values()) {
    parts[Number(fichierSerie(f.slug).match(/(\d+)\.json$/)[1])][f.slug] = f;
    for (const t of f.tomes) if (t.isbn) isbns[Number(fichierIsbn(t.isbn).match(/(\d+)\.json$/)[1])][t.isbn] = { serie: f.slug, nom: f.nom, page: f.page, ...t };
  }
  parts.forEach((p, i) => out.set(`_api/s/${i}.json`, JSON.stringify(p)));
  isbns.forEach((p, i) => out.set(`_api/i/${i}.json`, JSON.stringify(p)));

  const sorties = [];
  for (const f of fiches.values()) for (const t of f.tomes) if (t.date) sorties.push({ serie: f.slug, nom: f.nom, ...t, page: f.page });
  sorties.sort((a, b) => a.date.localeCompare(b.date) || a.nom.localeCompare(b.nom, 'fr'));
  out.set('_api/sorties.json', JSON.stringify(sorties));

  const eds = new Map();
  for (const f of fiches.values()) if (f.editeur) { const e = eds.get(f.editeur) || { nom: f.editeur, series: 0 }; e.series++; eds.set(f.editeur, e); }
  out.set('_api/editeurs.json', JSON.stringify([...eds.values()].sort((a, b) => b.series - a.series || a.nom.localeCompare(b.nom, 'fr'))));

  out.set('_api/anime.json', JSON.stringify(eps.map((e) => ({ jour: e.key, heure_paris: e.time, titre: e.title && (e.title.english || e.title.romaji) || null, titre_japonais: e.title && e.title.native || null, episode: e.episode, format: e.format || null, manga: e.ms || null, source: e.url || null })).sort((a, b) => a.jour.localeCompare(b.jour) || a.heure_paris.localeCompare(b.heure_paris))));
  out.set('_api/meta.json', JSON.stringify({ genere, aujourdhui: today, site: siteName, nb_series: fiches.size, nb_sorties: sorties.length }));
  return out;
}
