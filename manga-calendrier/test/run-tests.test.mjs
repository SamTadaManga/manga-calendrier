// Tests : node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, cpSync, readdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  parseDate, parseCSV, parseMangaCSV, markdown, foldLine, parisMidnight, parisKey, parisHM, addDays, weekdayOfKey,
  parseFrontmatter, loadAllManga,
} from '../scripts/lib.mjs';
import { splitTitle, robotsAllows, parseKioon, decode } from '../scripts/collectors.mjs';
import { updateChanges, emptyState } from '../scripts/changes.mjs';
import { shopsFrom as sf, buyUrl as bu } from '../scripts/shops.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => readFileSync(path.join(...p), 'utf8');

/* ------------------------------------------------------------ fonctions */
test('parseDate accepte AAAA-MM-JJ et JJ/MM/AAAA, refuse le reste', () => {
  assert.equal(parseDate('2026-10-05'), '2026-10-05');
  assert.equal(parseDate('5/10/2026'), '2026-10-05');
  assert.equal(parseDate('05/10/26'), '2026-10-05');
  assert.equal(parseDate('31/02/2026'), null);
  assert.equal(parseDate('bientôt'), null);
  assert.equal(parseDate(''), null);
});

test('fuseau Europe/Paris : minuit, changement d\'heure, jour de la semaine', () => {
  assert.equal(parisMidnight('2026-10-12').toISOString(), '2026-10-11T22:00:00.000Z'); // heure d'été
  assert.equal(parisMidnight('2026-11-02').toISOString(), '2026-11-01T23:00:00.000Z'); // heure d'hiver
  assert.equal(parisKey(new Date('2026-10-12T22:30:00Z')), '2026-10-13');
  assert.equal(parisHM(new Date('2026-10-12T21:30:00Z')), '23 h 30');
  assert.equal(addDays('2026-10-31', 1), '2026-11-01');
  assert.equal(weekdayOfKey('2026-10-12'), 1); // lundi
});

test('parseCSV gère BOM, point-virgule, guillemets et retours Windows', () => {
  const rows = parseCSV('﻿a;b;c\r\n1;"x;y";"il dit ""oui"""\r\n');
  assert.deepEqual(rows, [['a', 'b', 'c'], ['1', 'x;y', 'il dit "oui"']]);
  assert.deepEqual(parseCSV('a,b\n1,2'), [['a', 'b'], ['1', '2']]);
});

test('parseMangaCSV : colonnes du modèle, exemple ignoré, lien dangereux supprimé', () => {
  const rows = parseMangaCSV(read(ROOT, 'test/fixtures/manga.csv'));
  const names = rows.map((r) => r.serie);
  assert.ok(names.includes('Série Fictive Alpha'));
  assert.ok(!names.some((n) => /^Exemple/i.test(n)), "la ligne d'exemple doit être ignorée");
  assert.ok(!names.includes('Série Sans Date'), 'une date invalide fait ignorer la ligne');
  const alpha = rows.find((r) => r.serie === 'Série Fictive Alpha');
  assert.equal(alpha.date, '2026-10-12');
  assert.equal(alpha.prix, 7.2);
  assert.equal(alpha.statut, 'confirme');
  assert.equal(alpha.notes, 'Adaptation animée annoncée; suite attendue');
  const beta = rows.find((r) => r.serie === 'Série Fictive Beta');
  assert.equal(beta.source, '', 'javascript: ne doit jamais devenir un lien');
  assert.equal(beta.statut, 'annonce');
  assert.equal(rows.find((r) => r.serie === 'Série Fictive Gamma').statut, 'reporte');
});

test('markdown neutralise le HTML et les liens dangereux', () => {
  const html = markdown('# Titre\n\nUn **gras** et <script>alert(1)</script> et [piège](javascript:alert(1)) et [ok](https://exemple.fr).\n\n- a\n- b');
  assert.ok(!html.includes('<script>'));
  assert.ok(html.includes('&lt;script&gt;'));
  assert.ok(!html.includes('href="javascript'));
  assert.ok(html.includes('<a href="https://exemple.fr"'));
  assert.ok(html.includes('<strong>gras</strong>'));
  assert.ok(html.includes('<ul><li>a</li><li>b</li></ul>'));
});

test('parseFrontmatter lit les champs entre guillemets', () => {
  const { data, body } = parseFrontmatter('---\ntitle: "Un \\"titre\\""\ndate: 2026-10-01\ndraft: false\n---\n\nTexte');
  assert.equal(data.title, 'Un "titre"');
  assert.equal(data.draft, 'false');
  assert.equal(body.trim(), 'Texte');
});

test('foldLine coupe à 75 octets sans casser les caractères accentués', () => {
  const line = 'SUMMARY:' + 'é'.repeat(100);
  const folded = foldLine(line).split('\r\n');
  assert.ok(folded.length > 1);
  for (const l of folded) assert.ok(new TextEncoder().encode(l).length <= 75, `ligne trop longue : ${l.length}`);
  assert.equal(folded.map((l, i) => (i ? l.slice(1) : l)).join(''), line);
});

/* ------------------------------------------------------ chaîne complète */
test('chaîne complète : fetch (simulé), articles du jour, build', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = {
    DATA_DIR: path.join(tmp, 'data'),
    ARTICLES_DIR: path.join(tmp, 'articles'),
    AUTO_DIR: path.join(tmp, 'auto'),
    OUT_DIR: path.join(tmp, 'dist'),
    CONFIG_FILE: path.join(ROOT, 'test/fixtures/site.config.json'),
    NOW: '2026-10-12T07:00:00Z', // lundi 12 octobre 2026, 9 h à Paris
  };
  mkdirSync(dirs.DATA_DIR);
  mkdirSync(dirs.ARTICLES_DIR);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(dirs.DATA_DIR, 'manga.csv'));
  const art = (name, fm, body = 'Contenu **test**.') => writeFileSync(path.join(dirs.ARTICLES_DIR, name), `---\n${fm}\n---\n\n${body}\n`);
  art('publie.md', 'title: "Article publié"\ndate: 2026-10-01\ndraft: false');
  art('brouillon.md', 'title: "Article brouillon"\ndate: 2026-10-01\ndraft: true');
  art('futur.md', 'title: "Article programmé"\ndate: 2026-12-01\ndraft: false');
  art('_modele.md', 'title: "Modèle ignoré"\ndate: 2026-10-01\ndraft: false');
  art('sans-date.md', 'title: "Sans date"');

  const env = { ...process.env, ...dirs };
  const run = (script, ...args) => execFileSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { env, encoding: 'utf8' });

  run('fetch-anime.mjs', '--from-file', path.join(ROOT, 'test/mock-anilist.json'));
  run('fetch-adaptations.mjs', '--from-file', path.join(ROOT, 'test/mock-adaptations.json'));
  run('fetch-season.mjs', '--from-file', path.join(ROOT, 'test/mock-season.json'));
  const anime = JSON.parse(read(dirs.DATA_DIR, 'anime.json'));
  assert.equal(anime.episodes.length, 6, 'filtre : adulte, Chine, musique, hier et hors fenêtre exclus');
  assert.ok(anime.episodes.every((e) => e.title && typeof e.airingAt === 'number'));

  const adaptJson = JSON.parse(read(dirs.DATA_DIR, 'adaptations.json'));
  assert.deepEqual(adaptJson.series['serie-fictive-alpha'].i, { au: ['Auteur Test'], sc: ['Auteur Test'], ar: ['Auteur Test'], g: ['Action', 'Sci-Fi'], st: 'RELEASING', y: 2019, p: 54321, v: 3 }, 'fiche auteur, genres, état, popularité');
  run('daily-articles.mjs');
  const animeMd = read(dirs.AUTO_DIR, 'anime-2026-10-12.md');
  assert.ok(animeMd.includes('02 h 30') && animeMd.includes('17 h 00') && animeMd.includes('23 h 30'));
  assert.ok(!animeMd.includes('Test Series Four'), 'un épisode à 00 h 30 le 13 appartient au jour suivant');
  assert.ok(animeMd.includes('Programme complet (3 épisodes)'));
  assert.ok(animeMd.includes('→ [Page Anime](/anime/#j-2026-10-12)') && animeMd.includes('[Lire le manga](/serie/serie-fictive-alpha/)') === false || animeMd.includes('[Page Anime]'), 'liens sous les animes');
  const weekAnime = read(dirs.AUTO_DIR, 'anime-semaine-2026-10-12.md');
  assert.ok(weekAnime.includes('Les séries les plus suivies') && weekAnime.includes('Test Series One'), 'récap anime du lundi');
  assert.ok(existsSync(path.join(dirs.AUTO_DIR, 'manga-semaine-2026-10-12.md')));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/daily-articles.mjs')], { env: { ...env, DATE: '2026-10-01' }, encoding: 'utf8' });
  const monthMd = read(dirs.AUTO_DIR, 'manga-mois-2026-10.md');
  assert.ok(monthMd.includes('## Par éditeur') && monthMd.includes('/sorties-manga/octobre-2026/'), 'récap manga du 1er du mois');
  const mangaMd = read(dirs.AUTO_DIR, 'manga-2026-10-12.md');
  assert.ok(mangaMd.includes('Série Fictive Alpha tome 5') && mangaMd.includes('7,20 €') && mangaMd.includes('date confirmée'));
  assert.ok(mangaMd.includes('→ [Calendrier manga](/manga/#j-2026-10-12) · [Page de la série](/serie/serie-fictive-alpha/)'), 'liens sous les mangas');
  assert.ok(!/javascript:/.test(mangaMd) && !/Exemple/.test(mangaMd));
  const weekMd = read(dirs.AUTO_DIR, 'manga-semaine-2026-10-12.md');
  assert.ok(weekMd.includes('Série Fictive Gamma') && !weekMd.includes('Série Annulée') && !weekMd.includes('Série Ancienne'));

  run('build.mjs');
  const dist = (...p) => path.join(dirs.OUT_DIR, ...p);
  // Refonte : plus de pages anime ni d'articles automatiques dans le site (seuls les articles écrits à la main restent)
  assert.ok(!existsSync(dist('anime/index.html')) && !existsSync(dist('articles/manga-2026-10-12/index.html')), 'ni anime ni articles automatiques');
  for (const f of ['index.html', 'manga/index.html', 'articles/index.html', 'mentions-legales/index.html',
    'articles/publie/index.html',
    'mon-compte/index.html', 'data/manga.json', 'suivi.js', 'manga.ics', 'sitemap.xml', 'robots.txt', 'style.css', '404.html', '_headers']) {
    assert.ok(existsSync(dist(f)), `fichier manquant : ${f}`);
  }
  assert.ok(!existsSync(dist('articles/brouillon/index.html')), 'un brouillon ne doit pas être publié');
  assert.ok(existsSync(dist('og.png')) && read(dirs.OUT_DIR, 'index.html').includes('property="og:image" content="https://test.example.org/og.png?v=3"'), 'image de partage');
  assert.ok(!existsSync(dist('articles/futur/index.html')), 'un article daté du futur ne doit pas être publié');
  assert.ok(!existsSync(dist('articles/modele/index.html')) && !existsSync(dist('articles/_modele/index.html')));

  const mp = read(dist('manga/index.html'));
  // Refonte : plus aucune mention d'anime (adaptations, saison, prochain épisode) ; les infos manga (auteur, genres) restent
  assert.ok(!mp.includes('Adapté en anime') && !mp.includes('crunchyroll.com'), 'plus d\'adaptation anime sous les tomes');
  const sp = read(dist('serie/serie-fictive-alpha/index.html'));
  assert.ok(!existsSync(dist('anime/saison/index.html')), 'plus de page saison');
  assert.ok(sp.includes('class="facts"') && sp.includes('Auteur Test') && sp.includes('Science-fiction') && !sp.includes('Pas Un Auteur'), 'fiche série : auteur et genres AniList');
  assert.ok(!sp.includes('Prochain épisode') && !sp.includes('Adapté en anime'), 'plus d\'encadré anime sur la page série');
  assert.ok(!read(dirs.OUT_DIR, 'index.html').includes('id="pour-toi"'), 'accueil : plus de section Pour toi');
  assert.ok(!existsSync(dist('anime/index.html')) && !existsSync(dist('anime/1-test-series-one/index.html')), 'refonte : aucune page anime');
  assert.ok(dist('theme.js') && existsSync(dist('theme.js')) && existsSync(dist('agenda/kana.ics')), 'thème et agendas par éditeur');
  const sp0 = read(dist('serie/serie-fictive-alpha/index.html'));
  assert.ok(sp0.includes('class="shops') && sp0.includes('https://www.amazon.fr/dp/2000000010') && !sp0.includes('fnac.com') && sp0.includes('cultura.com') && sp0.includes('bdfugue.com'), "liens d'achat par ISBN");
  assert.ok(!sp0.includes('sponsored') && !sp0.includes('affil-note') && !read(dirs.OUT_DIR, 'mentions-legales/index.html').includes('id="affiliation"'), "pas de mention d'affiliation sans lien d'affiliation");
  const cfg0 = JSON.parse(readFileSync(dirs.CONFIG_FILE, 'utf8'));
  const withShops = (shops) => { writeFileSync(dirs.CONFIG_FILE, JSON.stringify({ ...cfg0, shops })); run('build.mjs'); };
  const homeP = read(dist('index.html'));
  assert.ok(/class="tile-cover" href="\/serie\/[a-z0-9-]+\/"/.test(homeP) || !homeP.includes('class="tile '), "accueil : les jaquettes mènent à la page de la série");
  assert.ok(!homeP.includes('class="stream shop'), 'refonte : plus de boutons d\'achat ligne par ligne sur l\'accueil');
  let sp1;
  try {
    withShops({ bdfugue: { affiliate: 'https://track.example/c?u={urlenc}' }, cultura: { enabled: false } });
    sp1 = read(dist('serie/serie-fictive-alpha/index.html'));
  } finally { writeFileSync(dirs.CONFIG_FILE, JSON.stringify(cfg0)); }
  assert.ok(sp1.includes('https://track.example/c?u=https%3A%2F%2Fwww.bdfugue.com') && sp1.includes('rel="sponsored nofollow noopener"') && sp1.includes('class="stream shop') && !sp1.includes('cultura.com') && sp1.includes('affil-note'), "lien d'affiliation remplaçable, boutique désactivable, mention affichée");
  assert.ok(read(dirs.OUT_DIR, 'mentions-legales/index.html').includes('id="affiliation"'), "mention légale d'affiliation");
  withShops({ amazon: { tag: 'prochaintome-21' } });
  const spA = read(dist('serie/serie-fictive-alpha/index.html'));
  assert.ok(spA.includes('https://www.amazon.fr/dp/2000000010?tag=prochaintome-21') && spA.includes('rel="sponsored nofollow noopener"') && spA.includes('affil-note'), 'Amazon : identifiant partenaire ajouté');
  assert.ok(read(dirs.OUT_DIR, 'mentions-legales/index.html').includes('En tant que Partenaire Amazon, je réalise un bénéfice sur les achats remplissant les conditions requises.'), 'phrase Partenaire Amazon');
  const amz = sf({ shops: { amazon: { tag: 'prochaintome-21' } } }).find((x) => x.id === 'amazon');
  withShops({ amazon: { tag: 'prochaintome-21' } });
  const spG = read(dist('serie/serie-fictive-alpha/index.html'));
  assert.ok(spG.includes('https://www.amazon.fr/s?k=S%C3%A9rie+Fictive+Alpha+goodies&amp;tag=prochaintome-21') || /amazon\.fr\/s\?k=[^"]*goodies&amp;tag=prochaintome-21/.test(spG), 'bouton goodies sur la page série');
  writeFileSync(dirs.CONFIG_FILE, JSON.stringify({ ...cfg0, shops: { amazon: { tag: 'prochaintome-21' } }, goodies: false })); run('build.mjs');
  assert.ok(!read(dist('serie/serie-fictive-alpha/index.html')).includes('goodies'), 'goodies désactivables');
  withShops({ amazon: { enabled: false } });
  assert.ok(!read(dist('serie/serie-fictive-alpha/index.html')).includes('goodies'), 'pas de goodies sans Amazon');
  assert.equal(bu(amz, '9791032723999'), 'https://www.amazon.fr/s?k=9791032723999&i=stripbooks&tag=prochaintome-21', 'ISBN en 979 : recherche + tag');
  try {
    withShops({ bdfugue: { affiliate: 'javascript:alert(1)' } });
    assert.ok(!read(dist('serie/serie-fictive-alpha/index.html')).includes('javascript:'), "lien d'affiliation non https refusé");
  } finally { writeFileSync(dirs.CONFIG_FILE, JSON.stringify(cfg0)); }
  run('build.mjs');
  assert.ok(existsSync(dist('data/search.json')) && existsSync(dist('recherche.js')), 'index de recherche');
  const mangaPage = read(dist('manga/index.html'));
  assert.ok(mangaPage.includes('Série Fictive Alpha') && mangaPage.includes('Annulé'));
  assert.ok(!mangaPage.includes('Exemple') && !mangaPage.includes('Série Ancienne'));
  assert.ok(!mangaPage.includes('<b>Piégée') && mangaPage.includes('&lt;b&gt;Piégée&lt;/b&gt;'));
  assert.ok(!/href="javascript/.test(mangaPage));
  const mj = JSON.parse(read(dist('data/manga.json')));
  assert.ok(mj.rows.length >= 4 && mj.rows.every((r) => r.k && r.d && r.s), 'manga.json : lignes valides');
  assert.ok(mangaPage.includes('class="follow"') && mangaPage.includes('/suivi.js'), 'boutons Suivre et script présents');
  assert.ok(!existsSync(dist('mon-planning/index.html')) && read(dist('_redirects')).includes('/mon-planning/ /mon-compte/ 301'), 'Mon planning redirigé vers Mon compte');
  const home = read(dist('index.html'));
  assert.ok(home.includes('canonical') && !home.includes('Derniers articles'), 'refonte : plus de bloc « Derniers articles » sur l\'accueil');
  assert.ok(!read(dist('sitemap.xml')).includes('https://test.example.org/articles/publie/'), 'refonte : articles hors sitemap');

  assert.ok(!existsSync(dist('anime.ics')), 'refonte : plus d\'agenda anime');
  for (const f of ['manga.ics']) {
    const ics = read(dist(f));
    assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\n') && ics.endsWith('END:VCALENDAR\r\n'));
    assert.ok(!/[^\r]\n/.test(ics), 'retours à la ligne CRLF uniquement');
    for (const l of ics.split('\r\n')) assert.ok(new TextEncoder().encode(l).length <= 75);
  }
  assert.equal((read(dist('manga.ics')).match(/BEGIN:VEVENT/g) || []).length, 4);
  assert.ok(read(dist('manga.ics')).includes('DTSTART;VALUE=DATE:20261012'));
});

/* ------------------------------------------------------------ collecteurs */
test('splitTitle sépare série, tome et édition spéciale', () => {
  assert.deepEqual(splitTitle('Ryukyu Buccaneer - Tome 01'), { serie: 'Ryukyu Buccaneer', tome: '1', titre: '' });
  assert.equal(splitTitle('Toilet-bound Hanako-kun T25 - Collector').tome, '25');
  assert.equal(splitTitle('Toilet-bound Hanako-kun T25 - Collector').titre, 'Toilet-bound Hanako-kun T25 - Collector');
  assert.deepEqual(splitTitle("Dreamland L&#039;Artbook"), { serie: "Dreamland L'Artbook", tome: '', titre: '' });
});

test('robots.txt : Disallow, Allow plus précis, page HTML = autorisé', () => {
  const r = 'User-agent: *\nDisallow: /api/\nAllow: /api/public\nUser-agent: Bot\nDisallow: /';
  assert.equal(robotsAllows(r, '/api/x'), false);
  assert.equal(robotsAllows(r, '/api/public/x'), true);
  assert.equal(robotsAllows(r, '/manga/planning/'), true);
  assert.equal(robotsAllows('<!DOCTYPE html><html>', '/x'), true);
  assert.equal(parseKioon({ volumes: [{ serie_title: 'X', date: 'pas une date' }] }).length, 0);
});

test('collecte (pages simulées) + fusion : la saisie manuelle l\'emporte', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const env = { ...process.env, DATA_DIR: tmp, NOW: '2026-10-12T07:00:00Z', COLLECT_FIXTURES: path.join(ROOT, 'test/fixtures/publishers') };
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/collect-manga.mjs')], { env, encoding: 'utf8' });
  assert.ok(/Glénat : 3/.test(out) && /Kana : 3/.test(out) && /Pika : 4/.test(out) && /Ki-oon : 3/.test(out) && /Akata : [1-9]/.test(out), out);
  const csv = readFileSync(path.join(tmp, 'manga-auto.csv'), 'utf8');
  assert.ok(!csv.includes('Lou ! Sonata'), 'la BD Glénat est exclue');
  assert.ok(!csv.includes('Vieux Titre') && !csv.includes('2026-05-20'), 'dates hors fenêtre exclues');
  assert.equal((csv.match(/,9782344077573,/g) || []).length, 1, 'doublon fusionné');
  assert.ok(csv.includes('Wind Breaker,24') && csv.includes('Übel Blatt II,4,,9791032723999,"8,45"'));
  assert.ok(csv.includes('Paru') && csv.includes('Annoncé'));
  // Delcourt, Soleil (même gabarit) et Kazé (dates BDbase, prix et couverture de la boutique par ISBN)
  assert.ok(/Delcourt : 6/.test(out) && /Soleil : 3/.test(out) && /Kazé : 3/.test(out), out);
  assert.ok(!csv.includes('Fabulous') && !csv.includes('Druides') && !csv.includes('Frankenstein'), 'BD, comics et jeunesse exclus');
  assert.ok(csv.includes('"Sing ""Yesterday"" for Me",9') && csv.includes('2026-12-03,Delcourt'), 'dates JJ.MM.AAAA et entités décodées');
  assert.ok(csv.includes('2026-10-15,Delcourt,The Brave Wish Revenging,15'), 'fiche à fenêtre modale conservée');
  assert.ok(csv.includes('2026-10-26,Kazé,Vavam Vampire,8,,9782820355218,"7,99"') && csv.includes('2026-11-20,Kazé,Hors Boutique,2'), 'Kazé : date BDbase, prix de la boutique, titre absent de la boutique conservé');
  assert.ok(csv.includes('cdn.shopify.com/s/files/1/0810/4011/3877/files/9782820355218.jpg?v=1783539873&width=360'), 'couverture Kazé');
  assert.ok(csv.includes('https://www.editions-delcourt.fr/sites/default/files/styles/image_list_retinafy_/public/product/9782413095309.jpg?itok=abc'), 'couverture Delcourt');
  // Kurokawa, Meian, Mangetsu via BDbase : fiches lues une fois, autres éditeurs écartés
  assert.ok(/Kurokawa : 1/.test(out) && /Mangetsu : 2/.test(out), out);
  assert.ok(csv.includes('2026-11-12,Kurokawa,Chainsaw Man,19,,9782368099991') && !csv.includes('Autre Série'), 'fiche d\'un autre éditeur écartée');
  assert.ok(csv.includes('"Ao Ashi, playmaker",37') && csv.includes('One-shot Mangetsu,,,9782377700024'), 'série et tome lus dans le fil d\'Ariane');
  assert.ok(existsSync(path.join(tmp, 'bdbase-fiches.json')));
  // 2e passage identique : rien ne change
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/collect-manga.mjs')], { env, encoding: 'utf8' });
  assert.equal(readFileSync(path.join(tmp, 'manga-auto.csv'), 'utf8'), csv);
  // fusion : une ligne manuelle (même ISBN) remplace la ligne automatique
  writeFileSync(path.join(tmp, 'manga.csv'), 'Date de sortie,Éditeur,Série,Tome,ISBN-13,Statut\n2026-10-30,Kana,Slam Dunk Deluxe,17,9782505000002,Confirmé\n');
  const code = `import {loadAllManga} from ${JSON.stringify(path.join(ROOT, 'scripts/lib.mjs'))};const r=loadAllManga(process.env.DATA_DIR).filter(x=>x.serie==='Slam Dunk Deluxe');console.log(JSON.stringify(r.map(x=>x.statut)));`;
  const merged = execFileSync(process.execPath, ['--input-type=module', '-e', code], { env, encoding: 'utf8' });
  assert.equal(merged.trim(), '["confirme"]');
});

/* ------------------------------------------------- changements de date */
const row = (o) => ({ editeur: 'Kana', serie: 'Serie', tome: '1', titre: '', isbn: '9782505000001', date: '2026-11-10', source: '', ...o });

test('changements : premier passage silencieux, puis report, nouveauté et retrait', () => {
  const ok = new Set(['Kana']);
  const base = [row({}), row({ tome: '2', isbn: '9782505000002', date: '2026-12-10' })];
  let st = updateChanges(emptyState(), base, ok, '2026-10-12');
  assert.equal(st.events.length, 0, 'rien à annoncer au premier passage');
  st = updateChanges(st, base, ok, '2026-10-13');
  assert.equal(st.events.length, 0, 'aucun changement = aucun événement');
  // report du tome 1, nouveau tome 3 dans un mois déjà connu, nouveau tome 4 dans un mois jamais vu
  const next = [row({ date: '2026-11-24' }), base[1],
    row({ tome: '3', isbn: '9782505000003', date: '2026-11-30' }), row({ tome: '4', isbn: '9782505000004', date: '2027-01-15' })];
  st = updateChanges(st, next, ok, '2026-10-14');
  const types = st.events.map((e) => `${e.type}:${e.t}`).sort();
  assert.deepEqual(types, ['date:1', 'nouveau:3']);
  assert.equal(st.events.find((e) => e.type === 'date').from, '2026-11-10');
  // un éditeur muet ne provoque ni retrait ni nouveauté
  st = updateChanges(st, [], new Set(), '2026-10-15');
  assert.equal(st.events.length, 2);
  // retrait : seulement après 3 collectes d'affilée sans le tome 2
  const without = next.filter((r) => r.tome !== '2');
  for (const d of ['2026-10-16', '2026-10-17']) st = updateChanges(st, without, ok, d);
  assert.equal(st.events.filter((e) => e.type === 'retire').length, 0);
  st = updateChanges(st, without, ok, '2026-10-18');
  assert.equal(st.events.filter((e) => e.type === 'retire').length, 1);
  st = updateChanges(st, without, ok, '2026-10-19');
  assert.equal(st.events.filter((e) => e.type === 'retire').length, 1, 'retrait annoncé une seule fois');
});

