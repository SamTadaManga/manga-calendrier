// Fonctions communes : dates (heure de Paris), CSV, Markdown, calendrier iCal.
// Aucune dépendance externe : tout tourne avec Node 20+ (Node 22 recommandé).
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { chargerAdulte, estAdulte } from './adulte.mjs';
import { lireDecisions } from './isbn-ludum.mjs';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TZ = 'Europe/Paris';

// Chemins (modifiables par variables d'environnement, utile pour les tests)
export function paths() {
  const r = (name, def) => path.resolve(ROOT, process.env[name] || def);
  return {
    config: r('CONFIG_FILE', 'site.config.json'),
    dataDir: r('DATA_DIR', 'data'),
    articlesDir: r('ARTICLES_DIR', 'content/articles'),
    autoDir: r('AUTO_DIR', 'content/auto'),
    outDir: r('OUT_DIR', 'dist'),
  };
}

// "Maintenant" (peut être forcé avec NOW=2026-10-12T07:00:00Z pour les tests)
export const now = () => (process.env.NOW ? new Date(process.env.NOW) : new Date());

export function loadConfig(file) {
  const c = JSON.parse(readFileSync(file, 'utf8'));
  c.legal = c.legal || {};
  c.tagline = c.tagline || 'le calendrier des sorties manga et anime';
  return c;
}

/* ------------------------------------------------------------------ dates */
const pad = (n) => String(n).padStart(2, '0');

const partsFmt = new Intl.DateTimeFormat('en-GB', {
  timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit',
  hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
});

export function parisParts(date) {
  const o = {};
  for (const p of partsFmt.formatToParts(date)) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, hh: +o.hour, mm: +o.minute, ss: +o.second };
}
export function parisKey(date) {
  const p = parisParts(date);
  return `${p.y}-${pad(p.m)}-${pad(p.d)}`;
}
export function parisHM(date) {
  const p = parisParts(date);
  return `${pad(p.hh)} h ${pad(p.mm)}`;
}
function tzOffsetMs(date) {
  const p = parisParts(date);
  return Date.UTC(p.y, p.m - 1, p.d, p.hh, p.mm, p.ss) - Math.floor(date.getTime() / 1000) * 1000;
}
// Instant (UTC) correspondant à minuit à Paris pour une date "AAAA-MM-JJ"
export function parisMidnight(key) {
  const [y, m, d] = key.split('-').map(Number);
  const guess = Date.UTC(y, m - 1, d);
  return new Date(guess - tzOffsetMs(new Date(guess)));
}
export function addDays(key, n) {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}
export const weekdayOfKey = (key) => new Date(`${key}T12:00:00Z`).getUTCDay(); // 0 = dimanche, 1 = lundi
const keyDate = (key) => new Date(`${key}T12:00:00Z`);
export const frDate = (key) =>
  new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(keyDate(key));
export const frLongDate = (key) =>
  new Intl.DateTimeFormat('fr-FR', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(keyDate(key)).replace(/^1 /, '1er ');
export const frDayMonth = (key) =>
  new Intl.DateTimeFormat('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' }).format(keyDate(key));
export const frShort = (key) =>
  new Intl.DateTimeFormat('fr-FR', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' }).format(keyDate(key));
export const frMonth = (key) =>
  new Intl.DateTimeFormat('fr-FR', { month: 'long', year: 'numeric', timeZone: 'UTC' }).format(keyDate(key));
export const ucfirst = (s) => (s ? s[0].toUpperCase() + s.slice(1) : s);

function validYMD(y, mo, d) {
  const t = new Date(Date.UTC(y, mo - 1, d));
  if (t.getUTCFullYear() !== y || t.getUTCMonth() !== mo - 1 || t.getUTCDate() !== d) return null;
  return `${y}-${pad(mo)}-${pad(d)}`;
}
// Accepte AAAA-MM-JJ et JJ/MM/AAAA (export français de Google Sheets / Excel)
export function parseDate(s) {
  s = String(s ?? '').trim();
  let m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
  if (m) return validYMD(+m[1], +m[2], +m[3]);
  m = s.match(/^(\d{1,2})[/.\-](\d{1,2})[/.\-](\d{2}|\d{4})$/);
  if (m) {
    let y = +m[3];
    if (y < 100) y += 2000;
    return validYMD(y, +m[2], +m[1]);
  }
  return null;
}

/* -------------------------------------------------------------------- CSV */
function detectDelimiter(line) {
  const counts = { ',': 0, ';': 0, '\t': 0 };
  let inQuotes = false;
  for (const c of line) {
    if (c === '"') inQuotes = !inQuotes;
    else if (!inQuotes && c in counts) counts[c]++;
  }
  const best = Object.entries(counts).sort((a, b) => b[1] - a[1])[0];
  return best[1] > 0 ? best[0] : ',';
}

export function parseCSV(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const delim = detectDelimiter(text.split(/\r?\n/, 1)[0] || '');
  const rows = [];
  let row = [];
  let field = '';
  let inQ = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (inQ) {
      if (c === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; } else inQ = false;
      } else field += c;
    } else if (c === '"') inQ = true;
    else if (c === delim) { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); rows.push(row); row = []; field = ''; }
    else if (c !== '\r') field += c;
  }
  if (field !== '' || row.length) { row.push(field); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const normHeader = (s) =>
  String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]/g, '');
