// Indice des reports (refonte, étape 5) : fiabilité mensuelle des dates de sortie des éditeurs.
// Méthode :
//  - un tome compte pour le mois de sa date de sortie PRÉVUE au départ (première date connue) ;
//  - « tomes suivis » d'un mois : tomes dont la sortie était prévue ce mois-là (calendrier + changements de date) ;
//  - un tome est « reporté » si sa dernière date connue est postérieure à sa première, « avancé » si elle est antérieure ;
//    plusieurs changements pour un même tome ne comptent qu'une fois (date de départ -> date finale) ; un aller-retour ne compte pas ;
//  - les tomes « retirés » des plannings ne sont pas comptés (souvent du bruit de collecte) ;
//  - seuls les mois complets d'historique sont publiés ; la première édition demande 3 mois complets.

/** Changements dédoublonnés (plusieurs éditions d'un même tome), du plus récent au plus ancien, sans les allers-retours
    de date d'un même jour (avancé puis reporté d'autant : bruit de collecte). */
export function nettoyerEvenements(liste) {
  const seen = new Set();
  const uniq = [...liste].sort((a, b) => (a.day < b.day ? 1 : a.day > b.day ? -1 : 0)).filter((e) => {
    const k = [e.day, e.type, e.s, e.t, e.from || '', e.to || ''].join('|');
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
  const groups = new Map();
  for (const e of uniq) if (e.type === 'date') { const g = `${e.day}|${e.s}|${e.t}`; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(e); }
  const annule = new Set();
  for (const list of groups.values()) {
    if (list.length < 2) continue;
    const a = list.map((e) => e.from).sort().join(','), b = list.map((e) => e.to).sort().join(',');
    if (a === b) for (const e of list) annule.add(e);
  }
  return uniq.filter((e) => !annule.has(e));
}

/** Texte du post mensuel sur les réseaux (moins de 300 caractères pour Bluesky). */
export function postIndice(ind, site) {
  const m = ind.edition;
  if (!ind.publie || !m || !ind.mois[m]) return null;
  const MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  const x = ind.mois[m], nom = `${MOIS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`, pct = (v) => `${String(v).replace('.', ',')} %`;
  const pire = x.editeurs.filter((e) => e.suivis >= 5 && e.reportes > 0)[0];
  const lien = `${String(site).replace(/^https?:\/\//, '').replace(/\/+$/, '')}/indice-des-reports/`;
  const text = [`Indice des reports manga, ${nom}`, `${pct(x.taux)} des ${x.suivis} tomes prévus ont été repoussés${x.reportes ? ` (retard moyen : ${x.retard} jours)` : ''}.`,
    pire ? `Le plus touché : ${pire.e} (${pct(pire.taux)}).` : '', `Tous les chiffres par éditeur : ${lien}`].filter(Boolean).join('\n');
  // Textes à publier à la main (e-mail du matin) : X (280 caractères, lien compris) et Instagram (légende, lien en bio)
  const classe = x.editeurs.filter((e) => e.suivis >= 3).sort((a, b) => b.taux - a.taux || b.suivis - a.suivis);
  const fiables = [...classe].filter((e) => e.suivis >= 5).sort((a, b) => a.taux - b.taux || b.suivis - a.suivis)[0];
  const xTxt = [`📅 Indice des reports manga, ${nom}`, `${pct(x.taux)} des ${x.suivis} tomes prévus en France ont été repoussés${x.reportes ? `, ${x.retard} jours de retard en moyenne` : ''}.`,
    pire ? `Le plus touché : ${pire.e} (${pct(pire.taux)}).` : '', fiables && fiables !== pire ? `Le plus ponctuel : ${fiables.e} (${pct(fiables.taux)}).` : '', `👉 ${lien}`].filter(Boolean).join('\n');
  const insta = [`📅 INDICE DES REPORTS MANGA · ${nom.toUpperCase()}`, '',
    `${pct(x.taux)} des ${x.suivis} tomes de manga prévus en France ce mois-là ont été repoussés${x.reportes ? ` (${x.reportes} tome${x.reportes > 1 ? 's' : ''}, ${x.retard} jours de retard en moyenne)` : ''}${x.avances ? `, et ${x.avances} avancé${x.avances > 1 ? 's' : ''}` : ''}.`, '',
    ...(classe.length ? ['Le classement des éditeurs (part des tomes repoussés) :', ...classe.slice(0, 8).map((e, i) => `${i + 1}. ${e.e} : ${pct(e.taux)} (${e.reportes}/${e.suivis})`), ''] : []),
    'Chaque nuit, Prochain Tome relève les plannings officiels des éditeurs et note chaque changement de date.',
    'Tous les chiffres et la méthode : lien en bio (prochaintome.fr/indice-des-reports).', '',
    '#manga #mangafr #mangatheque #sortiesmanga #glenat #kana #pika #kioon #delcourt #prochaintome'].join('\n');
  return { key: `indice-${m}`, text, link: { text: lien, url: `https://${lien}` }, x: xTxt, instagram: insta, nom, classe, mois: x };
}

/** Tomes déjà parus (base ISBN, dates au jour près depuis 2026) : le calendrier ne garde que les sorties à venir. */
export function chargerHistorique(dataDir, readFileSync, join) {
  const out = [];
  try {
    const txt = readFileSync(join(dataDir, 'base-isbn.csv'), 'utf8').replace(/^\uFEFF/, '');
    const [head, ...lines] = txt.split(/\r?\n/);
    const col = head.split(';');
    const iI = col.indexOf('isbn13'), iS = col.indexOf('serie'), iT = col.indexOf('tome'), iE = col.indexOf('editeur'), iD = col.indexOf('date_sortie');
    for (const l of lines) { const c = l.split(';'); if (/^\d{4}-\d{2}-\d{2}$/.test(c[iD] || '') && c[iD] >= '2026-01-01') out.push({ date: c[iD], editeur: c[iE], serie: c[iS], tome: c[iT], isbn: c[iI], statut: '' }); }
  } catch { /* sans base ISBN */ }
  return out;
}

const jours = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const moisDe = (d) => String(d || '').slice(0, 7);
const moisSuivant = (m) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`; };

/** Mois complets couverts par l'historique : du mois suivant le premier jour d'historique (s'il ne commence pas le 1er) jusqu'au mois précédent aujourd'hui. */
export function moisComplets(debut, today) {
  if (!debut) return [];
  let m = debut.slice(8, 10) === '01' ? moisDe(debut) : moisSuivant(moisDe(debut));
  const out = [];
  while (m < moisDe(today)) { out.push(m); m = moisSuivant(m); }
  return out;
}

/** Édition affichée : le dernier mois complet à partir du 5 du mois, sinon celui d'avant (le temps que les données du mois se tassent). */
export function editionCourante(complets, today) {
  if (!complets.length) return null;
  const jour = Number(today.slice(8, 10));
  const i = complets.length - 1 - (jour >= 5 ? 0 : 1);
  return i >= 0 ? complets[i] : null;
}

/**
 * events : changements dédoublonnés { day, type: 'date'|'nouveau'|'retire', k (clé du tome), e (éditeur), s (série), t (tome), from, to }
 * manga  : lignes du calendrier { date, editeur, serie, tome, isbn, statut }
 * Renvoie { debut, complets, edition, publie, mois: { 'AAAA-MM': stats } }.
 */
export function calculerIndice(events, manga, today, keyOf) {
  const debut = events.reduce((m, e) => (!m || e.day < m ? e.day : m), '');
  const complets = moisComplets(debut, today);
  // chemin de chaque tome : première date de départ -> dernière date d'arrivée
  const parTome = new Map();
  for (const e of [...events].filter((x) => x.type === 'date' && x.from && x.to).sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0))) {
    const t = parTome.get(e.k);
    if (!t) parTome.set(e.k, { k: e.k, e: e.e || '', s: e.s || '', t: e.t || '', from: e.from, to: e.to });
    else t.to = e.to;
  }
  const prevus = new Map(); // mois -> Map(clé -> { e, s, t })
  const ajoute = (m, k, info) => { if (!prevus.has(m)) prevus.set(m, new Map()); if (!prevus.get(m).has(k)) prevus.get(m).set(k, info); };
  for (const r of manga) if (r.statut !== 'annule' && r.date && !parTome.has(keyOf(r))) ajoute(moisDe(r.date), keyOf(r), { e: r.editeur, s: r.serie, t: r.tome || '' });
  for (const t of parTome.values()) ajoute(moisDe(t.from), t.k, { e: t.e, s: t.s, t: t.t });
  const mois = {};
  for (const m of complets) {
    const tomes = prevus.get(m) || new Map();
    const mouv = [...parTome.values()].filter((t) => moisDe(t.from) === m && t.to !== t.from);
    const rep = mouv.filter((t) => t.to > t.from), av = mouv.filter((t) => t.to < t.from);
    const parEd = new Map();
    for (const [, info] of tomes) { const x = parEd.get(info.e) || { e: info.e, suivis: 0, reportes: 0, avances: 0, retard: 0 }; x.suivis++; parEd.set(info.e, x); }
    for (const t of rep) { const x = parEd.get(t.e); if (x) { x.reportes++; x.retard += jours(t.from, t.to); } }
    for (const t of av) { const x = parEd.get(t.e); if (x) x.avances++; }
    const editeurs = [...parEd.values()].filter((x) => x.e).map((x) => ({
      e: x.e, suivis: x.suivis, reportes: x.reportes, avances: x.avances,
      taux: x.suivis ? Math.round((x.reportes / x.suivis) * 1000) / 10 : 0,
      retard: x.reportes ? Math.round(x.retard / x.reportes) : 0,
    })).sort((a, b) => b.taux - a.taux || b.suivis - a.suivis || a.e.localeCompare(b.e, 'fr'));
    const retardTotal = rep.reduce((n, t) => n + jours(t.from, t.to), 0);
    mois[m] = {
      suivis: tomes.size, reportes: rep.length, avances: av.length,
      taux: tomes.size ? Math.round((rep.length / tomes.size) * 1000) / 10 : 0,
      retard: rep.length ? Math.round(retardTotal / rep.length) : 0,
      editeurs,
      series: rep.map((t) => ({ s: t.s, t: t.t, e: t.e, from: t.from, to: t.to, jours: jours(t.from, t.to) })).sort((a, b) => b.jours - a.jours).slice(0, 10),
    };
  }
  return { debut, complets, edition: editionCourante(complets, today), publie: complets.length >= 3, mois };
}

/** Données téléchargeables (une ligne par mois et par éditeur, plus une ligne « Tous »). */
export function indiceCsv(ind) {
  const lignes = ['mois;editeur;tomes_suivis;reportes;avances;taux_report_pct;retard_moyen_jours'];
  for (const m of ind.complets) {
    const x = ind.mois[m];
    lignes.push([m, 'Tous', x.suivis, x.reportes, x.avances, String(x.taux).replace('.', ','), x.retard].join(';'));
    for (const e of x.editeurs) lignes.push([m, `"${e.e.replace(/"/g, '""')}"`, e.suivis, e.reportes, e.avances, String(e.taux).replace('.', ','), e.retard].join(';'));
  }
  return `\uFEFF${lignes.join('\n')}\n`;
}
