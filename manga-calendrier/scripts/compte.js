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

  function tableau(me) {
    app.textContent = '';
    if (q.get('connecte') === 'nouveau') app.appendChild(msg('Bienvenue ! Ton compte est créé et tes séries suivies y sont enregistrées.', 'ok'));
    else if (q.get('connecte')) app.appendChild(msg('Te voilà connecté.', 'ok'));
    app.appendChild(h('section', { cls: 'panel compte-box' }, [
      h('h2', { text: 'Ton compte' }),
      h('p', {}, ['Adresse : ', h('strong', { text: me.email }), ' · inscrit depuis le ' + me.depuis.split('-').reverse().join('/')]),
      h('p', {}, [String(me.suivies.length) + (me.suivies.length > 1 ? ' séries suivies. ' : ' série suivie. '), h('a', { href: '/mon-planning/', text: 'Voir mon planning' })]),
    ]));
    var prefBox = h('fieldset', { cls: 'panel compte-box' }, [h('legend', { text: 'M\'envoyer un e-mail quand…' })]);
    var etat = h('p', { cls: 'muted', 'aria-live': 'polite' });
    PREFS.forEach(function (p) {
      var c = h('input', { type: 'checkbox', 'data-p': p[0] });
      c.checked = !!me.prefs[p[0]];
      prefBox.appendChild(h('label', { cls: 'chk' }, [c, ' ' + p[1]]));
    });
    prefBox.appendChild(h('p', { cls: 'muted', text: 'Au plus un e-mail par jour, qui regroupe tout.' }));
    prefBox.appendChild(etat);
    prefBox.addEventListener('change', function () {
      var p = {};
      prefBox.querySelectorAll('input[data-p]').forEach(function (c) { p[c.getAttribute('data-p')] = c.checked ? 1 : 0; });
      api('prefs', { prefs: p }).then(function (r) { etat.textContent = r.ok ? 'Réglages enregistrés.' : 'Erreur, réessaie.'; });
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
