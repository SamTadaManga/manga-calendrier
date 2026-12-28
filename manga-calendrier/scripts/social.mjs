// Publication quotidienne sur les réseaux : choisit les sorties, dessine les visuels, publie là où les identifiants existent,
// et prépare un dossier prêt à publier à la main (TikTok, ou tout autre réseau sans identifiants).
// Usage : node scripts/social.mjs [--kinds=auto|jour,semaine,nouveautes,indice] [--platforms=bluesky,x,instagram,threads,pinterest]
//         [--date=AAAA-MM-JJ] [--out=social-out] [--dry-run] [--force]
// --dry-run : dessine les images et écrit les textes, ne publie rien. --force : republie même si c'est déjà fait.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { paths, loadAllManga, readAnime, loadConfig, parisKey, now, weekdayOfKey } from './lib.mjs';
import { compose } from './social-contenu.mjs';
import { jobs, render, indiceHtml } from './social-visuels.mjs';
import { postBluesky, postX, postInstagram, postThreads, postPinterest, blueskyReady, xReady, instagramReady, threadsReady, pinterestReady } from './social-publier.mjs';
import { r2Client } from './r2.mjs';
import { loadBnf } from './catalogue-bnf.mjs';
import { sendMail } from './mail.mjs';
import { slugify } from './lib.mjs';
import { readChanges, keyOf } from './changes.mjs';
import { calculerIndice, nettoyerEvenements, chargerHistorique, postIndice } from './indice.mjs';

const arg = (n, d = '') => { const m = process.argv.find((a) => a === `--${n}` || a.startsWith(`--${n}=`)); return m ? (m.includes('=') ? m.split('=').slice(1).join('=') : 'true') : d; };
const P = paths();
const config = loadConfig(P.config);
const today = arg('date') || parisKey(now());
const DRY = arg('dry-run') === 'true', FORCE = arg('force') === 'true';
const OUT = path.resolve(arg('out', 'social-out'));
const env = process.env;
const site = config.siteUrl || 'https://prochaintome.fr';

const wd = weekdayOfKey(today); // 0 = dimanche
const requested = arg('kinds', 'auto');
const kinds = requested === 'auto' ? ['jour', ...(wd === 1 ? ['semaine'] : []), ...(wd === 4 ? ['nouveautes'] : [])] : requested.split(',');
const ALL = ['bluesky', 'x', 'instagram', 'threads', 'pinterest'];
const want = arg('platforms') ? arg('platforms').split(',') : ALL;
const READY = { bluesky: blueskyReady(env), x: xReady(env), instagram: instagramReady(env), threads: threadsReady(env), pinterest: pinterestReady(env) };

const logFile = path.join(P.dataDir, 'social-posted.json');
let posted = {}; try { posted = JSON.parse(readFileSync(logFile, 'utf8')); } catch {}