test('changements : chaîne complète (collecte, articles du jour, pages)', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const fx = path.join(tmp, 'fixtures');
  cpSync(path.join(ROOT, 'test/fixtures/publishers'), fx, { recursive: true });
  const dirs = {
    DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'articles'), AUTO_DIR: path.join(tmp, 'auto'),
    OUT_DIR: path.join(tmp, 'dist'), CONFIG_FILE: path.join(ROOT, 'test/fixtures/site.config.json'), COLLECT_FIXTURES: fx,
  };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  const run = (script, now) => execFileSync(process.execPath, [path.join(ROOT, 'scripts', script)], { env: { ...process.env, ...dirs, NOW: now }, encoding: 'utf8' });
  const first = run('collect-manga.mjs', '2026-10-12T07:00:00Z');
  assert.ok(!/changement\(s\)/.test(first), 'premier passage silencieux');
  // l'éditeur déplace un tome et en ajoute un autre
  const f = path.join(fx, 'api_ki_oon_com_planning_year_2026_month_10.json');
  const j = JSON.parse(readFileSync(f, 'utf8'));
  j.volumes.find((v) => v.serie_title.startsWith('Übel')).date = '2026-10-29';
  j.volumes.push({ serie_title: 'Nouvelle Série', ean: '9791032729999', link: '9791032729999-nouvelle-serie', number: 1, date: '2026-10-21', prix: '7,95 €' });
  writeFileSync(f, JSON.stringify(j));
  const second = run('collect-manga.mjs', '2026-10-13T07:00:00Z');
  assert.ok(/2 changement\(s\)/.test(second), second);
  const ch = JSON.parse(readFileSync(path.join(dirs.DATA_DIR, 'changes.json'), 'utf8'));
  assert.deepEqual(ch.events.map((e) => e.type).sort(), ['date', 'nouveau']);
  run('daily-articles.mjs', '2026-10-13T07:00:00Z');
  const art = readFileSync(path.join(dirs.AUTO_DIR, 'manga-changements-2026-10-13.md'), 'utf8');
  assert.ok(art.includes('## Reportés') && art.includes('Übel Blatt II') && art.includes('## Nouvelles sorties annoncées') && art.includes('Nouvelle Série'));
  run('build.mjs', '2026-10-13T07:00:00Z');
  const page = readFileSync(path.join(dirs.OUT_DIR, 'changements/index.html'), 'utf8');
  assert.ok(page.includes('Reporté') && page.includes('Übel Blatt II') && page.includes('Annoncé') && page.includes('Nouvelle Série'));
  const mangaPage = readFileSync(path.join(dirs.OUT_DIR, 'manga/index.html'), 'utf8');
  assert.ok(/Reporté \(avant : /.test(mangaPage), 'badge de report sur la page manga');
  assert.ok(!readFileSync(path.join(dirs.OUT_DIR, 'index.html'), 'utf8').includes('Tomes décalés cette semaine'), 'accueil : plus de bloc des tomes décalés');
});

/* ------------------------------------------------------------ couvertures */
test('couvertures : collecte, interrupteur et mode site privé', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = {
    DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'articles'), AUTO_DIR: path.join(tmp, 'auto'),
    OUT_DIR: path.join(tmp, 'dist'), CONFIG_FILE: path.join(tmp, 'config.json'),
    COLLECT_FIXTURES: path.join(ROOT, 'test/fixtures/publishers'), NOW: '2026-10-12T07:00:00Z',
  };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  const env = { ...process.env, ...dirs };
  const run = (script) => execFileSync(process.execPath, [path.join(ROOT, 'scripts', script)], { env, encoding: 'utf8' });
  run('collect-manga.mjs');
  const csv = read(dirs.DATA_DIR, 'manga-auto.csv');
  assert.ok(csv.includes('https://media.hachette.fr/fit-in/320x480/imgArticle/GLENAT/2026/9782344077573-001-X.jpeg?source=web'), 'couverture Glénat');
  assert.ok(csv.includes('https://media.hachette.fr/fit-in/320x480/imgArticle/PIKA/2026/9791043310812-001-X.jpeg?source=web'), 'couverture Pika');
  assert.ok(csv.includes('https://bdi.dlpdomain.com/album/9782505140535-couv-M300x425.jpg'), 'couverture Kana');
  assert.ok(csv.includes('https://api.ki-oon.com/images/volumes/9791032723425.jpg'), 'couverture Ki-oon');
  assert.ok(!csv.includes('evil.example'), 'une couverture hors https ou hors serveur éditeur est refusée');
  const cfg = JSON.parse(read(ROOT, 'test/fixtures/site.config.json'));
  const build = (extra) => { writeFileSync(dirs.CONFIG_FILE, JSON.stringify({ ...cfg, ...extra })); run('build.mjs'); };

  build({});
  assert.ok(!read(dirs.OUT_DIR, 'manga/index.html').includes('cover-img'), 'couvertures absentes par défaut');
  assert.ok(read(dirs.OUT_DIR, 'robots.txt').includes('Allow: /') && existsSync(path.join(dirs.OUT_DIR, 'sitemap.xml')));

  build({ legal: { contactEmail: 'contact@exemple.fr' } });
  assert.ok(read(dirs.OUT_DIR, 'manga/index.html').includes('<a href="/signaler/" data-report>'), 'lien Signaler vers la page dédiée');
  const rep = read(dirs.OUT_DIR, 'signaler/index.html');
  assert.ok(rep.includes('rep-gmail') && rep.includes('rep-mailto') && rep.includes('data-mail="contact@exemple.fr"'), 'page Signaler avec Gmail, Outlook, mail et copie');
  assert.ok(!read(dirs.OUT_DIR, 'visite.js').includes("'mailto:'"), 'plus de mailto direct dans visite.js');

  // Refonte : l'anime est abandonné, plus de page « Mes animes » ni de script associé
  assert.ok(!existsSync(path.join(dirs.OUT_DIR, 'mes-animes/index.html')) && !existsSync(path.join(dirs.OUT_DIR, 'anime-vus.js')), 'plus de page Mes animes');
  assert.ok(!read(dirs.OUT_DIR, 'manga/index.html').includes('href="/mes-animes/"'), 'plus de lien Mes animes');

  build({ showCovers: true, launched: false });
  const page = read(dirs.OUT_DIR, 'manga/index.html');
  assert.ok(page.includes('class="cover-img"') && page.includes('referrerpolicy="no-referrer"') && page.includes('loading="lazy"'));
  assert.ok(/<a class="rel-cover" href="\/serie\/[a-z0-9-]+\/"/.test(page), "jaquette cliquable vers la série");
  assert.ok(page.includes('noindex, nofollow'), 'site privé : noindex');
  assert.equal(read(dirs.OUT_DIR, 'robots.txt'), 'User-agent: *\nDisallow: /\n');
  assert.ok(!existsSync(path.join(dirs.OUT_DIR, 'sitemap.xml')), 'site privé : pas de sitemap');
  assert.equal(JSON.parse(read(dirs.OUT_DIR, 'data/manga.json')).covers, true);
  assert.ok(read(dirs.OUT_DIR, 'mentions-legales/index.html').includes('adresse IP'));
});

test('décodage HTML : apostrophes, accents et double encodage', () => {
  assert.equal(decode('Mémoire de l&rsquo;Arcadia'), 'Mémoire de l’Arcadia');
  assert.equal(decode('Caf&eacute; &amp;rsquo;x&amp;rsquo;'), 'Café ’x’');
  assert.equal(decode('A&nbsp;&nbsp;B &#233; &#x41;'), 'A B é A');
  assert.equal(decode('&inconnu; reste'), '&inconnu; reste');
});

test.skip('affiches d\'anime : collectées, affichées seulement si showCovers', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = { DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'a'), AUTO_DIR: path.join(tmp, 'auto'), NOW: '2026-10-12T07:00:00Z' };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  const base = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/site.config.json'), 'utf8'));
  const cfg = (extra, name) => { const f = path.join(tmp, name); writeFileSync(f, JSON.stringify({ ...base, ...extra })); return f; };
  const run = (script, env, ...args) => execFileSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { env: { ...process.env, ...dirs, ...env }, encoding: 'utf8' });
  run('fetch-anime.mjs', {}, '--from-file', path.join(ROOT, 'test/mock-anilist.json'));
  const json = JSON.parse(readFileSync(path.join(dirs.DATA_DIR, 'anime.json'), 'utf8'));
  assert.ok(json.episodes.some((e) => e.cover === 'https://s4.anilist.co/file/anilistcdn/media/anime/cover/medium/bx1-test.jpg'));
  run('build.mjs', { CONFIG_FILE: cfg({ showCovers: true }, 'on.json'), OUT_DIR: path.join(tmp, 'on') });
  run('build.mjs', { CONFIG_FILE: cfg({}, 'off.json'), OUT_DIR: path.join(tmp, 'off') });
  assert.ok(readFileSync(path.join(tmp, 'on/anime/index.html'), 'utf8').includes('bx1-test.jpg'));
  assert.ok(!readFileSync(path.join(tmp, 'off/anime/index.html'), 'utf8').includes('bx1-test.jpg'));
});

test('catalogue BnF : pages par série, pages par lettre, recherche, couvertures R2', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = { DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'a'), AUTO_DIR: path.join(tmp, 'auto'), OUT_DIR: path.join(tmp, 'dist'), NOW: '2026-10-12T07:00:00Z' };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(dirs.DATA_DIR, 'manga.csv'));
  cpSync(path.join(ROOT, 'test/fixtures/catalogue-bnf.json'), path.join(dirs.DATA_DIR, 'catalogue-bnf.json'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json');
  writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.test', launched: true, showCovers: true, catalogueCovers: 'https://covers.exemple.test/series', catalogueIndexMin: 3 }));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { env: { ...process.env, ...dirs, CONFIG_FILE: cfg }, encoding: 'utf8' });
  const rd = (f) => readFileSync(path.join(tmp, 'dist', f), 'utf8');
  const only = rd('serie/catalogue-seul/index.html');
  assert.ok(/Catalogue Seul : tous les tomes/.test(only) && only.includes('Tome 1') && only.includes('Tomes 1 &amp; 2') && only.includes('Aussi publié chez Ki-oon') && !only.includes('&amp;#') && only.includes('ISBN 9782811600006'), 'page catalogue');
  assert.ok(only.includes('https://covers.exemple.test/series/catalogue-seul.webp'), 'couverture R2');
  // tome référencé par les libraires sans année ni date : « à venir », compté nulle part comme paru, sans bouton d'achat
  assert.match(only, /À venir : date non annoncée/); assert.ok(only.includes('ISBN 9782811600037'));
  assert.ok(!/class="scard vcard"[^>]*data-t="3"/.test(only), 'le tome 3 sans date n\'est pas dans la liste des tomes parus');
  assert.match(only, /compte 3 tomes parus/); assert.match(only, /Le tome 3 de Catalogue Seul est référencé par les libraires/);
  assert.ok(!only.includes('amazon.fr') && only.includes('ComicSeries'), "refonte : pas de bouton d'achat par tome sur le catalogue, données structurées gardées");
  // la série déjà au calendrier garde sa page et reçoit les tomes du catalogue
  const alpha = rd('serie/serie-fictive-alpha/index.html');
  assert.ok(alpha.includes('Tous les tomes parus en France') && alpha.includes('9782505000003'), 'tomes du catalogue sur une série du calendrier');
  assert.ok(existsSync(path.join(tmp, 'dist/series/lettre/c/index.html')) && rd('series/lettre/z/index.html').includes('Zèbre bleu'), 'pages par lettre');
  assert.ok(rd('series/index.html').includes('/series/lettre/c/'), 'index des lettres sur /series/');
  const idx = JSON.parse(rd('data/search.json'));
  assert.ok(idx.catalogue.some((c) => c[1] === 'catalogue-seul' && c[3] === 3) && !idx.catalogue.some((c) => c[1] === 'serie-fictive-alpha'), 'index de recherche du catalogue');
  assert.ok(!rd('sitemap.xml').includes('/serie/catalogue-seul/') && !rd('sitemap.xml').includes('/serie/zebre-bleu/'), 'refonte : aucune fiche série dans le sitemap avant l\'étape 4');
  assert.ok(/name="robots" content="noindex"/.test(only) && /name="robots" content="noindex"/.test(rd('serie/zebre-bleu/index.html')), 'refonte : toutes les fiches séries en noindex avant l\'étape 4');
});

test('pages par mois, par série et index : générées, liées et dans le sitemap', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = { DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'a'), AUTO_DIR: path.join(tmp, 'auto'), OUT_DIR: path.join(tmp, 'dist'), NOW: '2026-10-12T07:00:00Z' };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(dirs.DATA_DIR, 'manga.csv'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json');
  writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.test', launched: true }));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { env: { ...process.env, ...dirs, CONFIG_FILE: cfg }, encoding: 'utf8' });
  const rd = (f) => readFileSync(path.join(tmp, 'dist', f), 'utf8');
  const idx = rd('series/index.html');
  const links = [...idx.matchAll(/href="\/serie\/([a-z0-9-]+)\/"/g)].map((m) => m[1]);
  assert.ok(links.length > 0, 'index des séries');
  for (const k of links) assert.ok(existsSync(path.join(tmp, 'dist/serie', k, 'index.html')), `page série ${k}`);
  assert.match(rd(`serie/${links[0]}/index.html`), /Prochain tome de/);
  const meta = (f) => ({ t: (rd(f).match(/<title>(.*?)<\/title>/) || [])[1], d: (rd(f).match(/name="description" content="(.*?)"/) || [])[1] });
  const withNext = links.map((k) => meta(`serie/${k}/index.html`)).find((m) => /sortie le \d/.test(m.t));
  assert.ok(withNext && /tome \d+ : /.test(withNext.t) && /Prochain tome de/.test(withNext.d) && withNext.d.length <= 160, 'titre avec tome et date, description avec « prochain tome »');
  assert.match(rd(`serie/${links[0]}/index.html`), /data-coll/);
  assert.match(rd('manga/index.html'), /class="own"/);
  const monthLinks = [...rd('sorties-manga/index.html').matchAll(/href="\/sorties-manga\/([a-z]+-\d{4})\/"/g)].map((m) => m[1]);
  assert.ok(monthLinks.length > 0);
  assert.match(rd(`sorties-manga/${monthLinks[0]}/index.html`), /Sorties manga de/);
  // référencement : icône lisible par Google, données structurées des mois et des séries, en-têtes de cache
  assert.ok(existsSync(path.join(tmp, 'dist/favicon.ico')) && existsSync(path.join(tmp, 'dist/favicon-48.png')));
  assert.match(rd('index.html'), /rel="icon" href="\/favicon\.ico\?v=2"/);
  assert.match(rd('index.html'), /<meta name="p:domain_verify" content="f9e3eebb5f9b396beea575d305660e16">/, 'balise Pinterest (tiret bas)');
  assert.match(rd('pinterest-f9e3e.html'), /name="p:domain_verify"/, 'fichier de vérification Pinterest à la racine');
  assert.ok(!/rel="icon" href="data:/.test(rd('index.html')), 'pas d\'icône en data: (Google ne la lit pas)');
  const ldOf = (f) => [...rd(f).matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/g)].flatMap((m) => [].concat(JSON.parse(m[1])));
  const monthLd = ldOf(`sorties-manga/${monthLinks[0]}/index.html`).find((j) => j['@type'] === 'CollectionPage');
  assert.ok(monthLd && monthLd.mainEntity.itemListElement.length > 0 && monthLd.mainEntity.itemListElement[0].item.datePublished, 'ItemList de tomes datés');
  assert.ok(ldOf(`serie/${links[0]}/index.html`).some((j) => j['@type'] === 'ComicSeries' && (Array.isArray(j.hasPart) ? j.hasPart.length : 0) > 0), 'ComicSeries avec ses tomes');
  assert.ok(rd('_headers').includes('/fonts/*'), 'cache long pour les polices');
  assert.match(rd(`sorties-manga/${monthLinks[0]}/index.html`), /href="\/editeur\/[a-z-]+\/"/, 'mois -> éditeurs');
  const sm = rd('sitemap.xml');
  // Refonte : pages par mois hors du sitemap ; fiches séries dedans seulement si un tome est daté sous 90 jours (étape 4)
  assert.ok(!sm.includes('/sorties-manga/'));
  assert.ok((sm.match(/<loc>/g) || []).length < 100);
  // Refonte, étape 1 : une page est indexable si et seulement si elle est dans le sitemap
  const locs = new Set([...sm.matchAll(/<loc>https:\/\/exemple\.test([^<]*)<\/loc>/g)].map((m) => m[1]));
  const walk = (d, rel = '/') => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name), `${rel}${e.name}/`) : e.name === 'index.html' ? [[rel, path.join(d, e.name)]] : []));
  for (const [u, f] of walk(dirs.OUT_DIR)) {
    const indexable = !/<meta name="robots" content="noindex/.test(readFileSync(f, 'utf8'));
    assert.equal(indexable, locs.has(u), `indexation incohérente avec le sitemap : ${u}`);
  }
});

test('badges : nouvelle série (tome 1 hors éditions spéciales) et premier épisode', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = { DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'a'), AUTO_DIR: path.join(tmp, 'auto'), OUT_DIR: path.join(tmp, 'dist'), NOW: '2026-10-12T07:00:00Z', CONFIG_FILE: path.join(ROOT, 'test/fixtures/site.config.json') };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  const H = 'Date de sortie,Éditeur,Série,Tome,Titre du tome (facultatif),ISBN-13,Prix (€),Statut,Source officielle (lien),Vérifié le,Notes';
  const line = (d, s, t, titre = '') => `${d},Kana,${s},${t},${titre},,7.5,Annoncé,https://exemple.test/,2026-10-12,`;
  writeFileSync(path.join(dirs.DATA_DIR, 'manga.csv'), [H,
    line('2026-10-20', 'Série Neuve', '1'),
    line('2026-10-21', 'Vieille Série', '1', 'Vieille Série tome 1 édition collector'),
    line('2026-10-22', 'Série Neuve', '2'),
    line('2026-10-23', 'Kickboxer Story', '1'),
    line('2026-10-24', 'Coffret Machin', '1')].join('\n'));
  writeFileSync(path.join(dirs.DATA_DIR, 'anime.json'), JSON.stringify({ generatedAt: '2026-10-12T05:00:00.000Z', episodes: [
    { airingAt: 1792000000, episode: 1, mediaId: 1, title: { romaji: 'Premier Anime', english: '', native: '' }, format: 'TV', popularity: 10, url: '', cover: '' },
    { airingAt: 1792003600, episode: 7, mediaId: 2, title: { romaji: 'Suite Anime', english: '', native: '' }, format: 'TV', popularity: 9, url: '', cover: '' }] }));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { env: { ...process.env, ...dirs }, encoding: 'utf8' });
  const page = readFileSync(path.join(tmp, 'dist/nouveautes/index.html'), 'utf8');
  assert.ok(page.includes('Série Neuve'));
  assert.ok(!page.includes('Vieille Série'), 'une édition collector n\'est pas une nouvelle série');
  assert.ok(!page.includes('Coffret Machin'));
  assert.ok(page.includes('Kickboxer Story'), 'box dans un mot ne doit pas exclure');
  assert.ok(!page.includes('Premier Anime'), 'refonte : plus d\'anime');
  const m = JSON.parse(readFileSync(path.join(tmp, 'dist/data/manga.json'), 'utf8')).rows;
  assert.equal(m.filter((r) => r.nw).length, 2);
});

test('newsletter : formulaire et mentions seulement si formAction est renseigné', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  mkdirSync(path.join(tmp, 'data'));
  const cfg = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/site.config.json'), 'utf8'));
  const build = (extra, name) => {
    const cf = path.join(tmp, `${name}.json`);
    writeFileSync(cf, JSON.stringify({ ...cfg, ...extra }));
    const out = path.join(tmp, name);
    execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { env: { ...process.env, DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'a'), AUTO_DIR: path.join(tmp, 'b'), OUT_DIR: out, CONFIG_FILE: cf, NOW: '2026-10-12T07:00:00Z' }, encoding: 'utf8' });
    return (f) => readFileSync(path.join(out, f), 'utf8');
  };
  const off = build({}, 'off');
  assert.ok(!off('index.html').includes('nl-form') && !off('newsletter/index.html').includes('<form') && off('newsletter/index.html').includes('noindex'));
  assert.ok(!off('mentions-legales/index.html').includes('id="newsletter"'));
  const on = build({ newsletter: { formAction: 'https://exemple.com/s', emailField: 'fields[email]', provider: 'MailerLite' } }, 'on');
  assert.ok(on('newsletter/index.html').includes('action="https://exemple.com/s"') && on('newsletter/index.html').includes('name="fields[email]"'));
  assert.ok(on('mentions-legales/index.html').includes('à MailerLite') && !on('mentions-legales/index.html').includes('ne collecte pas'));
  assert.ok(!on('sitemap.xml').includes('/newsletter/'), 'refonte : newsletter hors sitemap');
  const http = build({ newsletter: { formAction: 'http://exemple.com/s' } }, 'http');
  assert.ok(!http('index.html').includes('nl-form'), 'une adresse hors https est refusée');
});

test('ISBN : somme de contrôle et ISBN-10', async () => {
  const { isIsbn13, isbn10Of } = await import('../scripts/shops.mjs');
  assert.ok(isIsbn13('9782723488525') && !isIsbn13('9782723488526') && !isIsbn13('12345') && !isIsbn13(''));
  assert.equal(isbn10Of('9782723488525'), '2723488527');
  assert.equal(isbn10Of('9791032723425'), '');
});

test('résumés : collecte (pages simulées), puis affichage sur la page série et achat unique en haut', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = { DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'articles'), AUTO_DIR: path.join(tmp, 'auto'), OUT_DIR: path.join(tmp, 'dist'), CONFIG_FILE: path.join(ROOT, 'test/fixtures/site.config.json'), NOW: '2026-10-12T07:00:00Z', COLLECT_FIXTURES: path.join(ROOT, 'test/fixtures/synopsis') };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  const head = 'Date de sortie;Éditeur;Série;Tome;Titre du tome (facultatif);ISBN-13;Prix (€);Statut;Source officielle (lien);Vérifié le';
  writeFileSync(path.join(dirs.DATA_DIR, 'manga.csv'), [head,
    '2026-10-20;Kana;Sujet Test;3;;9782811664282;7,20;Confirmé;https://www.kana.fr/produit/sujet-test-t3/;',
    '2026-10-01;Kana;Sujet Test;2;;9782811664299;7,20;Paru;https://www.kana.fr/produit/sujet-test-t2/;',
    '2026-10-05;Kana;Sujet Vide;1;;9782723459112;7,20;Paru;https://www.kana.fr/produit/sujet-vide-t1/;',
    '2026-10-06;Kana;Sujet Vide;2;;9782723459129;7,20;Paru;https://www.kana.fr/produit/sujet-vide-t2/;'].join('\n'));
  const env = { ...process.env, ...dirs };
  const out = execFileSync(process.execPath, [path.join(ROOT, 'scripts/collect-synopsis.mjs')], { env, encoding: 'utf8' });
  assert.ok(out.includes('1 trouvés'), out);
  const syn = JSON.parse(read(dirs.DATA_DIR, 'synopsis.json'));
  assert.ok(syn['https://www.kana.fr/produit/sujet-test-t3/'].t.startsWith('Renji Jibo défend la porte') && syn['https://www.kana.fr/produit/sujet-test-t3/'].t.includes('citadelle interne !'));
  assert.equal(syn['https://www.kana.fr/produit/sujet-vide-t2/'].t, '', 'description trop courte : pas un résumé');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { env, encoding: 'utf8' });
  const page = read(dirs.OUT_DIR, 'serie/sujet-test/index.html');
  assert.ok(!page.includes('class="synopsis"') && !page.includes('Résumé de l\'éditeur'), 'refonte : les textes des éditeurs ne sont plus repris sur les fiches');
  const tile = (page.match(/class="tile rel vol[\s\S]*?<\/li>/g) || []);
  assert.ok(tile.some((t) => t.includes('Tome 3') && !t.includes('class="shops')), 'le tome mis en avant n\'a pas de boutons en double');
  const vide = read(dirs.OUT_DIR, 'serie/sujet-vide/index.html');
  assert.ok(!vide.includes('class="synopsis"'));
  assert.ok(vide.includes('Dernier tome paru : tome 2 ('), 'série sans sortie à venir : dernier tome paru');
  assert.ok(vide.includes('class="shops') && vide.indexOf('class="shops') < vide.indexOf('class="tomes-all"'), 'boutons d\'achat en haut, liste des tomes repliée en dessous');
});

