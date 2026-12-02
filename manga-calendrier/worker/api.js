// API publique en lecture seule : GET /api/v1/... Les données sont des fichiers JSON générés au build (scripts/api.mjs) et lus dans les assets.
// Aucune donnée personnelle, aucune clé requise. CORS ouvert, cache d'une heure.
import { fichierSerie, fichierIsbn, sansAccent } from './api-lib.js';

const BASE = '/api/v1';
const LICENCE = 'Données factuelles libres de réutilisation avec mention de la source : Prochain Tome (https://prochaintome.fr/)';
const CORS = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type' };
const json = (data, status = 200, cache = 3600) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'Cache-Control': status === 200 ? `public, max-age=${cache}` : 'no-store', 'X-Robots-Tag': 'noindex', ...CORS } });
const erreur = (status, message) => json({ erreur: message }, status);
const ENDPOINTS = [
  { chemin: `${BASE}/sorties`, parametres: 'du, au (AAAA-MM-JJ), editeur, serie (slug), statut (confirme|estime|paru), limite (≤200), page', description: 'Sorties de tomes avec date, triées par date. Par défaut : à partir d\'aujourd\'hui.' },
  { chemin: `${BASE}/series`, parametres: 'q (recherche), editeur, limite (≤200), page', description: 'Liste des séries publiées en France (≈ 8 000).' },
  { chemin: `${BASE}/series/{slug}`, description: 'Une série : prochain tome et liste de tous ses tomes.' },
  { chemin: `${BASE}/tomes/{isbn13}`, description: 'Un tome par son ISBN-13.' },
  { chemin: `${BASE}/editeurs`, description: 'Éditeurs et nombre de séries.' },
  { chemin: `${BASE}/anime`, parametres: 'jour (AAAA-MM-JJ)', description: 'Épisodes d\'anime de la semaine (diffusion au Japon, heure de Paris), avec la série manga d\'origine.' },
];

async function lire(env, chemin) {
  const r = await env.ASSETS.fetch(new Request(`https://assets.local/${chemin}`));
  return r.ok ? r.json() : null;
}
const entier = (v, defaut, min, max) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : defaut; };
const date = (v) => (/^\d{4}-\d{2}-\d{2}$/.test(v || '') ? v : null);
function paginer(liste, params, extra = {}) {
  const limite = entier(params.get('limite'), 50, 1, 200);
  const page = entier(params.get('page'), 1, 1, 100000);
  return { ...extra, total: liste.length, page, limite, resultats: liste.slice((page - 1) * limite, page * limite) };
}

export async function repondre(request, env) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (request.method !== 'GET' && request.method !== 'HEAD') return erreur(405, 'Méthode non autorisée : seules les requêtes GET sont acceptées.');
  const chemin = url.pathname.replace(/\/+$/, '');
  const p = url.searchParams;
  const meta = (await lire(env, '_api/meta.json')) || {};
  const entete = { licence: LICENCE, genere: meta.genere || null };

  if (chemin === BASE || chemin === '/api') return json({ nom: 'API Prochain Tome', version: 1, ...entete, documentation: 'https://prochaintome.fr/api-publique/', endpoints: ENDPOINTS, ...meta }, 200, 600);

  if (chemin === `${BASE}/sorties`) {
    const tout = (await lire(env, '_api/sorties.json')) || [];
    const du = date(p.get('du')) || meta.aujourdhui || '0000-00-00';
    const au = date(p.get('au'));
    const ed = sansAccent(p.get('editeur')); const se = (p.get('serie') || '').toLowerCase(); const st = p.get('statut');
    const liste = tout.filter((s) => s.date >= du && (!au || s.date <= au) && (!ed || sansAccent(s.editeur) === ed) && (!se || s.serie === se) && (!st || s.statut === st));
    return json(paginer(liste, p, entete));
  }
  if (chemin === `${BASE}/series`) {
    const idx = (await lire(env, '_api/series-index.json')) || [];
    const q = sansAccent(p.get('q')); const ed = sansAccent(p.get('editeur'));
    const liste = idx.filter((r) => (!q || r[5].includes(q)) && (!ed || sansAccent(r[2]) === ed)).map((r) => ({ slug: r[0], nom: r[1], editeur: r[2], nb_tomes_parus: r[3], prochaine_sortie: r[4], page: `https://prochaintome.fr/serie/${r[0]}/` }));
    return json(paginer(liste, p, entete));
  }
  const ms = chemin.match(/^\/api\/v1\/series\/([a-z0-9-]{1,120})$/);
  if (ms) {
    const fiche = ((await lire(env, fichierSerie(ms[1]))) || {})[ms[1]];
    return fiche ? json({ ...entete, ...fiche }) : erreur(404, `Série inconnue : ${ms[1]}`);
  }
  const mt = chemin.match(/^\/api\/v1\/tomes\/(\d{13})$/);
  if (mt) {
    const t = ((await lire(env, fichierIsbn(mt[1]))) || {})[mt[1]];
    return t ? json({ ...entete, ...t }) : erreur(404, `ISBN inconnu : ${mt[1]}`);
  }
  if (chemin === `${BASE}/editeurs`) return json({ ...entete, editeurs: (await lire(env, '_api/editeurs.json')) || [] });
  if (chemin === `${BASE}/anime`) {
    const jour = date(p.get('jour'));
    const eps = ((await lire(env, '_api/anime.json')) || []).filter((e) => !jour || e.jour === jour);
    return json(paginer(eps, p, { ...entete, source: 'AniList' }), 200, 1800);
  }
  return erreur(404, 'Route inconnue. Voir /api/v1 pour la liste des endpoints.');
}
