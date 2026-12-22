/* Page « Mon compte » (refonte, étape 3) : connexion par lien e-mail, réglages des alertes, export et suppression.
   À la première connexion, les séries suivies et la collection déjà enregistrées dans le navigateur sont envoyées au compte. */
(function () {
  'use strict';
  var app = document.getElementById('compte-app');
  if (!app) return;
  var q = new URLSearchParams(location.search);
  var PREFS = [['nouveau', 'Un nouveau tome est daté'], ['report', 'Une date change (report ou avance)'], ['precommande', 'La précommande ouvre (30 jours avant)'], ['sortie', 'Le jour de la sortie'], ['edition', 'Une édition spéciale est annoncée'], ['hebdo', 'Récap de la semaine, le lundi']];
  function h(tag, attrs, kids) {
    var e = document.createElement(tag);
    for (var k in attrs || {}) { if (k === 'text') e.textContent = attrs[k]; else if (k === 'cls') e.className = attrs[k]; else e.setAttribute(k, attrs[k]); }
    (kids || []).forEach(function (c) { if (c) e.appendChild(typeof c === 'string' ? document.createTextNode(c) : c); });
    return e;
  }
  function ls(key, fb) { try { var v = JSON.parse(localStorage.getItem(key) || 'null'); return v == null ? fb : v; } catch (e) { return fb; } }
  function api(chemin, body) {
    return fetch('/api/compte/' + chemin, body === undefined ? { credentials: 'same-origin' } : { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { j._status = r.status; return j; }); });
  }
  function msg(texte, cls) { var p = h('p', { cls: 'compte-msg ' + (cls || ''), role: 'status', text: texte }); return p; }

  var ERREURS = { lien: 'Ce lien de connexion n\'est pas valide.', expire: 'Ce lien a expiré ou a déjà servi : demande-en un nouveau.', consentement: 'Il faut accepter la création du compte.' };

  function connexion() {
    app.textContent = '';
    if (q.get('erreur')) app.appendChild(msg(ERREURS[q.get('erreur')] || 'La connexion a échoué.', 'err'));
    if (q.get('desinscrit')) app.appendChild(msg('C\'est noté : tu ne recevras plus aucune alerte. Tu peux les réactiver ici après connexion.', 'ok'));
    var email = h('input', { type: 'email', id: 'c-email', required: 'required', autocomplete: 'email', placeholder: 'ton@adresse.fr' });
    var consent = h('input', { type: 'checkbox', id: 'c-consent' });
    var out = h('div', { 'aria-live': 'polite' });
    var form = h('form', { cls: 'compte-form panel' }, [
      h('h2', { text: 'Recevoir un e-mail quand ton prochain tome est annoncé' }),
      h('p', { text: 'Pas de mot de passe : on t\'envoie un lien de connexion. Une seule adresse e-mail est enregistrée, rien d\'autre.' }),
      h('label', { for: 'c-email', text: 'Adresse e-mail' }), email,
      h('label', { cls: 'chk' }, [consent, ' Je crée mon compte et j\'accepte de recevoir les alertes des séries que je suis (au plus un e-mail par jour, désinscription en un clic). ', h('a', { href: '/mentions-legales/#donnees', text: 'Données personnelles' })]),
      h('button', { type: 'submit', text: 'Recevoir mon lien' }), out,
    ]);
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      out.textContent = '';
      api('lien', { email: email.value, consent: consent.checked, retour: q.get('retour') || '/mon-compte/' }).then(function (r) {
        if (!r.ok) { out.appendChild(msg(r.erreur === 'consentement requis pour créer un compte' ? 'Première visite ? Coche la case pour créer ton compte.' : (r.erreur || 'Erreur, réessaie.'), 'err')); return; }
        out.appendChild(msg('C\'est parti : ouvre l\'e-mail envoyé à ' + email.value + ' et clique sur le lien (valable 15 minutes).', 'ok'));
        if (r.dev_lien) out.appendChild(h('p', { cls: 'muted' }, ['Copie de travail, pas d\'e-mail envoyé : ', h('a', { href: r.dev_lien, text: 'ouvrir le lien de connexion' })]));
      });
    });
    app.appendChild(form);
    var loc = ls('mc-suivi', []);
    if (loc.length) app.appendChild(carrousel(loc.slice(), function (k) { retirerLocal(k); return Promise.resolve(); }));
  }

  function importerLocal() {
    var coll = { 'mc-own': ls('mc-own', {}), 'mc-tome': ls('mc-tome', {}), 'mc-statut': ls('mc-statut', {}) };
    return api('importer', { suivies: ls('mc-suivi', []), coll: coll }).then(function (r) {
      if (r.ok && Array.isArray(r.suivies)) {
        var loc = ls('mc-suivi', []);
        r.suivies.forEach(function (s) { if (loc.indexOf(s) < 0) loc.push(s); });
        try { localStorage.setItem('mc-suivi', JSON.stringify(loc)); } catch (e) { /* stockage plein */ }
      }
      return r;
    });
  }

  /* ------------------------------------------------ séries suivies : carrousel des couvertures */
  var MOIS = ['janv.', 'févr.', 'mars', 'avr.', 'mai', 'juin', 'juil.', 'août', 'sept.', 'oct.', 'nov.', 'déc.'];
  function court(d) { var p = d.split('-'); return +p[2] + ' ' + MOIS[+p[1] - 1] + ' ' + p[0]; }
  function mois(ym) { var p = ym.split('-'); return MOIS[+p[1] - 1] + ' ' + p[0]; }
  var donnees = null;
  function charger() { if (!donnees) donnees = fetch('/data/reponses.json').then(function (r) { return r.json(); }).then(function (j) { var m = {}; j.r.forEach(function (x) { m[x.k] = x; }); return m; }).catch(function () { return {}; }); return donnees; }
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
  function carrousel(liste, retirer) {
    var sec = h('section', { cls: 'panel compte-box cs-box', 'aria-labelledby': 'cs-t' });
    sec.appendChild(h('h2', { id: 'cs-t', text: 'Mes séries suivies' }));
    var corps = h('div'); sec.appendChild(corps);
    function dessiner() {
      corps.textContent = '';
      if (!liste.length) { corps.appendChild(h('p', { cls: 'muted' }, ['Tu ne suis aucune série pour le moment. Cherche une série depuis l\'', h('a', { href: '/', text: 'accueil' }), ' et clique sur « Suivre ».'])); return; }
      corps.appendChild(h('p', { cls: 'muted', text: liste.length + (liste.length > 1 ? ' séries suivies, la prochaine sortie en premier.' : ' série suivie.') }));
      charger().then(function (m) {
        var tri = liste.slice().sort(function (a, b) {
          var xa = m[a], xb = m[b], da = xa && xa.x ? xa.x.d : '9999', db = xb && xb.x ? xb.x.d : '9999';
          return da < db ? -1 : da > db ? 1 : String(xa ? xa.n : a).localeCompare(String(xb ? xb.n : b), 'fr');
        });
        var piste = h('ul', { cls: 'cs-track', tabindex: '0', 'aria-label': 'Couvertures de mes séries suivies' });
        tri.forEach(function (k) {
          var x = m[k], nom = x ? x.n : k.replace(/-/g, ' ');
          var suppr = h('button', { type: 'button', cls: 'cs-x', 'aria-label': 'Ne plus suivre ' + nom, title: 'Ne plus suivre', text: '×' });
          suppr.addEventListener('click', function () { suppr.disabled = true; retirer(k).then(function () { liste.splice(liste.indexOf(k), 1); dessiner(); }); });
          var lien = h('a', { href: '/?s=' + encodeURIComponent(k), cls: 'cs-lien' }, [vignette(x, nom), h('strong', { cls: 'cs-nom', text: nom }), h('span', { cls: 'cs-info' + (x && x.x ? ' cs-date' : ''), text: infoTome(x) })]);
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
    return sec;
  }
  function retirerLocal(k) { var loc = ls('mc-suivi', []), i = loc.indexOf(k); if (i > -1) { loc.splice(i, 1); try { localStorage.setItem('mc-suivi', JSON.stringify(loc)); } catch (e) { /* plein */ } } }

  function tableau(me) {
    app.textContent = '';
    if (q.get('connecte') === 'nouveau') app.appendChild(msg('Bienvenue ! Ton compte est créé et tes séries suivies y sont enregistrées.', 'ok'));
    else if (q.get('connecte')) app.appendChild(msg('Te voilà connecté.', 'ok'));
    var titre = h('h2', { text: me.pseudo ? 'Salut, ' + me.pseudo + ' !' : 'Ton compte' });
    var pIn = h('input', { type: 'text', id: 'c-pseudo', maxlength: '20', autocomplete: 'nickname', placeholder: 'Choisis un pseudo', value: me.pseudo || '' });
    var pBtn = h('button', { type: 'submit', text: 'Enregistrer' });
    var pEtat = h('p', { cls: 'muted', 'aria-live': 'polite' });
    var pForm = h('form', { cls: 'compte-pseudo' }, [h('label', { for: 'c-pseudo', text: 'Pseudo' }), h('div', { cls: 'compte-ligne' }, [pIn, pBtn]), pEtat]);
    pForm.addEventListener('submit', function (e) {
      e.preventDefault(); pBtn.disabled = true; pEtat.textContent = '';
      api('pseudo', { pseudo: pIn.value }).then(function (r) {
        pBtn.disabled = false;
        if (!r.ok) { pEtat.textContent = r.erreur || 'Erreur, réessaie.'; return; }
        me.pseudo = r.pseudo; pIn.value = r.pseudo; titre.textContent = r.pseudo ? 'Salut, ' + r.pseudo + ' !' : 'Ton compte';
        pEtat.textContent = r.pseudo ? 'Pseudo enregistré.' : 'Pseudo retiré.';
      });
    });
    app.appendChild(h('section', { cls: 'panel compte-box' }, [
      titre,
      h('p', {}, ['Adresse : ', h('strong', { text: me.email }), ' · inscrit depuis le ' + me.depuis.split('-').reverse().join('/')]),
      pForm,
    ]));
    app.appendChild(carrousel(me.suivies.slice(), function (k) { retirerLocal(k); return api('suivre', { s: k, on: false }); }));
    // Alertes e-mail : rien n'est enregistré tant qu'on n'a pas cliqué sur « Enregistrer mes réglages »
    var prefBox = h('form', { cls: 'panel compte-box compte-prefs' }, [h('h2', { text: 'M\'envoyer un e-mail quand…' })]);
    var etat = h('p', { cls: 'muted', 'aria-live': 'polite' });
    PREFS.forEach(function (p) {
      var c = h('input', { type: 'checkbox', 'data-p': p[0] });
      c.checked = !!me.prefs[p[0]];
      prefBox.appendChild(h('label', { cls: 'chk' }, [c, ' ' + p[1]]));
    });
    prefBox.appendChild(h('p', { cls: 'muted', text: 'Au plus un e-mail par jour, qui regroupe tout.' }));
    var save = h('button', { type: 'submit', text: 'Enregistrer mes réglages', disabled: 'disabled' });
    prefBox.appendChild(h('p', { cls: 'compte-act' }, [save]));
    prefBox.appendChild(etat);
    prefBox.addEventListener('change', function () { save.disabled = false; etat.textContent = 'Modifications non enregistrées.'; });
    prefBox.addEventListener('submit', function (e) {
      e.preventDefault();
      var p = {};
      prefBox.querySelectorAll('input[data-p]').forEach(function (c) { p[c.getAttribute('data-p')] = c.checked ? 1 : 0; });
      save.disabled = true; etat.textContent = 'Enregistrement…';
      api('prefs', { prefs: p }).then(function (r) { etat.textContent = r.ok ? 'Réglages enregistrés.' : 'Erreur, réessaie.'; if (!r.ok) save.disabled = false; });
    });
    app.appendChild(prefBox);
    var sortir = h('button', { type: 'button', cls: 'btn-sec', text: 'Me déconnecter' });
    sortir.addEventListener('click', function () { api('deconnexion', {}).then(function () { location.href = '/mon-compte/'; }); });
    var suppr = h('button', { type: 'button', cls: 'btn-danger', text: 'Supprimer mon compte' });
    suppr.addEventListener('click', function () {
      if (!confirm('Supprimer définitivement ton compte, tes séries suivies côté serveur et tes réglages ? Ce que ton navigateur garde n\'est pas touché.')) return;
      api('supprimer', {}).then(function (r) { if (r.ok) { app.textContent = ''; app.appendChild(msg('Ton compte et toutes ses données ont été supprimés.', 'ok')); } });
    });
    app.appendChild(h('section', { cls: 'panel compte-box' }, [
      h('h2', { text: 'Tes données' }),
      h('p', {}, [h('a', { href: '/api/compte/export', text: 'Télécharger toutes mes données (JSON)' })]),
      h('p', { cls: 'compte-act' }, [sortir, suppr]),
    ]));
  }

  api('moi').then(function (me) {
    if (me._status === 401 || !me.ok) { connexion(); return; }
    (q.get('connecte') ? importerLocal() : Promise.resolve(me)).then(function (r) { tableau(r.ok ? r : me); });
  }).catch(function () { app.textContent = ''; app.appendChild(msg('Le service des comptes ne répond pas pour le moment. Réessaie plus tard.', 'err')); });
})();
