// Alertes e-mail du matin (refonte, étape 3). Lancé par le déclencheur horaire « 30 6 * * * » (7 h 30 à Paris l'hiver).
// Lit /data/alertes.json (préparé par la construction du site de la nuit) et /data/manga.json (récap du lundi),
// puis envoie (par Resend) au plus UN e-mail par personne et par jour, qui regroupe tout ce qui concerne ses séries suivies.
// Chaque alerte n'est envoyée qu'une fois (table alerts_log) ; plafond quotidien sous la limite gratuite de Resend.

import { envoyer, gabarit } from './courriel.js';
import { schema, PREFS_DEFAUT } from './compte.js';

export const CRON_ALERTES = '30 6 * * *'; // alertes e-mail du matin (7 h 30 à Paris l'hiver, 8 h 30 l'été) ; même valeur que dans wrangler.jsonc
export const PLAFOND_JOUR = 90; // Resend gratuit : 100 e-mails par jour, on garde une marge pour les liens de connexion
const MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
const court = (d) => { const p = String(d || '').split('-'); return p.length === 3 ? `${+p[2]} ${MOIS[+p[1] - 1]}` : ''; };
export const jourParis = (date = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Paris' }).format(date);
const tome = (e) => (e.t ? (/^\d/.test(e.t) ? `tome ${e.t}` : e.t) : 'nouveau volume');

/** Texte d'une alerte, pour l'e-mail. */
export function decrire(e) {
  const t = tome(e);
  switch (e.type) {
    case 'nouveau': return { titre: `${e.n}, ${t}`, texte: `date annoncée : ${court(e.d)}` };
    case 'report': return { titre: `${e.n}, ${t}`, texte: `reporté au ${court(e.d)} (prévu le ${court(e.from)})` };
    case 'avance': return { titre: `${e.n}, ${t}`, texte: `avancé au ${court(e.d)} (prévu le ${court(e.from)})` };
    case 'edition': return { titre: `${e.n} : édition spéciale`, texte: `${t}, sortie le ${court(e.d)}` };
    case 'precommande': return { titre: `${e.n}, ${t}`, texte: `sort dans 30 jours (${court(e.d)}) : la précommande est ouverte` };
    case 'sortie': return { titre: `${e.n}, ${t}`, texte: 'sort aujourd\'hui' };
    default: return { titre: e.n, texte: '' };
  }
}
const cleAlerte = (e) => `${e.type}|${e.isbn || e.k + ':' + e.t}|${e.d}`;

/** Prépare les e-mails du jour : [{ user, email, unsub, items, hebdo }]. Fonction pure, testée. */
export function preparer({ day, ev, semaine }, lignes, dejaEnvoye, lundi) {
  const parUser = new Map();
  for (const l of lignes) {
    if (!parUser.has(l.user)) parUser.set(l.user, { user: l.user, email: l.email, unsub: l.unsub, prefs: { ...PREFS_DEFAUT, ...JSON.parse(l.prefs || '{}') }, series: new Set() });
    parUser.get(l.user).series.add(l.serie);
  }
  const out = [];
  for (const u of parUser.values()) {
    if (dejaEnvoye.has(`${u.user}|jour`)) continue; // déjà un e-mail aujourd'hui
    const items = ev.filter((e) => u.series.has(e.k) && u.prefs[e.type === 'avance' ? 'report' : e.type] && !dejaEnvoye.has(`${u.user}|${cleAlerte(e)}`));
    const vus = new Set();
    const uniques = items.filter((e) => { const c = cleAlerte(e); if (vus.has(c)) return false; vus.add(c); return true; });
    const hebdo = lundi && u.prefs.hebdo ? (semaine || []).filter((r) => u.series.has(r.k)) : [];
    if (uniques.length || hebdo.length) out.push({ user: u.user, email: u.email, unsub: u.unsub, items: uniques, hebdo, day });
  }
  return out;
}

/** Boutique d'un lien d'achat (liste fermée : rien d'autre n'est accepté par /api/aller, pour ne pas servir de redirection ouverte). */
export function boutiqueDe(u) {
  let h;
  try { const x = new URL(u); if (x.protocol !== 'https:') return ''; h = x.hostname; } catch { return ''; }
  if (h === 'www.amazon.fr' || h === 'amazon.fr') return 'amazon';
  if (h === 'www.ludum.fr') return 'ludum';
  if (h === 'www.awin1.com' || h === 'www.cultura.com') return 'cultura';
  if (h === 'track.effiliation.com' || h === 'www.bdfugue.com') return 'bdfugue';
  return '';
}

export function composer(m, origin) {
  const fiche = (k) => `${origin}/serie/${k}/`;
  // lien d'achat compté (clics affiliés venus des e-mails) puis renvoyé vers la boutique : /api/aller
  const achat = (e) => (e.u && boutiqueDe(e.u) ? `${origin}/api/aller?k=${encodeURIComponent(e.k)}&u=${encodeURIComponent(e.u)}` : e.u || '');
  const elements = m.items.map((e) => ({ ...decrire(e), lien: fiche(e.k), achat: achat(e), achatTexte: e.type === 'sortie' ? 'Acheter' : 'Précommander' }));
  const lignes = [];
  if (m.hebdo.length) lignes.push(`Cette semaine pour tes séries : ${m.hebdo.map((r) => `${r.s}${r.t ? ` tome ${r.t}` : ''} (${court(r.d)})`).join(', ')}.`);
  const sujet = m.items.length === 1 ? `${elements[0].titre} : ${elements[0].texte}` : m.items.length ? `${m.items.length} nouvelles pour tes séries` : 'Tes sorties manga de la semaine';
  const desinscription = `${origin}/api/compte/desinscription?u=${m.unsub}`;
  return {
    type: 'alerte',
    to: m.email,
    subject: sujet.length > 110 ? `${sujet.slice(0, 107)}…` : sujet,
    headers: { 'List-Unsubscribe': `<${desinscription}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' },
    ...gabarit({
      titre: m.items.length ? 'Du nouveau pour tes séries' : 'Ta semaine manga',
      lignes, elements,
      bouton: { texte: 'Voir mes séries', url: `${origin}/mon-compte/` },
      pied: 'Tu reçois cet e-mail parce que tu suis ces séries sur Prochain Tome. Liens d\'achat : liens d\'affiliation, sans surcoût pour toi.',
      liens: [{ texte: 'Régler mes alertes', url: `${origin}/mon-compte/` }, { texte: 'Ne plus rien recevoir', url: desinscription }],
    }),
  };
}

const lireJson = async (env, origin, chemin) => { const r = await env.ASSETS.fetch(new Request(`${origin}${chemin}`)); if (!r.ok) throw new Error(`${chemin} : ${r.status}`); return r.json(); };

/** Point d'entrée du matin. essai = true : prépare sans rien envoyer ni enregistrer. */
export async function envoyerAlertes(env, { now = new Date(), origin = env.SITE_ORIGIN || 'https://prochaintome.fr', essai = false } = {}) {
  if (!env.DB || !env.ASSETS) return { ok: false, raison: 'DB ou ASSETS absent' };
  await schema(env.DB);
  const day = jourParis(now);
  const data = await lireJson(env, origin, '/data/alertes.json');
  if (data.day !== day) return { ok: false, raison: `alertes.json du ${data.day}, pas d'aujourd'hui (${day}) : construction de la nuit en retard, rien n'est envoyé` };
  const lundi = new Date(`${day}T12:00:00Z`).getUTCDay() === 1;
  let semaine = [];
  if (lundi) {
    const mj = await lireJson(env, origin, '/data/manga.json');
    const fin = new Date(Date.parse(`${day}T00:00:00Z`) + 6 * 864e5).toISOString().slice(0, 10);
    semaine = (mj.rows || []).filter((r) => r.d >= day && r.d <= fin && r.st !== 'annule');
  }
  const ks = [...new Set([...data.ev.map((e) => e.k), ...semaine.map((r) => r.k)])];
  const lignes = [];
  for (let i = 0; i < ks.length; i += 90) {
    const part = ks.slice(i, i + 90);
    const { results } = await env.DB.prepare(`SELECT f.user, f.serie, u.email, u.prefs, u.unsub FROM follows f JOIN users u ON u.id = f.user WHERE f.serie IN (${part.map(() => '?').join(',')})`).bind(...part).all();
    lignes.push(...results);
  }
  const deja = new Set();
  const { results: log } = await env.DB.prepare('SELECT user, cle, day FROM alerts_log WHERE day >= ?').bind(new Date(Date.parse(`${day}T00:00:00Z`) - 60 * 864e5).toISOString().slice(0, 10)).all();
  for (const l of log) { deja.add(`${l.user}|${l.cle}`); if (l.day === day) deja.add(`${l.user}|jour`); }
  const envoisDuJour = new Set(log.filter((l) => l.day === day).map((l) => l.user)).size;
  const messages = preparer({ day, ev: data.ev, semaine }, lignes, deja, lundi);
  const bilan = { ok: true, day, evenements: data.ev.length, destinataires: messages.length, envoyes: 0, erreurs: 0, essai };
  for (const m of messages) {
    if (essai) continue;
    if (envoisDuJour + bilan.envoyes >= PLAFOND_JOUR) { bilan.plafond = true; break; }
    try {
      await envoyer(env, composer(m, origin));
      const cles = [...m.items.map(cleAlerte), ...(m.hebdo.length ? [`hebdo|${day}`] : []), 'jour'];
      await env.DB.batch(cles.map((c) => env.DB.prepare('INSERT OR IGNORE INTO alerts_log (user, day, cle) VALUES (?, ?, ?)').bind(m.user, day, c === 'jour' ? `jour|${day}` : c)));
      bilan.envoyes++;
    } catch (e) { bilan.erreurs++; console.error('alerte', m.user, e && e.message); }
  }
  console.log('alertes', JSON.stringify(bilan));
  return bilan;
}