const FIELDS = [
  ['date', 'date'], ['editeur', 'editeur'], ['serie', 'serie'], ['tome', 'tome'], ['titre', 'titre'],
  ['isbn', 'isbn'], ['prix', 'prix'], ['statut', 'statut'], ['source', 'source'], ['couv', 'cover'], ['notes', 'notes'],
];

export const STATUT_LABEL = { annonce: 'Annoncé', confirme: 'Confirmé', paru: 'Paru', reporte: 'Reporté', annule: 'Annulé' };
const normStatut = (s) => {
  const n = normHeader(s);
  return n in STATUT_LABEL ? n : 'annonce';
};
const safeHttp = (u) => (/^https?:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '');

// Lit data/manga.csv (colonnes du modèle Google Sheets) et renvoie des sorties propres, triées par date.
export function loadManga(file) {
  if (!existsSync(file)) return [];
  return parseMangaCSV(readFileSync(file, 'utf8'));
}
export function parseMangaCSV(text) {
  const rows = parseCSV(text);
  if (rows.length < 2) return [];
  const idx = {};
  rows[0].forEach((h, i) => {
    const n = normHeader(h);
    for (const [prefix, field] of FIELDS) {
      if (n.startsWith(prefix)) {
        if (!(field in idx)) idx[field] = i;
        break;
      }
    }
  });
  const out = [];
  for (const r of rows.slice(1)) {
    const get = (f) => (idx[f] !== undefined ? String(r[idx[f]] ?? '').trim() : '');
    const date = parseDate(get('date'));
    const serie = get('serie');
    if (!date || !serie || /^exemple\b/i.test(serie)) continue; // ligne vide ou ligne d'exemple du modèle
    const prixNum = parseFloat(get('prix').replace(',', '.').replace(/[^0-9.]/g, ''));
    out.push({
      date, serie,
      editeur: get('editeur'),
      tome: get('tome'),
      titre: get('titre'),
      isbn: get('isbn').replace(/[^0-9Xx]/g, ''),
      prix: Number.isFinite(prixNum) ? prixNum : null,
      statut: normStatut(get('statut')),
      source: safeHttp(get('source')),
      cover: couvertureValable(get('cover')) ? get('cover') : '',
      notes: get('notes'),
    });
  }
  const cmp = (a, b) => String(a).localeCompare(String(b), 'fr', { numeric: true });
  return out.sort((a, b) => cmp(a.date, b.date) || cmp(a.editeur, b.editeur) || cmp(a.serie, b.serie) || cmp(a.tome, b.tome));
}
// Fusionne la saisie manuelle (manga.csv) et la collecte automatique (manga-auto.csv) : la saisie manuelle gagne.
const keyOf = (r) => (r.isbn.length >= 10 ? `i:${r.isbn}` : `s:${slugify(r.serie)}|${r.tome}`);
const altKey = (r) => `s:${slugify(r.serie)}|${r.tome}`;
/** opts.brut : sans les décisions « Ludum gagne » sur le numéro de tome (data/isbn-ludum.json). */
export function loadAllManga(dir, opts = {}) {
  const manual = loadManga(path.join(dir, 'manga.csv'));
  const auto = loadManga(path.join(dir, 'manga-auto.csv'));
  const taken = new Set(manual.flatMap((r) => (r.tome ? [keyOf(r), altKey(r)] : [keyOf(r)])));
  const seen = new Set();
  const autoCover = new Map();
  for (const r of auto) if (r.cover) for (const k of [keyOf(r), altKey(r)]) autoCover.set(k, r.cover);
  for (const r of manual) if (!r.cover) r.cover = autoCover.get(keyOf(r)) || (r.tome ? autoCover.get(altKey(r)) : '') || '';
  const kept = auto.filter((r) => {
    const ks = [keyOf(r), ...(r.tome && !r.titre ? [altKey(r)] : [])];
    if (ks.some((k) => taken.has(k) || seen.has(k))) return false;
    ks.forEach((k) => seen.add(k));
    return true;
  });
  const cmp = (a, b) => String(a).localeCompare(String(b), 'fr', { numeric: true });
  const adulte = chargerAdulte(dir);
  const dec = opts.brut ? new Map() : lireDecisions(dir);
  const corrige = (r) => { const d = dec.get(r.isbn); return d && !d.x && r.tome && r.tome !== d.t ? { ...r, tome: d.t } : r; };
  const tous = [...manual, ...kept].map(corrige).filter((r) => !estAdulte(adulte, r));
  // « X - Édition originale » qui ne fait que continuer la numérotation de X (Glénat : One Piece tome 114) : rangé sous X.
  // Une vraie réédition (Gunnm - Édition originale tome 3, alors que Gunnm a 9 tomes) garde son nom.
  const EO = /^(.+?)\s+[-–]\s+[ÉE]dition originale$/i;
  if (tous.some((r) => EO.test(r.serie))) {
    const maxi = new Map();
    const note = (k, t) => { const n = Number(t) || 0; if (n > (maxi.get(k) || 0)) maxi.set(k, n); };
    try { for (const c of JSON.parse(readFileSync(path.join(dir, 'catalogue-bnf.json'), 'utf8')).series || []) for (const v of c.v || []) note(c.k, v[0]); } catch { /* sans catalogue */ }
    for (const r of tous) if (!EO.test(r.serie)) note(slugify(r.serie), r.tome);
    for (const r of tous) {
      const m = r.serie.match(EO);
      if (!m) continue;
      const base = maxi.get(slugify(m[1])) || 0, n = Number(r.tome) || 0;
      if (base > 0 && n > base && n <= base + 3) r.serie = m[1];
    }
  }
  return tous.sort((a, b) => cmp(a.date, b.date) || cmp(a.editeur, b.editeur) || cmp(a.serie, b.serie) || cmp(a.tome, b.tome));
}
export const mangaLabel =(r) => `${r.serie}${r.tome ? ` tome ${r.tome}` : ''}`;
export const euro = (n) => `${n.toFixed(2).replace('.', ',')} €`;

