/* Accueil : « Quand sort le prochain tome de… ? ».
   L'index des réponses (/data/reponses.json, une entrée par série) est chargé à la première saisie,
   ou tout de suite si l'adresse contient ?s=<série> (liens des réseaux sociaux). Aucune donnée n'est envoyée. */
(function () {
  'use strict';
  var form = document.getElementById('rep-form');
  if (!form) return;
  var input = document.getElementById('rep-q'), sug = document.getElementById('rep-sug'), card = document.getElementById('rep-card');
  var MOIS = ['janvier', 'février', 'mars', 'avril', 'mai', 'juin', 'juillet', 'août', 'septembre', 'octobre', 'novembre', 'décembre'];
  var JOURS = ['dimanche', 'lundi', 'mardi', 'mercredi', 'jeudi', 'vendredi', 'samedi'];
  var data = null, loading = null, items = [], cur = -1;

  var norm = function (s) { return String(s || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim(); };
  var squash = function (s) { return norm(s).replace(/ /g, ''); };
  function h(tag, cls, txt) { var e = document.createElement(tag); if (cls) e.className = cls; if (txt != null) e.textContent = txt; return e; }
  function frDate(d) { var p = d.split('-'), dt = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])); return JOURS[dt.getUTCDay()] + ' ' + (+p[2] === 1 ? '1er' : +p[2]) + ' ' + MOIS[+p[1] - 1] + ' ' + p[0]; }
  var MOISC = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  function frShort(d) { var p = d.split('-'); return +p[2] + ' ' + MOISC[+p[1] - 1] + ' ' + p[0]; }
  function moisFr(ym) { var p = ym.split('-'); return MOIS[+p[1] - 1] + ' ' + p[0]; }
  function estTxt(e) { if (e.a === e.b) return 'en ' + moisFr(e.a); var pa = e.a.split('-'); return 'entre ' + MOIS[+pa[1] - 1] + (pa[0] === e.b.slice(0, 4) ? '' : ' ' + pa[0]) + ' et ' + moisFr(e.b); }
  function tomeLbl(t) { return t ? (/^\d/.test(t) ? 'le tome ' + t : t) : 'le prochain volume'; }

  // Reconstitue le fichier compacté par le build (v: 2) : slug, éditeur, adresses de couvertures.
  function deplier(j) {
    if (!j || j.v !== 2 || j._d) return j;
    var cv = j.cv || {}, ed = j.ed || [];
    var slug = function (s) { return String(s).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, ''); };
    var url = function (c, k) { if (!c) return ''; if (c === 's') return cv.s + k + '.webp'; if (c.slice(0, 2) === 's/') return cv.s + c.slice(2) + '.webp'; if (c.slice(0, 2) === 'i/') return cv.i + c.slice(2) + '.webp'; return c; };
    for (var i = 0; i < j.r.length; i++) {
      var x = j.r[i];
      if (!x.k) x.k = slug(x.n);
      x.e = typeof x.e === 'number' ? ed[x.e] || '' : (x.e || '');
      x.a = x.a || ''; x.x = x.x || null;
      x.c = url(x.c, x.k); if (x.c2) x.c2 = url(x.c2, x.k);
    }
    j._d = true;
    return j;
  }
  function load() {
    if (data) return Promise.resolve(data);
    if (!loading) loading = fetch('/data/reponses.json').then(function (r) { return r.json(); }).then(function (j) {
      data = deplier(j); j = data;
      for (var i = 0; i < j.r.length; i++) { var x = j.r[i]; x._n = norm(x.n); x._q = squash(x.n); x._a = norm(x.a); }
      return j;
    });
    return loading;
  }

  /* Classement : début du nom > début d'un mot > contenu ; bonus aux séries qui ont un tome annoncé, puis aux plus longues. */
  function search(q) {
    var nq = norm(q), sq = squash(q);
    if (sq.length < 2) return [];
    var out = [];
    for (var i = 0; i < data.r.length; i++) {
      var x = data.r[i], sc = 0;
      if (x._n.indexOf(nq) === 0 || x._q.indexOf(sq) === 0) sc = 4;
      else if ((' ' + x._n).indexOf(' ' + nq) > -1) sc = 3;
      else if (x._q.indexOf(sq) > -1) sc = 2;
      else if (x._a && x._a.indexOf(nq) > -1) sc = 1;
      if (!sc) continue;
      // à score égal : popularité AniList d'abord (jusqu'à ~0,6), puis tome annoncé, puis nombre de tomes
      out.push([sc + Math.log10((x.p || 0) + 1) / 10 + (x.x ? 0.05 : 0) + Math.min(x.nb || 0, 100) / 10000, x]);
    }
    out.sort(function (a, b) { return b[0] - a[0]; });
    return out.slice(0, 8).map(function (p) { return p[1]; });
  }

  function renderSug() {
    sug.textContent = ''; cur = -1;
    if (!data) return;
    items = search(input.value);
    sug.hidden = !items.length;
    input.setAttribute('aria-expanded', items.length ? 'true' : 'false');
    items.forEach(function (x, i) {
      var li = h('li'); li.setAttribute('role', 'option'); li.id = 'rep-o' + i;
      /* couverture (tome 1 de la série) à gauche du nom ; repli neutre si l'image manque */
      var th = h('span', 'rep-th');
      couverture(th, x, 32, 48, '');
      li.appendChild(th);
      li.appendChild(h('strong', 'rep-nm', x.n));
      var meta = h('span', 'muted'); var esT = !x.x && x.es && x.l && /^\d+$/.test(String(x.l.t || '')) ? String(+x.l.t + 1) : ''; if (x.x && x.x.t) meta.appendChild(h('b', 'rep-sug-t', (/^\d/.test(x.x.t) ? 'tome ' : '') + x.x.t)); else if (esT) meta.appendChild(h('b', 'rep-sug-t', 'tome ' + esT + ' · ')); li.appendChild(meta); meta.appendChild(document.createTextNode(x.x ? (x.x.t ? ' · ' : '') + frShort(x.x.d) : x.es ? 'estimé ' + estTxt(x.es) : (x.nb ? x.nb + (x.nb > 1 ? ' tomes parus' : ' tome paru') : '')));
      li.addEventListener('mousedown', function (e) { e.preventDefault(); choose(x); });
      sug.appendChild(li);
    });
  }
  function move(d) {
    if (!items.length) return;
    cur = (cur + d + items.length) % items.length;
    var lis = sug.children;
    for (var i = 0; i < lis.length; i++) lis[i].classList.toggle('on', i === cur);
    input.setAttribute('aria-activedescendant', 'rep-o' + cur);
  }

  function choose(x) {
    sug.hidden = true; input.setAttribute('aria-expanded', 'false');
    input.value = x.n;
    show(x);
    try { history.replaceState(null, '', '/?s=' + encodeURIComponent(x.k)); } catch (e) { /* sans importance */ }
  }

  // Couverture avec secours : vignette du catalogue, puis couverture de l'éditeur, puis une vignette au nom de la série.
  var okUrl = function (u) { return u && /^(https:\/\/|\/cdn-cgi\/)/.test(u); };
  function sansCouv(box, x) {
    box.classList.add('no-cov');
    var mots = x.n.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
    box.appendChild(h('span', 'cov-ini', (mots.length > 1 ? mots[0][0] + mots[1][0] : (mots[0] || '?').slice(0, 2)).toUpperCase()));
    if (box.classList.contains('rep-cover')) box.appendChild(h('span', 'cov-nm', x.n));
  }
  function couverture(box, x, w, hgt, alt) {
    var urls = [x.c, x.c2].filter(okUrl);
    if (!urls.length) return sansCouv(box, x);
    var im = h('img'); im.alt = alt; im.width = w; im.height = hgt; im.loading = 'lazy'; im.decoding = 'async'; im.referrerPolicy = 'no-referrer';
    var i = 0;
    im.onerror = function () { i++; if (i < urls.length) im.src = urls[i]; else { im.remove(); sansCouv(box, x); } };
    im.src = urls[0];
    box.appendChild(im);
  }

  function show(x) {
    card.textContent = '';
    card.hidden = false;
    var wrap = h('div', 'rep-in');
    var cv = h('span', 'rep-cover');
    couverture(cv, x, 120, 180, 'Couverture de ' + x.n);
    wrap.appendChild(cv);
    var today = data.today;
    var t = h('div', 'rep-txt');
    t.appendChild(h('p', 'rep-serie', x.n + (x.e ? ' · ' + x.e : '')));
    // Numéro du tome en grand : tome annoncé, sinon le suivant du dernier paru (estimation), sinon le dernier paru.
    var num = '', lib = '';
    var court = function (v) { v = String(v || '').trim(); return v && v.length <= 7 ? v.replace(/^tome\s*/i, '') : ''; };
    if (x.x && court(x.x.t)) { num = court(x.x.t); lib = x.x.d > today ? 'Prochain tome' : 'Nouveau tome'; }
    else if (x.l && /^\d+$/.test(String(x.l.t || ''))) {
      if (x.es) { num = String(+x.l.t + 1); lib = 'Prochain tome'; } else { num = String(x.l.t); lib = 'Dernier paru'; }
    }
    if (num) {
      var badge = h('div', 'rep-num' + (lib === 'Dernier paru' ? ' rep-num-old' : ''));
      badge.appendChild(h('span', 'rep-num-l', lib));
      badge.appendChild(h('b', 'rep-num-n', num));
      badge.setAttribute('aria-label', lib + ' : tome ' + num);
      t.appendChild(badge);
    }
    var ans = h('p', 'rep-ans');
    if (x.x) {
      var st = x.x.s === 'c' ? 'Date confirmée par l\'éditeur' : x.x.s === 'a' ? 'Date prévue au planning de l\'éditeur, peut encore bouger' : 'Date estimée, peut encore bouger';
      var lbl = tomeLbl(x.x.t);
      ans.appendChild(document.createTextNode(lbl.charAt(0).toUpperCase() + lbl.slice(1) + (x.x.d === today ? ' sort ' : ' sortira le ')));
      ans.appendChild(h('strong', '', x.x.d === today ? 'aujourd\'hui' : frDate(x.x.d)));
      ans.appendChild(document.createTextNode('.'));
      t.appendChild(ans);
      t.appendChild(h('p', 'rep-st s-' + x.x.s, st));
    } else {
      if (x.es) {
        ans.appendChild(document.createTextNode('Aucun tome annoncé. Prochain tome estimé '));
        ans.appendChild(h('strong', '', estTxt(x.es)));
        ans.appendChild(document.createTextNode('.'));
        t.appendChild(ans);
        t.appendChild(h('p', 'rep-st s-e', 'Estimation d\'après le rythme de la série, non annoncée par l\'éditeur'));
      } else {
        ans.appendChild(document.createTextNode('Aucun nouveau tome n\'est annoncé pour le moment.'));
        t.appendChild(ans);
      }
      if (x.l && (x.l.t || x.l.y || x.l.d)) t.appendChild(h('p', 'muted', 'Dernier tome paru en France : ' + (x.l.t ? (/^\d/.test(x.l.t) ? 'tome ' + x.l.t : x.l.t) : '') + (x.l.d ? ' (' + frShort(x.l.d) + ')' : x.l.y ? ' (' + x.l.y + ')' : '') + (x.nb ? ' · ' + x.nb + (x.nb > 1 ? ' tomes parus' : ' tome paru') : '') + '.'));
    }
    var act = h('div', 'rep-act');
    var f = h('button', 'follow', 'Suivre'); f.type = 'button'; f.setAttribute('data-s', x.k); f.setAttribute('data-n', x.n);
    act.appendChild(f);
    // boutons d'affiliation, à gauche de « Voir la fiche complète »
    var sh = data.sh || {}, aff = false;
    function bouton(id, nom, modele, cle, pre) {
      if (!modele || !cle) return;
      var a = h('a', 'stream shop rep-shop s-' + id, (pre ? 'Précommander' : 'Acheter') + ' sur ' + nom);
      a.href = modele.replace('{i}', cle); a.rel = 'sponsored noopener'; a.target = '_blank';
      a.setAttribute('data-sh', id); a.setAttribute('data-k', x.k);
      act.appendChild(a); aff = true;
    }
    if (x.ba) bouton('amazon', 'Amazon', sh.a, x.ba, x.bp); else bouton('amazon', 'Amazon', sh.as, x.bi, x.bp);
    bouton('ludum', 'Ludum', sh.l, x.bl, x.lp);
    var fiche = h('a', 'rep-fiche', 'Voir la fiche complète'); fiche.href = '/serie/' + x.k + '/';
    act.appendChild(fiche);
    t.appendChild(act);
    if (aff) t.appendChild(h('p', 'muted rep-affil', 'Lien d\'affiliation : il ne change pas le prix, mais peut rapporter une petite commission au site.'));
    wrap.appendChild(t);
    card.appendChild(wrap);
    if (window.mcPaint) window.mcPaint();
  }

  // partagés avec le carrousel des séries suivies (suivies.js) : un seul chargement des données, clic = carte réponse
  window.ptRepLoad = load;
  window.repChoisir = function (k) {
    load().then(function () {
      for (var i = 0; i < data.r.length; i++) if (data.r[i].k === k) { choose(data.r[i]); break; }
      card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    });
  };
  input.addEventListener('focus', load, { once: true });
  input.addEventListener('input', function () { load().then(renderSug); });
  input.addEventListener('keydown', function (e) {
    if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
    else if (e.key === 'Escape') { sug.hidden = true; }
  });
  input.addEventListener('blur', function () { setTimeout(function () { sug.hidden = true; }, 150); });
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    load().then(function () { var r = items.length ? items : search(input.value); if (cur > -1 && items[cur]) choose(items[cur]); else if (r[0]) choose(r[0]); else { card.hidden = false; card.textContent = ''; card.appendChild(h('p', 'rep-ans', 'Aucune série trouvée pour « ' + input.value + ' ». Essaie un autre titre.')); } });
  });

  /* ?s=<série> : réponse affichée d'emblée (liens des réseaux sociaux) */
  var m = /[?&]s=([^&#]+)/.exec(location.search);
  if (m) load().then(function () { var k = decodeURIComponent(m[1]); for (var i = 0; i < data.r.length; i++) if (data.r[i].k === k) { choose(data.r[i]); break; } });
})();
