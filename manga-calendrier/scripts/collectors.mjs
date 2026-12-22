// Analyseurs (parsers) des pages « planning » des éditeurs. Fonctions pures : texte reçu -> liste de sorties.
// Chaque sortie : { date:'AAAA-MM-JJ', editeur, serie, tome, titre, isbn, prix, source }.
// On ne lit que des faits (titre, tome, date, prix, ISBN) : ni images, ni résumés.

const ENT = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', '#39': "'", '#x27': "'",
  rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', sbquo: '‚', bdquo: '„', hellip: '…', ndash: '–', mdash: '—',
  laquo: '«', raquo: '»', middot: '·', times: '×', deg: '°', euro: '€', oelig: 'œ', OElig: 'Œ', szlig: 'ß',
  agrave: 'à', aacute: 'á', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç',
  egrave: 'è', eacute: 'é', ecirc: 'ê', euml: 'ë', igrave: 'ì', iacute: 'í', icirc: 'î', iuml: 'ï', ntilde: 'ñ',
  ograve: 'ò', oacute: 'ó', ocirc: 'ô', otilde: 'õ', ouml: 'ö', ugrave: 'ù', uacute: 'ú', ucirc: 'û', uuml: 'ü', yuml: 'ÿ',
  Agrave: 'À', Acirc: 'Â', Auml: 'Ä', Ccedil: 'Ç', Egrave: 'È', Eacute: 'É', Ecirc: 'Ê', Euml: 'Ë', Icirc: 'Î', Iuml: 'Ï',
  Ocirc: 'Ô', Ouml: 'Ö', Ugrave: 'Ù', Ucirc: 'Û', Uuml: 'Ü',
};
const decodeOnce = (s) =>
  String(s ?? '').replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => {
    if (e[0] === '#') {
      const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : m;
    }
    return ENT[e] ?? ENT[e.toLowerCase()] ?? m;
  });
// deux passes : certaines pages encodent deux fois (&amp;rsquo;)
export const decode = (s) => decodeOnce(decodeOnce(s)).replace(/\s+/g, ' ').trim();
const strip = (h) => decode(String(h).replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' '));
const isbnOf = (s) => (String(s).match(/97[89]\d{10}/) || [''])[0];

// « Série - Tome 01 - Édition collector » / « Série T04 » -> serie, tome, titre (titre seulement pour les éditions particulières)
export function splitTitle(full) {
  const t = decode(full);
  const m = t.match(/^(.*?)[\s,–-]*\b(?:tome|t\.?|vol(?:ume)?\.?)\s*0*(\d+)\b\s*(.*)$/i);
  if (!m || !m[1]) return { serie: t, tome: '', titre: '' };
  const rest = m[3].replace(/^[\s–-]+/, '').trim();
  return { serie: m[1].trim(), tome: m[2], titre: rest ? t : '' };
}

/* « One-Punch Man 36 Incertitude » (BDbase) : numéro de tome au milieu du titre. On ne coupe que si ce qui précède
   le numéro est une série déjà connue (isKnown), pour ne pas abîmer « Mob Psycho 100 » ou « 20th Century Boys ». */
export function splitKnownSeries(name, isKnown) {
  const t = String(name || '').trim();
  const re = /\s0*(\d{1,3})(?=\s|$)/g;
  let m;
  while ((m = re.exec(t))) {
    const serie = t.slice(0, m.index).replace(/[\s,–-]+$/, '').trim();
    if (serie && /[a-z]/i.test(serie) && isKnown(serie)) return { serie, tome: m[1], titre: t.slice(m.index + m[0].length).trim() ? t : '' };
  }
  return null;
}

const dmy = (s) => {
  const m = String(s).match(/(\d{2})\/(\d{2})\/(\d{4})/);
  return m ? `${m[3]}-${m[2]}-${m[1]}` : null;
};

/* Glénat et Pika utilisent la même plateforme : des cartes <a href=".../ISBN/"> contenant .InnerCard,
   le titre dans l'attribut aria-label de la couverture et la date JJ/MM/AAAA dans le texte. */
