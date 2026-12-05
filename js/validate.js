/* SEF: page opened from the "Validate Email" button in the Secure Token email. */
(function () {
  'use strict';
  const { api, el } = SEF;
  const main = document.getElementById('main');
  const secret = (new URLSearchParams(location.search).get('t') || '').replace(/[^A-Za-z0-9_-]/g, '');
  history.replaceState(null, '', location.pathname); // keep the link secret out of the address bar
  const sheet = (...kids) => main.replaceChildren(el('section', { class: 'sheet narrow' }, ...kids));
  const fail = (msg) => sheet(el('div', { class: 'label' }, 'Secure Token'), el('h1', { style: 'margin:6px 0 14px' }, 'Link not valid'), el('p', null, msg));

  async function start() {
    if (!secret) return fail('This Validate Email link is incomplete. Please use the button in your email.');
    let info;
    try { info = await api('/api/auth/link', { method: 'POST', json: { secret, confirm: false } }); } catch (e) { return fail(e.message); }
    const btn = el('button', { class: 'btn primary' }, 'Validate Email →');
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    sheet(
      SEF.sealMark(),
      el('div', { class: 'label' }, 'Secure Token'),
      el('h1', { style: 'margin:6px 0 14px' }, 'Validate Email'),
      el('p', null, 'Confirm that you want to sign in to SEF as ', el('strong', null, info.email), '.'),
      el('p', { class: 'notice' }, 'Only continue if you requested this yourself, just now.'),
      btn, msg);
    btn.addEventListener('click', async () => {
      btn.disabled = true; btn.textContent = 'Validating…';
      try {
        const d = await api('/api/auth/link', { method: 'POST', json: { secret, confirm: true } });
        const isMsg = (d.returnTo || '').indexOf('/message/') === 0;
        sheet(
          el('div', { class: 'label' }, 'Confirmed'),
          el('h1', { style: 'margin:6px 0 14px' }, 'Email validated'),
          el('p', null, el('strong', null, d.email), ' is verified.'),
          el('p', null, 'If you started on another tab or device, it will continue by itself within a few seconds — you can close this tab.'),
          isMsg
            ? el('p', { class: 'hint' }, 'To open the message here instead, press “Access Secure Private Message” in your message email again — that personal link carries the decryption key.')
            : el('p', null, el('a', { class: 'btn primary', href: 'app.html' }, 'Continue →')));
      } catch (e) {
        msg.textContent = e.message;
        btn.disabled = false; btn.textContent = 'Validate Email →';
      }
    });
  }
  start();
})();
