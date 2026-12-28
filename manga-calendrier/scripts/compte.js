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

  var ERREURS = { lien: 'Ce lien de connexion n\'est pas valide.', expire: 'Ce lien a expiré ou a déjà servi : demande-en un nouveau, ou saisis le code à 6 chiffres reçu dans l\'e-mail.', consentement: 'Il faut accepter la création du compte.' };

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
        out.appendChild(msg('C\'est parti : ouvre l\'e-mail envoyé à ' + email.value + ' et clique sur le lien (valable 15 minutes). Pense à regarder dans les courriers indésirables.', 'ok'));
        out.appendChild(boiteCode(email.value, r.dev_code));
        if (r.dev_lien) out.appendChild(h('p', { cls: 'muted' }, ['Copie de travail, pas d\'e-mail envoyé : ', h('a', { href: r.dev_lien, text: 'ouvrir le lien de connexion' })]));
      });
    });
    app.appendChild(form);
    var loc = ls('mc-suivi', []);
    if (loc.length) app.appendChild(carrousel(loc.slice(), function (k) { retirerLocal(k); return Promise.resolve(); }));
    placerCollection();
  }

  // Saisie du code à 6 chiffres de l'e-mail : permet de se connecter ici même si l'e-mail est lu sur un autre appareil
  function boiteCode(adresse, devCode) {
    var champ = h('input', { type: 'text', id: 'c-code', inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: '6', autocomplete: 'one-time-code', placeholder: '123456', required: 'required' });
    var etat = h('div', { 'aria-live': 'polite' });
    var f = h('form', { cls: 'compte-code' }, [
      h('p', { text: 'Tu lis l\'e-mail sur un autre appareil ? Saisis ici le code à 6 chiffres qu\'il contient pour te connecter sur celui-ci.' }),
      h('label', { for: 'c-code', text: 'Code de l\'e-mail' }), champ,
      h('button', { type: 'submit', text: 'Valider le code' }), etat,
    ]);
    if (devCode) champ.value = devCode;
    f.addEventListener('submit', function (e) {
      e.preventDefault(); etat.textContent = '';
      api('code', { email: adresse, code: champ.value }).then(function (r) {
        if (r.ok && r.retour) { location.href = r.retour; return; }
        etat.appendChild(msg(r.erreur || 'Erreur, réessaie.', 'err'));
      });
    });
    return f;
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

  var carrousel = function (liste, retirer) { return window.ptCarrousel(liste, retirer, {}); };
  function retirerLocal(k) { var loc = ls('mc-suivi', []), i = loc.indexOf(k); if (i > -1) { loc.splice(i, 1); try { localStorage.setItem('mc-suivi', JSON.stringify(loc)); } catch (e) { /* plein */ } } }

  // Section « Ma collection » (rendue par collection.js) : placée juste sous le carrousel des séries suivies
  function placerCollection() { var c = document.getElementById('coll-box'); if (c) app.appendChild(c); }
  // Collection enregistrée sur le compte : fusionnée avec celle du navigateur (rien n'est perdu d'un côté ni de l'autre)
  function fusionnerCollection(coll) {
    if (!coll || typeof coll !== 'object') return;
    var change = false;
    var own = ls('mc-own', {}), srvOwn = coll['mc-own'] || {};
    if (Array.isArray(own) || typeof own !== 'object') own = {};
    Object.keys(srvOwn).forEach(function (k) {
      if (!Array.isArray(srvOwn[k])) return;
      var a = Array.isArray(own[k]) ? own[k] : [];
      srvOwn[k].forEach(function (n) { if (a.indexOf(n) < 0) { a.push(n); change = true; } });
      own[k] = a;
    });
    ['mc-tome', 'mc-statut'].forEach(function (cle) {
      var loc = ls(cle, {}), srv = coll[cle] || {};
      if (typeof loc !== 'object' || !loc) loc = {};
      Object.keys(srv).forEach(function (k) {
        if (loc[k] == null) { loc[k] = srv[k]; change = true; }
        else if (typeof loc[k] === 'object' && typeof srv[k] === 'object') Object.keys(srv[k]).forEach(function (n) { if (loc[k][n] == null) { loc[k][n] = srv[k][n]; change = true; } });
      });
      try { localStorage.setItem(cle, JSON.stringify(loc)); } catch (e) { /* plein */ }
    });
    try { localStorage.setItem('mc-own', JSON.stringify(own)); } catch (e) { /* plein */ }
    if (change && window.mcRender) window.mcRender();
    if (window.ptCollSync) window.ptCollSync();
  }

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
    placerCollection();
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
    fusionnerCollection(me.coll); // d'abord la collection du compte dans le navigateur, puis l'import (qui fusionne aussi côté serveur)
    (q.get('connecte') ? importerLocal() : Promise.resolve(me)).then(function (r) { tableau(r.ok ? r : me); });
  }).catch(function () { app.textContent = ''; app.appendChild(msg('Le service des comptes ne répond pas pour le moment. Réessaie plus tard.', 'err')); });
})();