/* ------------------------------------------------------------------ anime */
export function readAnime(dir) {
  const f = path.join(dir, 'anime.json');
  if (!existsSync(f)) return { generatedAt: null, episodes: [] };
  try {
    const j = JSON.parse(readFileSync(f, 'utf8'));
    j.episodes = Array.isArray(j.episodes) ? j.episodes : [];
    return j;
  } catch {
    return { generatedAt: null, episodes: [] };
  }
}
export const displayTitle = (t) => t?.english || t?.romaji || t?.native || 'Titre inconnu';

/* --------------------------------------------------------------- Markdown */
export const esc = (s) =>
  String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');

// Images « pas de couverture » des éditeurs (Kana, Akata…) : traitées comme une absence, pour afficher la vignette du site.
export const couvertureValable = (u) => /^https:\/\//i.test(u || '') && !/kana-default|no-?couv|default_images|placeholder|image-?non-?disponible/i.test(u);

export const slugify = (s) =>
  String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

export function inline(text) {
  let t = esc(text); // tout le HTML saisi est neutralisé
  t = t.replace(/`([^`]+)`/g, '<code>$1</code>');
  t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  t = t.replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  // images : seulement en https, jamais de script ni d'adresse locale
  t = t.replace(/!\[([^\]]*)\]\((https:\/\/[^)\s]+)\)/g, '<img class="art-img" src="$2" alt="$1" width="90" height="135" loading="lazy" decoding="async" referrerpolicy="no-referrer">');
  t = t.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, label, url) =>
    /^(https?:\/\/|\/|#|mailto:)/i.test(url) ? `<a href="${url}" rel="noopener">${label}</a>` : m);
  return t;
}

// Markdown minimal : titres (#), paragraphes, listes (- ou 1.), gras, italique, liens, séparateur (---)
export function markdown(src) {
  const out = [];
  let para = [];
  let list = null;
  const flushP = () => { if (para.length) { out.push(`<p>${inline(para.join(' '))}</p>`); para = []; } };
  const flushL = () => {
    if (list) {
      const li = (i) => {
        // « - [![alt](https://image)](/lien) texte » : vignette cliquable à gauche, texte à droite
        const m = i.match(/^(\[!\[[^\]]*\]\(https:\/\/[^)\s]+\)\]\(\/[^)\s]*\))\s+([\s\S]*)$/);
        return m ? `<li class="art-item">${inline(m[1])}<div>${inline(m[2]).replace(/\n/g, '<br>')}</div></li>` : `<li>${inline(i).replace(/\n/g, '<br>')}</li>`;
      };
      const THUMB = /^\[!\[[^\]]*\]\(https:\/\/[^)\s]+\)\]\(\/[^)\s]*\)\s/;
      const withThumbs = list.items.some((i) => THUMB.test(i));
      // une liste où certains éléments ont une vignette : les autres gardent la même colonne (alignement)
      const html = list.items.map((i) => (withThumbs && !THUMB.test(i) ? `<li class="art-item art-none"><span></span><div>${inline(i).replace(/\n/g, '<br>')}</div></li>` : li(i))).join('');
      out.push(`<${list.tag}>${html}</${list.tag}>`); list = null;
    }
  };
  for (const line of String(src).replace(/\r/g, '').split('\n')) {
    let m;
    if (!line.trim()) { flushP(); flushL(); continue; }
    if ((m = line.match(/^(#{1,4})\s+(.*)$/))) {
      flushP(); flushL();
      const level = m[1].length === 1 ? 2 : m[1].length;
      out.push(`<h${level}>${inline(m[2])}</h${level}>`);
    } else if (/^---+\s*$/.test(line)) { flushP(); flushL(); out.push('<hr>'); }
    else if ((m = line.match(/^\s*[-*]\s+(.*)$/))) {
      flushP();
      if (!list || list.tag !== 'ul') { flushL(); list = { tag: 'ul', items: [] }; }
      list.items.push(m[1]);
    } else if ((m = line.match(/^\s*\d+[.)]\s+(.*)$/))) {
      flushP();
      if (!list || list.tag !== 'ol') { flushL(); list = { tag: 'ol', items: [] }; }
      list.items.push(m[1]);
    } else if (list && /^\s{2,}\S/.test(line)) { list.items[list.items.length - 1] += `\n${line.trim()}`; }
    else { flushL(); para.push(line.trim()); }
  }
  flushP(); flushL();
  return out.join('\n');
}

export function parseFrontmatter(text) {
  text = String(text).replace(/^\uFEFF/, '').replace(/\r/g, '');
  const m = text.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!m) return { data: {}, body: text };
  const data = {};
  for (const line of m[1].split('\n')) {
    const kv = line.match(/^([A-Za-z_][\w-]*):\s*(.*)$/);
    if (!kv) continue;
    let v = kv[2].trim();
    if ((v.startsWith('"') && v.endsWith('"') && v.length >= 2) || (v.startsWith("'") && v.endsWith("'") && v.length >= 2)) {
      v = v.slice(1, -1).replace(/\\"/g, '"');
    }
    data[kv[1]] = v;
  }
  return { data, body: m[2] };
}

// Articles : content/articles (rédigés) + content/auto (générés). Les fichiers commençant par _ sont ignorés.
// Type d'un article, déduit du nom de fichier (les articles rédigés à la main sont « redac »)
export function articleKind(slug, auto) {
  if (!auto) return 'redac';
  if (/^(manga|anime)-semaine-/.test(slug)) return 'hebdo';
  if (/^manga-mois-/.test(slug)) return 'mensuel';
  if (/^manga-changements-/.test(slug)) return 'changements';
  if (/^dossier-/.test(slug)) return 'dossier';
  return 'quotidien';
}

export function loadArticles(dirs, { includeDrafts = false } = {}) {
  const out = [];
  const seen = new Set();
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    for (const f of readdirSync(dir).sort()) {
      if (!f.endsWith('.md') || f.startsWith('_')) continue;
      const { data, body } = parseFrontmatter(readFileSync(path.join(dir, f), 'utf8'));
      const date = parseDate(data.date);
      if (!data.title || !date) { console.warn(`⚠ ${f} ignoré : titre ou date manquant(e) dans l'en-tête.`); continue; }
      if (String(data.draft).toLowerCase() === 'true' && !includeDrafts) continue;
      const slug = slugify(f.replace(/\.md$/, ''));
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      out.push({ slug, title: data.title, date, description: data.description || '', auto: String(data.auto).toLowerCase() === 'true', kind: articleKind(slug, String(data.auto).toLowerCase() === 'true'), body });
    }
  }
  return out.sort((a, b) => b.date.localeCompare(a.date) || a.slug.localeCompare(b.slug));
}

