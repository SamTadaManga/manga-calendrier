/* Carrousel des couvertures des séries suivies : Mon compte et accueil (sous la recherche). window.ptCarrousel(liste, retirer, options). */
(function () {
  'use strict';
  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) { if (k === 'text') e.textContent = attrs[k]; else if (k === 'cls') e.className = attrs[k]; else e.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  /* ------------------------------------------------ séries suivies : carrousel des couvertures */
  var MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  function court(d) { var p = d.split('-'); return +p[2] + ' ' + MOIS[+p[1] - 1] + ' ' + p[0]; }
  function mois(ym) { var p = ym.split('-'); return MOIS[+p[1] - 1] + ' ' + p[0]; }
  var donnees = null;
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
  function charger() { if (!donnees) donnees = (window.ptRepLoad ? window.ptRepLoad() : fetch('/data/reponses.json').then(function (r) { return r.json(); }).then(deplier)).then(function (j) { var m = {}; j.r.forEach(function (x) { m[x.k] = x; }); return m; }).catch(function () { return {}; }); return donnees; }
  function vignette(x, nom) {
    var box = h('span', { cls: 'cs-cov' });
    var urls = [x && x.c, x && x.c2].filter(function (u) { return u && /^(https:\/\/|\/cdn-cgi\/)/.test(u); });
    function sans() { box.classList.add('no-cov'); var mots = nom.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean); box.appendChild(h('span', { cls: 'cov-ini', text: (mots.length > 1 ? mots[0][0] + mots[1][0] : (mots[0] || '?').slice(0, 2)).toUpperCase() })); box.appendChild(h('span', { cls: 'cov-nm', text: nom })); }
    if (!urls.length) { sans(); return box; }
    var im = h('img', { alt: 'Couverture de ' + nom, width: '120', height: '180', loading: 'lazy', decoding: 'async', referrerpolicy: 'no-referrer' }), i = 0;
    im.onerror = function () { i++; if (i < urls.length) im.src = urls[i]; else { im.remove(); sans(); } };
    im.src = urls[0]; box.appendChild(im);
    return box;
  }
  function infoTome(x) {
    if (!x) return '';
    if (x.x) return (x.x.t ? (/^\d/.test(x.x.t) ? 'T.' + x.x.t : x.x.t) + ' · ' : '') + court(x.x.d);
    if (x.es && x.l && /^\d+$/.test(String(x.l.t || ''))) return 'T.' + (+x.l.t + 1) + ' estimé ' + (x.es.a === x.es.b ? mois(x.es.a) : mois(x.es.a) + ' – ' + mois(x.es.b));
    if (x.l && x.l.t) return 'Dernier : ' + (/^\d/.test(x.l.t) ? 'T.' + x.l.t : x.l.t);
    return 'Aucun tome annoncé';
  }
  window.ptCarrousel = function (liste, retirer, opts) {
    opts = opts || {};
    var sec = h('section', { cls: opts.cls || 'panel compte-box cs-box', 'aria-labelledby': 'cs-t' });
    sec.appendChild(h(opts.titre || 'h2', { id: 'cs-t', text: 'Mes séries suivies' }));
    var corps = h('div'); sec.appendChild(corps);
    function dessiner() {
      corps.textContent = '';
      if (!liste.length) { corps.appendChild(h('p', { cls: 'muted' }, ['Tu ne suis aucune série pour le moment. Cherche une série depuis l\'', h('a', { href: '/', text: 'accueil' }), ' et clique sur « Suivre ».'])); return; }
      if (!opts.compact) corps.appendChild(h('p', { cls: 'muted', text: liste.length + (liste.length > 1 ? ' séries suivies, la prochaine sortie en premier.' : ' série suivie.') }));
      charger().then(function (m) {
        var tri = liste.slice().sort(function (a, b) {
          var xa = m[a], xb = m[b], da = xa && xa.x ? xa.x.d : '9999', db = xb && xb.x ? xb.x.d : '9999';
          return da < db ? -1 : da > db ? 1 : String(xa ? xa.n : a).localeCompare(String(xb ? xb.n : b), 'fr');
        });
        var piste = h('ul', { cls: 'cs-track', tabindex: '0', 'aria-label': 'Couvertures de mes séries suivies' });
        tri.forEach(function (k) {
          var x = m[k], nom = x ? x.n : k.replace(/-/g, ' ');
          var suppr = h('button', { type: 'button', cls: 'cs-x', 'aria-label': 'Ne plus suivre ' + nom, title: 'Ne plus suivre', text: '×' });
          suppr.addEventListener('click', function () { suppr.disabled = true; retirer(k).then(function () { var i = liste.indexOf(k); if (i > -1) { liste.splice(i, 1); dessiner(); } }); });
          var lien = h('a', { href: '/?s=' + encodeURIComponent(k), cls: 'cs-lien' }, [vignette(x, nom), h('strong', { cls: 'cs-nom', text: nom }), h('span', { cls: 'cs-info' + (x && x.x ? ' cs-date' : ''), text: infoTome(x) })]);
          if (opts.surClic) lien.addEventListener('click', function (e) { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); opts.surClic(k); });
          piste.appendChild(h('li', { cls: 'cs-card' }, [lien, suppr]));
        });
        var prev = h('button', { type: 'button', cls: 'cs-nav', 'aria-label': 'Séries précédentes', text: '‹' });
        var next = h('button', { type: 'button', cls: 'cs-nav', 'aria-label': 'Séries suivantes', text: '›' });
        prev.addEventListener('click', function () { piste.scrollBy({ left: -piste.clientWidth * 0.8, behavior: 'smooth' }); });
        next.addEventListener('click', function () { piste.scrollBy({ left: piste.clientWidth * 0.8, behavior: 'smooth' }); });
        corps.appendChild(h('div', { cls: 'cs-car' }, [prev, piste, next]));
      });
    }
    dessiner();
    // mise à jour en direct (bouton Suivre / Suivi ailleurs sur la page) : la série arrive en tête, ou disparaît
    sec.ajouter = function (k) { if (liste.indexOf(k) < 0) { liste.unshift(k); dessiner(); } };
    sec.retirer = function (k) { var i = liste.indexOf(k); if (i > -1) { liste.splice(i, 1); dessiner(); } };
    sec.taille = function () { return liste.length; };
    return sec;
  };

  /* Accueil : le carrousel s'affiche sous la recherche dès qu'on suit au moins une série */
  var place = document.getElementById('rep-suivies');
  if (!place) return;
  var ls = function (key, fb) { try { var v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fb : v; } catch (e) { return fb; } };
  var connecte = /(?:^|;\s*)pt_c=1/.test(document.cookie);
  var api = function (chemin, body) { return fetch('/api/compte/' + chemin, body ? { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).catch(function () { return null; }); };
  var car = null;
  // retrait par la croix : passe par suivi.js (même liste, mêmes boutons « Suivi », compte mis à jour)
  function retirer(k) {
    if (window.ptSuivre) { window.ptSuivre(k, false); return Promise.resolve(); }
    var loc = ls('mc-suivi', []), i = loc.indexOf(k);
    if (i > -1) { loc.splice(i, 1); try { localStorage.setItem('mc-suivi', JSON.stringify(loc)); } catch (e) { /* plein */ } }
    return connecte ? api('suivre', { s: k, on: false }) : Promise.resolve();
  }
  function creer(liste) {
    car = window.ptCarrousel(liste.slice(), retirer, { cls: 'cs-box cs-home', titre: 'h2', compact: true, surClic: function (k) { if (window.repChoisir) window.repChoisir(k); } });
    place.textContent = ''; place.appendChild(car); place.hidden = false;
  }
  var pret = (connecte ? api('moi').then(function (me) { return me && me.ok ? me.suivies : ls('mc-suivi', []); }) : Promise.resolve(ls('mc-suivi', []))).then(function (liste) {
    if (Array.isArray(liste) && liste.length) creer(liste);
  });
  // clic sur « Suivre » / « Suivi » (carte réponse, fiches…) : le carrousel suit sans recharger la page
  window.addEventListener('pt-suivi', function (e) {
    var d = e.detail || {};
    if (!d.k) return;
    pret.then(function () {
      if (d.on) { if (car) car.ajouter(d.k); else creer([d.k]); }
      else if (car) { car.retirer(d.k); if (!car.taille()) { place.hidden = true; place.textContent = ''; car = null; } }
    });
  });
})();
