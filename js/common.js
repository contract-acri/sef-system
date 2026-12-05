/* SEF shared UI helpers + email verification flow */
(function (global) {
  'use strict';

  // All server calls go to the Google Apps Script web app (one /exec URL) as a simple POST,
  // so no CORS pre-flight is needed. The session id lives in this browser's localStorage.
  const SID_KEY = 'sef.sid';
  const mem = {};
  const getSid = () => { try { return localStorage.getItem(SID_KEY) || ''; } catch (e) { return mem.sid || ''; } };
  const setSid = (v) => { mem.sid = v; try { v ? localStorage.setItem(SID_KEY, v) : localStorage.removeItem(SID_KEY); } catch (e) { /* memory only */ } };

  async function api(path, opts = {}) {
    if (!global.SEF_API || /PASTE/.test(global.SEF_API)) throw new Error('SEF is not configured yet: put the Apps Script /exec URL in js/config.js.');
    const req = { method: opts.method || 'GET', path, sid: getSid() };
    if (opts.json !== undefined) req.json = opts.json;
    if (opts.body !== undefined) req.bin = SEFCrypto.b64u(opts.body instanceof Uint8Array ? opts.body : new Uint8Array(opts.body));
    let r;
    try {
      r = await fetch(global.SEF_API, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify(req),
        redirect: 'follow',
        cache: 'no-store',
        credentials: 'omit',
      });
    } catch (e) {
      const x = new Error('Network problem. Check your connection and try again.');
      x.network = true; x.status = 0;
      throw x;
    }
    let d = null;
    try { d = await r.json(); } catch (e) { /* non-JSON */ }
    if (!d) {
      const x = new Error('The server did not answer properly (' + r.status + '). Please try again.');
      x.status = r.status >= 400 ? r.status : 502;
      throw x;
    }
    if (typeof d.sid === 'string') setSid(d.sid);
    if (d.status >= 400) {
      const x = new Error(d.error || 'Request failed (' + d.status + ').');
      x.status = d.status;
      x.data = d;
      throw x;
    }
    return d;
  }

  function el(tag, attrs, ...kids) {
    const n = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === null || v === undefined || v === false) continue;
        if (k === 'class') n.className = v;
        else if (k === 'text') n.textContent = v;
        else if (k.startsWith('on') && typeof v === 'function') n.addEventListener(k.slice(2), v);
        else n.setAttribute(k, v === true ? '' : v);
      }
    }
    for (const k of kids.flat()) {
      if (k === null || k === undefined || k === false) continue;
      n.append(k instanceof Node ? k : document.createTextNode(String(k)));
    }
    return n;
  }

  function fmtBytes(n) {
    if (n < 1024) return n + ' B';
    const u = ['KB', 'MB', 'GB', 'TB'];
    let i = -1;
    do { n /= 1024; i++; } while (n >= 1024 && i < u.length - 1);
    return n.toFixed(n < 10 ? 1 : 0) + ' ' + u[i];
  }
  const fmtDate = (ms) =>
    ms ? new Date(ms).toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }) + ' IST' : '—';
  const fmtTime = (ms) => new Date(ms).toLocaleTimeString('en-GB', { timeZone: 'Asia/Kolkata', hour12: false }) + ' IST';

  function toast(msg, kind) {
    let box = document.getElementById('toasts');
    if (!box) { box = el('div', { id: 'toasts' }); document.body.append(box); }
    const t = el('div', { class: 'toast ' + (kind || ''), role: 'status' }, msg);
    box.append(t);
    setTimeout(() => t.classList.add('out'), 4200);
    setTimeout(() => t.remove(), 4800);
  }

  let configPromise;
  const config = () => (configPromise ||= api('/api/config'));

  function loadTurnstile() {
    if (global.turnstile) return Promise.resolve();
    return new Promise((res, rej) => {
      const s = el('script', { src: 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit', async: true });
      s.onload = res; s.onerror = () => rej(new Error('Security check could not load.'));
      document.head.append(s);
    });
  }

  /**
   * Email verification: email → Secure Token (typed) or Validate Email link (auto-continues here).
   * Resolves when a session cookie is set.
   */
  function authFlow(container, { purpose, returnTo, title, intro, lockedEmail, greeting }) {
    return new Promise(async (resolve) => {
      const cfg = await config().catch(() => ({}));
      const claim = SEFCrypto.b64u(SEFCrypto.rand(32));
      let tokenId = null, pollTimer = null, countdownTimer = null, widgetId = null;

      function stop() { clearInterval(pollTimer); clearInterval(countdownTimer); }
      function done(d) { stop(); resolve(d); }

      async function stepEmail(prefill) {
        stop();
        container.replaceChildren();
        const email = el('input', {
          type: 'email', id: 'auth-email', required: true, autocomplete: 'email', placeholder: 'name@example.com',
          value: lockedEmail || prefill || '', readonly: !!lockedEmail,
        });
        const ts = el('div', { class: 'turnstile' });
        const btn = el('button', { class: 'btn primary', type: 'submit' }, 'Send Secure Token');
        const msg = el('p', { class: 'form-msg', role: 'alert' });
        const form = el('form', { class: 'stack', novalidate: true },
          el('label', { for: 'auth-email' }, 'Your email address'), email, ts, btn, msg);
        container.append(
          sealMark(),
          el('div', { class: 'label' }, 'Step 1 of ' + (purpose === 'recipient' ? '3' : '2') + ' · Email'),
          el('h1', { style: 'margin:6px 0 14px' }, title || 'Validate Email'),
          greeting ? el('p', { class: 'greeting' }, greeting) : null,
          el('p', null, intro || 'To continue, verify your email address. We will email you a one-time Secure Token.'),
          form,
          lockedEmail ? el('p', { class: 'hint' }, 'This link was issued to this address only.') : null
        );
        if (cfg.turnstileSiteKey) {
          try {
            await loadTurnstile();
            widgetId = global.turnstile.render(ts, { sitekey: cfg.turnstileSiteKey, theme: 'light' });
          } catch (e) { msg.textContent = e.message; }
        }
        if (!lockedEmail) email.focus(); else btn.focus();
        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          msg.textContent = '';
          btn.disabled = true; btn.textContent = 'Sending…';
          try {
            const d = await api('/api/auth/request', {
              method: 'POST',
              json: {
                email: email.value, purpose, returnTo, claim,
                turnstile: widgetId !== null ? global.turnstile.getResponse(widgetId) : '',
              },
            });
            tokenId = d.tokenId;
            stepToken(email.value.trim().toLowerCase(), d.expiresAt);
          } catch (x) {
            msg.textContent = x.message;
            btn.disabled = false; btn.textContent = 'Send Secure Token';
            if (widgetId !== null) global.turnstile.reset(widgetId);
          }
        });
      }

      function stepToken(addr, expiresAt) {
        container.replaceChildren();
        const code = el('input', {
          id: 'auth-code', class: 'code-input', inputmode: 'text', autocomplete: 'one-time-code', maxlength: 9,
          placeholder: 'XXXX-XXXX', spellcheck: 'false', autocapitalize: 'characters',
        });
        const btn = el('button', { class: 'btn primary', type: 'submit' }, 'Verify email');
        const msg = el('p', { class: 'form-msg', role: 'alert' });
        const left = el('span', { class: 'mono' });
        const form = el('form', { class: 'stack' }, el('label', { for: 'auth-code' }, 'Secure Token'), code, btn, msg);
        container.append(
          sealMark(),
          el('div', { class: 'label' }, 'Step ' + (purpose === 'recipient' ? '1 of 3' : '2 of 2') + ' · Secure Token'),
          el('h1', { style: 'margin:6px 0 14px' }, 'Check your inbox'),
          el('p', null,
            'If ', el('strong', null, addr), ' has access, we have sent it a Secure Token. ',
            'Type it here, or press Validate Email in that email and this page will carry on by itself.'),
          form,
          el('p', { class: 'expiry' }, 'Expires at ', el('strong', null, fmtTime(expiresAt)), ', in ', left, '. ',
            el('button', { type: 'button', class: 'textbtn', onclick: () => stepEmail(addr) }, lockedEmail ? 'Send a new token' : 'Use another email or resend'))
        );
        code.focus();
        code.addEventListener('input', () => {
          let v = code.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);
          if (v.length > 4) v = v.slice(0, 4) + '-' + v.slice(4);
          code.value = v;
        });
        const tick = () => {
          const s = Math.max(0, Math.round((expiresAt - Date.now()) / 1000));
          left.textContent = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
          if (s <= 0) { stop(); msg.textContent = 'This token has expired. Please request a new one.'; btn.disabled = true; }
        };
        tick();
        countdownTimer = setInterval(tick, 1000);

        pollTimer = setInterval(async () => {
          if (document.hidden) return;
          try {
            const d = await api('/api/auth/claim', { method: 'POST', json: { tokenId, claim } });
            if (d.ok) done(d);
            if (d.expired) stop();
          } catch (e) { /* keep polling */ }
        }, 3000);

        form.addEventListener('submit', async (e) => {
          e.preventDefault();
          msg.textContent = '';
          btn.disabled = true; btn.textContent = 'Verifying…';
          try {
            const d = await api('/api/auth/verify', { method: 'POST', json: { tokenId, code: code.value } });
            done(d);
          } catch (x) {
            msg.textContent = x.message;
            btn.disabled = false; btn.textContent = 'Verify email';
          }
        });
      }

      stepEmail();
    });
  }

  function sealMark() {
    const d = el('div', { class: 'seal-sm' });
    if (global.SEFSeal) global.SEFSeal(d);
    return d;
  }

  async function logout() {
    try { await api('/api/auth/logout', { method: 'POST', json: {} }); } catch (e) { /* ignore */ }
    setSid('');
    location.reload();
  }

  global.SEF = { api, el, fmtBytes, fmtDate, fmtTime, toast, config, authFlow, logout, sealMark };
})(window);