/* -------------------------------------------------------------------- iCal */
export const icsEscape = (s) =>
  String(s ?? '').replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');

export function foldLine(line) {
  const enc = new TextEncoder();
  if (enc.encode(line).length <= 75) return line;
  const parts = [];
  let cur = '';
  let bytes = 0;
  for (const ch of line) {
    const b = enc.encode(ch).length;
    if (bytes + b > 75) { parts.push(cur); cur = ' '; bytes = 1; }
    cur += ch;
    bytes += b;
  }
  parts.push(cur);
  return parts.join('\r\n');
}
const icsUtc = (d) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '');
const icsDay = (key) => key.replace(/-/g, '');

// events : { uid, summary, description?, url?, start: Date | 'AAAA-MM-JJ', end?: Date }
export function buildICS({ name, events }) {
  const L = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//manga-calendrier//FR', 'CALSCALE:GREGORIAN',
    `X-WR-CALNAME:${icsEscape(name)}`, 'X-WR-TIMEZONE:Europe/Paris'];
  const stamp = icsUtc(now());
  for (const e of events) {
    L.push('BEGIN:VEVENT', `UID:${e.uid}`, `DTSTAMP:${stamp}`);
    if (typeof e.start === 'string') {
      L.push(`DTSTART;VALUE=DATE:${icsDay(e.start)}`, `DTEND;VALUE=DATE:${icsDay(addDays(e.start, 1))}`);
    } else {
      L.push(`DTSTART:${icsUtc(e.start)}`, `DTEND:${icsUtc(e.end || new Date(e.start.getTime() + 24 * 60000))}`);
    }
    L.push(`SUMMARY:${icsEscape(e.summary)}`);
    if (e.description) L.push(`DESCRIPTION:${icsEscape(e.description)}`);
    if (e.url) L.push(`URL:${e.url}`);
    L.push('END:VEVENT');
  }
  L.push('END:VCALENDAR');
  return L.map(foldLine).join('\r\n') + '\r\n';
}