test.skip('synopsis anime + vignettes dans les articles (couvertures activées)', async () => {
  const lib = await import('../scripts/lib.mjs');
  assert.equal(lib.cleanSynopsis('Hello <br><br>world, this is a long enough synopsis for a test. (Source: X) [Written by MAL Rewrite]'), 'Hello world, this is a long enough synopsis for a test.');
  assert.equal(lib.cleanSynopsis('Trop court'), '');
  const html = lib.markdown('- [![Couverture de A](https://exemple.fr/a.jpg)](/serie/a/) **A** : texte\n  → [lien](/x/)\n- ![x](http://non-https/x.jpg) sans vignette\n- ![évil](javascript:alert(1))');
  assert.ok(html.includes('<li class="art-item"><a href="/serie/a/"') && html.includes('<img class="art-img" src="https://exemple.fr/a.jpg"'));
  assert.ok(!html.includes('http://non-https') || !/<img[^>]*http:\/\/non-https/.test(html), 'pas d\'image en http');
  assert.ok(!/<img[^>]*javascript:/.test(html));

  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = { DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'articles'), AUTO_DIR: path.join(tmp, 'auto'), OUT_DIR: path.join(tmp, 'dist'), CONFIG_FILE: path.join(tmp, 'config.json'), NOW: '2026-10-12T07:00:00Z' };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(dirs.DATA_DIR, 'manga.csv'));
  const cfg = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/site.config.json'), 'utf8'));
  const env = { ...process.env, ...dirs };
  const run = (script, ...args) => execFileSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { env, encoding: 'utf8' });
  run('fetch-anime.mjs', '--from-file', path.join(ROOT, 'test/mock-anilist.json'));
  const eps = JSON.parse(read(dirs.DATA_DIR, 'anime.json')).episodes;
  assert.ok(eps.find((e) => e.synopsis.startsWith('A quiet student discovers') && !e.synopsis.includes('Source')));
  // couvertures désactivées : aucune image dans les articles
  writeFileSync(dirs.CONFIG_FILE, JSON.stringify(cfg));
  run('daily-articles.mjs');
  assert.ok(!read(dirs.AUTO_DIR, 'anime-2026-10-12.md').includes('!['));
  // couvertures activées
  writeFileSync(dirs.CONFIG_FILE, JSON.stringify({ ...cfg, showCovers: true }));
  run('daily-articles.mjs');
  const md = read(dirs.AUTO_DIR, 'anime-2026-10-12.md');
  assert.ok(md.includes('- [![Affiche de Test Series One](https://s4.anilist.co/'), md);
  run('build.mjs');
  const art = read(dirs.OUT_DIR, 'articles/anime-2026-10-12/index.html');
  assert.ok(art.includes('class="art-item"') && art.includes('class="art-img"'));
  const page = read(dirs.OUT_DIR, 'anime/1-test-series-one/index.html');
  assert.ok(page.includes('class="synopsis"') && page.includes('A quiet student discovers') && page.includes('en anglais'));
});

test.skip('traduction des synopsis anime : désactivée rien ne change, avec traduction simulée le français s\'affiche', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = { DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'articles'), AUTO_DIR: path.join(tmp, 'auto'), OUT_DIR: path.join(tmp, 'dist'), CONFIG_FILE: path.join(ROOT, 'test/fixtures/site.config.json'), NOW: '2026-10-12T07:00:00Z' };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(dirs.DATA_DIR, 'manga.csv'));
  const clean = { ...process.env, ...dirs }; delete clean.DEEPL_API_KEY; delete clean.ANTHROPIC_API_KEY; delete clean.TRANSLATE_MOCK; clean.TRANSLATE_PROVIDER = 'none';
  const run = (script, env = clean, ...args) => execFileSync(process.execPath, [path.join(ROOT, 'scripts', script), ...args], { env, encoding: 'utf8' });
  run('fetch-anime.mjs', clean, '--from-file', path.join(ROOT, 'test/mock-anilist.json'));
  assert.ok(run('translate-synopsis.mjs').includes('désactivée'));
  assert.ok(!existsSync(path.join(dirs.DATA_DIR, 'synopsis-fr.json')));
  run('build.mjs');
  assert.ok(read(dirs.OUT_DIR, 'anime/1-test-series-one/index.html').includes('en anglais'));
  const en = JSON.parse(read(dirs.DATA_DIR, 'anime.json')).episodes.find((e) => e.synopsis).synopsis;
  const mock = path.join(tmp, 'mock.json');
  writeFileSync(mock, JSON.stringify({ [en]: 'Un étudiant discret découvre une porte cachée dans la bibliothèque du lycée. Chaque nuit, elle s\'ouvre sur un monde différent.' }));
  const out = run('translate-synopsis.mjs', { ...clean, TRANSLATE_MOCK: mock });
  assert.ok(out.includes('1 synopsis traduits'), out);
  assert.ok(run('translate-synopsis.mjs', { ...clean, TRANSLATE_MOCK: mock }).includes('0 synopsis traduits'), 'déjà traduit : pas de nouvel appel');
  run('build.mjs');
  const page = read(dirs.OUT_DIR, 'anime/1-test-series-one/index.html');
  assert.ok(page.includes('Un étudiant discret') && page.includes('traduit automatiquement') && !page.includes('A quiet student'));
});

test('page /etat/ : anime masqué et sans alerte, source manga en retard signalée', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'etat-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  writeFileSync(path.join(data, 'anime.json'), JSON.stringify({ generatedAt: '2026-10-01T00:00:00Z', episodes: [] }));
  writeFileSync(path.join(data, 'status.json'), JSON.stringify({ version: 1, sources: { 'Anime · AniList': { lastRun: '2026-10-12T03:00:00Z', ok: false, count: 0, note: '', lastSuccess: '2026-10-01T00:00:00Z', lastSuccessCount: 10, fails: 3 } } }));
  const out = path.join(tmp, 'out'); mkdirSync(path.join(tmp, 'art'));
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, ARTICLES_DIR: path.join(tmp, 'art'), AUTO_DIR: path.join(tmp, 'art'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const etat = readFileSync(path.join(out, 'etat/index.html'), 'utf8');
  // Refonte : l'anime est abandonné, sa source n'apparaît plus et ne déclenche plus d'alerte
  assert.doesNotMatch(etat, /Anime · AniList/);
  assert.ok(!existsSync(path.join(out, 'anime/index.html')));
  let failed = false;
  try { execFileSync('node', [path.join(ROOT, 'scripts/check-status.mjs')], { env, stdio: 'pipe' }); } catch { failed = true; }
  assert.ok(!failed, 'une source anime en retard ne fait plus échouer la mise à jour');
  // une source manga clé en retard, elle, est signalée et fait échouer le contrôle
  writeFileSync(path.join(data, 'status.json'), JSON.stringify({ version: 1, sources: { 'Manga · Glénat': { lastRun: '2026-10-12T03:00:00Z', ok: false, count: 0, note: '', lastSuccess: '2026-10-01T00:00:00Z' } } }));
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  assert.match(readFileSync(path.join(out, 'etat/index.html'), 'utf8'), /En retard/);
  failed = false;
  try { execFileSync('node', [path.join(ROOT, 'scripts/check-status.mjs')], { env, stdio: 'pipe' }); } catch { failed = true; }
  assert.ok(failed);
});

test.skip('page des articles : séparation quotidien / hebdomadaire', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'art-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const auto = path.join(tmp, 'auto'); mkdirSync(auto);
  const fm = (t) => `---\ntitle: "${t}"\ndate: 2026-10-12\ndescription: "d"\nauto: true\ndraft: false\n---\n\nTexte\n`;
  writeFileSync(path.join(auto, 'manga-2026-10-12.md'), fm('Jour'));
  writeFileSync(path.join(auto, 'manga-semaine-2026-10-12.md'), fm('Semaine'));
  writeFileSync(path.join(auto, 'manga-mois-2026-11.md'), fm('Mois'));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, ARTICLES_DIR: path.join(tmp, 'none'), AUTO_DIR: auto, NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const h = readFileSync(path.join(out, 'articles/index.html'), 'utf8');
  assert.match(h, /id="t-hebdo"/); assert.match(h, /id="t-quotidien"/); assert.match(h, /id="t-mensuel"/);
  assert.ok(h.indexOf('id="t-mensuel"') < h.indexOf('id="t-hebdo"') && h.indexOf('id="t-hebdo"') < h.indexOf('id="t-quotidien"'));
});

test('phase 2 : pages /semaine/ et /recherche/, moteur de résultats copié', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'p2-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  assert.ok(existsSync(path.join(out, 'semaine/index.html')));
  assert.ok(existsSync(path.join(out, 'resultats.js')));
  assert.match(readFileSync(path.join(out, 'recherche/index.html'), 'utf8'), /noindex/);
  assert.doesNotMatch(readFileSync(path.join(out, 'index.html'), 'utf8'), /class="home-search"/);
});

test('goodies : lien produit direct avec tag quand data/goodies.csv existe, sinon recherche', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'gd-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  writeFileSync(path.join(data, 'goodies.csv'), 'serie;asin\nSérie Fictive Alpha;B0ABCDEF12\nSérie Fictive Alpha;B0ZZZZZZ99\nSérie Fictive Alpha;pas-un-asin\n');
  const cfg = path.join(tmp, 'site.config.json');
  writeFileSync(cfg, JSON.stringify({ ...JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8')), shops: { amazon: { tag: 'prochaintome-21' } } }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const a = readFileSync(path.join(out, 'serie/serie-fictive-alpha/index.html'), 'utf8');
  assert.match(a, /amazon\.fr\/dp\/B0(ABCDEF12|ZZZZZZ99)\?tag=prochaintome-21/);
  const b = readFileSync(path.join(out, 'serie/serie-fictive-beta/index.html'), 'utf8');
  assert.match(b, /amazon\.fr\/s\?k=.*goodies.*tag=prochaintome-21/);
});

test('phase 3 : assets versionnés et sauvegarde/statuts présents', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'p3-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  assert.match(readFileSync(path.join(out, 'index.html'), 'utf8'), /recherche\.js\?v=[a-f0-9]{8}/);
  assert.match(readFileSync(path.join(out, 'index.html'), 'utf8'), /style\.css\?v=[a-f0-9]{8}/);
  const js = readFileSync(path.join(out, 'suivi.js'), 'utf8');
  assert.match(js, /mc-statut/); assert.match(js, /prochain-tome-sauvegarde/);
  assert.match(readFileSync(path.join(out, '_headers'), 'utf8'), /\/data\/\*/);
});

test('analytics Cloudflare : balise seulement avec un jeton valide', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'an-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const go = (analytics, name) => {
    const cfg = path.join(tmp, `${name}.json`); writeFileSync(cfg, JSON.stringify({ ...base, analytics }));
    const out = path.join(tmp, name);
    execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env: { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' }, stdio: 'pipe' });
    return readFileSync(path.join(out, 'index.html'), 'utf8');
  };
  assert.ok(go({ cloudflareToken: 'a'.repeat(32) }, 'on').includes('static.cloudflareinsights.com/beacon.min.js'));
  assert.ok(!go({ cloudflareToken: 'pas-valide"><script>' }, 'off').includes('cloudflareinsights'));
});

test('visuels à partager : page et script publiés, lien dans le pied de page', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'pt-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  assert.ok(existsSync(path.join(out, 'partager/index.html')) && existsSync(path.join(out, 'partager.js')));
  assert.match(readFileSync(path.join(out, 'index.html'), 'utf8'), /href="\/partager\/"/);
  const part = JSON.parse(readFileSync(path.join(out, 'data/partage.json'), 'utf8'));
  assert.ok(part.months.length && part.months[0].total > 0 && Array.isArray(part.months[0].fresh) && Array.isArray(part.finished) && Array.isArray(part.genres), 'données des visuels : mois, séries terminées, genres');
  // la recherche du site s'ouvre depuis les barres de l'accueil, du calendrier manga et du calendrier anime
  for (const f of ['manga/index.html']) assert.match(readFileSync(path.join(out, f), 'utf8'), /<input type="search" id="f" data-gs /, f);
  assert.match(readFileSync(path.join(out, 'recherche.js'), 'utf8'), /input\[type=search\]\[data-gs\]/);
});

test('article du mois : généré à partir du 25 pour le mois suivant, une seule fois', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'mois-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  const head = 'Date de sortie;Éditeur;Série;Tome;Titre du tome (facultatif);ISBN-13;Prix (€);Statut;Source officielle (lien);Vérifié le;Couverture (lien);Notes\n';
  writeFileSync(path.join(data, 'manga.csv'), head
    + '2026-11-04;Glénat;Série Neuve;1;;;;Annoncé;;;https://exemple.fr/c.jpg;\n'
    + '2026-11-04;Kana;Série Longue;12;;;;Annoncé;;;;\n'
    + '2026-11-10;Ki-oon;Coffret Spécial;;;;34,5;Annoncé;;;;\n');
  writeFileSync(path.join(data, 'adaptations.json'), JSON.stringify({ series: { 'serie-longue': { c: '2026-10-01', a: [{ id: 1, t: 'Longue', st: 'RELEASING', f: 'TV', u: '', s: [] }], i: null } } }));
  const auto = path.join(tmp, 'auto'); mkdirSync(auto);
  const env = { ...process.env, DATA_DIR: data, AUTO_DIR: auto, ARTICLES_DIR: path.join(tmp, 'n'), DATE: '2026-10-26', NOW: '2026-10-26T12:00:00Z' };
  const run = () => execFileSync('node', [path.join(ROOT, 'scripts/daily-articles.mjs')], { env, stdio: 'pipe' });
  run();
  const md = readFileSync(path.join(auto, 'manga-mois-2026-11.md'), 'utf8');
  assert.match(md, /title: "Manga : les sorties de novembre 2026, nos repères"/);
  assert.ok(!md.includes('2026 2026'));
  assert.ok(md.includes('![Couverture de Série Neuve tome 1]') || md.includes('**Série Neuve**'));
  assert.ok(md.includes('anime en cours de diffusion') && md.includes('34,50') );
  const before = md; writeFileSync(path.join(auto, 'manga-mois-2026-11.md'), before + '\nmarque');
  run();
  assert.ok(readFileSync(path.join(auto, 'manga-mois-2026-11.md'), 'utf8').endsWith('marque'), 'pas régénéré');
});

test('pages éditeurs : index, page par éditeur, lien depuis la fiche série et sitemap', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ed-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  assert.match(readFileSync(path.join(out, 'editeurs/index.html'), 'utf8'), /href="\/editeur\/glenat\/"/);
  const g = readFileSync(path.join(out, 'editeur/glenat/index.html'), 'utf8');
  assert.match(g, /Glénat : sorties manga/); assert.match(g, /BreadcrumbList/);
  assert.match(readFileSync(path.join(out, 'serie/serie-fictive-alpha/index.html'), 'utf8'), /href="\/editeur\/glenat\/"/);
  assert.match(readFileSync(path.join(out, 'sitemap.xml'), 'utf8'), /\/editeur\/glenat\//);
});

test('fiche série : séries proches (auteur/genres) et articles qui la citent', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'rel-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  const arts = path.join(tmp, 'n'); mkdirSync(arts);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const i = (au, g) => ({ a: [], i: { au, g, st: 'RELEASING', y: 2020 } });
  writeFileSync(path.join(data, 'adaptations.json'), JSON.stringify({ series: {
    'serie-fictive-alpha': { ...i(['Auteur Un', 'Dessinateur Deux'], ['Action', 'Fantasy']), i: { au: ['Auteur Un', 'Dessinateur Deux'], sc: ['Auteur Un'], ar: ['Dessinateur Deux'], g: ['Action', 'Fantasy'], st: 'RELEASING', y: 2020, v: 2 } },
    'serie-fictive-beta': i(['Auteur Un'], ['Drama']),
    'serie-fictive-gamma': i(['Autre'], ['Romance']),
  } }));
  writeFileSync(path.join(arts, 'test-alpha.md'), '---\ntitle: Focus sur Série Fictive Alpha\ndate: 2026-10-01\n---\nTexte.');
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: arts, AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const a = readFileSync(path.join(out, 'serie/serie-fictive-alpha/index.html'), 'utf8');
  assert.match(a, /Si tu aimes/); assert.match(a, /class="carousel"/); assert.match(a, /href="\/serie\/serie-fictive-beta\/"/);
  assert.match(a, /<dt>Scénario<\/dt><dd>Auteur Un<\/dd>/); assert.match(a, /<dt>Dessin<\/dt><dd>Dessinateur Deux<\/dd>/);
  assert.match(a, /À lire aussi/); assert.match(a, /Focus sur Série Fictive Alpha/);
  assert.doesNotMatch(a, /href="\/serie\/serie-fictive-gamma\//);
  assert.doesNotMatch(readFileSync(path.join(out, 'serie/serie-fictive-gamma/index.html'), 'utf8'), /Si tu aimes/);
});

test('statuts par tome : sélecteur dans le calendrier et sur la fiche série, script de gestion publié', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'tst-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  assert.match(readFileSync(path.join(out, 'serie/serie-fictive-alpha/index.html'), 'utf8'), /<select class="tst"[^>]*>.*Précommandé/);
  assert.match(readFileSync(path.join(out, 'manga/index.html'), 'utf8'), /<select class="tst"/);
  const js = readFileSync(path.join(ROOT, 'scripts/suivi.js'), 'utf8');
  assert.match(js, /mc-tome/);
});

test('fiche série : date estimée/confirmée et historique des changements de date', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'hist-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  writeFileSync(path.join(data, 'changes.json'), JSON.stringify({ version: 1, since: '2026-10-01', updated: '2026-10-11', seen: {}, events: [
    { day: '2026-10-10', type: 'date', k: 'x', e: 'Glénat', s: 'Série Fictive Alpha', t: '1', from: '2026-11-01', to: '2026-11-09' },
  ] }));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const a = readFileSync(path.join(out, 'serie/serie-fictive-alpha/index.html'), 'utf8');
  assert.match(a, /Historique des dates \(1\)/); assert.match(a, /Reporté de 8 jours/);
  assert.match(a, /Date (estimée|confirmée)/);
  assert.match(readFileSync(path.join(out, 'serie/serie-fictive-beta/index.html'), 'utf8'), /Aucun changement de date/);
});

test('compteur de clics : liens marqués, script publié, Worker (enregistrement, validation, rapport protégé)', async () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'clic-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const html = readFileSync(path.join(out, 'serie/serie-fictive-alpha/index.html'), 'utf8');
  assert.match(html, /data-sh="amazon" data-k="serie-fictive-alpha"/);
  assert.match(html, /clic\.js/);
  assert.ok(readFileSync(path.join(out, 'clic.js'), 'utf8').includes('/api/clic'));
  const w = await import(path.join(ROOT, 'worker/index.js'));
  const store = new Map();
  const kv = { get: async (k) => store.get(k) ?? null, put: async (k, v) => { store.set(k, v); }, list: async ({ prefix }) => ({ keys: [...store.keys()].filter((k) => k.startsWith(prefix)).map((name) => ({ name })), list_complete: true }) };
  const e = { CLICS: kv, STATS_KEY: 'secret-test-key' };
  const post = (body, headers = {}) => w.default.fetch(new Request('https://exemple.fr/api/clic', { method: 'POST', body: JSON.stringify(body), headers }), e);
  const r1 = await post({ sh: 'amazon', k: 'serie-fictive-alpha', p: 'serie' });
  assert.equal(r1.status, 204); assert.equal(r1.headers.get('X-Clic'), 'ok');
  await post({ sh: 'amazon', k: 'serie-fictive-alpha', p: 'serie' });
  await post({ sh: 'fnac', k: 'serie-fictive-beta', p: 'manga' });
  await post({ sh: 'pirate', k: 'x', p: 'serie' });              // boutique inconnue
  await post({ sh: 'amazon', k: 'Pas Valide!', p: 'serie' });      // série invalide
  await post({ sh: 'amazon', k: 'x', p: 'serie' }, { Origin: 'https://autre-site.fr' }); // autre origine
  assert.equal(store.size, 2);
  assert.equal((await w.default.fetch(new Request('https://exemple.fr/api/clics?cle=mauvais'), e)).status, 404);
  const rep = await w.default.fetch(new Request('https://exemple.fr/api/clics?cle=secret-test-key&json=1'), e);
  const j = await rep.json();
  assert.equal(j.total, 3); assert.deepEqual(j.shops[0], ['amazon', 2]);
  assert.match(await (await w.default.fetch(new Request('https://exemple.fr/api/clics?cle=secret-test-key'), e)).text(), /serie-fictive-alpha/);
});

test('sélections éditoriales : pages de genres (≥3 séries), liens depuis la fiche série, séries terminées', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'gen-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const i = (g, st) => ({ a: [], i: { au: [], g, st, y: 2020 } });
  writeFileSync(path.join(data, 'adaptations.json'), JSON.stringify({ series: {
    'serie-fictive-alpha': i(['Action', 'Drama'], 'FINISHED'), 'serie-fictive-beta': i(['Action'], 'RELEASING'), 'serie-fictive-gamma': i(['Action', 'Romance'], 'RELEASING'),
  } }));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const g = readFileSync(path.join(out, 'genre/action/index.html'), 'utf8');
  assert.match(g, /<h1>Mangas action<\/h1>/); assert.match(g, /3 séries action/); assert.match(g, /BreadcrumbList/);
  assert.equal(existsSync(path.join(out, 'genre/drame')), false); // 1 seule série : pas de page
  assert.match(readFileSync(path.join(out, 'serie/serie-fictive-alpha/index.html'), 'utf8'), /href="\/genre\/action\/"/);
  assert.match(readFileSync(path.join(out, 'genres/index.html'), 'utf8'), /href="\/genre\/action\/"/);
  assert.doesNotMatch(readFileSync(path.join(out, 'sitemap.xml'), 'utf8'), /\/genre\/action\//); // refonte : genres hors index
});

test('accueil : tuiles de jours cliquables vers /semaine/, blocs du jour en carrousel avec les couvertures', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'home-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr', showCovers: true }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const h = readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.doesNotMatch(h, /class="strip"/, 'accueil : plus de sorties de la semaine');
  // Refonte, étape 2 : la recherche-réponse remplace les carrousels du jour
  assert.match(h, /id="rep-form"/);
  assert.match(h, /\/reponse\.js/);
  const rep = JSON.parse(readFileSync(path.join(out, 'data/reponses.json'), 'utf8'));
  assert.equal(rep.v, 2, 'fichier compacté');
  const alpha = rep.r.find((x) => (x.k || x.n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')) === 'serie-fictive-alpha');
  assert.ok(alpha && alpha.x && alpha.x.d >= '2026-10-12' && ['c', 'a', 'e'].includes(alpha.x.s), 'réponse : prochain tome daté avec son statut');
  assert.ok(rep.sh && /\{i\}/.test(rep.sh.a) && /tag=prochaintome-21/.test(rep.sh.a), 'modèle d\'adresse Amazon avec le tag');
  assert.ok(rep.r.some((x) => x.ba || x.bi), 'des séries ont un bouton Amazon');
  assert.ok(!readFileSync(path.join(out, 'manga/index.html'), 'utf8').includes('/reponse.js'), 'script chargé sur l\'accueil seulement');
});

test('accueil et navigation : menu demandé, ordre des blocs, raccourcis et sélections', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'nav-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const h = readFileSync(path.join(out, 'index.html'), 'utf8');
  const nav = h.match(/<nav aria-label="Navigation principale">(.*?)<\/nav>/s)[1];
  const labels = [...nav.matchAll(/>([^<]+)<\/a>/g)].map((m) => m[1]);
  assert.deepEqual(labels, ['Accueil', 'Sorties manga', 'Reports', 'Séries', 'Mon compte']);
  const pos = (t) => h.indexOf(t);
  assert.match(h, /role="search"/);
  assert.ok(pos('id="rep-form"') > -1 && pos('id="pour-toi"') === -1 && pos('id="t-days"') === -1 && pos('rep-form') < pos('id="faq"') && pos('Anime du jour') === -1 && pos('Derniers articles') === -1, 'refonte : la recherche en tête, puis tes séries, puis les sorties de la semaine');
  assert.doesNotMatch(h, /class="quick"/);
  // une fiche série met « Séries » en évidence
  assert.match(readFileSync(path.join(out, 'serie/serie-fictive-alpha/index.html'), 'utf8'), /href="\/series\/" aria-current="page"/);
});

test('calendrier manga : filtre par type de publication, navigation par mois, chargement progressif des mois', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cal-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  const csv = 'Date de sortie,Éditeur,Série,Tome,Titre du tome (facultatif),ISBN-13,Prix (€),Statut,Source officielle (lien),Vérifié le,Notes\n'
    + ['2026-10-14,Glénat,Alpha,1,Alpha T1,,,annonce,,,', '2026-10-15,Glénat,Alpha,2,Alpha T2 - Collector,,,annonce,,,', '2026-11-04,Kana,Beta,1,,,,annonce,,,', '2026-12-02,Pika,Gamma,1,,,,annonce,,,', '2027-01-06,Pika,Delta,1,,,,annonce,,,'].join('\n') + '\n';
  writeFileSync(path.join(data, 'manga.csv'), csv);
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const h = readFileSync(path.join(out, 'manga/index.html'), 'utf8');
  assert.match(h, /data-attr="ty"[^>]*>Collector/); assert.match(h, /data-ty="collector"/);
  assert.match(h, /<template id="mois-tpl">/); assert.match(h, /id="plus-btn"/);
  assert.ok(h.indexOf('<template id="mois-tpl">') > h.indexOf('Novembre 2026') && h.indexOf('Décembre 2026') > h.indexOf('<template id="mois-tpl">'), 'seuls 2 mois dans la page, les suivants à la demande');
  assert.match(h, /class="monthjump"/); assert.match(h, /<option value="\/sorties-manga\/decembre-2026\/">/);
});

