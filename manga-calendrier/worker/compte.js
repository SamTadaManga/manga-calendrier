// Comptes utilisateurs (refonte, étape 3) : connexion par lien magique, séries suivies, préférences d'alertes, RGPD.
// Stockage : base Cloudflare D1 (liaison DB). Aucune autre donnée personnelle que l'adresse e-mail : ni nom, ni adresse IP stockée.
//
// POST /api/compte/lien          { email, consent, retour }  -> envoie le lien de connexion (valable 15 minutes)
// GET  /api/compte/connexion?t=  -> page « Me connecter » (ne consomme pas le lien : les antivirus et messageries le visitent avant toi)
// POST /api/compte/connexion?t=  -> ouvre la session (cookie HttpOnly 90 jours) et renvoie vers /mon-compte/ ou « retour »
// POST /api/compte/code          { email, code } -> même chose avec le code à 6 chiffres de l'e-mail (autre appareil que celui du lien)
// GET  /api/compte/moi           -> { email, suivies, prefs, coll } (401 si non connecté)
// POST /api/compte/suivre        { s, on }            -> ajoute ou retire une série suivie
// POST /api/compte/importer      { suivies, coll }    -> fusionne ce que le navigateur contenait déjà (première connexion)
// POST /api/compte/prefs         { prefs }            -> réglages des alertes
// POST /api/compte/deconnexion
// GET  /api/compte/export        -> toutes les données du compte (JSON)
// POST /api/compte/supprimer     -> efface le compte et toutes ses lignes
// GET  /api/compte/desinscription?u=<jeton>  -> coupe toutes les alertes en un clic (lien présent dans chaque e-mail)

import { envoyer, gabarit } from './courriel.js';