// Tome 1 hors rééditions et éditions spéciales : sert aux badges « Nouvelle série » et aux articles récapitulatifs
export const NOT_NEW = /nouvelle [ée]dition|r[ée][ée]dition|collector|int[ée]grale|deluxe|perfect|coffret|[ée]dition|artbook|fanbook|anthologie|\b(guide|pack|box)\b/i;
export const isFirstVolume = (r) => String(r.tome) === '1' && r.statut !== 'annule' && !NOT_NEW.test(`${r.serie} ${r.titre || ''}`);

// Pont anime -> manga : slug de la série du calendrier correspondant à un épisode (titres du manga d'origine, puis titres de l'anime)
export const mangaSlugOf = (e, slugs) =>
  [...(Array.isArray(e.manga) ? e.manga : []), e.title?.english, e.title?.romaji].map((t) => slugify(t || '')).find((k) => k && slugs.has(k)) || '';

// Synopsis AniList (texte brut en anglais) : sans balises ni mentions de source, ramené à ~450 caractères
export function cleanSynopsis(raw, max = 450) {
  let t = String(raw || '')
    .replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ')
    .replace(/&nbsp;/g, ' ').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/\((?:source|written by)[^)]*\)/gi, ' ').replace(/\[(?:source|written by)[^\]]*\]/gi, ' ')
    .replace(/\s+/g, ' ').trim();
  if (t.length < 40) return '';
  if (t.length > max) {
    const cut = t.slice(0, max);
    const i = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    t = i > max * 0.5 ? cut.slice(0, i + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
  }
  return t;
}