const manga = loadAllManga(P.dataDir), anime = readAnime(P.dataDir);
const imgBase = (env.SOCIAL_IMG_BASE || (config.catalogueCovers ? new URL(config.catalogueCovers).origin : '')).replace(/\/+$/, '');
const r2 = env.R2_ACCOUNT_ID && env.R2_BUCKET && env.R2_ACCESS_KEY_ID && env.R2_SECRET_ACCESS_KEY ? r2Client({ accountId: env.R2_ACCOUNT_ID, bucket: env.R2_BUCKET, accessKey: env.R2_ACCESS_KEY_ID, secretKey: env.R2_SECRET_ACCESS_KEY }) : null;
// Couverture de secours quand l'éditeur n'en fournit pas : image du tome déjà rangée dans R2, sinon couverture de la série au catalogue.
const bnf = loadBnf(P.dataDir);
let isbnDone = new Set(); try { isbnDone = new Set(JSON.parse(readFileSync(path.join(P.dataDir, 'couvertures-isbn.json'), 'utf8')).done || []); } catch {}
// Les lignes du calendrier n'ont souvent ni ISBN ni couverture : on retrouve la série dans la base ISBN / le catalogue
// par son nom, en essayant des variantes (« Série - Sous-titre », « Série. Sous-titre », « Série Deluxe Edition »…).
const isbnBySerie = new Map(); // slug de série (base ISBN) -> [{ isbn, tome, ed }]
try {
  const lines = readFileSync(path.join(P.dataDir, 'base-isbn.csv'), 'utf8').split(/\r?\n/);
  for (const ln of lines) {
    const c = ln.split(';'); if (!/^978\d{10}$/.test(c[0]) || !isbnDone.has(c[0])) continue;
    (isbnBySerie.get(c[2]) || isbnBySerie.set(c[2], []).get(c[2])).push({ isbn: c[0], tome: Number(c[3]) || 0, ed: slugify(c[4] || '') });
  }
} catch {}
const nameVariants = (name) => {
  const out = new Set(); const add = (t) => { const k = slugify(t); if (k) out.add(k); };
  const base = String(name || '');
  const cuts = [base, base.split(/\s+[-–:]\s+/)[0], base.split(/\.\s/)[0], base.replace(/\b(deluxe|edition|édition|collector|perfect|ultimate|integrale|intégrale)\b/gi, ' ').replace(/\s+/g, ' ').trim()];
  for (const t of cuts) { add(t); const w = t.split(/\s+/); for (let n = w.length - 1; n >= 1; n--) add(w.slice(0, n).join(' ')); }
  return [...out];
};
const coverFor = (r) => {
  if (!imgBase) return '';
  if (isbnDone.has(r.isbn)) return `${imgBase}/isbn/${r.isbn}.webp`;
  const full = slugify(r.serie), ed = slugify(r.editeur || '');
  if (bnf.byK.has(full)) return `${imgBase}/series/${full}.webp`;
  for (const k of nameVariants(r.serie)) {
    const rows = isbnBySerie.get(k);
    if (rows && (k === full || rows.some((x) => x.ed === ed))) { const best = rows.filter((x) => x.ed === ed || k === full).sort((a, b) => b.tome - a.tome)[0]; if (best) return `${imgBase}/isbn/${best.isbn}.webp`; }
    const c = k !== full && bnf.byK.get(k);
    if (c && slugify(c.e || '') === ed) { const t = (c.v || []).filter((v) => isbnDone.has(v[1])).sort((x, y) => (Number(y[0]) || 0) - (Number(x[0]) || 0))[0]; return t ? `${imgBase}/isbn/${t[1]}.webp` : `${imgBase}/series/${k}.webp`; }
  }
  return '';
};
let failures = 0;
const packs = []; // ce qui a été dessiné aujourd'hui, pour l'e-mail récapitulatif