export const CONSENT_VERSION = '2026-12';
export const PREFS_DEFAUT = { nouveau: 1, report: 1, precommande: 1, sortie: 1, edition: 1, hebdo: 1 };
const SESSION_JOURS = 90;
const LIEN_MINUTES = 15;
const SLUG = /^[a-z0-9][a-z0-9-]{0,119}$/;
const EMAIL = /^[^\s@<>()[\],;:"]{1,64}@[^\s@<>()[\],;:"]{1,190}\.[a-z]{2,24}$/i;

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS users (id INTEGER PRIMARY KEY AUTOINCREMENT, email TEXT NOT NULL UNIQUE, created TEXT NOT NULL,
    consent TEXT NOT NULL, consent_v TEXT NOT NULL, prefs TEXT NOT NULL, coll TEXT, unsub TEXT NOT NULL, last_seen TEXT NOT NULL)`,
  'CREATE TABLE IF NOT EXISTS follows (user INTEGER NOT NULL, serie TEXT NOT NULL, added TEXT NOT NULL, PRIMARY KEY (user, serie))',
  'CREATE INDEX IF NOT EXISTS follows_serie ON follows (serie)',
  'CREATE TABLE IF NOT EXISTS sessions (token TEXT PRIMARY KEY, user INTEGER NOT NULL, expires TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS login_tokens (token TEXT PRIMARY KEY, email TEXT NOT NULL, consent INTEGER NOT NULL, retour TEXT, expires TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS alerts_log (user INTEGER NOT NULL, day TEXT NOT NULL, cle TEXT NOT NULL, PRIMARY KEY (user, cle))',
  'CREATE INDEX IF NOT EXISTS alerts_day ON alerts_log (day)',
  'CREATE TABLE IF NOT EXISTS limites (cle TEXT PRIMARY KEY, n INTEGER NOT NULL, fin TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS purge (user INTEGER PRIMARY KEY, warned TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS envois (day TEXT NOT NULL, type TEXT NOT NULL, n INTEGER NOT NULL, PRIMARY KEY (day, type))',
];
const prets = new WeakMap();
/** Crée les tables au premier appel pour cette base (sans effet si elles existent déjà). */
export function schema(db) {
  if (!prets.has(db)) prets.set(db, db.batch(SCHEMA.map((q) => db.prepare(q)))
    // colonne ajoutée après coup (pseudo) : sans effet si elle existe déjà
    .then(() => db.prepare('ALTER TABLE users ADD COLUMN pseudo TEXT').run().catch(() => null))
    // code à 6 chiffres (empreinte), pour se connecter depuis un autre appareil que celui qui a reçu l'e-mail
    .then(() => db.prepare('ALTER TABLE login_tokens ADD COLUMN code TEXT').run().catch(() => null))
    .then(() => db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS users_pseudo ON users (pseudo COLLATE NOCASE)').run())
    .catch((e) => { prets.delete(db); throw e; }));
  return prets.get(db);
}

const iso = (d = new Date()) => d.toISOString();
const plus = (ms, d = new Date()) => new Date(d.getTime() + ms).toISOString();
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
export const aleatoire = (n = 32) => hex(crypto.getRandomValues(new Uint8Array(n)));
export const empreinte = async (s) => hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)));
const NOSTORE = { 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' };
const json = (data, status = 200, headers = {}) => Response.json(data, { status, headers: { ...NOSTORE, ...headers } });
const cookies = (request) => Object.fromEntries((request.headers.get('Cookie') || '').split(/;\s*/).filter(Boolean).map((c) => { const i = c.indexOf('='); return [c.slice(0, i), c.slice(i + 1)]; }));
const retourSur = (r) => (typeof r === 'string' && /^\/(?!\/)[\w\-./?=&%#]*$/.test(r) && r.length < 300 ? r : '/mon-compte/');
const prefsPropres = (p) => Object.fromEntries(Object.keys(PREFS_DEFAUT).map((k) => [k, p && p[k] ? 1 : 0]));

function cookieSession(token, url, maxAge) {
  const secure = url.protocol === 'https:' ? '; Secure' : '';
  return [
    `pt_s=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`,
    `pt_c=${maxAge ? '1' : ''}; Path=/; SameSite=Lax; Max-Age=${maxAge}${secure}`, // simple drapeau lisible par la page : « connecté »
  ];
}

/** Limite simple : n essais par fenêtre (ex. 3 liens par heure et par adresse). */
async function limite(db, cle, max, fenetreMs) {
  const now = iso();
  const r = await db.prepare('SELECT n, fin FROM limites WHERE cle = ?').bind(cle).first();
  if (!r || r.fin < now) { await db.prepare('INSERT OR REPLACE INTO limites (cle, n, fin) VALUES (?, 1, ?)').bind(cle, plus(fenetreMs)).run(); return true; }
  if (r.n >= max) return false;
  await db.prepare('UPDATE limites SET n = n + 1 WHERE cle = ?').bind(cle).run();
  return true;
}

/** Utilisateur de la session (ou null). */
export async function utilisateur(request, env) {
  const t = cookies(request).pt_s;
  if (!t || !/^[0-9a-f]{64}$/.test(t)) return null;
  const s = await env.DB.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user WHERE s.token = ? AND s.expires > ?').bind(await empreinte(t), iso()).first();
  return s || null;
}

const memeOrigine = (request, url) => { const o = request.headers.get('Origin'); try { return !o || new URL(o).host === url.host; } catch { return false; } };
async function corps(request, max = 60000) {
  const t = await request.text();
  if (t.length > max) throw new Error('trop long');
  return t ? JSON.parse(t) : {};
}

/** Routeur des comptes : renvoie une Response pour /api/compte/*, sinon null. */
export async function compte(request, env, url) {
  if (!url.pathname.startsWith('/api/compte/')) return null;
  if (!env.DB) return json({ ok: false, erreur: 'comptes indisponibles' }, 503);
  await schema(env.DB);
  const route = url.pathname.slice('/api/compte/'.length).replace(/\/$/, '');
  const m = request.method;
  if (m === 'POST' && !memeOrigine(request, url)) return json({ ok: false, erreur: 'origine' }, 403);
  try {
    if (route === 'lien' && m === 'POST') return await lien(request, env, url);
    if (route === 'connexion' && m === 'GET') return await confirmation(url);
    if (route === 'connexion' && m === 'POST') return await connexion(env, url);
    if (route === 'code' && m === 'POST') return await codeSaisi(request, env, url);
    if (route === 'desinscription' && m === 'GET') return await desinscription(env, url);
    const u = await utilisateur(request, env);
    if (!u) return json({ ok: false, erreur: 'non connecté' }, 401);
    if (route === 'moi' && m === 'GET') return await moi(env, u);
    if (route === 'suivre' && m === 'POST') return await suivre(request, env, u);
    if (route === 'importer' && m === 'POST') return await importer(request, env, u);
    if (route === 'prefs' && m === 'POST') return await prefs(request, env, u);
    if (route === 'pseudo' && m === 'POST') return await pseudo(request, env, u);
    if (route === 'deconnexion' && m === 'POST') return await deconnexion(request, env, url);
    if (route === 'export' && m === 'GET') return await exporter(env, u);
    if (route === 'supprimer' && m === 'POST') return await supprimer(env, u, url);
    return json({ ok: false, erreur: 'introuvable' }, 404);
  } catch (e) {
    console.error('compte', route, e && e.message);
    return json({ ok: false, erreur: 'requête invalide' }, 400);
  }
}

async function lien(request, env, url) {
  const b = await corps(request, 2000);
  const email = String(b.email || '').trim().toLowerCase();
  if (!EMAIL.test(email)) return json({ ok: false, erreur: 'adresse e-mail invalide' }, 400);
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  if (!(await limite(env.DB, `e:${await empreinte(email)}`, 5, 3600e3)) || !(await limite(env.DB, `ip:${await empreinte(ip)}`, 10, 3600e3))) {
    return json({ ok: false, erreur: 'trop de demandes, réessaie dans une heure' }, 429);
  }
  const existe = await env.DB.prepare('SELECT id FROM users WHERE email = ?').bind(email).first();
  if (!existe && !b.consent) return json({ ok: false, erreur: 'consentement requis pour créer un compte' }, 400);
  const token = aleatoire();
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1e6).padStart(6, '0');
  await env.DB.prepare('INSERT INTO login_tokens (token, email, consent, retour, expires, code) VALUES (?, ?, ?, ?, ?, ?)')
    .bind(await empreinte(token), email, b.consent ? 1 : 0, retourSur(b.retour), plus(LIEN_MINUTES * 60e3), await empreinte(`${email}:${code}`)).run();
  const lienUrl = `${url.origin}/api/compte/connexion?t=${token}`;
  let r;
  try {
    r = await envoyer(env, {
    type: 'connexion',
    to: email,
    subject: existe ? 'Ton lien de connexion à Prochain Tome' : 'Confirme ton compte Prochain Tome',
    ...gabarit({
      titre: existe ? 'Connexion à Prochain Tome' : 'Bienvenue sur Prochain Tome',
      lignes: [`Clique sur le bouton pour ${existe ? 'te connecter' : 'confirmer ton adresse et créer ton compte'}. Ce lien est valable ${LIEN_MINUTES} minutes et ne sert qu'une fois.`,
        `Tu lis cet e-mail sur un autre appareil que celui où tu veux te connecter ? Saisis ce code dans la page Mon compte : ${code}`],
      bouton: { texte: existe ? 'Me connecter' : 'Créer mon compte', url: lienUrl },
      pied: 'Tu n\'as rien demandé ? Ignore cet e-mail : aucun compte ne sera créé.',
    }),
    });
  } catch (e) {
    // l'e-mail n'est pas parti : on le dit à la personne au lieu de la laisser attendre un message qui ne viendra pas
    await env.DB.prepare('DELETE FROM login_tokens WHERE token = ?').bind(await empreinte(token)).run();
    console.error('compte lien : envoi impossible', e && e.message);
    return json({ ok: false, erreur: 'l\'e-mail n\'a pas pu partir, réessaie dans quelques minutes' }, 502);
  }
  // Copie de travail sans service d'e-mails : le lien est rendu à la page pour pouvoir tester (jamais sur le site en ligne)
  return json({ ok: true, ...(r.dev ? { dev_lien: lienUrl, dev_code: code } : {}) });
}

