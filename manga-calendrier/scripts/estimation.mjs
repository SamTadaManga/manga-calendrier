// Estimation du prochain tome (refonte, étape 4) et mesure de sa fiabilité sur l'historique.
// Une seule règle, partagée par les fiches, la carte réponse et la page À propos.
const jours = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
const plusJours = (d, n) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/**
 * pts : [[numéro, 'AAAA-MM-JJ'], …] triés par numéro, tous antérieurs à `asOf`.
 * Médiane des 4 derniers intervalles (par tome), fourchette de ± max(20 j, 25 %), en mois.
 * Rien si moins de 3 tomes, rythme hors 20-730 jours, série en pause (dernier tome > 2 × le rythme) ou fourchette déjà passée.
 * Renvoie { med, last: [n, d], est: { a, b } | null, pause } ou null.
 */
export function estimer(pts, asOf) {
  if (!pts || pts.length < 3) return null;
  const iv = [];
  for (let i = 1; i < pts.length; i++) {
    const gap = pts[i][0] - pts[i - 1][0], dj = jours(pts[i - 1][1], pts[i][1]);
    if (gap > 0 && dj > 0) iv.push(dj / gap); // tome manquant dans les données : l'intervalle est réparti
  }
  const recent = iv.slice(-4).sort((a, b) => a - b);
  if (recent.length < 2) return null;
  const med = Math.round(recent.length % 2 ? recent[(recent.length - 1) / 2] : (recent[recent.length / 2 - 1] + recent[recent.length / 2]) / 2);
  const last = pts[pts.length - 1], ld = last[1];
  const ecart = Math.max(20, Math.round(med * 0.25)), mid = plusJours(ld, med);
  const pause = jours(ld, asOf) > 2 * med;
  const a = plusJours(mid, -ecart), b = plusJours(mid, ecart);
  const est = !pause && med >= 20 && med <= 730 && b >= asOf ? { a: (a < asOf ? asOf : a).slice(0, 7), b: b.slice(0, 7) } : null;
  return { med, last, est, pause };
}

/**
 * Fiabilité sur l'historique : pour chaque tome N daté au jour près, on recalcule l'estimation que le site aurait affichée
 * le lendemain de la sortie du tome N-1 (avec les seuls tomes déjà parus), puis on regarde si la vraie date tombe dans la fourchette.
 * dates : Map(slug → Map(numéro → date)). Renvoie { total, ok, taux, ecartMoyen (mois, ratés), mois: { 'AAAA-MM': { total, ok, taux } } }
 * sur les `nbMois` derniers mois complets avant `today` (mois de la vraie sortie).
 */
export function fiabilite(dates, today, nbMois = 12) {
  const fin = today.slice(0, 7);
  const debut = (() => { const [y, m] = fin.split('-').map(Number); const d = new Date(Date.UTC(y, m - 1 - nbMois, 1)); return d.toISOString().slice(0, 7); })();
  const mois = {};
  let total = 0, ok = 0, ecarts = 0, rates = 0;
  const idx = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7));
  for (const byT of dates.values()) {
    const pts = [...byT].sort((a, b) => a[0] - b[0]).filter(([, d]) => d < today && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)));
    for (let i = 3; i < pts.length; i++) {
      const [n, d] = pts[i];
      if (n !== pts[i - 1][0] + 1) continue; // seulement le tome qui suit directement le dernier paru
      const ym = d.slice(0, 7);
      if (ym < debut || ym >= fin) continue;
      const r = estimer(pts.slice(0, i), plusJours(pts[i - 1][1], 1));
      if (!r || !r.est) continue; // le site n'aurait rien affiché : ne compte ni pour ni contre
      const bon = ym >= r.est.a && ym <= r.est.b;
      total++; if (bon) ok++;
      else { rates++; ecarts += Math.min(Math.abs(idx(ym) - idx(r.est.a)), Math.abs(idx(ym) - idx(r.est.b))); }
      const s = mois[ym] || (mois[ym] = { total: 0, ok: 0 });
      s.total++; if (bon) s.ok++;
    }
  }
  for (const s of Object.values(mois)) s.taux = s.total ? s.ok / s.total : 0;
  return { debut, fin, total, ok, taux: total ? ok / total : 0, ecartMoyen: rates ? ecarts / rates : 0, mois };
}