for (const kind of kinds.filter((k) => k !== 'indice')) {
  const data = compose({ kind, today, manga, anime: { episodes: [] }, site, coverFor }); // refonte : plus d'anime dans les posts
  if (!data) { console.log(`[${kind}] rien à publier aujourd'hui.`); continue; }
  const dir = path.join(OUT, data.key);
  mkdirSync(dir, { recursive: true });
  console.log(`[${kind}] ${data.total} sorties, ${data.items.length} visuels à dessiner…`);
  const files = await render(jobs(data), dir);
  const byName = Object.fromEntries(files.map((f) => [f.name, f]));
  const buf = (n) => readFileSync(byName[n].file);
  const carousel = (fmt) => files.filter((f) => f.name.startsWith(`${fmt}-`)).sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  writeFileSync(path.join(dir, 'textes.md'), `# ${data.key}\n\n## Bluesky\n\n${data.text.bluesky}\n\n## X\n\n${data.text.x}\n\n## Instagram (carrousel instagram-*.jpg)\n\n${data.text.instagram}\n\n## Threads (instagram-1.jpg conseillée)\n\n${data.text.threads}\n\n## TikTok (photos tiktok-*.jpg, mode diaporama)\n\n${data.text.tiktok}\n\n## Pinterest (pinterest.jpg)\n\nTitre : ${data.text.pinterest.title}\n\nDescription : ${data.text.pinterest.description}\n\nLien : ${data.text.pinterest.link}\n`);

  packs.push({ data, dir, files });
  const done = (p) => posted[data.key]?.[p];
  const mark = (p, id) => { posted[data.key] = { ...(posted[data.key] || {}), [p]: { at: new Date().toISOString(), id: id || '' } }; };
  const upload = async () => {
    if (!r2 || !imgBase) throw new Error('adresse publique des images (R2) indisponible : secrets R2 et catalogueCovers requis');
    const urls = {};
    for (const f of files) { await r2.put(`social/${data.key}/${f.name}.jpg`, readFileSync(f.file), 'image/jpeg', 'public, max-age=86400'); urls[f.name] = `${imgBase}/social/${data.key}/${f.name}.jpg`; }
    return urls;
  };
  let urls = null;
  for (const p of want.filter((x) => ALL.includes(x))) {
    if (!READY[p]) { console.log(`  ${p} : identifiants absents, ignoré.`); continue; }
    if (done(p) && !FORCE) { console.log(`  ${p} : déjà publié.`); continue; }
    if (DRY) { console.log(`  ${p} : essai à blanc, non publié.`); continue; }
    try {
      let res;
      if (p === 'bluesky') res = await postBluesky({ text: data.text.bluesky, link: data.text.blueskyLink, images: [{ buf: buf('bluesky-x'), alt: data.alt, w: 1200, h: 675 }] }, env);
      if (p === 'x') res = await postX({ text: data.text.x, images: [{ buf: buf('bluesky-x') }] }, env);
      if (p === 'instagram') { urls ??= await upload(); res = await postInstagram({ caption: data.text.instagram, urls: carousel('instagram').map((f) => urls[f.name]) }, env); }
      if (p === 'threads') { urls ??= await upload(); res = await postThreads({ text: data.text.threads, urls: carousel('instagram').slice(0, 4).map((f) => urls[f.name]) }, env); }
      if (p === 'pinterest') { urls ??= await upload(); res = await postPinterest({ ...data.text.pinterest, alt: data.alt, url: urls.pinterest }, env); }
      mark(p, res?.id); console.log(`  ${p} : publié.`);
    } catch (e) { failures++; console.error(`  ${p} : ÉCHEC — ${e.message}`); }
  }
}
// Indice des reports (refonte, étape 5) : le 5 du mois, un visuel carré, une publication Bluesky (jamais deux fois la même édition),
// et les textes X / Instagram ajoutés à l'e-mail du matin.
let indicePack = null;
if (kinds.includes('indice') || (requested === 'auto' && today.slice(8, 10) === '05')) {
  const ind = calculerIndice(nettoyerEvenements(readChanges(path.join(P.dataDir, 'changes.json')).events), [...chargerHistorique(P.dataDir, readFileSync, path.join), ...manga], today, keyOf);
  const post = postIndice(ind, site);
  if (!post) console.log('[indice] pas encore publié (3 mois complets d\'historique requis).');
  else {
    const dir = path.join(OUT, post.key);
    mkdirSync(dir, { recursive: true });
    let carre = null;
    try { [carre] = await render([{ name: 'carre', W: 1080, H: 1080, html: indiceHtml(post, site) }], dir); console.log(`[indice] visuel : ${carre.file}`); }
    catch (e) { console.error(`[indice] visuel : ÉCHEC — ${e.message}`); }
    writeFileSync(path.join(dir, 'textes.md'), `# ${post.key}\n\n## Bluesky\n\n${post.text}\n\n## X (image carre.jpg)\n\n${post.x}\n\n## Instagram (image carre.jpg)\n\n${post.instagram}\n`);
    indicePack = { post, carre };
    const alt = `Indice des reports manga, ${post.nom} : ${String(post.mois.taux).replace('.', ',')} % des tomes prévus ont été repoussés, classement des éditeurs.`;
    if (posted[post.key]?.bluesky && !FORCE) console.log(`[indice] ${post.key} : déjà publié sur Bluesky.`);
    else if (!READY.bluesky || !want.includes('bluesky')) console.log('[indice] Bluesky non configuré ou non demandé.');
    else if (DRY) console.log(`[indice] essai à blanc :\n${post.text}\n\n--- X ---\n${post.x}\n\n--- Instagram ---\n${post.instagram}`);
    else {
      try { const res = await postBluesky({ text: post.text, link: post.link, images: carre ? [{ buf: readFileSync(carre.file), alt, w: 1080, h: 1080 }] : [] }, env); posted[post.key] = { ...(posted[post.key] || {}), bluesky: { at: new Date().toISOString(), id: res?.id || '' } }; console.log(`[indice] ${post.key} : publié sur Bluesky.`); }
      catch (e) { failures++; console.error(`[indice] Bluesky : ÉCHEC — ${e.message}`); }
    }
  }
}
// E-mail du matin : images et textes à publier à la main. Par défaut X, Bluesky et Instagram (Threads et Pinterest reprennent les posts Instagram ; pas de TikTok).
// Variables : SMTP_USER (adresse Gmail), SMTP_PASS (mot de passe d'application), MAIL_TO (défaut : SMTP_USER), MAIL_PLATFORMS (défaut : x,bluesky,instagram ; autres valeurs possibles : threads, pinterest, tiktok)
if (!DRY && env.SMTP_USER && env.SMTP_PASS && (packs.length || indicePack)) {
  const wanted = (env.MAIL_PLATFORMS || 'x,bluesky,instagram').split(',').map((x) => x.trim()).filter(Boolean);
  if (posted[`mail-${today}`] && !FORCE) console.log('  e-mail : déjà envoyé.');
  else {
    const sections = []; const att = new Map();
    for (const { data, files } of packs) {
      const t = data.text, add = (f) => { const x = files.find((y) => y.name === f); if (x) att.set(`${data.key}-${f}.jpg`, x.file); };
      sections.push(`=============== ${data.key} ===============`);
      if (wanted.includes('bluesky') && !wanted.includes('x')) add('bluesky-x');
      if (wanted.includes('bluesky')) sections.push(`--- Bluesky (image : ${data.key}-bluesky-x.jpg)\n\n${t.bluesky}`);
      if (wanted.includes('x')) { add('bluesky-x'); sections.push(`--- X (image : ${data.key}-bluesky-x.jpg)\n\n${t.x}`); }
      if (wanted.includes('pinterest')) { add('pinterest'); sections.push(`--- Pinterest (image : ${data.key}-pinterest.jpg)\n\nTitre : ${t.pinterest.title}\n\nDescription : ${t.pinterest.description}\n\nLien : ${t.pinterest.link}`); }
      if (wanted.includes('tiktok')) { files.filter((f) => f.name.startsWith('tiktok-')).forEach((f) => add(f.name)); sections.push(`--- TikTok (images : ${data.key}-tiktok-*.jpg, mode photos)\n\n${t.tiktok}`); }
      if (wanted.includes('threads')) { sections.push(`--- Threads (image conseillée : ${data.key}-instagram-1.jpg)\n\n${t.threads}`); add('instagram-1'); }
      if (wanted.includes('instagram')) { files.filter((f) => f.name.startsWith('instagram-')).forEach((f) => add(f.name)); sections.push(`--- Instagram (carrousel : ${data.key}-instagram-*.jpg)\n\n${t.instagram}`); }
    }
    if (indicePack) {
      const { post, carre } = indicePack, img = `${post.key}-carre.jpg`;
      if (carre) att.set(img, carre.file);
      sections.push(`=============== ${post.key} ===============`);
      sections.push(`--- Bluesky : publié automatiquement${carre ? ` (image ${img})` : ''}.`);
      if (wanted.includes('x')) sections.push(`--- X (image : ${img})\n\n${post.x}`);
      if (wanted.includes('instagram')) sections.push(`--- Instagram (image carrée : ${img} ; mets le lien prochaintome.fr/indice-des-reports en bio ou en story)\n\n${post.instagram}`);
      if (wanted.includes('threads')) sections.push(`--- Threads (image : ${img})\n\n${post.x}`);
    }
    try {
      await sendMail({ user: env.SMTP_USER, pass: env.SMTP_PASS, to: env.MAIL_TO || env.SMTP_USER, from: `Prochain Tome <${env.SMTP_USER}>`, subject: `À publier aujourd'hui : ${[...packs.map((k) => k.data.title.join(' ').toLowerCase()), ...(indicePack ? [`indice des reports ${indicePack.post.nom}`] : [])].join(' + ')} (${today})`, text: sections.join('\n\n'), attachments: [...att].map(([filename, f]) => ({ filename, type: 'image/jpeg', content: readFileSync(f) })) });
      posted[`mail-${today}`] = { at: new Date().toISOString() }; console.log(`  e-mail : envoyé (${att.size} images).`);
    } catch (e) { failures++; console.error(`  e-mail : ÉCHEC — ${e.message}`); }
  }
}
const cutoff = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10);
for (const k of Object.keys(posted)) if (k.slice(-10) < cutoff) delete posted[k]; // on ne garde que 90 jours
if (!DRY) { mkdirSync(path.dirname(logFile), { recursive: true }); writeFileSync(logFile, JSON.stringify(posted, null, 1) + '\n'); }
if (failures) process.exit(1);