test('Ma collection fondue dans Mon compte : nav, redirections, statut À lire', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'cal-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  const csv = 'Date de sortie,Éditeur,Série,Tome,Titre du tome (facultatif),ISBN-13,Prix (€),Statut,Source officielle (lien),Vérifié le,Notes\n'
    + ['2026-10-14,Glénat,Alpha,1,Alpha T1,,,annonce,,,', '2026-10-15,Glénat,Alpha,2,Alpha T2 - Collector,,,annonce,,,', '2026-11-04,Kana,Beta,1,,,,annonce,,,', '2026-12-02,Pika,Gamma,1,,,,annonce,,,', '2027-01-06,Pika,Delta,1,,,,annonce,,,'].join('\n') + '\n';
  writeFileSync(path.join(data, 'manga.csv'), csv);
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  // Ma collection est fondue dans Mon compte : plus d'onglet ni de page, anciennes adresses redirigées
  assert.ok(!existsSync(path.join(out, 'ma-collection/index.html')));
  assert.match(readFileSync(path.join(out, '_redirects'), 'utf8'), /\/ma-collection\/ \/mon-compte\/ 301/);
  const h = readFileSync(path.join(out, 'manga/index.html'), 'utf8');
  assert.doesNotMatch(h, />Ma collection</);
  assert.match(h, /<option value="r">À lire<\/option>/);
});

test.skip('dossiers automatiques : fichiers générés, idempotents, section dédiée dans /articles/', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'dos-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  const auto = path.join(tmp, 'auto');
  const csv = 'Date de sortie,Éditeur,Série,Tome,Titre du tome (facultatif),ISBN-13,Prix (€),Statut,Source officielle (lien),Vérifié le,Notes\n'
    + ['2026-11-04,Kana,Serie Un,1,,,,annonce,,,', '2026-11-05,Kana,Serie Deux,1,,,,annonce,,,', '2026-11-06,Kana,Serie Trois,4,Serie Trois - Collector,,,annonce,,,', '2026-11-07,Kana,Serie Trois,5,Coffret Serie Trois,,,annonce,,,', '2026-11-09,Kana,Serie Quatre,2,Serie Quatre Artbook,,,annonce,,,', '2026-11-10,Kana,Serie Cinq,2,,,,annonce,,,'].join('\n') + '\n';
  writeFileSync(path.join(data, 'manga.csv'), csv);
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: path.join(tmp, 'out'), CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: auto, NOW: '2026-11-12T07:00:00Z' };
  const o1 = execFileSync('node', [path.join(ROOT, 'scripts/dossiers-auto.mjs')], { env }).toString();
  assert.match(o1, /[1-9]\d* fichier/);
  for (const f of ['dossier-nouvelles-series-2026-11.md', 'dossier-editions-speciales-2026-11.md', 'dossier-kana-2026-11.md']) assert.ok(existsSync(path.join(auto, f)), f);
  assert.match(execFileSync('node', [path.join(ROOT, 'scripts/dossiers-auto.mjs')], { env }).toString(), /0 fichier/, 'second passage : rien à réécrire');
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const a = readFileSync(path.join(tmp, 'out/articles/index.html'), 'utf8');
  assert.match(a, /id="t-dossier"/); assert.match(a, /Dossiers du mois/);
  assert.doesNotMatch(readFileSync(path.join(auto, 'dossier-kana-2026-11.md'), 'utf8'), /href="\/serie\/serie-fictive/);
});

test.skip('accueil : boutons de streaming sur les tuiles anime du jour ; articles : sélecteur de type et boutons', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'ui-'));
  const data = path.join(tmp, 'data'); mkdirSync(data); mkdirSync(path.join(tmp, 'a'));
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  writeFileSync(path.join(tmp, 'a/x.md'), '---\ntitle: "Essai"\ndate: 2026-10-01\ndraft: false\n---\n\nTexte.\n');
  writeFileSync(path.join(tmp, 'a/auto.md'), '---\ntitle: "Sorties"\ndate: 2026-10-05\nauto: true\ndraft: false\n---\n\n- **Série** (Kana)\n  → [Calendrier manga](/manga/) · [Page de la série](/serie/serie-fictive-alpha/)\n');
  const base = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, showCovers: true }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, ARTICLES_DIR: path.join(tmp, 'a'), AUTO_DIR: path.join(tmp, 'auto'), OUT_DIR: out, CONFIG_FILE: cfg, NOW: '2026-10-12T07:00:00Z' };
  const run = (s, ...a) => execFileSync(process.execPath, [path.join(ROOT, 'scripts', s), ...a], { env, encoding: 'utf8' });
  run('fetch-anime.mjs', '--from-file', path.join(ROOT, 'test/mock-anilist.json'));
  run('fetch-adaptations.mjs', '--from-file', path.join(ROOT, 'test/mock-adaptations.json'));
  run('build.mjs');
  assert.match(readFileSync(path.join(out, 'index.html'), 'utf8'), /class="shops shops-sm t-shops"><a class="stream s-crunchyroll"/);
  const arts = readFileSync(path.join(out, 'articles/index.html'), 'utf8');
  assert.match(arts, /<select id="art-type">/); assert.match(arts, /id="t-quotidien"|id="t-redac"/);
  assert.match(readFileSync(path.join(out, 'articles/auto/index.html'), 'utf8'), /<span class="art-acts"><a class="chip"[^>]*>Calendrier manga<\/a><a class="chip"[^>]*>Page de la série<\/a><\/span>/);
});

test('mesure d\'audience : visiteurs uniques, visites, durée, rebond, recherches, 404 et API protégée', async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const a = await import(path.join(ROOT, 'worker/audience.js'));
  const db = new DatabaseSync(':memory:');
  const sql = (q, ...p) => { const st = db.prepare(q); return /^\s*(SELECT|WITH)/i.test(q) ? st.all(...p).map((r) => ({ ...r })) : (st.run(...p), []); };
  const store = new a.AudienceStore(sql); store.init();
  const T0 = Date.parse('2026-10-27T09:00:00Z'); // 10 h à Paris
  const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1';
  const UA2 = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36';
  const m = (now, ip = '1.1.1.1', ua = UA) => ({ now, ip, ua, pays: 'FR', host: 'exemple.fr' });
  const ev = (o) => a.cleanEvent(o);
  // visiteur 1 : 2 pages, 40 s puis 20 s ; arrive de Google
  await store.event(ev({ e: 'v', id: 'aaaaaaaa1', p: '/', r: 'www.google.com', n: 1, w: 390 }), m(T0));
  await store.event(ev({ e: 'f', id: 'aaaaaaaa1', d: 40000, sc: 80, c: 900 }), m(T0 + 40000));
  await store.event(ev({ e: 'v', id: 'aaaaaaaa2', p: '/recherche/', q: '  One   PIECE ' }), m(T0 + 60000));
  await store.event(ev({ e: 'f', id: 'aaaaaaaa2', d: 20000, sc: 100 }), m(T0 + 80000));
  await store.event(ev({ e: 'f', id: 'aaaaaaaa2', d: 15000 }), m(T0 + 90000)); // envoi plus ancien : ignoré
  // visiteur 2 : une page introuvable (rebond), direct
  await store.event(ev({ e: 'v', id: 'bbbbbbbb1', p: '/vieux-lien/', x: 1 }), m(T0 + 5000, '2.2.2.2', UA2));
  // visiteur 1 revient 2 h plus tard : nouvelle visite, même visiteur
  await store.event(ev({ e: 'v', id: 'aaaaaaaa3', p: '/serie/x/', r: 'exemple.org' }), m(T0 + 2 * 3600e3));
  assert.equal(await store.event(ev({ e: 'v', id: 'aaaaaaaa3', p: '/serie/x/' }), m(T0 + 2 * 3600e3)), 'doublon');
  assert.equal(ev({ e: 'v', id: 'x', p: '/' }), null);           // identifiant invalide
  assert.equal(ev({ e: 'v', id: 'cccccccc1', p: 'http://x' }), null); // chemin invalide
  const s = store.stats('2026-10-27', '2026-10-27', T0 + 2 * 3600e3 + 1000);
  assert.equal(s.totaux.visiteurs, 2);
  assert.equal(s.totaux.sessions, 3);
  assert.equal(s.totaux.vues, 4);
  assert.equal(Math.round(s.totaux.rebond * 3), 2);               // 2 visites sur 3 n'ont qu'une page
  assert.equal(s.totaux.dureeMoy, 20000);                           // (60 s + 0 + 0) / 3
  assert.deepEqual(s.recherches, [{ cle: 'one piece', n: 1 }]);
  assert.equal(s.introuvables[0].cle, '/vieux-lien/');
  assert.ok(!s.pages.some((p) => p.cle === '/vieux-lien/'));
  assert.deepEqual(s.canaux.map((c) => c.cle).sort(), ['Accès direct', 'Autres sites', 'Moteurs de recherche']);
  assert.equal(s.appareils.find((x) => x.cle === 'Mobile').n, 2);
  assert.equal(s.heures.find((h) => h.cle === 10).vues, 3);
  assert.equal(s.direct.visiteurs, 1);
  assert.equal(s.pages.find((p) => p.cle === '/').scroll, 80);
  // pas d'adresse IP dans la base
  assert.ok(!JSON.stringify(sql('SELECT * FROM vues')).includes('1.1.1.1'));
  assert.ok(!JSON.stringify(sql('SELECT * FROM sessions')).includes('2.2.2.2'));
  // le lendemain : nouveau sel, l'ancien est détruit, le même visiteur a une autre empreinte
  const vAvant = sql('SELECT v FROM vues WHERE id = ?', 'aaaaaaaa1')[0].v;
  await store.event(ev({ e: 'v', id: 'aaaaaaaa4', p: '/' }), m(T0 + 86400e3));
  assert.equal(sql('SELECT COUNT(*) AS n FROM sel')[0].n, 1);
  assert.notEqual(sql('SELECT v FROM vues WHERE id = ?', 'aaaaaaaa4')[0].v, vAvant);
  assert.equal(a.canal('', 'tiktok'), 'Campagnes'); assert.equal(a.canal('l.facebook.com', ''), 'Réseaux sociaux');
  assert.equal(a.parseUA(UA2).nav, 'Chrome'); assert.equal(a.parseUA(UA).os, 'iOS');

  // Worker : /api/vu passe au Durable Object, /api/stats exige la clé, /api/tableau sert la page
  const w = await import(path.join(ROOT, 'worker/index.js'));
  const seen = [];
  const env = { STATS_KEY: 'k-test', AUDIENCE: { idFromName: () => 'id', get: () => ({ fetch: async (u, init) => {
    if (String(u).includes('/event')) { seen.push(JSON.parse(init.body)); return new Response('ok'); }
    return Response.json({ totaux: {}, de: new URL(u).searchParams.get('de') });
  } }) } };
  const post = (body, ua = UA) => w.default.fetch(new Request('https://exemple.fr/api/vu', { method: 'POST', body: JSON.stringify(body), headers: { 'User-Agent': ua, 'CF-Connecting-IP': '9.9.9.9' } }), env);
  assert.equal((await post({ e: 'v', id: 'dddddddd1', p: '/' })).headers.get('X-Vu'), 'ok');
  assert.equal((await post({ e: 'v', id: 'dddddddd2', p: '/' }, 'Googlebot/2.1')).headers.get('X-Vu'), 'robot');
  assert.equal((await post({ e: 'v', id: 'z', p: '/' })).headers.get('X-Vu'), 'invalide');
  assert.equal(seen.length, 1); assert.equal(seen[0].meta.ip, '9.9.9.9');
  assert.equal((await w.default.fetch(new Request('https://exemple.fr/api/stats', { headers: { 'X-Cle': 'mauvaise' } }), env)).status, 404);
  const ok = await w.default.fetch(new Request('https://exemple.fr/api/stats?p=7', { headers: { 'X-Cle': 'k-test' } }), env);
  assert.equal(ok.status, 200); assert.match((await ok.json()).de, /^\d{4}-\d{2}-\d{2}$/);
  const tb = await w.default.fetch(new Request('https://exemple.fr/api/tableau'), env);
  assert.match(await tb.text(), /Audience Prochain Tome/); assert.match(tb.headers.get('X-Robots-Tag'), /noindex/);
  assert.deepEqual(w.periode(new URLSearchParams('de=2026-10-01&a=2026-10-05'), T0), { de: '2026-10-01', a: '2026-10-05' });
  assert.deepEqual(w.periode(new URLSearchParams('p=hier'), T0), { de: '2026-10-26', a: '2026-10-26' });
});

test('mesure d\'audience : script inclus sur toutes les pages, 404 marquée, mentions légales à jour', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'mes-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.fr' }));
  const out = path.join(tmp, 'out');
  const env = { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'n'), AUTO_DIR: path.join(tmp, 'n2'), NOW: '2026-10-12T07:00:00Z' };
  execFileSync('node', [path.join(ROOT, 'scripts/build.mjs')], { env, stdio: 'pipe' });
  const h = readFileSync(path.join(out, 'index.html'), 'utf8');
  assert.ok(h.indexOf('mesure.js') > 0 && h.indexOf('mesure.js') < h.indexOf('visite.js'), 'mesure.js avant visite.js (lecture de mc-visit)');
  assert.match(readFileSync(path.join(out, '404.html'), 'utf8'), /<body data-404>/);
  assert.ok(readFileSync(path.join(out, 'mesure.js'), 'utf8').includes('/api/vu'));
  const ml = readFileSync(path.join(out, 'mentions-legales/index.html'), 'utf8');
  assert.match(ml, /id="mesure"/); assert.match(ml, /mesure=non/);
  assert.match(readFileSync(path.join(out, 'sw.js'), 'utf8'), /\/api\//);
});

test('couvertures par ISBN : signature R2 (vecteur AWS), ISBN-10, liste des ISBN à chercher', async () => {
  const { signV4 } = await import('../scripts/r2.mjs');
  const { isbn10, targets } = await import('../scripts/couvertures-lib.mjs');
  const h = signV4({ method: 'GET', host: 'examplebucket.s3.amazonaws.com', pathname: '/test.txt', headers: { range: 'bytes=0-9' }, accessKey: 'AKIAIOSFODNN7EXAMPLE', secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY', region: 'us-east-1', amzDate: '20130524T000000Z' });
  assert.ok(h.authorization.endsWith('Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41'), 'signature AWS');
  assert.equal(isbn10('9782505128472'), '2505128472');
  assert.equal(isbn10('9791032723425'), '');
  const bnf = { series: [{ k: 'a', n: 'A', e: 'X', v: [['1', '9782505000006', 2010], ['1', '9782505000013', 2020], ['2', '9782505000020', 2021]] }] };
  const t = targets({ manga: [], bnf, skip: (i) => i === '9782505000020' });
  assert.deepEqual(t.map((x) => x.isbn), ['9782505000013'], 'une édition par tome, la plus récente, sans les ISBN écartés');
});

test('réseaux sociaux : contenu du jour, repli sur la prochaine sortie, longueurs, publication simulée', async () => {
  const { compose } = await import('../scripts/social-contenu.mjs');
  const { postBluesky, oauth1Header, postPinterest, postInstagram } = await import('../scripts/social-publier.mjs');
  const mk = (date, serie, tome, editeur) => ({ date, serie, tome, editeur, titre: '', isbn: '', statut: 'annonce', cover: '' });
  const manga = [mk('2026-11-04', 'Série é', '1', 'Kana'), mk('2026-11-04', 'Autre', '12', 'Pika'), mk('2026-11-09', 'Plus tard', '3', 'Glénat')];
  for (let i = 0; i < 30; i++) manga.push(mk('2026-11-04', `Titre très long numéro ${i} pour remplir`, '2', 'Ki-oon'));
  const site = 'https://prochaintome.fr';
  const j = compose({ kind: 'jour', today: '2026-11-04', manga, anime: { episodes: [] }, site });
  assert.equal(j.mode, 'jour'); assert.equal(j.total, 32);
  assert.ok(j.text.bluesky.length <= 300, 'Bluesky 300 caractères');
  assert.ok(j.text.x.replace(/https:\/\/\S+/, 'x'.repeat(23)).length <= 280, 'X 280 caractères, adresse comptée pour 23');
  assert.ok(j.text.instagram.includes('#manga') && j.text.pinterest.link.includes('utm_source=pinterest'));
  assert.equal(compose({ kind: 'jour', today: '2026-11-02', manga, anime: { episodes: [] }, site }), null, 'sortie dans 2 jours : pas de publication, la même vague ne se répète pas chaque jour');
  const p = compose({ kind: 'jour', today: '2026-11-03', manga, anime: { episodes: [{ airingAt: Date.parse('2026-11-03T10:00:00Z') / 1000, episode: 1 }] }, site });
  assert.equal(p.mode, 'prochain'); assert.ok(/DEMAIN/.test(p.title[0]) && p.animeLine === '' && !/anime/.test(p.text.bluesky), 'veille : « demain », sans ligne d\'anime du jour');
  assert.equal(compose({ kind: 'jour', today: '2026-12-25', manga, anime: { episodes: [] }, site }), null, 'rien à dire : pas de publication');
  assert.equal(compose({ kind: 'nouveautes', today: '2026-11-04', manga: [], anime: { episodes: [] }, site }), null);

  // Bluesky : connexion, envoi de l'image, publication avec lien cliquable (positions en octets UTF-8)
  const calls = [];
  const fake = async (url, opt) => { calls.push({ url, opt }); const u = String(url);
    const body = u.endsWith('createSession') ? { accessJwt: 'jwt', did: 'did:plc:x' } : u.endsWith('uploadBlob') ? { blob: { ref: 'b' } } : { uri: 'at://post/1' };
    return { ok: true, status: 200, text: async () => JSON.stringify(body) }; };
  const text = 'Séries é\n\nprochaintome.fr/semaine';
  await postBluesky({ text, link: { text: 'prochaintome.fr/semaine', uri: 'https://prochaintome.fr/semaine/?utm_source=bluesky' }, images: [{ buf: Buffer.from('x'), alt: 'alt', w: 1200, h: 675 }] }, { BLUESKY_HANDLE: 'a.bsky.social', BLUESKY_APP_PASSWORD: 'pw' }, fake);
  assert.deepEqual(calls.map((c) => c.url.split('/').pop()), ['com.atproto.server.createSession', 'com.atproto.repo.uploadBlob', 'com.atproto.repo.createRecord']);
  const rec = JSON.parse(calls[2].opt.body).record;
  assert.equal(Buffer.from(rec.text).slice(rec.facets[0].index.byteStart, rec.facets[0].index.byteEnd).toString(), 'prochaintome.fr/semaine');
  assert.equal(rec.embed.images.length, 1);

  // X : signature OAuth 1.0a (exemple de la documentation)
  const h = oauth1Header({ method: 'POST', url: 'https://api.twitter.com/1/statuses/update.json', query: { include_entities: 'true', status: 'Hello Ladies + Gentlemen, a signed OAuth request!' }, nonce: 'kYjzVBB8Y0ZFabxSWbWovY3uYSQ2pTgmZeNu2VS4cg', ts: 1318622958, env: { X_API_KEY: 'xvz1evFS4wEEPTGEFPHBog', X_API_SECRET: 'kAcSOqF21Fu85e7zjz7ZN2U4ZRhfV3WpwPAoE3Z7kBw', X_ACCESS_TOKEN: '370773112-GmHxMAgYyLbNEtIKZeRNFsMKPR9EyMZeS9weJAEb', X_ACCESS_SECRET: 'LswwdoUaIvS8ltyTt5jkRh4J50vUPVVHtR2YPi5kE' } });
  assert.ok(h.includes('oauth_signature="tnnArxj06cWHq44gCs1OSKk%2FjLY%3D"'), 'signature OAuth');

  // Pinterest et Instagram : bons appels, dans le bon ordre
  const c2 = [];
  const f2 = async (url, opt) => { c2.push(String(url)); return { ok: true, status: 200, text: async () => JSON.stringify({ id: '1', status_code: 'FINISHED' }) }; };
  await postPinterest({ title: 't', description: 'd', link: 'https://x', alt: 'a', url: 'https://img/x.jpg' }, { PINTEREST_TOKEN: 't', PINTEREST_BOARD_ID: 'b' }, f2);
  assert.ok(c2[0].endsWith('/pins'));
  c2.length = 0;
  await postInstagram({ caption: 'c', urls: ['https://i/1.jpg', 'https://i/2.jpg'] }, { IG_USER_ID: '9', IG_ACCESS_TOKEN: 't' }, f2, async () => {});
  assert.equal(c2.filter((u) => u.endsWith('/9/media')).length, 3, '2 vignettes + 1 carrousel');
  assert.ok(c2.at(-1).endsWith('/9/media_publish'));
  // Threads : texte seul, puis carrousel (vignettes + conteneur + publication), texte tronqué à 500 caractères
  const { postThreads, threadsReady } = await import('../scripts/social-publier.mjs');
  assert.equal(threadsReady({ THREADS_USER_ID: '1' }), false);
  assert.equal(threadsReady({ THREADS_USER_ID: '1', THREADS_ACCESS_TOKEN: 't' }), true);
  const bodies = [];
  const f3 = async (url, opt) => { c2.push(String(url)); if (opt?.body) bodies.push(String(opt.body)); return { ok: true, status: 200, text: async () => JSON.stringify({ id: '7', status: 'FINISHED' }) }; };
  c2.length = 0;
  await postThreads({ text: 'x'.repeat(900), urls: [] }, { THREADS_USER_ID: '5', THREADS_ACCESS_TOKEN: 't' }, f3, async () => {});
  assert.ok(c2[0].endsWith('/5/threads') && c2.at(-1).endsWith('/5/threads_publish'));
  assert.ok(new URLSearchParams(bodies[0]).get('text').length === 500 && new URLSearchParams(bodies[0]).get('media_type') === 'TEXT');
  c2.length = 0;
  await postThreads({ text: 'a', urls: ['https://i/1.jpg', 'https://i/2.jpg'] }, { THREADS_USER_ID: '5', THREADS_ACCESS_TOKEN: 't' }, f3, async () => {});
  assert.equal(c2.filter((u) => u.endsWith('/5/threads')).length, 3, '2 vignettes + 1 carrousel');
  assert.ok(c2.at(-1).endsWith('/5/threads_publish'));
});

test('réseaux sociaux : les sorties avec couverture passent en premier, couverture de secours acceptée', async () => {
  const { pick } = await import('../scripts/social-contenu.mjs');
  const mk = (serie, cover) => ({ date: '2026-11-04', serie, tome: '2', editeur: 'Pika', titre: '', statut: 'annonce', cover });
  const rows = [mk('A sans', ''), mk('B avec', 'https://x/b.jpg'), mk('C secours', ''), mk('D sans', '')];
  const out = pick(rows, 4, (r) => (r.serie === 'C secours' ? 'https://img/c.webp' : ''));
  assert.deepEqual(out.slice(0, 2).map((i) => i.serie), ['B avec', 'C secours']);
  assert.equal(out[1].cover, 'https://img/c.webp');
});

test('e-mail du matin : message MIME avec pièces jointes, envoi SMTP (serveur simulé)', async () => {
  const { sendMail, buildMessage } = await import('../scripts/mail.mjs');
  const net = await import('node:net');
  const msg = buildMessage({ from: 'a@x.fr', to: 'b@x.fr', subject: 'À publier : é', text: 'Bonjour é', attachments: [{ filename: 'x.jpg', type: 'image/jpeg', content: Buffer.from('IMG') }], boundary: 'B' });
  assert.ok(msg.includes('Subject: =?UTF-8?B?') && msg.includes('filename="x.jpg"') && msg.endsWith('--B--\r\n'));
  const got = [];
  const srv = net.createServer((s) => {
    let data = false, buf = '';
    s.write('220 ok\r\n');
    s.on('data', (d) => { buf += d.toString();
      while (true) {
        if (data) { if (!buf.includes('\r\n.\r\n')) return; got.push(buf); buf = ''; data = false; s.write('250 queued\r\n'); continue; }
        const i = buf.indexOf('\r\n'); if (i < 0) return;
        const line = buf.slice(0, i); buf = buf.slice(i + 2); got.push(line);
        if (/^AUTH LOGIN/.test(line)) s.write('334 VXNlcm5hbWU6\r\n'); else if (/^[A-Za-z0-9+/=]+$/.test(line) && !/^(EHLO|DATA|QUIT)/.test(line)) s.write(got.filter((g) => /^[A-Za-z0-9+/=]{4,}$/.test(g)).length >= 2 ? '235 ok\r\n' : '334 UGFzc3dvcmQ6\r\n');
        else if (line === 'DATA') { s.write('354 go\r\n'); data = true; } else if (line === 'QUIT') { s.write('221 bye\r\n'); s.end(); } else s.write('250 ok\r\n');
      } }); });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  await sendMail({ host: '127.0.0.1', port: srv.address().port, secure: false, user: 'a@x.fr', pass: 'pw', to: 'b@x.fr', subject: 'Test', text: 'Salut', attachments: [{ filename: 'i.jpg', type: 'image/jpeg', content: Buffer.from('IMG') }] });
  srv.close();
  assert.ok(got.includes('RCPT TO:<b@x.fr>') && got.some((g) => g.includes('filename="i.jpg"')), 'message reçu par le serveur');
});

test('trous de numérotation : classement, exceptions, cartes « référence en cours » et préremplissage du signalement', async () => {
  const { gapsOf, loadExceptions } = await import('../scripts/trous.mjs');
  const v = (...ns) => ns.map((n) => [String(n), `97823000${String(n).padStart(5, '0')}`, 2020]);
  const ex = { exclus: new Set(['harlequin']), exceptions: new Map([['avec-exception', new Set([3])]]) };
  assert.deepEqual(gapsOf({ k: 'a', n: 'A', e: 'Pika', v: v(1, 2, 4, 5, 6) }, [], ex).miss, [3]);
  assert.equal(gapsOf({ k: 'a', n: 'A', e: 'Pika', v: v(1, 2, 4, 5, 6) }, [], ex).kind, 'petit');
  assert.equal(gapsOf({ k: 'a', n: 'A', e: 'Pika', v: v(1, 2, 4, 5, 6) }, [3], ex), null, 'le calendrier comble le trou');
  assert.equal(gapsOf({ k: 'b', n: 'B', e: 'Pika', v: v(1, 30) }, [], ex).kind, 'gros');
  assert.equal(gapsOf({ k: 'c', n: 'C', e: 'Harlequin', v: v(1, 2, 4) }, [], ex).kind, 'bruit');
  assert.equal(gapsOf({ k: 'd', n: 'D', e: 'Pika', v: v(1, 2, 400) }, [], ex).kind, 'bruit', 'numéros de collection');
  assert.equal(gapsOf({ k: 'avec-exception', n: 'E', e: 'Pika', v: v(1, 2, 4) }, [], ex), null, 'exception déclarée');
  assert.equal(loadExceptions('/inexistant').exceptions.size, 0);

  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = { DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'a'), AUTO_DIR: path.join(tmp, 'auto'), OUT_DIR: path.join(tmp, 'dist'), NOW: '2026-10-12T07:00:00Z' };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(dirs.DATA_DIR, 'manga.csv'));
  writeFileSync(path.join(dirs.DATA_DIR, 'catalogue-bnf.json'), JSON.stringify({ series: [
    { k: 'serie-a-trou', n: 'Série à trou', e: 'Pika', v: v(1, 2, 4, 5, 6) },
    { k: 'serie-excusee', n: 'Série excusée', e: 'Pika', v: v(1, 2, 4, 5, 6) },
  ] }));
  writeFileSync(path.join(dirs.DATA_DIR, 'numerotation-ok.json'), JSON.stringify({ exceptions: { 'serie-excusee': { numeros: [3], motif: 'hors-série' } } }));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json');
  writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.test', launched: true, legal: { ...(base.legal || {}), contactEmail: 'contact@exemple.test' } }));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { env: { ...process.env, ...dirs, CONFIG_FILE: cfg }, encoding: 'utf8' });
  const rd = (f) => readFileSync(path.join(tmp, 'dist', f), 'utf8');
  const a = rd('serie/serie-a-trou/index.html');
  assert.ok(a.includes('vmiss') && a.includes('Référence en cours') && a.includes('/signaler/?p=%2Fserie%2Fserie-a-trou%2F&amp;m='), 'carte du tome 3');
  assert.ok(a.indexOf('Tome 2') < a.indexOf('Tome 3') && a.indexOf('Tome 3') < a.indexOf('Tome 4'), 'à sa place dans la liste');
  assert.ok(!rd('serie/serie-excusee/index.html').includes('vmiss'), 'exception respectée');
  assert.ok(rd('signaler/index.html').includes("get('m')"), 'le formulaire lit le tome signalé');
});