// Couvertures : l'adresse de l'image est dans les données JSON de la page (année et collection variables), repérée par ISBN
const hachetteCover = (html, isbn) => {
  if (!isbn) return '';
  const m = html.match(new RegExp(`imgArticle(?:\\\\*/)([A-Za-z]+)(?:\\\\*/)(\\d{4})(?:\\\\*/)${isbn}-001-X\\.jpe?g`));
  return m ? `https://media.hachette.fr/fit-in/320x480/imgArticle/${m[1]}/${m[2]}/${isbn}-001-X.jpeg?source=web` : '';
};
const httpsOnly = (u) => (/^https:\/\//i.test(String(u || '').trim()) ? String(u).trim() : '');

export function parseHachette(html, { editeur, base, hrefPrefix }) {
  const out = [];
  const re = /<a\b[^>]*\bhref="([^"]+)"[^>]*>((?:(?!<\/a>)[\s\S])*?InnerCard[\s\S]*?)<\/a>/g;
  let m;
  while ((m = re.exec(html))) {
    const href = decode(m[1]);
    if (hrefPrefix && !href.startsWith(hrefPrefix)) continue;
    const label = (m[2].match(/role="img"[^>]*\baria-label="([^"]+)"/) || m[2].match(/\baria-label="([^"]+)"[^>]*role="img"/) || [])[1];
    const text = strip(m[2]);
    const date = dmy(text);
    if (!label || !date) continue;
    const { serie, tome, titre } = splitTitle(label);
    const isbn = isbnOf(href);
    out.push({ date, editeur, serie, tome, titre, isbn, prix: null, source: new URL(href, base).href, cover: hachetteCover(html, isbn) });
  }
  return out;
}