/** Page intermédiaire : ouvrir le lien ne connecte pas tout seul. Les messageries et antivirus « visitent » les liens pour les vérifier, ce qui consommait le lien avant que la personne ne clique. */
function confirmation(url) {
  const t = url.searchParams.get('t') || '';
  if (!/^[0-9a-f]{64}$/.test(t)) return Response.redirect(`${url.origin}/mon-compte/?erreur=lien`, 302);
  const page = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Connexion à Prochain Tome</title>
<style>body{font-family:system-ui,sans-serif;background:#f6f3ec;color:#111;margin:0;display:grid;place-items:center;min-height:100vh}main{background:#fff;border:2px solid #111;border-radius:10px;padding:24px;max-width:420px;margin:16px}button{background:#ffd21f;border:2px solid #111;border-radius:8px;font-weight:800;font-size:16px;padding:12px 18px;cursor:pointer}</style></head>
<body><main><h1 style="font-size:20px;margin-top:0">Connexion à Prochain Tome</h1><p>Un clic pour terminer ta connexion sur cet appareil.</p>
<form method="post" action="/api/compte/connexion?t=${t}"><button type="submit">Me connecter</button></form></main></body></html>`;
  return new Response(page, { headers: { 'content-type': 'text/html; charset=utf-8', ...NOSTORE } });
}

/** Ouvre une session pour une ligne de login_tokens valide (déjà supprimée par l'appelant) : crée le compte si besoin. */
async function ouvrirSession(env, url, row) {
  let u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(row.email).first();
  const nouveau = !u;
  if (!u) {
    if (!row.consent) return { erreur: 'consentement' };
    await env.DB.prepare('INSERT INTO users (email, created, consent, consent_v, prefs, unsub, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(row.email, iso(), iso(), CONSENT_VERSION, JSON.stringify(PREFS_DEFAUT), aleatoire(16), iso()).run();
    u = await env.DB.prepare('SELECT * FROM users WHERE email = ?').bind(row.email).first();
  }
  const session = aleatoire();
  await env.DB.batch([
    env.DB.prepare('INSERT INTO sessions (token, user, expires) VALUES (?, ?, ?)').bind(await empreinte(session), u.id, plus(SESSION_JOURS * 864e5)),
    env.DB.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(iso(), u.id),
    env.DB.prepare('DELETE FROM sessions WHERE expires < ?').bind(iso()),
  ]);
  const dest = new URL(retourSur(row.retour), url.origin);
  dest.searchParams.set('connecte', nouveau ? 'nouveau' : '1');
  const headers = new Headers(NOSTORE);
  for (const c of cookieSession(session, url, SESSION_JOURS * 86400)) headers.append('Set-Cookie', c);
  return { dest: dest.toString(), headers };
}

async function connexion(env, url) {
  const t = url.searchParams.get('t') || '';
  const echec = (raison) => Response.redirect(`${url.origin}/mon-compte/?erreur=${raison}`, 303);
  if (!/^[0-9a-f]{64}$/.test(t)) return echec('lien');
  const h = await empreinte(t);
  const row = await env.DB.prepare('SELECT * FROM login_tokens WHERE token = ?').bind(h).first();
  await env.DB.prepare('DELETE FROM login_tokens WHERE token = ? OR expires < ?').bind(h, iso()).run(); // usage unique + ménage
  if (!row || row.expires < iso()) return echec('expire');
  const r = await ouvrirSession(env, url, row);
  if (r.erreur) return echec(r.erreur);
  r.headers.set('Location', r.dest);
  return new Response(null, { status: 303, headers: r.headers });
}

/** Connexion par code à 6 chiffres reçu par e-mail : pour ouvrir la session sur l'appareil où l'on a demandé le lien (PC, téléphone…). */
async function codeSaisi(request, env, url) {
  const b = await corps(request, 500);
  const email = String(b.email || '').trim().toLowerCase();
  const code = String(b.code || '').replace(/\s/g, '');
  if (!EMAIL.test(email) || !/^\d{6}$/.test(code)) return json({ ok: false, erreur: 'code invalide' }, 400);
  if (!(await limite(env.DB, `c:${await empreinte(email)}`, 8, LIEN_MINUTES * 60e3))) return json({ ok: false, erreur: 'trop d\'essais, demande un nouveau code' }, 429);
  const { results } = await env.DB.prepare('SELECT * FROM login_tokens WHERE email = ? AND code = ? AND expires > ?').bind(email, await empreinte(`${email}:${code}`), iso()).all();
  const row = results && results[0];
  if (!row) return json({ ok: false, erreur: 'code incorrect ou expiré' }, 400);
  await env.DB.prepare('DELETE FROM login_tokens WHERE email = ?').bind(email).run(); // un code utilisé annule les autres liens en attente
  const r = await ouvrirSession(env, url, row);
  if (r.erreur) return json({ ok: false, erreur: 'il faut accepter la création du compte : redemande un code en cochant la case' }, 400);
  return Response.json({ ok: true, retour: r.dest }, { headers: r.headers });
}

async function moi(env, u0) {
  const u = (await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(u0.id).first()) || u0; // relu : peut avoir changé dans la même requête
  const { results } = await env.DB.prepare('SELECT serie FROM follows WHERE user = ? ORDER BY added').bind(u.id).all();
  await env.DB.prepare('UPDATE users SET last_seen = ? WHERE id = ?').bind(iso(), u.id).run();
  return json({ ok: true, email: u.email, pseudo: u.pseudo || '', depuis: u.created.slice(0, 10), suivies: results.map((r) => r.serie), prefs: { ...PREFS_DEFAUT, ...JSON.parse(u.prefs || '{}') }, coll: u.coll ? JSON.parse(u.coll) : null });
}

async function suivre(request, env, u) {
  const b = await corps(request, 500);
  const s = String(b.s || '');
  if (!SLUG.test(s)) return json({ ok: false, erreur: 'série invalide' }, 400);
  if (b.on) await env.DB.prepare('INSERT OR IGNORE INTO follows (user, serie, added) VALUES (?, ?, ?)').bind(u.id, s, iso()).run();
  else await env.DB.prepare('DELETE FROM follows WHERE user = ? AND serie = ?').bind(u.id, s).run();
  return json({ ok: true });
}

async function importer(request, env, u) {
  const b = await corps(request);
  const suivies = (Array.isArray(b.suivies) ? b.suivies : []).filter((s) => typeof s === 'string' && SLUG.test(s)).slice(0, 2000);
  const st = suivies.map((s) => env.DB.prepare('INSERT OR IGNORE INTO follows (user, serie, added) VALUES (?, ?, ?)').bind(u.id, s, iso()));
  if (b.coll && typeof b.coll === 'object') {
    // Par défaut, fusion avec la collection déjà enregistrée (import d'un autre appareil : rien n'est perdu) ;
    // « remplacer » vient d'un changement fait à l'instant sur cet appareil (tome décoché…), qui fait foi.
    let coll = b.coll;
    if (!b.remplacer && u.coll) { try { coll = fusionColl(JSON.parse(u.coll), b.coll); } catch { /* ancienne valeur illisible : on garde la nouvelle */ } }
    const txt = JSON.stringify(coll);
    if (txt.length < 50000) st.push(env.DB.prepare('UPDATE users SET coll = ? WHERE id = ?').bind(txt, u.id));
  }
  for (let i = 0; i < st.length; i += 50) await env.DB.batch(st.slice(i, i + 50));
  return moi(env, u);
}

/** Fusion de deux collections { 'mc-own': { serie: [n…] }, 'mc-tome': { serie: { n: statut } }, 'mc-statut': {…} } : union, la plus récente l'emporte en cas de conflit. */
export function fusionColl(ancien, neuf) {
  const o = { ...ancien, ...neuf };
  const own = { ...(ancien['mc-own'] || {}) };
  for (const [k, v] of Object.entries(neuf['mc-own'] || {})) if (Array.isArray(v)) own[k] = [...new Set([...(Array.isArray(own[k]) ? own[k] : []), ...v])];
  o['mc-own'] = own;
  for (const cle of ['mc-tome', 'mc-statut']) {
    const r = { ...(ancien[cle] || {}) };
    for (const [k, v] of Object.entries(neuf[cle] || {})) r[k] = v && typeof v === 'object' && r[k] && typeof r[k] === 'object' ? { ...r[k], ...v } : v;
    o[cle] = r;
  }
  return o;
}

async function prefs(request, env, u) {
  const b = await corps(request, 1000);
  await env.DB.prepare('UPDATE users SET prefs = ? WHERE id = ?').bind(JSON.stringify(prefsPropres(b.prefs)), u.id).run();
  return json({ ok: true });
}

/** Pseudo : 3 à 20 caractères (lettres, chiffres, espace, _ . -), unique sans tenir compte des majuscules ; vide = retirer. */
export const PSEUDO = /^[\p{L}\p{N}][\p{L}\p{N} _.-]{1,18}[\p{L}\p{N}_]$/u;
async function pseudo(request, env, u) {
  const b = await corps(request, 500);
  const p = String(b.pseudo || '').normalize('NFC').trim().replace(/\s+/g, ' ');
  if (p && !PSEUDO.test(p)) return json({ ok: false, erreur: 'Pseudo : 3 à 20 caractères, lettres, chiffres, espace, _ . ou -' }, 400);
  if (p) {
    const pris = await env.DB.prepare('SELECT id FROM users WHERE pseudo = ? COLLATE NOCASE AND id != ?').bind(p, u.id).first();
    if (pris) return json({ ok: false, erreur: 'Ce pseudo est déjà pris.' }, 409);
  }
  await env.DB.prepare('UPDATE users SET pseudo = ? WHERE id = ?').bind(p || null, u.id).run();
  return json({ ok: true, pseudo: p });
}

async function deconnexion(request, env, url) {
  const t = cookies(request).pt_s;
  if (t) await env.DB.prepare('DELETE FROM sessions WHERE token = ?').bind(await empreinte(t)).run();
  const headers = new Headers(NOSTORE);
  for (const c of cookieSession('', url, 0)) headers.append('Set-Cookie', c);
  return Response.json({ ok: true }, { headers });
}

async function exporter(env, u) {
  const f = await env.DB.prepare('SELECT serie, added FROM follows WHERE user = ?').bind(u.id).all();
  const a = await env.DB.prepare('SELECT day, cle FROM alerts_log WHERE user = ? ORDER BY day').bind(u.id).all();
  return json({
    exporte_le: iso(), email: u.email, pseudo: u.pseudo || '', compte_cree: u.created, consentement: { date: u.consent, version: u.consent_v },
    preferences: JSON.parse(u.prefs || '{}'), series_suivies: f.results, collection: u.coll ? JSON.parse(u.coll) : null, alertes_envoyees: a.results,
  }, 200, { 'Content-Disposition': 'attachment; filename="prochaintome-mes-donnees.json"' });
}

async function supprimer(env, u, url) {
  await effacer(env, u);
  const headers = new Headers(NOSTORE);
  for (const c of cookieSession('', url, 0)) headers.append('Set-Cookie', c);
  return Response.json({ ok: true }, { headers });
}

/** Efface un compte et toutes ses lignes. */
async function effacer(env, u) {
  await env.DB.batch([
    env.DB.prepare('DELETE FROM follows WHERE user = ?').bind(u.id),
    env.DB.prepare('DELETE FROM sessions WHERE user = ?').bind(u.id),
    env.DB.prepare('DELETE FROM alerts_log WHERE user = ?').bind(u.id),
    env.DB.prepare('DELETE FROM login_tokens WHERE email = ?').bind(u.email),
    env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id),
    env.DB.prepare('DELETE FROM purge WHERE user = ?').bind(u.id),
  ]);
}

export const INACTIF_JOURS = 700; // ≈ 23 mois sans visite : e-mail de prévenance
export const PREVENANCE_JOURS = 30; // puis suppression 30 jours plus tard (≈ 24 mois en tout) sans nouvelle connexion
/** Comptes inactifs (RGPD) : prévenance par e-mail, puis suppression. Lancé chaque matin avec les alertes. */
export async function purgerInactifs(env, { now = new Date(), origin = env.SITE_ORIGIN || 'https://prochaintome.fr', max = 20 } = {}) {
  if (!env.DB) return { ok: false };
  await schema(env.DB);
  const bilan = { ok: true, prevenus: 0, supprimes: 0, reactives: 0 };
  // revenus depuis la prévenance : on oublie la prévenance
  const r = await env.DB.prepare('DELETE FROM purge WHERE user IN (SELECT p.user FROM purge p JOIN users u ON u.id = p.user WHERE u.last_seen > p.warned)').run();
  bilan.reactives = (r && r.meta && r.meta.changes) || 0;
  // prévenus il y a plus de 30 jours et toujours absents : suppression
  const { results: aSupprimer } = await env.DB.prepare('SELECT u.id, u.email FROM purge p JOIN users u ON u.id = p.user WHERE p.warned < ? AND u.last_seen <= p.warned').bind(plus(-PREVENANCE_JOURS * 864e5, now)).all();
  for (const u of aSupprimer) { await effacer(env, u); bilan.supprimes++; }
  // inactifs depuis ~23 mois, pas encore prévenus : e-mail de prévenance (au plus « max » par jour, pour le quota d'envoi)
  const { results: aPrevenir } = await env.DB.prepare('SELECT u.id, u.email FROM users u LEFT JOIN purge p ON p.user = u.id WHERE p.user IS NULL AND u.last_seen < ? LIMIT ?').bind(plus(-INACTIF_JOURS * 864e5, now), max).all();
  for (const u of aPrevenir) {
    try {
      await envoyer(env, { type: 'prevenance', to: u.email, subject: 'Ton compte Prochain Tome sera supprimé dans 30 jours', ...gabarit({
        titre: 'On garde ton compte ?',
        lignes: ['Tu ne t\'es pas connecté à Prochain Tome depuis presque deux ans. Pour ne pas garder de données inutiles, ton compte et tes séries suivies seront supprimés dans 30 jours.', 'Pour le garder, il suffit de te connecter une fois d\'ici là.'],
        bouton: { texte: 'Garder mon compte', url: `${origin}/mon-compte/` },
        pied: 'Tu n\'en as plus besoin ? Ne fais rien : tout sera effacé automatiquement.',
      }) });
      await env.DB.prepare('INSERT OR IGNORE INTO purge (user, warned) VALUES (?, ?)').bind(u.id, iso(now)).run();
      bilan.prevenus++;
    } catch (e) { console.error('purge', u.id, e && e.message); }
  }
  console.log('purge', JSON.stringify(bilan));
  return bilan;
}

async function desinscription(env, url) {
  const t = url.searchParams.get('u') || '';
  if (/^[0-9a-f]{32}$/.test(t)) {
    const u = await env.DB.prepare('SELECT id FROM users WHERE unsub = ?').bind(t).first();
    if (u) await env.DB.prepare('UPDATE users SET prefs = ? WHERE id = ?').bind(JSON.stringify(prefsPropres({})), u.id).run();
  }
  return Response.redirect(`${url.origin}/mon-compte/?desinscrit=1`, 302);
}

/** Chiffres des comptes pour le tableau de bord (/api/stats) : comptes, séries suivies par compte, e-mails envoyés sur la période. */
export async function statsComptes(env, de, a) {
  if (!env.DB) return null;
  await schema(env.DB);
  const fin = `${a}T23:59:59.999Z`;
  const u = await env.DB.prepare('SELECT COUNT(*) AS total, SUM(created >= ? AND created <= ?) AS nouveaux, SUM(pseudo IS NOT NULL) AS pseudos FROM users').bind(de, fin).first();
  const { results: parCompte } = await env.DB.prepare('SELECT u.id, COUNT(f.serie) AS n FROM users u LEFT JOIN follows f ON f.user = u.id GROUP BY u.id').all();
  const ns = parCompte.map((r) => r.n).sort((x, y) => x - y);
  // sans aucune alerte cochée (désinscription en un clic ou tout décoché)
  const { results: pr } = await env.DB.prepare('SELECT prefs FROM users').all();
  const silencieux = pr.filter((r) => { try { return !Object.values(JSON.parse(r.prefs || '{}')).some(Boolean); } catch { return false; } }).length;
  const med = ns.length ? (ns.length % 2 ? ns[(ns.length - 1) / 2] : (ns[ns.length / 2 - 1] + ns[ns.length / 2]) / 2) : 0;
  const { results: top } = await env.DB.prepare('SELECT serie, COUNT(*) AS n FROM follows GROUP BY serie ORDER BY n DESC, serie LIMIT 10').all();
  const { results: env_ } = await env.DB.prepare('SELECT type, SUM(n) AS n FROM envois WHERE day >= ? AND day <= ? GROUP BY type').bind(de, a).all();
  const { results: jours } = await env.DB.prepare("SELECT substr(created, 1, 10) AS d, COUNT(*) AS n FROM users WHERE created >= ? AND created <= ? GROUP BY d ORDER BY d").bind(de, fin).all();
  const envois = Object.fromEntries(env_.map((r) => [r.type, r.n]));
  return {
    total: u.total || 0, nouveaux: u.nouveaux || 0, silencieux, pseudos: u.pseudos || 0,
    suivies: { total: ns.reduce((x, y) => x + y, 0), mediane: med, moyenne: ns.length ? ns.reduce((x, y) => x + y, 0) / ns.length : 0, sansSerie: ns.filter((x) => !x).length },
    top: top.map((r) => [r.serie, r.n]), envois, envoisTotal: Object.values(envois).reduce((x, y) => x + y, 0), inscriptions: jours.map((r) => [r.d, r.n]),
  };
}