/* ---- BnF : analyse des notices UNIMARC et mise à jour du catalogue (serveur SRU simulé) */
const isbnOk = (core12) => { let s = 0; for (let i = 0; i < 12; i++) s += Number(core12[i]) * (i % 2 ? 3 : 1); return core12 + String((10 - (s % 10)) % 10); };
const notice = ({ isbn, titre, h = '', pub = 'Pika', date = '2026', ark = 'cb1' }) => `<srw:record><srw:recordData><mxc:record xmlns:mxc="info:lc/xmlns/marcxchange-v2"><mxc:controlfield tag="003">http://catalogue.bnf.fr/ark:/12148/${ark}</mxc:controlfield><mxc:datafield tag="010" ind1=" " ind2=" "><mxc:subfield code="a">${isbn.replace(/^(\d{3})(\d)(\d{3})(\d{5})(\d)$/, '$1-$2-$3-$4-$5')}</mxc:subfield></mxc:datafield><mxc:datafield tag="200" ind1="1" ind2=" "><mxc:subfield code="a">${titre}</mxc:subfield>${h ? `<mxc:subfield code="h">${h}</mxc:subfield>` : ''}</mxc:datafield><mxc:datafield tag="210" ind1=" " ind2=" "><mxc:subfield code="c">${pub}</mxc:subfield><mxc:subfield code="d">${date}</mxc:subfield></mxc:datafield></mxc:record></srw:recordData></srw:record>`;
const reponse = (notices) => `<?xml version="1.0"?><srw:searchRetrieveResponse xmlns:srw="http://www.loc.gov/zing/srw/"><srw:version>1.2</srw:version><srw:numberOfRecords>${notices.length}</srw:numberOfRecords><srw:records>${notices.join('')}</srw:records></srw:searchRetrieveResponse>`;

test('BnF SRU : analyse des notices UNIMARC (ISBN, titre, tome, éditeur, année)', async () => {
  const { parseReponse } = await import('../scripts/bnf-sru.mjs');
  const i1 = isbnOk('978230000001');
  const r = parseReponse(reponse([notice({ isbn: i1, titre: 'Série d&apos;essai', h: 'T. 7', pub: 'Ki-oon', date: '[2025]' })]));
  assert.equal(r.total, 1);
  assert.deepEqual({ ...r.notices[0] }, { ark: 'http://catalogue.bnf.fr/ark:/12148/cb1', isbn: i1, titre: "Série d'essai", tome: '7', partie: 'T. 7', editeur: 'Ki-oon', annee: 2025, collection: '' });
});

