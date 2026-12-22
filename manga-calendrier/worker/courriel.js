// Envoi d'e-mails par Resend (offre gratuite : 100 e-mails par jour). Aucune adresse postale exigée.
// Secrets du Worker : RESEND_API_KEY (obligatoire pour envoyer), EMAIL_FROM (facultatif, défaut alertes@prochaintome.fr).
// Sans clé : sur la copie de travail (variable DEV_MAGIC_LINK = "1"), rien n'est envoyé et l'appelant reçoit { dev: true } ;
// sur le site en ligne, l'envoi échoue proprement (erreur) pour que rien ne passe inaperçu.

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Compteur d'e-mails envoyés par jour et par type (alerte, connexion, prevenance), pour le tableau de bord. Ne bloque jamais l'envoi. */
async function compter(env, type) {
  if (!env.DB || !type) return;
  try { await env.DB.prepare('INSERT INTO envois (day, type, n) VALUES (?, ?, 1) ON CONFLICT (day, type) DO UPDATE SET n = n + 1').bind(new Date().toISOString().slice(0, 10), type).run(); } catch (e) { /* table absente : sans importance */ }
}

export async function envoyer(env, { to, subject, html, text, headers, type }, fetchFn = fetch) {
  if (!env.RESEND_API_KEY) {
    if (env.DEV_MAGIC_LINK === '1') { console.log(`courriel (essai, non envoyé) -> ${to} : ${subject}`); await compter(env, type); return { ok: true, dev: true }; }
    throw new Error('secret RESEND_API_KEY absent : aucun e-mail ne peut partir');
  }
  const r = await fetchFn('https://api.resend.com/emails', {
    method: 'POST',
    headers: { Authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({ from: `Prochain Tome <${env.EMAIL_FROM || 'alertes@prochaintome.fr'}>`, to: [to], subject, html, text, ...(headers ? { headers } : {}) }),
  });
  if (!r.ok) throw new Error(`Resend ${r.status} : ${(await r.text()).slice(0, 200)}`);
  await compter(env, type);
  return { ok: true };
}

/** Gabarit commun : titre, paragraphes, liste d'éléments (texte + lien), bouton, pied de page. Renvoie { html, text }. */
export function gabarit({ titre, lignes = [], elements = [], bouton, pied = '', liens = [] }) {
  const html = `<!doctype html><html lang="fr"><body style="margin:0;background:#f6f3ec;font-family:system-ui,-apple-system,Segoe UI,sans-serif;color:#111">
<div style="max-width:560px;margin:0 auto;padding:24px 16px">
<div style="font-weight:800;font-size:20px;margin-bottom:16px"><span style="background:#ffd21f;padding:2px 8px;border:2px solid #111">Prochain Tome</span></div>
<div style="background:#fff;border:2px solid #111;border-radius:10px;padding:20px">
<h1 style="font-size:20px;margin:0 0 12px">${esc(titre)}</h1>
${lignes.map((l) => `<p style="margin:0 0 12px;line-height:1.5">${esc(l)}</p>`).join('')}
${elements.length ? `<ul style="padding-left:18px;margin:0 0 12px">${elements.map((e) => `<li style="margin:0 0 10px;line-height:1.45">${e.lien ? `<a href="${esc(e.lien)}" style="color:#111;font-weight:700">${esc(e.titre)}</a>` : `<strong>${esc(e.titre)}</strong>`}<br>${esc(e.texte || '')}${e.achat ? ` · <a href="${esc(e.achat)}" style="color:#111">${esc(e.achatTexte || 'Précommander')}</a>` : ''}</li>`).join('')}</ul>` : ''}
${bouton ? `<p style="margin:16px 0"><a href="${esc(bouton.url)}" style="display:inline-block;background:#ffd21f;color:#111;font-weight:800;text-decoration:none;padding:12px 18px;border:2px solid #111;border-radius:8px">${esc(bouton.texte)}</a></p>` : ''}
</div>
<p style="font-size:12px;color:#555;line-height:1.5;margin-top:14px">${esc(pied)}${liens.map((l) => ` <a href="${esc(l.url)}" style="color:#555">${esc(l.texte)}</a>`).join(' ·')}</p>
</div></body></html>`;
  const text = [titre, '', ...lignes, ...elements.map((e) => `- ${e.titre} : ${e.texte || ''}${e.lien ? ` ${e.lien}` : ''}`), bouton ? `\n${bouton.texte} : ${bouton.url}` : '', '', pied, ...liens.map((l) => `${l.texte} : ${l.url}`)].join('\n');
  return { html, text };
}