/* Kana : <div class="block-date__inner"><h2><span class="day">02</span><span class="month">octobre</span></h2><ul>…<li> */
const MOIS = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const monthNum = (s) => MOIS.indexOf(String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().trim()) + 1;
export function parseKana(html, { year, base = 'https://www.kana.fr/' }) {
  const out = [];
  for (const block of html.split(/class="block-date__inner"/).slice(1)) {
    const day = (block.match(/class="day"[^>]*>\s*(\d{1,2})\s*</) || [])[1];
    const mon = monthNum((block.match(/class="month"[^>]*>\s*([^<]+)</) || [])[1]);
    if (!day || !mon) continue;
    const date = `${year}-${String(mon).padStart(2, '0')}-${day.padStart(2, '0')}`;
    for (const item of block.split(/class="loop loop--product/).slice(1)) {
      const href = (item.match(/href="([^"]*\/produit\/[^"]*)"/) || [])[1];
      const name = item.match(/class="loop__name__inner"[^>]*>\s*<span>([\s\S]*?)<\/span>\s*<\/span>/);
      if (!href || !name) continue;
      const small = (name[1].match(/<small>([\s\S]*?)<\/small>/) || [])[1] || '';
      const serie = strip(name[1].replace(/<small>[\s\S]*?<\/small>/, ''));
      const tm = strip(small).match(/(\d+)/);
      out.push({
        date, editeur: 'Kana', serie, tome: tm ? String(Number(tm[1])) : '',
        titre: tm || !small ? '' : `${serie} ${strip(small)}`,
        isbn: isbnOf(item), prix: null, source: new URL(decode(href), base).href,
        cover: httpsOnly(decode((item.match(/<img[^>]*\bsrc="([^"]+)"/) || [])[1])),
      });
    }
  }
  return out;
}

/* Ki-oon : API JSON utilisée par leur propre page /planning */
export function parseKioon(json) {
  const list = Array.isArray(json?.volumes) ? json.volumes : [];
  const out = [];
  for (const v of list) {
    const date = /^\d{4}-\d{2}-\d{2}$/.test(v.date || '') ? v.date : null;
    if (!date || !v.serie_title) continue;
    const prix = parseFloat(String(v.prix ?? '').replace(',', '.').replace(/[^0-9.]/g, ''));
    const num = Number(v.number);
    const link = String(v.link || '').replace(/[^A-Za-z0-9-]/g, '');
    out.push({
      date, editeur: 'Ki-oon', serie: decode(v.serie_title), tome: Number.isInteger(num) && num > 0 ? String(num) : '',
      titre: '', isbn: isbnOf(v.ean), prix: Number.isFinite(prix) && prix > 0 ? prix : null,
      source: link ? `https://ki-oon.com/${link}` : 'https://ki-oon.com/planning',
      cover: /^https:\/\/api\.ki-oon\.com\//.test(v.poster_url || '') ? v.poster_url : '',
    });
  }
  return out;
}

/* Delcourt (Tonkam) et Soleil : même gabarit Drupal. Chaque sortie est un bloc « product-thumbnail__content » :
   titre dans le premier <span>, date « Paru le 22 octobre 2026 » ou « 03.12.2026 », ISBN dans l'adresse de la couverture.
   On ne garde que les fiches /mangas/ (et /kbooks/) : la page mélange aussi BD, comics et jeunesse. */
const MOIS_FR = ['janvier', 'fevrier', 'mars', 'avril', 'mai', 'juin', 'juillet', 'aout', 'septembre', 'octobre', 'novembre', 'decembre'];
const frDate = (s) => {
  const t = String(s).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  let m = t.match(/(\d{1,2})\.(\d{2})\.(\d{4})/);
  if (m) return `${m[3]}-${m[2]}-${m[1].padStart(2, '0')}`;
  m = t.match(/(\d{1,2})(?:er)?\s+([a-z]+)\s+(\d{4})/);
  const mon = m ? MOIS_FR.indexOf(m[2]) + 1 : 0;
  return mon ? `${m[3]}-${String(mon).padStart(2, '0')}-${m[1].padStart(2, '0')}` : null;
};
export function parseDrupalEditeur(html, { editeur, base }) {
  const out = [];
  for (const block of String(html).split(/class="product-thumbnail__content/).slice(1)) {
    const title = strip((block.match(/product-thumbnail__title[^>]*>[\s\S]*?<span>([\s\S]*?)<\/span>/) || [])[1] || '');
    const href = decode((block.match(/product-thumbnail__title[^>]*>\s*<a\b[^>]*\bhref="([^"]*)"/) || [])[1] || '').trim();
    const dateText = strip((block.match(/product-thumbnail__date[^>]*>([\s\S]*?)<\/div>/) || [])[1] || '');
    const date = frDate(dateText);
    const isbn = (block.match(/\/product\/(97[89]\d{10})\./) || [])[1] || '';
    if (!title || !date) continue;
    const manga = /^\/(mangas|kbooks)\//.test(href) || (href.startsWith('#') && isbn);
    if (!manga) continue;
    const { serie, tome, titre } = splitTitle(title);
    const source = href.startsWith('/') ? new URL(href, base).href : base;
    const cv = (block.match(/(\/sites\/default\/files\/styles\/[^"\s]*?\/product\/97[89]\d{10}\.jpe?g(?:\?itok=[\w-]+)?)/) || [])[1];
    out.push({ date, editeur, serie, tome, titre, isbn, prix: null, source, cover: cv ? httpsOnly(new URL(decode(cv), base).href) : '' });
  }
  return out;
}

/* Kazé : boutique Shopify (kazemanga.fr). products.json donne titre, ISBN (sku), prix et couverture ;
   la date de parution vient de BDbase, on rapproche les deux par l'ISBN. */
export function parseKazeProducts(json) {
  const list = Array.isArray(json?.products) ? json.products : [];
  const out = [];
  for (const p of list) {
    const v = (p.variants || [])[0] || {};
    const isbn = isbnOf(v.sku);
    if (!p.title || !p.handle) continue;
    const prix = parseFloat(v.price);
    const img = String((p.images || [])[0]?.src || v.featured_image?.src || '');
    const cover = /^https:\/\/cdn\.shopify\.com\//.test(img) ? img + (img.includes('?') ? '&' : '?') + 'width=360' : '';
    out.push({ created: String(p.created_at || '').slice(0, 10), handle: String(p.handle).replace(/[^A-Za-z0-9-]/g, ''), title: decode(p.title), isbn, prix: Number.isFinite(prix) && prix > 0 ? prix : null, cover });
  }
  return out;
}

/* BDbase (agrégateur) : pour les éditeurs sans planning exploitable (Kurokawa, Meian, Mangetsu).
   La page éditeur liste des cartes ; celles à paraître portent « Sortie le JJ/MM ». Date complète, ISBN, éditeur et série
   se lisent ensuite dans les données structurées (JSON-LD « Book ») de chaque fiche. */
export function parseBdbaseList(html) {
  const out = [];
  const seen = new Set();
  const re = /<span class="upcoming">\s*Sortie le\s*(\d{2})\/(\d{2})\s*<\/span>[\s\S]*?<a href="(\/manga\/[a-z0-9-]+)"/g;
  let m;
  while ((m = re.exec(html))) {
    if (seen.has(m[3])) continue;
    seen.add(m[3]);
    out.push({ path: m[3], jour: m[1], mois: m[2] });
  }
  return out;
}
export function parseBdbaseFiche(html, { editeur, match = editeur }) {
  let book = null;
  let crumbs = [];
  for (const m of String(html).matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/g)) {
    let j;
    try { j = JSON.parse(m[1]); } catch { continue; }
    for (const node of Array.isArray(j) ? j : [j]) {
      if (node?.mainEntity?.['@type'] === 'Book') book = node.mainEntity;
      if (node?.['@type'] === 'Book') book = node;
      if (node?.breadcrumb?.itemListElement) crumbs = node.breadcrumb.itemListElement;
    }
  }
  if (!book) return null;
  const pub = String(book.publisher?.name || '').normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  const want = String(match).normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
  if (!pub.includes(want)) return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(book.datePublished || '') ? book.datePublished : null;
  if (!date || !book.name) return null;
  const names = crumbs.map((c) => decode(c?.item?.name || ''));
  let serie = '';
  let tome = '';
  if (names.length >= 4 && /^\d+$/.test(names[3])) { serie = names[2]; tome = names[3]; }
  else {
    const t = decode(book.name);
    const n = t.match(/^(.*?)[\s,]+(?:vol\.?\s*)?0*(\d+)$/i);
    if (n && n[1]) { serie = n[1].trim(); tome = n[2]; } else serie = t;
  }
  const full = decode(book.name);
  return { date, editeur, serie, tome, titre: full === serie || full === `${serie} ${tome}` ? '' : full, isbn: isbnOf(String(book.isbn || '').replace(/-/g, '')), prix: null, source: String(book.url || '').startsWith('https://www.bdbase.fr/') ? book.url : '', cover: '' };
}

/* robots.txt minimal : groupe « User-agent: * », règles Allow/Disallow, la plus longue gagne. */
/* Akata : une page par mois ; chaque sortie est un lien /publications/<slug> précédé d'une date JJ/MM/AAAA.
   Analyse tolérante : on parcourt la page dans l'ordre, chaque lien reçoit la dernière date vue. */
export function parseAkata(html, { base = 'https://www.akata.fr/' } = {}) {
  const out = [];
  const seen = new Set();
  let date = null;
  const re = /(\d{2}\/\d{2}\/\d{4})|<a\b[^>]*\bhref="([^"]*\/publications\/[^"#?]+)"[^>]*>((?:(?!<\/a>)[\s\S])*?)<\/a>/g;
  let m;
  const pending = new Map();
  while ((m = re.exec(html))) {
    if (m[1]) { date = dmy(m[1]); continue; }
    if (!date) continue;
    const href = new URL(decode(m[2]), base).href;
    const inner = m[3];
    const alt = (inner.match(/\balt="([^"]+)"/) || [])[1];
    const src = (inner.match(/\bsrc="([^"]+)"/) || [])[1];
    const text = strip(inner);
    let e = pending.get(href);
    if (!e) { e = { date, href, title: '', cover: '' }; pending.set(href, e); }
    // image « pas de couverture » : son texte alternatif (« Alt », « image »…) n'est pas un titre ;
    // le texte du lien, quand il existe, passe toujours avant le texte alternatif de l'image
    const altOk = alt && !/^(alt|image|img|photo|visuel|couverture|cover|no[ -_]?couv\S*|default)$/i.test(decode(alt).trim()) && !/no-couv|default_images/.test(src || '');
    if (text && (!e.title || e.deAlt)) { e.title = text; e.deAlt = false; }
    else if (!e.title && altOk) { e.title = decode(alt); e.deAlt = true; }
    if (!e.cover && src) { const c = httpsOnly(new URL(decode(src), base).href); if (/^https:\/\/(www\.)?akata\.fr\//.test(c)) e.cover = c; }
  }
  for (const e of pending.values()) {
    // ni texte ni image utilisable : le titre se lit dans l'adresse (/publications/lights-drag-action-t2 -> « Lights drag action T2 »)
    if (!e.title) { const sl = (e.href.match(/\/publications\/([a-z0-9-]+)/) || [])[1]; if (sl) e.title = sl.replace(/-t(\d+)$/, ' T$1').replace(/-/g, ' ').replace(/^./, (c) => c.toUpperCase()); }
    if (!e.title || seen.has(e.href)) continue;
    seen.add(e.href);
    const { serie, tome, titre } = splitTitle(e.title);
    out.push({ date: e.date, editeur: 'Akata', serie, tome, titre, isbn: isbnOf(e.cover), prix: null, source: e.href, cover: e.cover });
  }
  return out;
}

export function robotsAllows(robotsTxt, pathname) {
  if (!robotsTxt || /^\s*<(!doctype|html)/i.test(robotsTxt)) return true;
  let inStar = false, rules = [], seenAgent = false;
  for (const raw of robotsTxt.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, '').trim();
    const m = line.match(/^([a-z-]+)\s*:\s*(.*)$/i);
    if (!m) continue;
    const k = m[1].toLowerCase();
    if (k === 'user-agent') {
      if (!seenAgent) inStar = false;
      seenAgent = true;
      if (m[2].trim() === '*') inStar = true;
    } else {
      seenAgent = false;
      if (inStar && (k === 'allow' || k === 'disallow') && m[2]) rules.push({ allow: k === 'allow', p: m[2] });
    }
  }
  let best = null;
  for (const r of rules) {
    const rx = new RegExp('^' + r.p.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\\\$$/, '$'));
    if (rx.test(pathname) && (!best || r.p.length > best.p.length)) best = r;
  }
  return !best || best.allow;
}

/* Résumé d'un tome : description de la page de l'éditeur (balises og:description / description), ramenée à ~450 caractères */
export function extractSynopsis(html, max = 450) {
  const metas = [...String(html).matchAll(/<meta\b[^>]*>/gi)].map((m) => m[0]);
  const pick = (names) => {
    for (const tag of metas) {
      const key = (tag.match(/\b(?:property|name)\s*=\s*["']([^"']+)["']/i) || [])[1];
      if (!key || !names.includes(key.toLowerCase())) continue;
      const c = (tag.match(/\bcontent\s*=\s*"([^"]*)"/i) || tag.match(/\bcontent\s*=\s*'([^']*)'/i) || [])[1];
      if (c) return decode(c);
    }
    return '';
  };
  let t = pick(['og:description']) || pick(['description']);
  if (t.length < 60) return '';
  if (t.length > max) {
    const cut = t.slice(0, max);
    const i = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
    t = i > max * 0.5 ? cut.slice(0, i + 1) : `${cut.replace(/\s+\S*$/, '')}…`;
  } else if (!/[.!?…»")]$/.test(t)) {
    t = `${t.replace(/[\s,;:]+$/, '')}…`;
  }
  return t;
}