test('mise à jour du catalogue par la BnF : séries connues, nouvelles séries chez un éditeur manga, ISBN du calendrier', async () => {
  const http = await import('node:http');
  const { execFile } = await import('node:child_process');
  const iBeta = isbnOk('978230000010'), iNeuve = isbnOk('978230000011'), iMixte = isbnOk('978230000012'), iAlpha = '9782000000013';
  const srv = http.createServer((req, res) => {
    const q = new URL(req.url, 'http://x').searchParams.get('query') || '';
    let n = [];
    if (/publisher all "Kana"/.test(q)) n = [notice({ isbn: iBeta, titre: 'Série Fictive Beta', h: '2', pub: 'Kana' }), notice({ isbn: iMixte, titre: 'Inconnue chez Kana', h: '1', pub: 'Kana' })];
    else if (/publisher all "Akata"/.test(q)) n = [notice({ isbn: iNeuve, titre: 'Série Neuve', h: '1', pub: 'Akata' })];
    else if (q.includes(`bib.isbn all "${iAlpha}"`)) n = [notice({ isbn: iAlpha, titre: 'Série Fictive Alpha', h: '5', pub: 'Glénat' })];
    res.setHeader('content-type', 'application/xml'); res.end(reponse(n));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  writeFileSync(path.join(data, 'catalogue-bnf.json'), JSON.stringify({ series: Array.from({ length: 15 }, (_, i) => ({ k: `akata-${i}`, n: `Akata ${i}`, e: 'Akata', v: [['1', isbnOk(`97823100${String(i).padStart(4, '0')}`), 2020]] })) }));
  const env = { ...process.env, DATA_DIR: data, BNF_SRU_URL: `http://127.0.0.1:${srv.address().port}/SRU`, BNF_PAUSE: '0', NOW: '2026-10-12T07:00:00Z' };
  const run = (...a) => new Promise((res, rej) => execFile(process.execPath, [path.join(ROOT, 'scripts/bnf-maj.mjs'), ...a], { env }, (e, so, se) => (e ? rej(new Error(se || so)) : res(so))));
  const dry = await run('--dry-run');
  assert.ok(dry.includes('Essai à blanc') && !existsSync(path.join(data, 'catalogue-ajouts.json')), 'essai à blanc : rien d\'écrit');
  await run();
  const aj = JSON.parse(readFileSync(path.join(data, 'catalogue-ajouts.json'), 'utf8')).ajouts;
  assert.ok(aj.some((a) => a.isbn === iBeta && a.k === 'serie-fictive-beta' && a.t === '2' && a.statut === 'ok'), 'tome d\'une série du calendrier');
  assert.ok(aj.some((a) => a.isbn === iNeuve && a.k === 'serie-neuve' && a.e === 'Akata'), 'nouvelle série chez un éditeur de manga');
  assert.ok(!aj.some((a) => a.isbn === iMixte), 'série inconnue chez un éditeur mixte : ignorée');
  assert.ok(aj.some((a) => a.isbn === iAlpha && a.k === 'serie-fictive-alpha' && a.t === '5'), 'ISBN du calendrier retrouvé par ISBN');
  assert.match(readFileSync(path.join(data, 'bnf-maj.json'), 'utf8'), /20261012/);
  // le catalogue lu par le site intègre les ajouts, sans doublon
  const { loadBnf } = await import('../scripts/catalogue-bnf.mjs');
  const b = loadBnf(data);
  assert.ok(b.byK.get('serie-neuve').v.some((v) => v[1] === iNeuve) && b.byIsbn.has(iAlpha) && b.series.length === 15 + 3);
  await run();
  assert.equal(JSON.parse(readFileSync(path.join(data, 'catalogue-ajouts.json'), 'utf8')).ajouts.length, aj.length, 'relancer n\'ajoute rien');
  srv.close();
});

test('trous de numérotation : la BnF comble directement, Google Books propose « à valider » jusqu\'à acceptation', async () => {
  const http = await import('node:http');
  const { execFile } = await import('node:child_process');
  const iBnf = isbnOk('978230000020'), iGoogle = isbnOk('978230000021'), iMauvais = isbnOk('978230000022');
  const srv = http.createServer((req, res) => {
    const u = new URL(req.url, 'http://x');
    if (u.pathname === '/books') {
      const q = u.searchParams.get('query') || u.searchParams.get('q') || '';
      const items = q.includes('Série Deux') ? [
        { volumeInfo: { title: 'Série Deux 3', publisher: 'Pika Édition', publishedDate: '2022-05-01', industryIdentifiers: [{ type: 'ISBN_13', identifier: iGoogle }] } },
        { volumeInfo: { title: 'Série Deux 3', publisher: 'Autre maison', industryIdentifiers: [{ type: 'ISBN_13', identifier: iMauvais }] } },
      ] : [];
      res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ items })); return;
    }
    const q = u.searchParams.get('query') || '';
    const n = /Série Un/.test(q) ? [notice({ isbn: iBnf, titre: 'Série Un', h: '3', pub: 'Pika', date: '2021' }), notice({ isbn: iMauvais, titre: 'Série Un spin-off', h: '3', pub: 'Pika' })] : [];
    res.setHeader('content-type', 'application/xml'); res.end(reponse(n));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const v = (pre, ...ns) => ns.map((n) => [String(n), isbnOk(`${pre}${String(n).padStart(4, '0')}`), 2020]);
  writeFileSync(path.join(data, 'catalogue-bnf.json'), JSON.stringify({ series: [
    { k: 'serie-un', n: 'Série Un', e: 'Pika', v: v('97823100', 1, 2, 4, 5, 6) },
    { k: 'serie-deux', n: 'Série Deux', e: 'Pika', v: v('97823200', 1, 2, 4, 5, 6) },
  ] }));
  const env = { ...process.env, DATA_DIR: data, BNF_SRU_URL: `${base}/SRU`, GOOGLE_BOOKS_URL: `${base}/books`, BNF_PAUSE: '0', NOW: '2026-10-12T07:00:00Z' };
  const run = (...a) => new Promise((res, rej) => execFile(process.execPath, [path.join(ROOT, 'scripts/trous-combler.mjs'), ...a], { env }, (e, so, se) => (e ? rej(new Error(se || so)) : res(so))));
  await run();
  const { loadBnf } = await import('../scripts/catalogue-bnf.mjs');
  const aj = JSON.parse(readFileSync(path.join(data, 'catalogue-ajouts.json'), 'utf8')).ajouts;
  assert.ok(aj.some((a) => a.isbn === iBnf && a.t === '3' && a.src === 'bnf' && a.statut === 'ok'), 'tome 3 retrouvé à la BnF');
  assert.ok(!aj.some((a) => a.isbn === iMauvais), 'titre différent ou autre éditeur : refusé');
  assert.ok(aj.some((a) => a.isbn === iGoogle && a.src === 'google' && a.statut === 'a-valider'), 'proposition Google à valider');
  let b = loadBnf(data);
  assert.ok(b.byIsbn.has(iBnf) && !b.byIsbn.has(iGoogle), 'seul l\'ajout BnF entre sur le site');
  await run(); // 60 jours de repos : rien de nouveau
  assert.equal(JSON.parse(readFileSync(path.join(data, 'catalogue-ajouts.json'), 'utf8')).ajouts.length, aj.length);
  await run('--accepter');
  b = loadBnf(data);
  assert.ok(b.byIsbn.has(iGoogle), 'accepté : entre sur le site');
  srv.close();
});

test('planification Cloudflare : un seul des deux créneaux de minuit lance la reconstruction, appel GitHub, essai protégé', async () => {
  const { aLancer, declencher, heureParis } = await import('../scripts/../worker/planification.js');
  const w = await import(path.join(ROOT, 'worker/index.js'));
  // heure d'hiver : 23 h UTC = minuit à Paris ; heure d'été : 22 h UTC = minuit à Paris
  assert.equal(heureParis(new Date('2026-11-11T23:05:00Z')), 0);
  assert.deepEqual(aLancer('5 22,23 * * *', new Date('2026-11-11T23:05:00Z')), ['deploy.yml']);
  assert.deepEqual(aLancer('5 22,23 * * *', new Date('2026-11-11T22:05:00Z')), [], 'hiver : 22 h UTC = 23 h à Paris, pas encore minuit');
  assert.deepEqual(aLancer('5 22,23 * * *', new Date('2026-07-11T22:05:00Z')), ['deploy.yml'], 'été : 22 h UTC = minuit à Paris');
  assert.deepEqual(aLancer('5 22,23 * * *', new Date('2026-07-11T23:05:00Z')), [], 'été : 23 h UTC = 1 h à Paris');
  assert.deepEqual(aLancer('12 6 * * *', new Date('2026-11-11T06:12:00Z')), ['social.yml']);
  assert.deepEqual(aLancer('0 0 * * *', new Date()), [], 'créneau inconnu : rien');
  const calls = [];
  const fake = async (url, opt) => { calls.push({ url: String(url), opt }); return new Response(null, { status: 204 }); };
  const r = await declencher({ cron: '5 22,23 * * *', scheduledTime: Date.parse('2026-11-11T23:05:00Z') }, { GITHUB_TOKEN: 'jeton-test' }, fake);
  assert.deepEqual(r.map((x) => x.workflow), ['deploy.yml']);
  assert.ok(calls[0].url.endsWith('/actions/workflows/deploy.yml/dispatches') && calls[0].opt.headers.Authorization === 'Bearer jeton-test' && JSON.parse(calls[0].opt.body).ref === 'main');
  calls.length = 0;
  await declencher({ cron: '12 6 * * *', scheduledTime: Date.parse('2026-11-11T06:12:00Z') }, { GITHUB_TOKEN: 'jeton-test' }, fake);
  assert.deepEqual(JSON.parse(calls[0].opt.body), { ref: 'main', inputs: { dry_run: 'false' } }, 'la publication du matin doit partir en vrai, pas en essai à blanc');
  await assert.rejects(() => declencher({ cron: '12 6 * * *', scheduledTime: Date.now() }, { GITHUB_TOKEN: 'x' }, async () => new Response('refus', { status: 403 })), /403/);
  await assert.rejects(() => declencher({ cron: '12 6 * * *', scheduledTime: Date.now() }, {}, fake), /GITHUB_TOKEN/);
  // essai manuel : protégé par STATS_KEY
  const env = { STATS_KEY: 'cle-secrete-123', GITHUB_TOKEN: 'jeton-test' };
  assert.equal((await w.default.fetch(new Request('https://x.test/api/planification?cle=mauvaise'), env, { waitUntil() {} })).status, 404);
  const prev = globalThis.fetch; globalThis.fetch = fake;
  try { const ok = await w.default.fetch(new Request('https://x.test/api/planification?cle=cle-secrete-123'), env, { waitUntil() {} }); assert.equal(ok.status, 200); assert.equal((await ok.json()).ok, true); } finally { globalThis.fetch = prev; }
  // le Worker expose bien un gestionnaire de déclencheur horaire
  assert.equal(typeof w.default.scheduled, 'function');
});

test('Cultura : lien Awin du site, adresse de recherche encodée', () => {
  const cfg = JSON.parse(readFileSync(new URL('../site.config.json', import.meta.url), 'utf8'));
  const c = sf(cfg).find((x) => x.id === 'cultura');
  assert.ok(c && c.sponsored);
  const u = bu(c, '9782413094630');
  assert.equal(u, 'https://www.awin1.com/cread.php?awinmid=113876&awinaffid=3130835&ued=' + encodeURIComponent('https://www.cultura.com/search/results?search_query=9782413094630'));
  const b = sf(cfg).find((x) => x.id === 'bdfugue');
  assert.ok(b && b.sponsored, 'BDfugue activé avec son lien Effinity');
  assert.equal(bu(b, '9782413094630'), 'https://track.effiliation.com/servlet/effi.redir?id_compteur=23333412&url=' + encodeURIComponent('https://www.bdfugue.com/catalogsearch/result/?q=9782413094630'));
});

test('flux Cultura : lecture du CSV, liens directs et repli', async () => {
  const { lireFlux, lignesCsv } = await import('../scripts/cultura-flux.mjs');
  const csv = 'aw_deep_link,product_name,merchant_product_id,description,isbn\n'
    + 'https://www.awin1.com/pclick.php?p=111111&a=3130835&m=113876,"Tome, 1 ""x""",9782413094630,"ligne 1\nligne 2",\n'
    + 'https://www.awin1.com/pclick.php?p=222222&a=3130835&m=113876,Autre,9782413094631,x,\n'
    + 'https://evil.example/?p=333333&a=1&m=2,Piège,9782344000001,x,\n'
    + 'https://www.awin1.com/pclick.php?p=444444&a=3130835&m=113876,Hors site,9780000000002,x,\n';
  assert.equal([...lignesCsv(csv)].length, 5);
  const voulus = new Set(['9782413094630', '9782344000001']);
  const r = lireFlux(csv, voulus);
  assert.deepEqual(r.liens, { 9782413094630: '111111' });
  assert.equal(r.base, 'https://www.awin1.com/pclick.php?a=3130835&m=113876&p=');
  assert.throws(() => lireFlux('a,b\n1,2\n', voulus));
});

test('Cultura : lien direct si connu, sinon recherche ; fichier mal formé ignoré', async () => {
  const { directFrom } = await import('../scripts/shops.mjs');
  const cfg = { shops: { cultura: { affiliate: 'https://www.awin1.com/cread.php?awinmid=1&awinaffid=2&ued={urlenc}' } } };
  const c = sf(cfg).find((x) => x.id === 'cultura');
  const d = directFrom({ base: 'https://www.awin1.com/pclick.php?a=2&m=1&p=', liens: { 9782413094630: '111111' } });
  assert.equal(bu({ ...c, direct: d }, '9782413094630'), 'https://www.awin1.com/pclick.php?a=2&m=1&p=111111');
  assert.ok(bu({ ...c, direct: d }, '9782413094631').startsWith('https://www.awin1.com/cread.php?'));
  assert.equal(directFrom({ base: 'https://evil.example/?p=', liens: {} }), null);
  assert.equal(directFrom(null), null);
  assert.equal(bu({ ...c, direct: { base: d.base, liens: { 9782413094630: '1"><b' } } }, '9782413094630').startsWith('https://www.awin1.com/cread.php?'), true);
});

test('flux Cultura : trous, tomes suivants, images manquantes', async () => {
  const { produitsFlux, completerCatalogue, imagesManquantes } = await import('../scripts/cultura-flux.mjs');
  const { loadExceptions } = await import('../scripts/trous.mjs');
  const cle = (d) => d + String((10 - (d.split('').reduce((t, c, i) => t + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
  const I = (n) => cle(`97823440${String(n).padStart(4, '0')}`); // ISBN valides, même préfixe éditeur
  const ligne = (id, nom, p, img = '') => `https://www.awin1.com/pclick.php?p=${p}&a=1&m=2,"${nom}",${id},${img},\n`;
  const csv = 'aw_deep_link,product_name,merchant_product_id,merchant_image_url,isbn\n'
    + ligne(I(10), 'Ma série Tome 1', 101) + ligne(I(34), 'Ma série Tome 3', 103, 'https://cdn.cultura.com/media/pim/TITELIVE/3.jpg')
    + ligne(I(41), 'Ma série Tome 4', 104) + ligne(I(58), 'Ma série Tome 5', 105) + ligne(I(65), 'Ma série Tome 6', 106) + ligne(I(72), 'Ma série Tome 7', 107)
    + ligne(I(89), 'Ma série Tome 2', 102) + ligne(cle('979109999999'), 'Ma série Tome 2', 202) // même titre, autre éditeur : écarté (préfixe)
    + ligne(I(96), 'Ma série - édition prestige', 108);
  const pr = produitsFlux(csv);
  assert.equal(pr.length, 9);
  const bnf = { series: [{ k: 'ma-serie', n: 'Ma série', e: 'Glénat', v: [['1', I(10), 2020], ['5', I(58), 2021]] }] };
  bnf.byK = new Map(bnf.series.map((s) => [s.k, s]));
  bnf.byIsbn = new Map(bnf.series.flatMap((s) => s.v.map((v) => [v[1], s])));
  const r = completerCatalogue(pr, bnf, loadExceptions(''), bnf.byIsbn.keys());
  assert.deepEqual(r.map((a) => `${a.t}:${a.motif}`).sort(), ['2:trou', '3:trou', '4:trou', '6:suite', '7:suite']);
  assert.ok(r.every((a) => a.statut === 'ok' && a.src === 'cultura' && a.e === 'Glénat'));
  assert.ok(!r.some((a) => a.isbn === cle('979109999999')));
  const im = imagesManquantes(pr, new Set([I(34), I(10)]), new Set([I(10)]));
  assert.deepEqual(im, { [I(34)]: 'TITELIVE/3.jpg' });
});

test('contenu adulte : règles, liste manuelle, faux positifs conservés', async () => {
  const { chargerAdulte, estAdulte, analyserTexte } = await import('../scripts/adulte.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'adulte-'));
  writeFileSync(path.join(dir, 'contenu-adulte.json'), JSON.stringify({ editeurs: ['Label Rouge'], series: { 'ma-serie-osee': 'confirmé' }, isbn: ['9782344000010'], conserver: { 'sex-pistols': 'groupe de rock', 'hot-manga-sage': 'ok' } }));
  writeFileSync(path.join(dir, 'contenu-adulte-auto.json'), JSON.stringify({ series: { 'detectee-auto': { motif: 'description : hentai' } } }));
  const c = chargerAdulte(dir);
  assert.equal(estAdulte(c, { editeur: 'Hot manga', serie: 'Autre' }), true);        // label adulte intégré
  assert.equal(estAdulte(c, { editeur: 'HOT MANGA', serie: 'Autre' }), true);
  assert.equal(estAdulte(c, { editeur: 'Label Rouge', serie: 'Autre' }), true);      // label ajouté à la main
  assert.equal(estAdulte(c, { editeur: 'Kana', serie: 'Ma série osée' }), true);     // série confirmée (adresse déduite du nom)
  assert.equal(estAdulte(c, { editeur: 'Kana', slug: 'detectee-auto' }), true);      // détectée automatiquement
  assert.equal(estAdulte(c, { editeur: 'Kana', serie: 'Incitant porno' }), true);    // titre explicite
  assert.equal(estAdulte(c, { editeur: 'Kana', serie: 'Sex Pistols' }), false);      // faux positif conservé
  assert.equal(estAdulte(c, { editeur: 'Hot manga', slug: 'hot-manga-sage' }), false);
  assert.equal(estAdulte(c, { editeur: 'Kana', serie: 'Naruto', isbn: '9782344000010' }), true);
  assert.equal(estAdulte(c, { editeur: 'Kana', serie: 'Naruto', isbn: '9782344000027' }), false);
  assert.equal(estAdulte(c, { editeur: 'Pika', serie: 'Essex' }), false);             // « sex » dans un mot : pas de faux positif
  assert.equal(analyserTexte('Titre', 'Un hentai doux et assumé').exclure, 'description : hentai');
  assert.deepEqual(analyserTexte('Titre', 'Des scènes de sexe, un public adulte').revoir.sort(), ['explicite', 'xxx']);
  assert.equal(analyserTexte('Naruto', 'Un ninja pénètre dans le village').exclure, '');
});

test('contenu adulte : retiré du calendrier, du catalogue et des couvertures à purger', async () => {
  const { loadBnf } = await import('../scripts/catalogue-bnf.mjs');
  const { loadAllManga } = await import('../scripts/lib.mjs');
  const { clesAPurger } = await import('../scripts/adulte-purge.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'adulte2-'));
  const cle = (d) => d + String((10 - (d.split('').reduce((t, ch, i) => t + Number(ch) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
  const A = cle('978234400001'), B = cle('978234400002'), C = cle('978234400003');
  writeFileSync(path.join(dir, 'catalogue-bnf.json'), JSON.stringify({ series: [
    { k: 'gentille', n: 'Gentille', e: 'Kana', v: [['1', A, 2020]] },
    { k: 'osee', n: 'Osée', e: 'Hot manga', v: [['1', B, 2020]] },
    { k: 'mixte', n: 'Mixte', e: 'Kana', v: [['1', C, 2020]] }] }));
  writeFileSync(path.join(dir, 'contenu-adulte.json'), JSON.stringify({ isbn: [C] }));
  writeFileSync(path.join(dir, 'manga.csv'), 'Date de sortie,Éditeur,Série,Tome,Titre du tome (facultatif),ISBN-13,Prix (€),Statut,Source officielle (lien),Vérifié le,Notes\n2026-12-01,Kana,Gentille,2,,,7,A paraître,,,\n2026-12-01,Hot manga,Osée,3,,,7,A paraître,,,\n2026-12-01,Kana,Porno au boulot,1,,,7,A paraître,,,\n');
  assert.deepEqual(loadAllManga(dir).map((r) => r.serie), ['Gentille']);
  const b = loadBnf(dir);
  assert.deepEqual(b.series.map((s) => s.k), ['gentille', 'mixte']);
  assert.deepEqual(b.byK.get('mixte').v, []);                       // le tome adulte d'une série ordinaire est retiré
  assert.equal(loadBnf(dir, { tout: true }).series.length, 3);
  assert.deepEqual(clesAPurger(dir), [`isbn/${B}.webp`, `isbn/${C}.webp`, 'series/osee.webp'].sort());
});

test('contrôle des couvertures : décision stricte à partir des scores du modèle', async () => {
  const { decider, aControler } = await import('../scripts/adulte-images.mjs');
  const bnf = { series: [
    { k: 'a', n: 'A', e: 'X', v: [['1', '9782344000010', 0], ['2', '9782344000027', 0], ['3', '9782344000034', 0]] },
    { k: 'b', n: 'B', e: 'X', v: [['1', '9782344000041', 0], ['2', '9782344000058', 0]] },
    { k: 'c', n: 'C', e: 'X', v: [['1', '9782344000072', 0], ['2', '9782344000089', 0]] },
    { k: 'd', n: 'D', e: 'X', v: [['1', '9782344000102', 0]] },
    { k: 'e', n: 'E', e: 'X', v: [['1', '9782344000119', 0]] }] };
  const vus = {
    'series/a': [0.97, 0.02],                                  // couverture de série : retirée
    'isbn/9782344000041': [0.9, 0],                            // b : un seul tome au-dessus du seuil (0,85) suffit
    'isbn/9782344000072': [0.84, 0.9],                         // c : r15 élevé mais r18 sous le seuil : gardée
    'series/d': [0.99, 0], 'cal/f/3': [0.9, 0], 'cal/e/1': [0.1, 0.1],
  };
  const d = decider(vus, bnf, new Set(['d']));                  // d est dans « conserver »
  assert.deepEqual(Object.keys(d.series).sort(), ['a', 'b', 'f']);  // f : couverture du calendrier, série hors catalogue
  assert.ok(d.series.a.motif.includes('0.97') && d.series.b.motif.includes('9782344000041'));
  const cal = [{ slug: 'z', tome: '2', cover: 'https://editeur.example/z2.jpg' }, { slug: 'e', tome: '1', cover: 'https://editeur.example/e1.jpg' }];
  const liste = aControler({ 'series/a': [0, 0], 'cal/e/1': [0.1, 0] }, bnf, new Set(['9782344000010']), 10, cal).map((x) => x.cle);
  assert.equal(liste[0], 'cal/z/2');                           // calendrier d'abord ; ce qui est déjà vu est ignoré
  assert.ok(!liste.includes('cal/e/1') && !liste.includes('series/a'));
  assert.ok(liste.includes('isbn/9782344000010') && !liste.includes('isbn/9782344000027'));  // tomes : seulement ceux dont la couverture est dans R2
});

test('contrôle des couvertures : les séries retirées par image disparaissent du catalogue', async () => {
  const { loadBnf } = await import('../scripts/catalogue-bnf.mjs');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'adulte3-'));
  writeFileSync(path.join(dir, 'catalogue-bnf.json'), JSON.stringify({ series: [{ k: 'x', n: 'X', e: 'Kana', v: [['1', '9782344000010', 2020]] }, { k: 'y', n: 'Y', e: 'Kana', v: [['1', '9782344000027', 2020]] }] }));
  writeFileSync(path.join(dir, 'contenu-adulte-images.json'), JSON.stringify({ series: { x: { motif: 'image' } } }));
  assert.deepEqual(loadBnf(dir).series.map((s) => s.k), ['y']);
});

test('fiche de tome : cartes du carrousel cliquables, script publié, numéro mis en avant', () => {
  const js = readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'fiche-tome.js'), 'utf8');
  assert.match(js, /tome=\(\\d\{1,4\}\)/);
  assert.doesNotMatch(js, /innerHTML/); // rien n'est injecté en HTML : seulement du texte et des nœuds copiés
  const b = readFileSync(path.join(import.meta.dirname, '..', 'scripts', 'build.mjs'), 'utf8');
  assert.match(b, /\?tome=\$\{tn\}#tome/);
  assert.match(b, /<h1>\$\{h1\}<\/h1>/); // refonte : la réponse (tome et date) est le titre de la fiche
  assert.match(b, /'fiche-tome\.js'/);
});

test('Bluesky : nouvel essai après une erreur 5xx passagère, pas après une erreur 4xx', async () => {
  const { avecReessai } = await import('../scripts/social-publier.mjs');
  let n = 0;
  const r = await avecReessai(async () => new Response('x', { status: ++n < 3 ? 502 : 200 }), async () => {});
  assert.equal(r.status, 200); assert.equal(n, 3);
  n = 0;
  const r2 = await avecReessai(async () => { n++; return new Response('x', { status: 400 }); }, async () => {});
  assert.equal(r2.status, 400); assert.equal(n, 1);
  n = 0;
  const r3 = await avecReessai(async () => { n++; return new Response('x', { status: 502 }); }, async () => {});
  assert.equal(r3.status, 502); assert.equal(n, 3, 'abandon après 3 essais');
});

test('SEO et IA : accueil orienté requêtes, FAQ, robots IA, llms.txt, sorties.json, à propos', () => {
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  const dirs = { DATA_DIR: path.join(tmp, 'data'), ARTICLES_DIR: path.join(tmp, 'a'), AUTO_DIR: path.join(tmp, 'auto'), OUT_DIR: path.join(tmp, 'dist'), NOW: '2026-10-12T07:00:00Z' };
  mkdirSync(dirs.DATA_DIR); mkdirSync(dirs.ARTICLES_DIR);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(dirs.DATA_DIR, 'manga.csv'));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json');
  writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.test', launched: true }));
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { env: { ...process.env, ...dirs, CONFIG_FILE: cfg }, encoding: 'utf8' });
  const rd = (f) => readFileSync(path.join(tmp, 'dist', f), 'utf8');
  const home = rd('index.html');
  assert.match(home, /<title>[^<]*prochain tome[^<]*<\/title>/i);
  assert.ok(home.includes('Prochaine sortie manga en France :') && home.includes('FAQPage') && home.includes('Questions fréquentes'));
  assert.match(rd('robots.txt'), /User-agent: GPTBot\nAllow: \//);
  assert.match(rd('robots.txt'), /User-agent: ClaudeBot\nAllow: \//);
  assert.ok(rd('llms.txt').startsWith('# ') && rd('llms.txt').includes('/sorties.json'));
  const j = JSON.parse(rd('sorties.json'));
  assert.ok(Array.isArray(j.sorties) && j.sorties.every((x) => x.serie && x.date && ['confirme', 'estime'].includes(x.statut) && x.page.startsWith('https://exemple.test/serie/')));
  assert.ok(rd('a-propos/index.html').includes('Confirmée ou estimée') && rd('sitemap.xml').includes('/a-propos/'));
  assert.ok(rd('manga/index.html').includes('Manga à paraître') && !existsSync(path.join(dirs.OUT_DIR, 'anime/index.html')));
});

test('catalogue BDfugue (Effinity) : lecture du CSV, liens directs et repli', async () => {
  const { produitsEffinity, liensEffinity } = await import('../scripts/effinity-flux.mjs');
  const { directFrom, buyUrl, shopsFrom } = await import('../scripts/shops.mjs');
  const cle = (d12) => d12 + String((10 - ([...d12].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
  const isbn = cle('978250513379');
  const lien = (slug) => `https://track.effiliation.com/servlet/effi.redir?id_compteur=23333413&url=${encodeURIComponent(`https://www.bdfugue.com/${slug}?ref=95&utm_source=effinity`)}`;
  const csv = `"brand";"description";"gtin";"image_link";"link";"title"\n"Kana";"Un <b>héros</b>.";"${isbn}";"https://www.bdfugue.com/media/catalog/product/9/7/x_1_75.jpg";"${lien('kagurabachi-tome-3')}";"Kagurabachi tome 3"\n"Kana";"";"${isbn}";"https://exemple.evil/x.jpg";"https://evil.test/redir?url=https%3A%2F%2Fwww.bdfugue.com%2Fx";"Faux lien"\n`;
  const p = produitsEffinity(csv);
  assert.equal(p.length, 1, 'le lien étranger est ignoré');
  assert.deepEqual([p[0].serie, p[0].tome, p[0].slug, p[0].img], ['kagurabachi', '3', 'kagurabachi-tome-3', '9/7/x_1_75.jpg']);
  const { base, suffix, liens } = liensEffinity(p, new Set([isbn]));
  const direct = directFrom({ base, site: 'https://www.bdfugue.com/', suffix, liens });
  assert.ok(direct);
  const shop = { ...shopsFrom({ shops: { bdfugue: { affiliate: 'https://track.effiliation.com/servlet/effi.redir?id_compteur=23333412&url={urlenc}' } } }).find((x) => x.id === 'bdfugue'), direct };
  assert.equal(buyUrl(shop, isbn), `${base}${encodeURIComponent(`https://www.bdfugue.com/kagurabachi-tome-3${suffix}`)}`, 'lien direct vers la fiche');
  const autre = cle('978250513380');
  assert.ok(buyUrl(shop, autre).startsWith('https://track.effiliation.com/servlet/effi.redir?id_compteur=23333412&url=https%3A%2F%2Fwww.bdfugue.com%2Fcatalogsearch'), 'sans lien direct : recherche, avec le lien d\'affiliation');
  assert.equal(directFrom({ base: 'https://evil.test/?url=', site: 'https://www.bdfugue.com/', liens: {} }), null, 'base inconnue refusée');
});

test('BDfugue : résumés du catalogue pour les grandes séries', async () => {
  const { resumesCatalogue } = await import('../scripts/effinity-flux.mjs');
  const long = 'Rentaro cherche l\'amour véritable.Le dieu de l\'amour lui prédit cent rencontres. ? Mais il ne peut pas toutes les aimer, sinon elles mourront dans la souffrance, alors que faire ? '.repeat(6);
  const bnf = { series: [
    { k: 'serie-longue', n: 'Série longue', v: Array.from({ length: 12 }, (_, i) => [String(i + 1), `97825051${String(i).padStart(5, '0')}`, 2020]) },
    { k: 'serie-courte', n: 'Série courte', v: [['1', '9782505000003', 2020]] },
  ] };
  const prod = (serie, tome, desc) => ({ serie: serie.toLowerCase().replace('é', 'e'), tome, desc, isbn: '9782505000003' });
  const r = resumesCatalogue([prod('Série longue', '2', 'x'.repeat(100)), prod('Série longue', '1', long), prod('Série courte', '1', long)], bnf, 10);
  assert.deepEqual(Object.keys(r), ['serie-longue'], 'seules les grandes séries, avec un résumé');
  assert.equal(r['serie-longue'].n, 1, 'résumé du tome 1');
  assert.ok(r['serie-longue'].t.length <= 700 && !/\\.Le /.test(r['serie-longue'].t) && !/\\. \\? /.test(r['serie-longue'].t), 'texte nettoyé et tronqué');
  const b = readFileSync(path.join(ROOT, 'scripts/build.mjs'), 'utf8');
  assert.ok(!/bdfugue-achetez/.test(b));
  assert.match(b, /resumeCat\(c\.k\)/);
});

test('résumés IA : contrôle du texte (noms propres, copie, bavardage), sélection et affichage', async () => {
  const { valider, empreinte } = await import('../scripts/resumes-ia-lib.mjs');
  const { aTraiter } = await import('../scripts/resumes-ia.mjs');
  const src = "Pendant ses années collèges, le pauvre Rentaro a essuyé cent râteaux amoureux. Au lycée, un dieu de l'amour lui prédit qu'il rencontrera cent filles qui lui sont destinées. Cependant, si il ne leur rend pas leur amour, elles mourront dans la souffrance.";
  const bon = "Après cent échecs sentimentaux au collège, Rentaro espère trouver enfin l'amour au lycée. Un dieu de l'amour lui annonce qu'il croisera cent filles faites pour lui, mais qu'elles mourront s'il ne répond pas à leurs sentiments.";
  assert.equal(valider(bon, src, '').ok, true);
  assert.match(valider(bon.replace('Rentaro', 'Kenji'), src, '').motif, /absent/, 'nom inventé');
  assert.match(valider(bon.replace('cent échecs', '32 échecs'), src, '').motif, /absent/, 'chiffre inventé');
  assert.equal(valider(`Voici le résumé : ${bon}`, src, '').motif, 'bavardage');
  assert.equal(valider(src, src, '').motif, 'copie de la source');
  assert.equal(valider('Trop court.', src, '').ok, false);
  assert.equal(valider(`${bon} Voir https://exemple.test`, src, '').motif, 'lien');
  // sélection : séries longues d'abord, rien si le texte IA correspond déjà au résumé de l'éditeur
  const bnf = { series: [{ k: 'a', n: 'A', e: 'Kana', v: [1, 2, 3] }, { k: 'b', n: 'B', e: 'Pika', v: [1, 2] }, { k: 'c', n: 'C', e: 'Pika', v: [1] }] };
  const resumes = { a: { t: 'texte a', n: 1 }, b: { t: 'texte b', n: 1 } };
  const ia = { a: { t: 'x', h: empreinte('texte a') } };
  assert.deepEqual(aTraiter({ bnf, resumes, ia, adapt: {} }).map((x) => x.k), ['b'], 'a est déjà fait, c n\'a pas de résumé');
  assert.deepEqual(aTraiter({ bnf, resumes, ia: {}, adapt: {} }, 1).map((x) => x.k), ['a'], 'les plus longues séries d\'abord, limite respectée');
  assert.deepEqual(aTraiter({ bnf, resumes: { a: { t: 'texte a modifié', n: 1 } }, ia, adapt: {} }).map((x) => x.k), ['a'], 'résumé de l\'éditeur changé : à refaire');
  // garde-fou : déjà essayée 2 fois pour ce résumé -> plus proposée ; 1 essai -> retentée ; résumé de l'éditeur modifié -> compteur remis à zéro
  const essais = { b: [empreinte('texte b'), 2, 'copie de la source'], a: [empreinte('texte a'), 1, 'absent'] };
  assert.deepEqual(aTraiter({ bnf, resumes, ia: {}, adapt: {}, essais }).map((x) => x.k), ['a'], 'b abandonnée, a retentée une fois');
  assert.deepEqual(aTraiter({ bnf, resumes: { ...resumes, b: { t: 'texte b modifié', n: 1 } }, ia: {}, adapt: {}, essais }).map((x) => x.k), ['a', 'b'], 'b modifiée : à refaire');
});

test('séries exclues à la main (data/series-exclues.json) : retirées comme le contenu adulte, « conserver » l\'emporte', async () => {
  const { chargerAdulte, estAdulte } = await import('../scripts/adulte.mjs');
  const tmp = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'mc-'));
  writeFileSync(path.join(tmp, 'series-exclues.json'), JSON.stringify({ series: { 'sans-image': 'sans couverture', 'gardee': 'x' } }));
  writeFileSync(path.join(tmp, 'contenu-adulte.json'), JSON.stringify({ conserver: { gardee: 'ok' } }));
  const cfg = chargerAdulte(tmp);
  assert.equal(estAdulte(cfg, { slug: 'sans-image' }), true);
  assert.equal(estAdulte(cfg, { slug: 'gardee' }), false);
  assert.equal(estAdulte(cfg, { slug: 'autre' }), false);
});

test('Ludum : flux, liens directs, bouton réservé aux tomes disponibles et activé seulement avec un numéro d\'affilié', async () => {
  const { produitsLudum, liensLudum } = await import('../scripts/ludum-flux.mjs');
  const { directFrom, buyUrl, shopsFrom, hasLink } = await import('../scripts/shops.mjs');
  const cle = (d12) => d12 + String((10 - ([...d12].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
  const a = cle('978272341216'), b = cle('978272341395'), c = cle('978272341477'), d = cle('978272341478');
  const csv = [
    'ean13,id_produit,nom,serie,numero_tome,editeur,date_publication,etat,url_produit,url_image,prix_vente_ttc,date_precommande,"Date MAJ"',
    `${a},1,"Akira - Tome 1","Série Akira",1,Glénat,1990-12-14,"sur commande",https://www.ludum.fr/mangas/akira-tome-1-1,https://images.centprod.com/302/abc-cover-full.jpg,15.50,,`,
    `${b},2,"Akira - Tome 2 - Édition couleur","Série Akira",2,Glénat,1991-05-21,"en stock",https://www.ludum.fr/mangas/akira-tome-2-2,,15.50,,`,
    `${c},3,"Akira - Tome 3","Série Akira",3,Glénat,1991-09-26,rupture,https://www.ludum.fr/mangas/akira-tome-3-3,https://images.centprod.com/302/def.jpg,15.50,,`,
    `${d},4,"Piège","",,Glénat,1991-09-26,"en stock",https://evil.test/mangas/piege,https://evil.test/x.jpg,15.50,,`,
  ].join('\n');
  const p = produitsLudum(csv);
  assert.equal(p.length, 3, 'l\'adresse étrangère est ignorée');
  assert.deepEqual([p[0].serie, p[0].tome, p[0].slug, p[0].img], ['akira', '1', 'akira-tome-1-1', '302/abc-cover-full.jpg']);
  assert.deepEqual([p[1].serie, p[1].tome], ['', ''], 'une édition spéciale ne sert pas à compléter le catalogue');
  const liens = liensLudum(p, new Set([a, b, c]));
  assert.deepEqual(Object.keys(liens).sort(), [a, b].sort(), 'un titre en rupture n\'a pas de lien');
  const direct = directFrom({ base: 'https://www.ludum.fr/mangas/', liens });
  assert.ok(direct && direct.plain);
  assert.equal(directFrom({ base: 'https://www.ludum.fr.evil.test/mangas/', liens }), null);
  assert.equal(shopsFrom({}).some((x) => x.id === 'ludum'), false, 'désactivé par défaut');
  const sans = { ...shopsFrom({ shops: { ludum: { enabled: true } } }).find((x) => x.id === 'ludum'), direct };
  assert.ok(sans && !sans.sponsored, 'sans numéro d\'affilié : actif mais non sponsorisé');
  assert.equal(buyUrl(sans, a), 'https://www.ludum.fr/mangas/akira-tome-1-1', 'lien simple vers la fiche, sans paramètre');
  assert.equal(shopsFrom({ shops: { ludum: { enabled: true, aff: 'x"y' } } }).find((x) => x.id === 'ludum').aff, '', 'numéro invalide ignoré');
  const shop = { ...shopsFrom({ shops: { ludum: { enabled: true, aff: '48' } } }).find((x) => x.id === 'ludum'), direct };
  assert.equal(buyUrl(shop, a), 'https://www.ludum.fr/mangas/akira-tome-1-1?aff=48');
  assert.ok(shop.sponsored);
  assert.equal(hasLink(shop, c), false, 'pas de bouton sans fiche');
  assert.equal(buyUrl(shop, c), '');
});

test('Base ISBN : croisement des sources, compléments et contradictions', async () => {
  const { construireBase, versCsv, COLONNES } = await import('../scripts/base-isbn.mjs');
  const cle = (d12) => d12 + String((10 - ([...d12].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
  const a = cle('978272341216'), b = cle('978272341395'), c = cle('978272341477');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'base-'));
  writeFileSync(path.join(dir, 'catalogue-bnf.json'), JSON.stringify({ series: [{ k: 'akira', n: 'Akira', e: 'Glénat', v: [['1', a, 1990], ['2', b, 1991], ['3', c, 1991]] }] }));
  writeFileSync(path.join(dir, 'manga.csv'), `Date de sortie,Éditeur,Série,Tome,Titre du tome (facultatif),ISBN-13,Prix (€),Statut,Source officielle (lien),Vérifié le,Notes\n2026-12-02,Glénat,Akira,1,,${a},,Annoncé,https://example.org/a,2026-11-20,\n`);
  writeFileSync(path.join(dir, 'ludum-produits.json'), JSON.stringify({ fiches: { [a]: ['Akira - Tome 1', 'Glénat', '2026-12-30', 'précommande', 15.5, '1'], [b]: ['Akira - Tome 9', 'Glénat', '1991-05-21', 'sur commande', 15.5, '9'] } }));
  writeFileSync(path.join(dir, 'ludum-liens.json'), JSON.stringify({ base: 'https://www.ludum.fr/mangas/', liens: { [a]: 'akira-tome-1-1' } }));
  writeFileSync(path.join(dir, 'cultura-liens.json'), JSON.stringify({ base: 'x', liens: { [b]: '123' } }));
  writeFileSync(path.join(dir, 'couvertures-isbn.json'), JSON.stringify({ done: [a] }));
  const { lignes, bilan } = construireBase(dir);
  assert.equal(bilan.isbn, 3);
  const par = Object.fromEntries(lignes.map((l) => [l.isbn13, l]));
  assert.equal(par[a].date_sortie, '2026-12-02'); assert.equal(par[a].date_source, 'calendrier');
  assert.ok(par[a].alertes.includes('date: calendrier=2026-12-02 ludum=2026-12-30'), 'date contradictoire signalée');
  assert.equal(par[a].prix_ttc, '15.50'); assert.equal(par[a].prix_source, 'ludum', 'prix complété par Ludum');
  assert.equal(par[a].couverture, 'isbn'); assert.equal(par[a].ludum, 'akira-tome-1-1');
  assert.ok(par[b].alertes.includes('tome: bnf=2 ludum=9'), 'tome contradictoire signalé');
  assert.equal(par[b].cultura, '123');
  assert.equal(par[c].couverture, 'aucune'); assert.ok(par[c].alertes.includes('date: aucune') === false, 'année BnF : pas d\'alerte de date');
  const csv = versCsv(lignes);
  assert.ok(csv.startsWith('﻿' + COLONNES.join(';')));
  assert.equal(csv.trim().split('\n').length, 4);
});

test('Ludum gagne : tome et série d\'un ISBN contradictoires, appliqués au catalogue et au calendrier', async () => {
  const { tomeLudum, memeSerie, decider } = await import('../scripts/isbn-ludum.mjs');
  const { loadBnf } = await import('../scripts/catalogue-bnf.mjs');
  assert.deepEqual(tomeLudum('Bleach - Tome 53 : The Deathberry Returns 2'), { serie: 'Bleach', tome: '53' });
  assert.equal(tomeLudum('La Gameuse et son chat - Coffret Tomes 1 à 4'), null, 'coffret ignoré');
  assert.equal(tomeLudum('Akira - Pack découverte Tome 1'), null, 'pack ignoré');
  assert.ok(memeSerie('Inu Yasha', 'InuYasha') && memeSerie('Chi', 'Chi, c\'est mon prénom') && memeSerie('Ten Count', '10 count'));
  assert.equal(memeSerie('Akane banashi', 'Phantom Busters'), false);
  const cle = (d12) => d12 + String((10 - ([...d12].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
  const [a, b, c, d] = ['978272341216', '978272341395', '978272341477', '978272341538'].map(cle);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'lud-'));
  writeFileSync(path.join(dir, 'catalogue-bnf.json'), JSON.stringify({ series: [
    { k: 'akane-banashi', n: 'Akane banashi', e: 'Ki-oon', v: [['14', a, 2025], ['15', b, 2026]] },
    { k: 'phantom-busters', n: 'Phantom Busters', e: 'Ki-oon', v: [['5', c, 2025]] },
    { k: 'bleach', n: 'Bleach', e: 'Glénat', v: [['2', d, 2013]] },
  ] }));
  const fiches = { [b]: ['Phantom Busters - Tome 6', 'Ki-oon', '', '', 7.5, '6'], [d]: ['Bleach - Tome 53 : Retour', 'Glénat', '', '', 7.5, '2'], [a]: ['Akane banashi - Tome 14', 'Ki-oon', '', '', 7.5, '14'] };
  const dec = decider(loadBnf(dir, { brut: true }), fiches);
  assert.deepEqual(dec[b], { t: '6', x: 1, k: 'phantom-busters' }, 'série différente : l\'ISBN rejoint la série de Ludum');
  assert.deepEqual(dec[d], { t: '53' }, 'tome différent : Ludum gagne');
  assert.equal(dec[a], undefined, 'pas de contradiction : rien à faire');
  writeFileSync(path.join(dir, 'isbn-ludum.json'), JSON.stringify({ isbn: dec }));
  const brut = loadBnf(dir, { brut: true }), fin = loadBnf(dir);
  assert.deepEqual(brut.byK.get('akane-banashi').v.map((v) => v[1]), [a, b]);
  assert.deepEqual(fin.byK.get('akane-banashi').v.map((v) => v[1]), [a], 'ISBN retiré de la mauvaise série');
  assert.deepEqual(fin.byK.get('phantom-busters').v.map((v) => v[0]).sort(), ['5', '6']);
  assert.equal(fin.byK.get('bleach').v[0][0], '53');
  assert.equal(fin.byIsbn.get(b).k, 'phantom-busters');
});

test('Page /series/ : au plus 10 couvertures par lettre, lien vers la page de la lettre', () => {
  const out = execFileSync('node', ['scripts/build.mjs'], { cwd: ROOT, env: { ...process.env, OUT_DIR: mkdtempSync(path.join(os.tmpdir(), 'ser-')) }, encoding: 'utf8' });
  assert.ok(/Site généré/.test(out));
  const dist = /dans (.+?) :/.exec(out);
  const html = readFileSync(path.join(dist ? dist[1] : 'dist', 'series', 'index.html'), 'utf8');
  const sections = [...html.matchAll(/<section data-group class="azgroup"><h2>(.*?)<\/h2>(.*?)<\/section>/gs)];
  assert.ok(sections.length >= 20, 'une section par lettre');
  for (const [, titre, corps] of sections) {
    const n = (corps.match(/<li [^>]*class="scard/g) || []).length;
    assert.ok(n <= 10 && n >= 1, `${titre} : ${n} séries`);
    assert.ok(/href="\/series\/lettre\/[a-z0-9-]+\/">Voir les [\d\s  ]+ séries en /.test(corps), `${titre} : lien vers la lettre`);
  }
});

test('Éditions Ludum : série d\'édition distincte, version dominante conservée, tomes ajoutés', async () => {
  const { editionLudum, decider } = await import('../scripts/isbn-ludum.mjs');
  const { loadBnf } = await import('../scripts/catalogue-bnf.mjs');
  assert.equal(editionLudum('Yu-Gi-Oh! - Tome 1 - Édition Millénium').k, 'yu-gi-oh-edition-millenium');
  assert.equal(editionLudum('Valkyrie Apocalypse - Tome 1 - Édition découverte 3 €'), null, 'promotion');
  assert.equal(editionLudum('Gunnm Last Order - Tome 19 - Sens français'), null, 'sens de lecture');
  assert.equal(editionLudum('X - Tome 1 - Perfect Edition - Édition collector'), null, 'suffixe composé');
  const cle = (d12) => d12 + String((10 - ([...d12].reduce((s, c, i) => s + Number(c) * (i % 2 ? 3 : 1), 0) % 10)) % 10);
  const isbn = (n) => cle(`97825051${String(n).padStart(4, '0')}`);
  const dir = mkdtempSync(path.join(os.tmpdir(), 'ed-'));
  // yu-gi-oh : tome 1 et 2 existent déjà (anciennes éditions) -> réédition Millénium ; doro : l'« édition originale » est la série elle-même (dominante)
  writeFileSync(path.join(dir, 'catalogue-bnf.json'), JSON.stringify({ series: [
    { k: 'yu-gi-oh', n: 'Yu-Gi-Oh', e: 'Kana', v: [['1', isbn(1), 1998], ['2', isbn(2), 1999], ['3', isbn(3), 1999], ['4', isbn(4), 2000], ['1', isbn(5), 2026], ['2', isbn(6), 2026]] },
    { k: 'doro', n: 'Doro', e: 'Soleil', v: [['1', isbn(11), 2010], ['2', isbn(12), 2010], ['3', isbn(13), 2011], ['1', isbn(14), 2020]] },
  ] }));
  const fiches = {
    [isbn(5)]: ['Yu-Gi-Oh! - Tome 1 - Édition Millénium', 'KANA', '', '', 13.95, '1'],
    [isbn(6)]: ['Yu-Gi-Oh! - Tome 2 - Édition Millénium', 'KANA', '', '', 13.95, '2'],
    [isbn(7)]: ['Yu-Gi-Oh! - Tome 3 - Édition Millénium', 'KANA', '', '', 13.95, '3'], // pas au catalogue : ajouté
    [isbn(11)]: ['Doro - Tome 1 - Édition originale', 'SOLEIL', '', '', 7.5, '1'],
    [isbn(12)]: ['Doro - Tome 2 - Édition originale', 'SOLEIL', '', '', 7.5, '2'],
    [isbn(13)]: ['Doro - Tome 3 - Édition originale', 'SOLEIL', '', '', 7.5, '3'],
  };
  const dec = decider(loadBnf(dir, { brut: true }), fiches);
  assert.deepEqual(dec[isbn(5)], { t: '1', x: 1, k: 'yu-gi-oh-edition-millenium', n: 'Yu-Gi-Oh! - Édition Millénium', e: 'Kana' });
  assert.deepEqual(dec[isbn(7)], { t: '3', a: 1, k: 'yu-gi-oh-edition-millenium', n: 'Yu-Gi-Oh! - Édition Millénium', e: 'Kana' });
  assert.equal(dec[isbn(11)], undefined, 'version dominante : la série reste telle quelle');
  writeFileSync(path.join(dir, 'isbn-ludum.json'), JSON.stringify({ isbn: dec }));
  const fin = loadBnf(dir);
  assert.deepEqual(fin.byK.get('yu-gi-oh').v.map((v) => v[1]), [isbn(1), isbn(2), isbn(3), isbn(4)], 'les anciennes éditions restent');
  assert.deepEqual(fin.byK.get('yu-gi-oh-edition-millenium').v.map((v) => v[0]).sort(), ['1', '2', '3'], 'série d\'édition créée, tome 3 ajouté');
  assert.equal(fin.byIsbn.get(isbn(7)).k, 'yu-gi-oh-edition-millenium');
  // une édition déjà présente dans le calendrier forme sa série même sans doublon dans le catalogue
  const cal = decider(loadBnf(dir, { brut: true }), { [isbn(12)]: fiches[isbn(12)] }, new Map(), new Set(['doro-edition-originale']));
  assert.equal(cal[isbn(12)].k, 'doro-edition-originale');
});

test('Couverture de série absente de R2 : repli sur la couverture du premier tome', () => {
  const dataDir = path.join(ROOT, 'data');
  const vus = JSON.parse(readFileSync(path.join(dataDir, 'couvertures-controle.json'), 'utf8')).vus || {};
  const faits = new Set(JSON.parse(readFileSync(path.join(dataDir, 'couvertures-isbn.json'), 'utf8')).done || []);
  const bnf = JSON.parse(readFileSync(path.join(dataDir, 'catalogue-bnf.json'), 'utf8')).series;
  const s = bnf.find((c) => !vus[`series/${c.k}`] && c.v.some((v) => faits.has(v[1])) && /^[a-z0-9-]+$/.test(c.k));
  assert.ok(s, 'une série sans image de série mais avec une couverture de tome');
  const out = execFileSync('node', ['scripts/build.mjs'], { cwd: ROOT, env: { ...process.env, OUT_DIR: mkdtempSync(path.join(os.tmpdir(), 'rep-')) }, encoding: 'utf8' });
  const dist = /dans (.+?) :/.exec(out);
  const html = readFileSync(path.join(ROOT, dist ? dist[1] : 'dist', 'serie', s.k, 'index.html'), 'utf8');
  assert.ok(/\/isbn\/\d{13}\.webp/.test(html), `${s.k} : couverture de tome utilisée`);
  assert.ok(!html.includes(`/series/${s.k}.webp`), `${s.k} : plus d'image de série inexistante`);
});

test('Pages par lettre : chaque série est rangée sous la première lettre de son nom affiché', () => {
  const out = execFileSync('node', ['scripts/build.mjs'], { cwd: ROOT, env: { ...process.env, OUT_DIR: mkdtempSync(path.join(os.tmpdir(), 'let-')) }, encoding: 'utf8' });
  const dist = path.join(ROOT, /dans (.+?) :/.exec(out)[1], 'series', 'lettre');
  const dec = (t) => t.replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  let n = 0;
  for (const L of readdirSync(dist)) {
    const pages = [path.join(dist, L, 'index.html'), ...readdirSync(path.join(dist, L)).filter((x) => /^\d+$/.test(x)).map((x) => path.join(dist, L, x, 'index.html'))];
    for (const f of pages) for (const m of readFileSync(f, 'utf8').matchAll(/<li [^>]*class="scard[^>]*>.*?<\/li>/gs)) {
      const nom = dec((m[0].match(/<strong[^>]*>(.*?)<\/strong>|<h3[^>]*>(.*?)<\/h3>|class="sname"[^>]*>(.*?)</s) || []).slice(1).find(Boolean) || '').replace(/<[^>]+>/g, '');
      if (!nom) continue;
      const c = nom.normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/^[^\p{L}\p{N}]+/u, '')[0]?.toLowerCase() || '';
      assert.equal(/[a-z]/.test(c) ? c : '0-9', L, `« ${nom} » est dans la lettre ${L}`);
      n++;
    }
  }
  assert.ok(n > 1000, `${n} séries vérifiées`);
});

test('Visibilité IA/moteurs : réponse datée sur les séries et les mois, tomes décalés, sameAs, IndexNow', async () => {
  const out = execFileSync('node', ['scripts/build.mjs'], { cwd: ROOT, env: { ...process.env, OUT_DIR: mkdtempSync(path.join(os.tmpdir(), 'seo-')) }, encoding: 'utf8' });
  const dist = path.join(ROOT, /dans (.+?) :/.exec(out)[1]);
  const lire = (...p) => readFileSync(path.join(dist, ...p), 'utf8');
  const home = lire('index.html');
  assert.match(home, /"sameAs":\["https:\/\/x\.com\/Tada_Ebook"/, 'profils déclarés dans le JSON-LD');
  assert.match(lire('changements', 'index.html'), /<h1 class="logo pg-logo"><span class="lg-a">Tomes<\/span> <span class="lg-b"><b>reportés<\/b><\/span> <span class="lg-c">et changements de date<\/span><\/h1>/);
  const series = readdirSync(path.join(dist, 'serie')).map((k) => lire('serie', k, 'index.html')).find((h) => h.includes('faq-serie') && h.includes('Plannings des éditeurs vérifiés'));
  assert.ok(series && /Plannings des éditeurs vérifiés le <time datetime="\d{4}-\d{2}-\d{2}">/.test(series) && /Quand sort le prochain tome de/.test(series) && /"dateModified":"\d{4}-\d{2}-\d{2}"/.test(series), 'page série : question, réponse, date de vérification');
  const cat = lire('serie', 'imperatrice-remariee-l', 'index.html');
  assert.match(cat, /Questions fréquentes sur[\s\S]*Combien de tomes de .* sont parus en France/, 'page catalogue : FAQ');
  const mois = readdirSync(path.join(dist, 'sorties-manga')).filter((d) => /-\d{4}$/.test(d)).map((d) => lire('sorties-manga', d, 'index.html')).find((h) => h.includes('Au programme de'));
  assert.ok(mois && /Liste mise à jour le <time datetime="\d{4}-\d{2}-\d{2}">/.test(mois), 'page mois : résumé et date de mise à jour');
  const { urlsAEnvoyer } = await import('../scripts/indexnow.mjs');
  const u = urlsAEnvoyer({ dossier: '', maintenant: new Date('2026-12-31T10:00:00Z'), events: [{ day: '2026-12-30', s: 'One Piece' }, { day: '2026-12-01', s: 'Vieux' }] });
  assert.ok(u.includes('https://prochaintome.fr/sorties-manga/decembre-2026/') && u.includes('https://prochaintome.fr/sorties-manga/janvier-2027/') && u.includes('https://prochaintome.fr/serie/one-piece/') && !u.some((x) => x.includes('vieux')), 'IndexNow : mois courant et suivant, séries récemment modifiées');
  const cle = readFileSync(path.join(ROOT, 'scripts/assets/indexnow-key.txt'), 'utf8').trim();
  assert.equal(lire(`${cle}.txt`).trim(), cle, 'fichier-clé IndexNow à la racine');
});

test('Audit du contenu adulte : ressemblance, jugement, CSV, reprise, décisions', async () => {
  const a = await import('../scripts/adulte-audit.mjs');
  assert.equal(a.ressemblance("L'Impératrice remariée", 'Impératrice remariée L'), 1);
  assert.ok(a.ressemblance('Orange', 'Orange pulpeux') < 0.85, 'un titre plus court ne suffit pas');
  const adulte = { sim: 1, titre: 'X', adulte: true, genres: ['Hentai'], tags: [], url: 'https://anilist.co/manga/1' };
  assert.equal(a.juger({ a: adulte }).niveau, 'porno');
  assert.equal(a.juger({ m: { sim: 1, genres: ['Adult', 'Smut'], tags: [] } }).niveau, 'erotique');
  assert.equal(a.juger({ m: { sim: 1, genres: ['Adult'], tags: [] } }).niveau, 'a-verifier', 'genre Adult seul : séries violentes grand public aussi');
  assert.equal(a.juger({ a: { sim: 0.6, adulte: true, genres: ['Hentai'], tags: [] } }).niveau, 'inconnu', 'correspondance douteuse : pas de verdict');
  assert.equal(a.juger({ a: { sim: 1, genres: ['Ecchi'], tags: [] } }).niveau, 'suggestif');
  assert.equal(a.juger({ a: { sim: 1, genres: ['Action'], tags: [] } }).niveau, 'ras');
  assert.equal(a.juger({}, { exclure: '', revoir: ['erotique'] }).niveau, 'a-verifier');
  assert.equal(a.juger({}, { exclure: '', revoir: [] }, [0.1, 0.9]).niveau, 'a-verifier', 'couverture très suggestive');
  assert.equal(a.juger({ a: { sim: 1, genres: ['Action'], tags: ['Nudity', 'Rape'] } }).niveau, 'erotique');
  // homonymie : la fiche trouvée a démarré en 2015, notre première édition date de 2010 → ignorée
  assert.equal(a.juger({ a: { ...adulte, an: 2015 } }, undefined, null, false, { nom: 'Reflection', an1: 2010 }).niveau, 'inconnu');
  assert.equal(a.juger({ a: { ...adulte, an: 2008 } }, undefined, null, false, { nom: 'Reflection', an1: 2010 }).niveau, 'porno');
  // titre court trouvé par une seule base : confiance moyenne (pas de décision préremplie) ; titre long ou deux bases : haute
  assert.equal(a.juger({ a: adulte }, undefined, null, false, { nom: 'Reflection', an1: 2010 }).confiance, 'moyenne');
  assert.equal(a.juger({ a: { ...adulte, an: 2009 } }, undefined, null, false, { nom: 'Reflection', an1: 2010 }).confiance, 'haute', 'année concordante');
  assert.equal(a.juger({ a: adulte }, undefined, null, false, { nom: 'On se voit à l\'hôtel plus tard', an1: 2022 }).confiance, 'haute');
  assert.equal(a.juger({ a: adulte, m: { sim: 1, genres: ['Hentai'], tags: [] } }, undefined, null, false, { nom: 'Reflection' }).confiance, 'haute');
  // CSV : séparateur ; guillemets doublés, retour à la ligne, lecture inverse
  const csv = a.versCsv(['x', 'y'], [{ x: 'a;b', y: 'dit "oui"\nlà' }]);
  assert.deepEqual(a.lireCsv(csv), [{ x: 'a;b', y: 'dit "oui"\nlà' }]);
  // passage avec de fausses réponses d'AniList, puis reprise sans nouvel appel
  const appels = [];
  const f = async (url, opt) => {
    appels.push(url);
    const nom = JSON.parse(opt.body).variables.s;
    const media = nom === 'Serie Chaude' ? [{ id: 9, siteUrl: 'https://anilist.co/manga/9', isAdult: true, genres: ['Hentai'], title: { romaji: 'Serie Chaude' }, synonyms: [], tags: [] }] : [{ id: 8, siteUrl: 'https://anilist.co/manga/8', isAdult: false, genres: ['Action'], title: { romaji: nom }, synonyms: [], tags: [] }];
    return { ok: true, status: 200, headers: new Map(), json: async () => ({ data: { Page: { media } } }) };
  };
  const series = [{ k: 'serie-chaude', n: 'Serie Chaude', e: 'Irodori', tomes: 2, annees: '2023', texte: '' }, { k: 'one-piece', n: 'One Piece', e: 'Glénat', tomes: 100, annees: '2000-2025', texte: '' }];
  const cache = {};
  const r = await a.auditer({ series, cache, sources: ['anilist'], limite: 10, fin: Date.now() + 60000, f, journal: () => {} });
  assert.equal(r.faits, 2); assert.equal(appels.length, 2);
  const r2 = await a.auditer({ series, cache, sources: ['anilist'], limite: 10, fin: Date.now() + 60000, f, journal: () => {} });
  assert.equal(r2.faits, 0); assert.equal(appels.length, 2, 'ce qui est déjà fait n\'est pas redemandé');
  const dir = mkdtempSync(path.join(os.tmpdir(), 'audit-'));
  const res = a.ecrireCsv(series, cache, {}, dir);
  assert.equal(res.porno, 1); assert.equal(res.ras, 1);
  const lignes = a.lireCsv(readFileSync(path.join(dir, 'audit-adulte.csv'), 'utf8'));
  assert.equal(lignes.length, 1); assert.equal(lignes[0].adresse, 'serie-chaude'); assert.match(lignes[0].signaux, /AniList : classé adulte/);
  // décisions
  lignes[0].decision = 'retirer';
  const out = a.appliquer(a.versCsv(a.COLONNES, [lignes[0], { ...lignes[0], adresse: 'autre', decision: 'conserver', note: 'faux positif' }, { ...lignes[0], adresse: 'rien', decision: '' }]));
  assert.deepEqual(Object.keys(out.series), ['serie-chaude']); assert.deepEqual(Object.keys(out.conserver), ['autre']);
});

test('API publique : fichiers générés et routes du Worker', async () => {
  const { construireApi } = await import('../scripts/api.mjs');
  const { repondre } = await import('../worker/api.js');
  const f = construireApi({
    series: [{ k: 'serie-a', name: 'Série A', editeur: 'Kana', rows: [{ tome: '3', isbn: '9782000000003', date: '2099-01-10', statut: 'confirme', prix: 7.5, editeur: 'Kana' }], sortis: [['1', '9782000000001', 2020], ['2', '9782000000002', 2021]] }],
    catalogue: [{ k: 'serie-b', n: 'Série B', e: 'Pika', sortis: [['1', '9782000000010', 2019]] }],
    eps: [], base: 'https://exemple.fr', today: '2026-12-02', genere: '2026-12-02T00:00:00Z', siteName: 'Test',
  });
  const env = { ASSETS: { fetch: async (r) => { const c = f.get(new URL(r.url).pathname.slice(1)); return c ? new Response(c) : new Response('', { status: 404 }); } } };
  const get = async (u) => { const r = await repondre(new Request(`https://exemple.fr${u}`), env); return [r.status, await r.json(), r.headers]; };
  let [s, j, h] = await get('/api/v1/series/serie-a');
  assert.equal(s, 200); assert.equal(j.nb_tomes_parus, 2); assert.equal(j.prochain.tome, 3); assert.equal(j.prochain.statut, 'confirme'); assert.equal(h.get('access-control-allow-origin'), '*');
  [s, j] = await get('/api/v1/series?q=serie b'); assert.equal(j.total, 1); assert.equal(j.resultats[0].slug, 'serie-b');
  [s, j] = await get('/api/v1/sorties?editeur=kana'); assert.equal(j.total, 1);
  [s, j] = await get('/api/v1/tomes/9782000000002'); assert.equal(j.nom, 'Série A'); assert.equal(j.tome, 2);
  [s] = await get('/api/v1/tomes/1234'); assert.equal(s, 404);
  [s] = await get('/api/v1/series/inconnue'); assert.equal(s, 404);
  const r = await repondre(new Request('https://exemple.fr/api/v1/sorties', { method: 'POST' }), env); assert.equal(r.status, 405);
  for (const t of Object.values(JSON.parse(f.get('_api/s/' + (await import('../worker/api-lib.js')).fichierSerie('serie-a').match(/(\d+)\.json/)[1] + '.json') || '{}'))) assert.ok(!('cover' in t));
});

test('collecte BDbase : numéro de tome au milieu du titre recoupé avec les séries connues', async () => {
  const { splitKnownSeries } = await import('../scripts/collectors.mjs');
  const known = new Set(['one-punch man', 'mob psycho 100']);
  const k = (s) => known.has(s.toLowerCase());
  assert.deepEqual(splitKnownSeries('One-Punch Man 36 Incertitude', k), { serie: 'One-Punch Man', tome: '36', titre: 'One-Punch Man 36 Incertitude' });
  assert.equal(splitKnownSeries('Mob Psycho 100', k), null, 'un nombre qui fait partie du nom n\'est pas un tome');
  assert.equal(splitKnownSeries('Série Inconnue 4 Titre', k), null, 'série inconnue : pas de découpage');
});

test('estimation du prochain tome : série régulière estimée, série en pause et série trop courte sans estimation', () => {
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'est-'));
  const data = path.join(tmp, 'data'); mkdirSync(data);
  cpSync(path.join(ROOT, 'test/fixtures/manga.csv'), path.join(data, 'manga.csv'));
  const lignes = ['isbn13;serie;serie_slug;tome;editeur;titre;date_sortie;date_source;annee_bnf'];
  // Régulière : un tome tous les 90 jours, dernier le 2026-09-01 -> estimée vers fin novembre 2026
  ['2025-09-06', '2025-12-05', '2026-03-05', '2026-06-03', '2026-09-01'].forEach((d, i) => lignes.push(`97800000000${10 + i};Serie Reguliere;serie-reguliere;${i + 1};Kana;;${d};editeur;`));
  // En pause : rythme de 60 jours, dernier tome il y a plus d'un an
  ['2024-01-10', '2024-03-10', '2024-05-09', '2024-07-08'].forEach((d, i) => lignes.push(`97800000001${10 + i};Serie Pause;serie-pause;${i + 1};Kana;;${d};editeur;`));
  // Trop courte : 2 tomes datés
  ['2026-01-10', '2026-04-10'].forEach((d, i) => lignes.push(`97800000002${10 + i};Serie Courte;serie-courte;${i + 1};Kana;;${d};editeur;`));
  writeFileSync(path.join(data, 'base-isbn.csv'), '\uFEFF' + lignes.join('\n'));
  writeFileSync(path.join(data, 'catalogue-bnf.json'), JSON.stringify({ series: [
    { k: 'serie-reguliere', n: 'Serie Reguliere', e: 'Kana', v: [['1', '9780000000010', 2025], ['2', '9780000000011', 2025], ['3', '9780000000012', 2026], ['4', '9780000000013', 2026], ['5', '9780000000014', 2026]] },
    { k: 'serie-pause', n: 'Serie Pause', e: 'Kana', v: [['1', '9780000000110', 2024], ['2', '9780000000111', 2024], ['3', '9780000000112', 2024], ['4', '9780000000113', 2024]] },
    { k: 'serie-courte', n: 'Serie Courte', e: 'Kana', v: [['1', '9780000000210', 2026], ['2', '9780000000211', 2026]] },
  ] }));
  const base = JSON.parse(readFileSync(path.join(ROOT, 'test/fixtures/site.config.json'), 'utf8'));
  const cfg = path.join(tmp, 'c.json'); writeFileSync(cfg, JSON.stringify({ ...base, siteUrl: 'https://exemple.test', launched: true }));
  const out = path.join(tmp, 'out');
  execFileSync(process.execPath, [path.join(ROOT, 'scripts/build.mjs')], { env: { ...process.env, DATA_DIR: data, OUT_DIR: out, CONFIG_FILE: cfg, ARTICLES_DIR: path.join(tmp, 'a'), AUTO_DIR: path.join(tmp, 'b'), NOW: '2026-10-12T07:00:00Z' }, stdio: 'pipe' });
  const rep = JSON.parse(readFileSync(path.join(out, 'data/reponses.json'), 'utf8')).r;
  const slugT = (n) => n.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  const get = (k) => rep.find((x) => (x.k || slugT(x.n)) === k);
  assert.deepEqual(get('serie-reguliere').es, { a: '2026-11', b: '2026-12' }, 'fourchette autour de 90 jours après le dernier tome');
  assert.equal(get('serie-pause').es, undefined, 'série en pause : pas d\'estimation');
  assert.equal(get('serie-courte').es, undefined, 'moins de 3 tomes datés : pas d\'estimation');
});

/* ---------- Refonte, étape 3 : comptes et alertes (base D1 simulée avec SQLite en mémoire) ---------- */
async function faussD1() {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(':memory:');
  const stmt = (q, args = []) => ({
    bind: (...a) => stmt(q, a),
    first: async () => db.prepare(q).get(...args) ?? null,
    all: async () => ({ results: db.prepare(q).all(...args) }),
    run: async () => { db.prepare(q).run(...args); return { success: true }; },
    exec() { db.prepare(q).run(...args); },
  });
  return { prepare: (q) => stmt(q), batch: async (list) => { for (const s of list) s.exec(); return []; }, raw: db };
}

test('comptes : lien magique, session, séries suivies, préférences, export, suppression', async () => {
  const { compte } = await import(path.join(ROOT, 'worker/compte.js'));
  const DB = await faussD1();
  const env = { DB, DEV_MAGIC_LINK: '1' };
  const base = 'https://prochaintome.test';
  let cookie = '';
  const req = (chemin, { method = 'GET', body, origin = base } = {}) => compte(new Request(base + chemin, {
    method, headers: { 'content-type': 'application/json', Origin: origin, ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined,
  }), env, new URL(base + chemin));

  assert.equal((await req('/api/compte/lien', { method: 'POST', body: { email: 'Lea@Exemple.fr' } })).status, 400, 'nouvelle adresse : consentement obligatoire');
  assert.equal((await req('/api/compte/lien', { method: 'POST', body: { email: 'pas-une-adresse' , consent: true } })).status, 400);
  assert.equal((await req('/api/compte/lien', { method: 'POST', body: { email: 'lea@exemple.fr', consent: true }, origin: 'https://ailleurs.test' })).status, 403, 'autre site : refusé');
  const r1 = await (await req('/api/compte/lien', { method: 'POST', body: { email: 'Lea@Exemple.fr', consent: true, retour: '/serie/blue-box/' } })).json();
  assert.ok(r1.ok && /\/api\/compte\/connexion\?t=[0-9a-f]{64}$/.test(r1.dev_lien), 'copie de travail : lien rendu pour tester');
  assert.equal((await req('/api/compte/moi')).status, 401, 'pas encore connecté');

  const chemin1 = new URL(r1.dev_lien).pathname + new URL(r1.dev_lien).search;
  const visite = await req(chemin1); // un antivirus ou une messagerie « visite » le lien : il ne doit pas être consommé
  assert.equal(visite.status, 200); assert.match(await visite.text(), /method="post"/);
  assert.equal((await req('/api/compte/moi')).status, 401, 'visiter le lien ne connecte pas');
  const r2 = await req(chemin1, { method: 'POST' });
  assert.equal(r2.status, 303);
  assert.match(r2.headers.get('Location'), /\/serie\/blue-box\/\?connecte=nouveau$/, 'retour sur la série après inscription');
  const sc = r2.headers.getSetCookie();
  assert.ok(sc.some((c) => /^pt_s=[0-9a-f]{64}; Path=\/; HttpOnly; SameSite=Lax; Max-Age=7776000; Secure$/.test(c)), 'cookie de session HttpOnly');
  cookie = sc.map((c) => c.split(';')[0]).join('; ');
  assert.equal((await req(chemin1, { method: 'POST' })).headers.get('Location'), `${base}/mon-compte/?erreur=expire`, 'lien à usage unique');

  let moi = await (await req('/api/compte/moi')).json();
  assert.equal(moi.email, 'lea@exemple.fr');
  assert.deepEqual(moi.suivies, []);
  moi = await (await req('/api/compte/importer', { method: 'POST', body: { suivies: ['blue-box', 'frieren', '../piege', 'blue-box'], coll: { 'mc-own': { frieren: 3 } } } })).json();
  assert.deepEqual(moi.suivies.sort(), ['blue-box', 'frieren'], 'import : doublons et adresses invalides ignorés');
  assert.deepEqual(moi.coll, { 'mc-own': { frieren: 3 } });
  await req('/api/compte/suivre', { method: 'POST', body: { s: 'frieren', on: false } });
  await req('/api/compte/prefs', { method: 'POST', body: { prefs: { report: 1, sortie: 0, inconnu: 1 } } });
  // pseudo : enregistré, validé, renvoyé par « moi »
  assert.equal((await req('/api/compte/pseudo', { method: 'POST', body: { pseudo: 'x' } })).status, 400, 'pseudo trop court');
  assert.equal((await (await req('/api/compte/pseudo', { method: 'POST', body: { pseudo: '  Léa  Manga ' } })).json()).pseudo, 'Léa Manga');
  assert.equal((await (await req('/api/compte/moi')).json()).pseudo, 'Léa Manga');
  moi = await (await req('/api/compte/moi')).json();
  assert.deepEqual(moi.suivies, ['blue-box']);
  assert.equal(moi.prefs.sortie, 0); assert.equal(moi.prefs.report, 1); assert.equal(moi.prefs.inconnu, undefined);
  const ex = await (await req('/api/compte/export')).json();
  assert.ok(ex.email === 'lea@exemple.fr' && ex.series_suivies.length === 1 && ex.consentement.version, 'export complet');

  const del = await req('/api/compte/supprimer', { method: 'POST' });
  assert.ok(del.headers.getSetCookie().some((c) => c.startsWith('pt_s=;')));
  for (const t of ['users', 'follows', 'sessions', 'alerts_log', 'login_tokens']) assert.equal(DB.raw.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get().n, 0, `table ${t} vide après suppression`);
});

test('comptes : connexion depuis un autre appareil avec le code à 6 chiffres, essais limités, e-mail non parti signalé', async () => {
  const { compte } = await import(path.join(ROOT, 'worker/compte.js'));
  const DB = await faussD1();
  const base = 'https://prochaintome.test';
  const env = { DB, DEV_MAGIC_LINK: '1' };
  const appel = (e, chemin, { method = 'GET', body, cookie = '' } = {}) => compte(new Request(base + chemin, { method, headers: { 'content-type': 'application/json', Origin: base, ...(cookie ? { Cookie: cookie } : {}) }, body: body ? JSON.stringify(body) : undefined }), e, new URL(base + chemin));
  // premier appareil (PC) : création du compte
  const l1 = await (await appel(env, '/api/compte/lien', { method: 'POST', body: { email: 'lea@exemple.fr', consent: true } })).json();
  assert.match(l1.dev_code, /^\d{6}$/);
  assert.equal((await appel(env, '/api/compte/code', { method: 'POST', body: { email: 'lea@exemple.fr', code: '000000' } })).status, 400, 'mauvais code');
  const ok1 = await appel(env, '/api/compte/code', { method: 'POST', body: { email: 'lea@exemple.fr', code: l1.dev_code } });
  const j1 = await ok1.json();
  assert.ok(j1.ok && /connecte=nouveau/.test(j1.retour));
  assert.ok(ok1.headers.getSetCookie().some((c) => c.startsWith('pt_s=')), 'session ouverte par le code');
  assert.equal((await appel(env, '/api/compte/code', { method: 'POST', body: { email: 'lea@exemple.fr', code: l1.dev_code } })).status, 400, 'code à usage unique');
  // second appareil (téléphone) : même adresse, sans case de consentement, compte existant
  const l2 = await (await appel(env, '/api/compte/lien', { method: 'POST', body: { email: 'LEA@exemple.fr' } })).json();
  assert.ok(l2.ok && l2.dev_code, 'compte existant : pas besoin de consentement');
  const r2 = await appel(env, '/api/compte/code', { method: 'POST', body: { email: 'lea@exemple.fr', code: l2.dev_code } });
  assert.ok((await r2.json()).ok);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM users').get().n, 1, 'un seul compte pour les deux appareils');
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM sessions').get().n, 2, 'une session par appareil');
  // essais limités
  const l3 = await (await appel(env, '/api/compte/lien', { method: 'POST', body: { email: 'lea@exemple.fr' } })).json();
  let dernier = 0;
  for (let i = 0; i < 9; i++) dernier = (await appel(env, '/api/compte/code', { method: 'POST', body: { email: 'lea@exemple.fr', code: '111111' } })).status;
  assert.equal(dernier, 429, 'trop d\'essais');
  assert.equal((await appel(env, '/api/compte/code', { method: 'POST', body: { email: 'lea@exemple.fr', code: l3.dev_code } })).status, 429, 'même le bon code est refusé après trop d\'essais');
  // e-mail qui ne part pas : erreur claire et pas de lien orphelin
  const DB2 = await faussD1();
  const env2 = { DB: DB2, RESEND_API_KEY: 'x' };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('refus', { status: 403 });
  try {
    const r = await appel(env2, '/api/compte/lien', { method: 'POST', body: { email: 'hugo@exemple.fr', consent: true } });
    assert.equal(r.status, 502); assert.match((await r.json()).erreur, /pas pu partir/);
    assert.equal(DB2.raw.prepare('SELECT COUNT(*) AS n FROM login_tokens').get().n, 0);
  } finally { globalThis.fetch = realFetch; }
});

test('alertes du matin : un seul e-mail par personne et par jour, jamais deux fois la même alerte, désinscription', async () => {
  const { compte } = await import(path.join(ROOT, 'worker/compte.js'));
  const { envoyerAlertes, preparer } = await import(path.join(ROOT, 'worker/alertes.js'));
  const DB = await faussD1();
  const base = 'https://prochaintome.test';
  const day = '2026-12-22'; // un mardi
  let alertes = { day, ev: [
    { type: 'report', k: 'blue-box', n: 'Blue Box', t: '14', isbn: '9782413090205', d: '2027-01-28', from: '2027-01-21', u: '' },
    { type: 'precommande', k: 'blue-box', n: 'Blue Box', t: '15', isbn: '9782413090212', d: '2027-01-21', u: 'https://www.amazon.fr/dp/x' },
    { type: 'sortie', k: 'frieren', n: 'Frieren', t: '18', isbn: '9782505000001', d: day, u: '' },
  ] };
  const env = { DB, DEV_MAGIC_LINK: '1', ASSETS: { fetch: async (r) => Response.json(new URL(r.url).pathname === '/data/alertes.json' ? alertes : { rows: [] }) } };
  // deux comptes : Léa suit Blue Box ; Hugo suit Frieren mais a coupé les alertes « sortie »
  const inscrire = async (email, suivies, prefs) => {
    const call = (chemin, opts = {}) => compte(new Request(base + chemin, { method: opts.method || 'GET', headers: { Origin: base, 'content-type': 'application/json', ...(opts.cookie ? { Cookie: opts.cookie } : {}) }, body: opts.body ? JSON.stringify(opts.body) : undefined }), env, new URL(base + chemin));
    const l = await (await call('/api/compte/lien', { method: 'POST', body: { email, consent: true } })).json();
    const r = await call(new URL(l.dev_lien).pathname + new URL(l.dev_lien).search, { method: 'POST' });
    const cookie = r.headers.getSetCookie().map((c) => c.split(';')[0]).join('; ');
    await call('/api/compte/importer', { method: 'POST', body: { suivies }, cookie });
    if (prefs) await call('/api/compte/prefs', { method: 'POST', body: { prefs }, cookie });
  };
  await inscrire('lea@exemple.fr', ['blue-box']);
  await inscrire('hugo@exemple.fr', ['frieren'], { nouveau: 1, report: 1, precommande: 1, sortie: 0, edition: 1, hebdo: 1 });

  const now = new Date(`${day}T06:30:00Z`);
  const essai = await envoyerAlertes(env, { now, origin: base, essai: true });
  assert.equal(essai.destinataires, 1, 'Hugo ne reçoit rien (alerte sortie coupée)');
  assert.equal(essai.envoyes, 0, 'essai : rien envoyé');
  const b1 = await envoyerAlertes(env, { now, origin: base });
  assert.equal(b1.envoyes, 1, 'Léa : un seul e-mail pour ses 2 alertes');
  const b2 = await envoyerAlertes(env, { now, origin: base });
  assert.equal(b2.envoyes, 0, 'pas de second e-mail le même jour');
  alertes = { ...alertes, day: '2026-12-23' };
  const b3 = await envoyerAlertes(env, { now: new Date('2026-12-23T06:30:00Z'), origin: base });
  assert.equal(b3.envoyes, 0, 'le lendemain : les mêmes alertes ne repartent pas');
  alertes = { day: '2026-12-21', ev: [] };
  assert.equal((await envoyerAlertes(env, { now: new Date('2026-12-23T06:30:00Z'), origin: base })).ok, false, 'fichier de la veille : rien n\'est envoyé');

  // désinscription en un clic : plus aucune alerte
  const unsub = DB.raw.prepare("SELECT unsub FROM users WHERE email = 'lea@exemple.fr'").get().unsub;
  const r = await compte(new Request(`${base}/api/compte/desinscription?u=${unsub}`), env, new URL(`${base}/api/compte/desinscription?u=${unsub}`));
  assert.equal(r.headers.get('Location'), `${base}/mon-compte/?desinscrit=1`);
  const m = preparer({ day: '2026-12-24', ev: [{ type: 'nouveau', k: 'blue-box', n: 'Blue Box', t: '16', isbn: '1', d: '2027-03-01' }], semaine: [] },
    DB.raw.prepare('SELECT f.user, f.serie, u.email, u.prefs, u.unsub FROM follows f JOIN users u ON u.id = f.user').all(), new Set(), false);
  assert.equal(m.length, 0, 'après désinscription : aucune alerte');
});

test('indice des reports : mois complets, un tome compté une fois, allers-retours et retraits ignorés, publication à 3 mois', async () => {
  const { calculerIndice, moisComplets, editionCourante, indiceCsv } = await import('../scripts/indice.mjs');
  assert.deepEqual(moisComplets('2026-10-09', '2027-01-12'), ['2026-11', '2026-12'], 'octobre incomplet, janvier en cours');
  assert.deepEqual(moisComplets('2026-10-01', '2026-11-03'), ['2026-10']);
  assert.equal(editionCourante(['2026-11', '2026-12'], '2027-01-04'), '2026-11', 'avant le 5 : édition précédente');
  assert.equal(editionCourante(['2026-11', '2026-12'], '2027-01-05'), '2026-12');
  const key = (r) => `i:${r.isbn}`;
  const ev = [
    { day: '2026-10-09', type: 'nouveau', k: 'i:0', e: 'Kana', s: 'X', t: '1', to: '2026-11-04' },
    // reporté deux fois : compte une seule fois, de la première à la dernière date (21 jours)
    { day: '2026-10-20', type: 'date', k: 'i:1', e: 'Kana', s: 'Alpha', t: '3', from: '2026-11-04', to: '2026-11-18' },
    { day: '2026-11-10', type: 'date', k: 'i:1', e: 'Kana', s: 'Alpha', t: '3', from: '2026-11-18', to: '2026-11-25' },
    // aller-retour : ne compte pas
    { day: '2026-10-21', type: 'date', k: 'i:2', e: 'Pika', s: 'Beta', t: '2', from: '2026-11-12', to: '2026-11-19' },
    { day: '2026-10-28', type: 'date', k: 'i:2', e: 'Pika', s: 'Beta', t: '2', from: '2026-11-19', to: '2026-11-12' },
    // avancé
    { day: '2026-10-25', type: 'date', k: 'i:3', e: 'Pika', s: 'Gamma', t: '5', from: '2026-11-26', to: '2026-11-20' },
    { day: '2026-11-02', type: 'retire', k: 'i:4', e: 'Kana', s: 'Delta', t: '1', from: '2026-11-11' },
  ];
  const manga = [
    { date: '2026-11-04', editeur: 'Kana', serie: 'X', tome: '1', isbn: '0' },
    { date: '2026-11-25', editeur: 'Kana', serie: 'Alpha', tome: '3', isbn: '1' },
    { date: '2026-11-12', editeur: 'Pika', serie: 'Beta', tome: '2', isbn: '2' },
    { date: '2026-11-20', editeur: 'Pika', serie: 'Gamma', tome: '5', isbn: '3' },
    { date: '2026-11-27', editeur: 'Kana', serie: 'Epsilon', tome: '9', isbn: '5' },
    { date: '2026-11-28', editeur: 'Kana', serie: 'Annulé', tome: '1', isbn: '6', statut: 'annule' },
  ];
  const ind = calculerIndice(ev, manga, '2026-12-06', key);
  assert.deepEqual(ind.complets, ['2026-11']);
  assert.equal(ind.publie, false, 'moins de 3 mois complets : pas encore publié');
  const n = ind.mois['2026-11'];
  assert.equal(n.suivis, 5, 'X, Alpha, Beta, Gamma, Epsilon (annulé exclu)');
  assert.equal(n.reportes, 1); assert.equal(n.avances, 1); assert.equal(n.retard, 21); assert.equal(n.taux, 20);
  assert.deepEqual(n.editeurs.map((e) => [e.e, e.suivis, e.reportes]), [['Kana', 3, 1], ['Pika', 2, 0]]);
  assert.equal(n.series[0].s, 'Alpha');
  assert.match(indiceCsv(ind), /2026-11;Tous;5;1;1;20;21/);
  assert.equal(calculerIndice(ev, manga, '2027-02-06', key).publie, true, '3 mois complets (nov., déc., janv.) : publié');
});

test('comptes inactifs : prévenance vers 23 mois, suppression 30 jours après, annulée par une connexion', async () => {
  const { purgerInactifs, schema } = await import(path.join(ROOT, 'worker/compte.js'));
  const DB = await faussD1();
  const env = { DB, DEV_MAGIC_LINK: '1' };
  await schema(DB);
  const ajout = (email, last) => DB.raw.prepare("INSERT INTO users (email, created, consent, consent_v, prefs, unsub, last_seen) VALUES (?, '2025-01-01', '2025-01-01', 'v', '{}', 'u', ?)").run(email, last);
  ajout('ancien@exemple.fr', '2025-01-10T00:00:00.000Z');
  ajout('revenu@exemple.fr', '2025-01-10T00:00:00.000Z');
  ajout('actif@exemple.fr', '2026-12-01T00:00:00.000Z');
  DB.raw.prepare("INSERT INTO follows (user, serie, added) VALUES (1, 'blue-box', '2025-01-10')").run();
  const b1 = await purgerInactifs(env, { now: new Date('2026-12-22T06:30:00Z') });
  assert.equal(b1.prevenus, 2, 'les deux comptes absents depuis presque 2 ans sont prévenus');
  assert.equal((await purgerInactifs(env, { now: new Date('2026-12-23T06:30:00Z') })).prevenus, 0, 'une seule prévenance');
  DB.raw.prepare("UPDATE users SET last_seen = '2027-01-05T10:00:00.000Z' WHERE email = 'revenu@exemple.fr'").run(); // il se reconnecte
  const b2 = await purgerInactifs(env, { now: new Date('2027-01-25T06:30:00Z') });
  assert.equal(b2.supprimes, 1, 'le compte resté absent 30 jours après la prévenance est supprimé');
  const restants = DB.raw.prepare('SELECT email FROM users ORDER BY email').all().map((r) => r.email);
  assert.deepEqual(restants, ['actif@exemple.fr', 'revenu@exemple.fr']);
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM follows').get().n, 0, 'ses séries suivies sont effacées aussi');
  assert.equal(DB.raw.prepare('SELECT COUNT(*) AS n FROM purge').get().n, 0, 'la prévenance du compte revenu est oubliée');
});

test('collection du compte : fusion sans perte entre appareils', async () => {
  const { fusionColl } = await import(path.join(ROOT, 'worker/compte.js'));
  const a = { 'mc-own': { 'blue-box': [1, 2] }, 'mc-tome': { 'blue-box': { 3: 'p' } }, 'mc-statut': {} };
  const b = { 'mc-own': { 'blue-box': [2, 3], frieren: [1] }, 'mc-tome': { 'blue-box': { 4: 'a' } }, 'mc-statut': { frieren: 'en-cours' } };
  const f = fusionColl(a, b);
  assert.deepEqual(f['mc-own']['blue-box'].sort(), [1, 2, 3]);
  assert.deepEqual(f['mc-own'].frieren, [1]);
  assert.deepEqual(f['mc-tome']['blue-box'], { 3: 'p', 4: 'a' });
  assert.equal(f['mc-statut'].frieren, 'en-cours');
});

test('fiabilité des estimations : recalcul sur l\'historique, seulement le tome suivant, mois complets', async () => {
  const { fiabilite, estimer } = await import(path.join(ROOT, 'scripts/estimation.mjs'));
  // série régulière : un tome tous les 90 jours → l'estimation tombe juste ; série irrégulière : le tome 5 arrive 1 an plus tard → raté
  const reg = new Map([[1, '2025-01-10'], [2, '2025-04-10'], [3, '2025-07-09'], [4, '2025-10-07'], [5, '2026-01-05'], [6, '2026-04-05']]);
  const irr = new Map([[1, '2025-01-10'], [2, '2025-04-10'], [3, '2025-07-09'], [4, '2025-10-07'], [5, '2026-10-07']]);
  const f = fiabilite(new Map([['reg', reg], ['irr', irr]]), '2026-12-22', 24);
  assert.equal(f.total, 5, 'tomes 4, 5, 6 de la série régulière, tomes 4 et 5 de l\'irrégulière');
  assert.equal(f.ok, 4, 'seul le tome 5 de l\'irrégulière est raté');
  assert.ok(f.ecartMoyen > 6, 'le raté est loin de la fourchette');
  assert.equal(fiabilite(new Map([['reg', reg]]), '2026-04-20', 24).mois['2026-04'], undefined, 'le mois en cours ne compte pas');
  assert.equal(estimer([[1, '2025-01-10'], [2, '2025-04-10']], '2025-05-01'), null, 'moins de 3 tomes : pas d\'estimation');
});

test('alertes : liens d\'achat comptés via /api/aller, uniquement vers les boutiques connues', async () => {
  const { boutiqueDe, composer } = await import(path.join(ROOT, 'worker/alertes.js'));
  assert.equal(boutiqueDe('https://www.amazon.fr/dp/2344071121?tag=x'), 'amazon');
  assert.equal(boutiqueDe('https://www.ludum.fr/mangas/x?aff=168'), 'ludum');
  assert.equal(boutiqueDe('https://evil.example/www.amazon.fr'), '', 'autre domaine refusé');
  assert.equal(boutiqueDe('http://www.amazon.fr/dp/1'), '', 'http refusé');
  const m = composer({ email: 'a@b.fr', unsub: 'u', hebdo: [], items: [{ type: 'precommande', k: 'blue-box', n: 'Blue Box', t: '20', d: '2027-01-20', u: 'https://www.amazon.fr/dp/2344071121?tag=x' }] }, 'https://prochaintome.fr');
  assert.equal(m.type, 'alerte');
  assert.match(m.html, /https:\/\/prochaintome\.fr\/api\/aller\?k=blue-box&amp;u=https%3A%2F%2Fwww\.amazon\.fr/);
});

test('indice : textes X (≤ 280 caractères) et Instagram, visuel carré', async () => {
  const { postIndice } = await import(path.join(ROOT, 'scripts/indice.mjs'));
  const { indiceHtml } = await import(path.join(ROOT, 'scripts/social-visuels.mjs'));
  const editeurs = ['Glénat', 'Kana', 'Pika', 'Ki-oon', 'Akata', 'Delcourt'].map((e, i) => ({ e, suivis: 10 + i, reportes: i % 3, taux: Math.round(((i % 3) / (10 + i)) * 1000) / 10, retard: 12, avances: 0 }));
  const ind = { publie: true, edition: '2027-01', mois: { '2027-01': { suivis: 120, reportes: 6, avances: 1, taux: 5, retard: 18, editeurs: [...editeurs].sort((a, b) => b.taux - a.taux), series: [] } } };
  const p = postIndice(ind, 'https://prochaintome.fr');
  assert.ok([...p.x].length <= 280, `X : ${[...p.x].length} caractères`);
  assert.match(p.x, /prochaintome\.fr\/indice-des-reports\//);
  assert.match(p.instagram, /Le classement des éditeurs/);
  assert.match(p.instagram, /lien en bio/);
  const html = indiceHtml(p, 'https://prochaintome.fr');
  assert.match(html, /INDICE<br>DES REPORTS/);
  assert.match(html, /janvier 2027/);
  assert.match(html, /prochaintome\.fr\/indice/);
});

test('nettoyage des données : Akata sans couverture, « Édition originale » qui continue la série', async () => {
  const { parseAkata } = await import(path.join(ROOT, 'scripts/collectors.mjs'));
  const html = '<p>03/02/2027</p><a href="/publications/lights-drag-action-t2"><img src="/sites/default/files/default_images/no-couv_2_0.jpg" alt="Alt"></a><a href="/publications/lights-drag-action-t2">Lights Drag Action T2</a>'
    + '<p>17/02/2027</p><a href="/publications/les-filles-dawajima-t4"><img src="/x/no-couv.jpg" alt="Alt"></a>';
  const r = parseAkata(html);
  assert.deepEqual(r.map((x) => [x.serie, x.tome]), [['Lights Drag Action', '2'], ['Les filles dawajima', '4']], 'jamais « Alt » comme nom de série');
  const { loadBnf } = await import(path.join(ROOT, 'scripts/catalogue-bnf.mjs'));
  const tmp = mkdtempSync(path.join(os.tmpdir(), 'bnf-'));
  writeFileSync(path.join(tmp, 'catalogue-bnf.json'), JSON.stringify({ series: [
    { k: 'serie-x', n: 'Série X', e: 'Glénat', v: [['1', '9780000000011', 2020], ['2', '9780000000028', 2021]] },
    { k: 'serie-x-edition-originale', n: 'Série X - Édition originale', e: 'Glénat', v: [['3', '9780000000035', 0]] },
    { k: 'serie-y', n: 'Série Y', e: 'Glénat', v: [['1', '9780000000042', 2001], ['2', '9780000000059', 2002]] },
    { k: 'serie-y-edition-originale', n: 'Série Y - Édition originale', e: 'Glénat', v: [['1', '9780000000066', 2020]] },
  ] }));
  const b = loadBnf(tmp);
  assert.ok(!b.byK.has('serie-x-edition-originale') && b.byK.get('serie-x').v.length === 3, 'tome 3 réintégré dans la série principale');
  assert.ok(b.byK.has('serie-y-edition-originale'), 'une vraie réédition (tome 1 à nouveau) reste à part');
});

test('IndexNow : le plan du site complet ne garde que les adresses du site', async () => {
  const { urlsDuPlan, urlsAEnvoyer } = await import('../scripts/indexnow.mjs');
  assert.deepEqual(urlsDuPlan('<urlset><url><loc>https://prochaintome.fr/</loc></url><url><loc>https://ailleurs.fr/x/</loc></url><url><loc> https://prochaintome.fr/serie/one-piece/ </loc></url></urlset>'), ['https://prochaintome.fr/', 'https://prochaintome.fr/serie/one-piece/']);
  assert.ok(!urlsAEnvoyer({ dossier: null }).some((u) => u.includes('/anime/')), 'plus de page anime envoyée');
});

test('Couvertures : les images « pas de couverture » des éditeurs sont ignorées', async () => {
  const { couvertureValable } = await import('../scripts/lib.mjs');
  assert.equal(couvertureValable('https://www.kana.fr/wp-content/themes/kana/assets/images/kana-default.png?x70010'), false);
  assert.equal(couvertureValable('https://www.akata.fr/sites/default/files/styles/x/public/default_images/no-couv_2_0.jpg'), false);
  assert.equal(couvertureValable('https://www.editions-delcourt.fr/sites/default/files/styles/catalogue/public/product/9782413092445.jpg'), true);
  assert.equal(couvertureValable('http://exemple.fr/a.jpg'), false);
});
