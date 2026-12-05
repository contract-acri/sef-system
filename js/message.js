/* SEF recipient page: personal link → email token → location + live photo → decrypt → view / download */
(function () {
  'use strict';
  const { api, el, fmtBytes, fmtDate, toast, config, authFlow, logout } = SEF;
  const C = SEFCrypto;
  const main = document.getElementById('main');
  const userBox = document.getElementById('user');
  const id = (new URLSearchParams(location.search).get('m') || '').replace(/[^A-Za-z0-9_-]/g, '');
  const KEY_SLOT = 'sef:k:' + id, R_SLOT = 'sef:r:' + id;
  const mem = {};
  const ss = {
    get: (k) => { try { return sessionStorage.getItem(k) || mem[k]; } catch (e) { return mem[k]; } },
    set: (k, v) => { mem[k] = v; try { sessionStorage.setItem(k, v); } catch (e) { /* memory only */ } },
  };

  // Move the key (#k=) and personal token (?r=) out of the address bar immediately
  (function grab() {
    const k = location.hash.match(/k=([A-Za-z0-9_-]{43})/);
    const r = new URLSearchParams(location.search).get('r');
    if (k) ss.set(KEY_SLOT, k[1]);
    if (r && /^[A-Za-z0-9_-]{20,30}$/.test(r)) ss.set(R_SLOT, r);
    if (k || r) history.replaceState(null, '', location.pathname + '?m=' + id);
  })();

  let msg, key, viewer;

  function page(...kids) { main.replaceChildren(el('section', { class: 'sheet narrow' }, ...kids)); }
  function stop(title, text, extra) { page(el('div', { class: 'label' }, 'Secure Private Message'), el('h1', { style: 'margin:6px 0 14px' }, title), el('p', null, text), extra || null); }

  async function start() {
    if (!id) return stop('Link incomplete', 'Please open this message with the button in your email.');
    await config();
    let hint = {};
    if (ss.get(R_SLOT)) hint = await api(`/api/messages/${id}/hint?r=${encodeURIComponent(ss.get(R_SLOT))}`).catch(() => ({}));
    let me = await api('/api/me');
    if (!me.loggedIn || (hint.email && me.email !== hint.email)) {
      const card = el('section', { class: 'sheet narrow' });
      main.replaceChildren(card);
      await authFlow(card, {
        purpose: 'recipient', returnTo: '/message/' + id, title: 'Validate Email',
        lockedEmail: hint.email || '',
        greeting: hint.name ? `Dear ${hint.name},` : '',
        intro: 'You are trying to access a Secure Private Message. Only its specified recipients can open it, so first confirm your email address with a one-time Secure Token.',
      });
      me = await api('/api/me');
    }
    userBox.replaceChildren(el('span', { class: 'who' }, me.email), el('button', { class: 'btn small', onclick: logout }, 'Sign out'));
    await load();
  }

  async function load() {
    main.replaceChildren(el('p', { class: 'muted' }, 'Opening secure message…'));
    try {
      msg = await api('/api/messages/' + id);
    } catch (e) {
      if (e.status === 428) {
        const d = e.data || {};
        await SEFVerify.run(main, { messageId: id, classification: d.classification, name: d.name, sender: d.sender || 'The sender' });
        return load();
      }
      return stop('Cannot open this message', e.message,
        e.status === 403 ? el('p', { class: 'muted small' }, 'If it was sent to another address of yours, sign out and verify that address.') : null);
    }
    viewer = msg.viewer;
    if (!key) {
      if (msg.wrappedKey) await askPassphrase();
      else {
        const k = ss.get(KEY_SLOT);
        if (!k) return stop('Decryption key missing', 'Please open this message with the “Access Secure Private Message” button in your email. That personal link carries the key needed to decrypt it — the key is never stored on our servers.');
        key = await C.importKey(C.fromB64u(k));
      }
    }
    await render();
  }

  function askPassphrase() {
    return new Promise((resolve) => {
      const pass = el('input', { type: 'password', id: 'pp', autocomplete: 'off', required: true });
      const err = el('p', { class: 'form-msg', role: 'alert' });
      const btn = el('button', { class: 'btn primary', type: 'submit' }, 'Unlock →');
      const form = el('form', { class: 'sheet narrow stack' },
        el('div', { class: 'label' }, 'Passphrase'),
        el('h1', null, 'Enter the passphrase'),
        el('p', null, 'The sender protected this message with a passphrase and will have given it to you separately.'),
        el('label', { for: 'pp' }, 'Passphrase'), pass, btn, err);
      main.replaceChildren(form);
      pass.focus();
      form.addEventListener('submit', async (e) => {
        e.preventDefault();
        btn.disabled = true; btn.textContent = 'Unlocking…'; err.textContent = '';
        try {
          key = await C.importKey(await C.unwrapRaw(pass.value, msg.passSalt, msg.wrappedKey));
          resolve();
        } catch (x) {
          err.textContent = 'That passphrase is not correct.';
          btn.disabled = false; btn.textContent = 'Unlock →';
        }
      });
    });
  }

  let files = [];
  async function render() {
    let body = '';
    try {
      body = await C.decText(key, msg.bodyEnc);
      files = [];
      for (const f of msg.files) files.push({ ...f, name: await C.decText(key, f.nameEnc), type: await C.decText(key, f.typeEnc) });
    } catch (e) {
      return stop('Could not decrypt', 'The link appears to be incomplete or altered. Please use the full link from your email.');
    }
    const secret = msg.classification === 'secret';
    const photos = files.filter(isImage);
    const row = (k, v) => el('tr', null, el('th', null, k), el('td', null, v));
    const letter = el('article', { class: 'letter protected' },
      secret ? el('span', { class: 'stamp secret' }, 'Confidential') : null,
      el('div', { class: 'label' }, 'Secure Private Message'),
      el('h1', null, msg.subject),
      el('table', { class: 'kv' }, el('tbody', null,
        row('Sender', msg.senderName ? `${msg.senderName} <${msg.sender}>` : msg.sender),
        row('Message ID', el('span', { class: 'mono' }, msg.id)),
        row('Sent', fmtDate(msg.sentAt)),
        row('Message Expires', fmtDate(msg.expiresAt)),
        row('Access Permission', 'Only specified recipients can access this Secure Private Message.'),
        row('Opened by', `${viewer.name ? viewer.name + ' · ' : ''}${viewer.email}${viewer.place ? ' · ' + viewer.place : ''}`),
        row('Files', secret
          ? `View only · ${msg.maxDownloads} view${msg.maxDownloads === 1 ? '' : 's'} per photo · ${msg.viewSeconds} seconds each`
          : msg.allowDownload ? 'View and download' : 'View only — downloads disabled by the sender'))),
      body ? el('div', { class: 'msg-body' }, body) : null,
      files.length ? el('div', { class: 'label', style: 'margin-bottom:8px' }, `Enclosures · ${files.length}`) : null,
      photos.length > 1 && !secret ? el('button', { class: 'btn gallery-btn', onclick: () => openViewer(files.indexOf(photos[0])) }, `View all ${photos.length} photos →`) : null,
      el('ul', { class: 'files' }, files.map((f, i) => {
        const left = f.accessesLeft;
        const used = left === 0;
        return el('li', null,
          el('div', null, el('div', { class: 'fname' }, f.name),
            el('div', { class: 'mono small muted' }, fmtBytes(f.size) + (left !== null ? ` · ${left} view${left === 1 ? '' : 's'} left` : ''))),
          el('div', { class: 'row' },
            canPreview(f) ? el('button', { class: 'btn small' + (secret ? ' seal' : ''), disabled: used, onclick: () => openViewer(i) }, used ? 'No views left' : secret ? 'Open (counts as a view)' : 'View') : null,
            (msg.allowDownload || msg.isSender) && !secret ? el('button', { class: 'btn small primary', onclick: () => downloadFile(f) }, 'Download') : null));
      })),
      el('p', { class: 'mono small muted' }, 'Decrypted in this browser · watermarked with your identity · every view is logged'));
    main.replaceChildren(letter);
    watermark(document.body, 0.11);
    protect();
  }

  /* --------------------------------------------------------- transfer */
  async function fetchChunk(f, i, mode, start) {
    let d;
    try {
      d = await api(`/api/files/${f.id}?mode=${mode}&chunk=${i}${start ? '&start=1' : ''}`);
    } catch (e) {
      e.retry = !e.status || e.status >= 500 || e.status === 429;
      throw e;
    }
    const buf = C.fromB64u(d.b64);
    const [a, b] = C.encRange(i, f.encSize);
    if (buf.length !== b - a + 1) { const x = new Error('Incomplete chunk'); x.retry = true; throw x; }
    return buf;
  }

  async function eachPlainChunk(f, mode, onChunk, onProgress) {
    let started = false;
    for (let i = 0; i < f.chunks; i++) {
      let ct, last;
      for (let attempt = 0; attempt < 6; attempt++) {
        try {
          const first = i === 0 && !started;
          started = true;
          ct = await fetchChunk(f, i, mode, first);
          break;
        } catch (e) {
          last = e;
          if (!e.retry) throw e;
          await new Promise((r) => setTimeout(r, Math.min(15000, 800 * 2 ** attempt)));
        }
      }
      if (!ct) throw last || new Error('Download failed');
      await onChunk(await C.decChunk(key, C.fromB64u(f.ivBase), i, i === f.chunks - 1, ct));
      onProgress((i + 1) / f.chunks);
    }
  }

  async function reverifyIfNeeded(e) {
    if (e && e.status === 428) {
      toast('Your identity check has expired. Please verify again.', 'bad');
      document.querySelector('.viewer')?.remove();
      await SEFVerify.run(main, { messageId: id, classification: msg.classification, name: viewer.name, sender: msg.senderName || msg.sender });
      await load();
      return true;
    }
    return false;
  }

  function progressModal(title) {
    const bar = el('div', { class: 'bar' }, el('span'));
    const m = el('div', { class: 'modal' }, el('div', { class: 'modal-card' }, el('p', null, title), bar));
    document.body.append(m);
    return { set: (p) => (bar.firstChild.style.width = (p * 100).toFixed(1) + '%'), close: () => m.remove() };
  }

  async function downloadFile(f) {
    let handle = null;
    if (window.showSaveFilePicker && f.size > 200 * 1048576) {
      try { handle = await window.showSaveFilePicker({ suggestedName: f.name }); } catch (e) { return; }
    }
    const pm = progressModal('Downloading and decrypting ' + f.name + '…');
    try {
      if (handle) {
        const w = await handle.createWritable();
        try { await eachPlainChunk(f, 'download', (pt) => w.write(pt), pm.set); await w.close(); }
        catch (e) { try { await w.abort(); } catch (x) { /* ignore */ } throw e; }
      } else {
        const parts = [];
        await eachPlainChunk(f, 'download', (pt) => parts.push(pt), pm.set);
        const url = URL.createObjectURL(new Blob(parts, { type: 'application/octet-stream' }));
        const a = el('a', { href: url, download: f.name });
        document.body.append(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
      }
      toast('Downloaded ' + f.name, 'good');
    } catch (e) {
      pm.close();
      if (!(await reverifyIfNeeded(e))) toast(e.message || 'Download failed', 'bad');
    } finally { pm.close(); }
  }

  /* ----------------------------------------------------------- viewer */
  const TEXTY = /^(text\/|application\/(json|xml|csv|x-yaml))/;
  const isImage = (f) => /^image\/(png|jpe?g|gif|webp|bmp|avif)$/.test(f.type);
  function canPreview(f) {
    if (f.size > 400 * 1048576) return false;
    return isImage(f) || f.type === 'application/pdf' || /\.pdf$/i.test(f.name) || (TEXTY.test(f.type) && f.size < 5 * 1048576) || /^(video|audio)\//.test(f.type);
  }

  function wmText() {
    return [viewer.name, viewer.email, viewer.place, viewer.ip, new Date().toLocaleString('en-GB', { timeZone: 'Asia/Kolkata' }) + ' IST', msg.id].filter(Boolean).join(' · ');
  }

  function burn(ctx, w, h, dense) {
    ctx.save();
    const size = Math.max(13, Math.round(Math.min(w, h) / (dense ? 30 : 38)));
    ctx.font = `500 ${size}px "IBM Plex Mono", monospace`;
    ctx.fillStyle = dense ? 'rgba(158, 42, 43, 0.28)' : 'rgba(23, 24, 28, 0.18)';
    ctx.translate(w / 2, h / 2);
    ctx.rotate(-Math.PI / 7);
    const t = wmText();
    const step = size * (dense ? 3.2 : 5);
    const tw = ctx.measureText(t).width + size * 3;
    for (let y = -h; y < h; y += step) for (let x = -w - ((y / step) % 2) * tw / 2; x < w; x += tw) ctx.fillText(t, x, y);
    ctx.restore();
  }

  function watermark(target, alpha) {
    const c = document.createElement('canvas');
    c.width = 1000; c.height = 320;
    const g = c.getContext('2d');
    g.font = '500 14px "IBM Plex Mono", monospace';
    g.fillStyle = `rgba(23, 24, 28, ${alpha})`;
    g.translate(20, 270); g.rotate(-Math.PI / 12);
    g.fillText(wmText(), 0, 0);
    let wm = target.querySelector(':scope > .wm');
    if (!wm) { wm = el('div', { class: 'wm', 'aria-hidden': 'true' }); target.append(wm); }
    wm.style.backgroundImage = `url(${c.toDataURL()})`;
  }

  let pdfjsLoading;
  function loadPdfJs() {
    if (window.pdfjsLib) return Promise.resolve(window.pdfjsLib);
    return (pdfjsLoading ||= new Promise((res, rej) => {
      const s = el('script', { src: 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js' });
      s.onload = () => { window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js'; res(window.pdfjsLib); };
      s.onerror = () => rej(new Error('PDF viewer could not load.'));
      document.head.append(s);
    }));
  }

  function openViewer(startIndex) {
    const secret = msg.classification === 'secret';
    const list = files.filter(canPreview);
    let pos = list.indexOf(files[startIndex]);
    const stage = el('div', { class: 'viewer-stage protected' });
    const title = el('strong');
    const timer = el('span', { class: 'timer', hidden: true });
    const close = el('button', { class: 'btn small', onclick: () => shut() }, 'Close ✕');
    const overlay = el('div', { class: 'viewer', role: 'dialog', 'aria-modal': 'true' },
      el('div', { class: 'viewer-bar' }, title,
        el('span', { class: 'label' }, secret ? 'Confidential · hold to view · logged' : 'View only · watermarked · logged'), timer, close),
      stage);
    const urls = [];
    let tick = null, token = 0;
    function cleanup() { urls.splice(0).forEach(URL.revokeObjectURL); clearInterval(tick); }
    function shut() { cleanup(); overlay.remove(); document.removeEventListener('keydown', keys); if (secret) render(); }
    const keys = (e) => {
      if (e.key === 'Escape') shut();
      if (!secret && e.key === 'ArrowRight') go(1);
      if (!secret && e.key === 'ArrowLeft') go(-1);
    };
    document.addEventListener('keydown', keys);
    document.body.append(overlay);
    watermark(overlay, secret ? 0.2 : 0.13);
    function go(d) { if (list.length > 1) { pos = (pos + d + list.length) % list.length; show(); } }

    async function show() {
      cleanup();
      const my = ++token;
      const f = list[pos];
      title.textContent = f.name + (list.length > 1 && !secret ? `  ·  ${pos + 1} / ${list.length}` : '');
      stage.replaceChildren();
      if (!secret && list.length > 1) {
        overlay.querySelectorAll('.nav-arrow').forEach((n) => n.remove());
        overlay.append(el('button', { class: 'nav-arrow prev', 'aria-label': 'Previous', onclick: () => go(-1) }, '‹'),
          el('button', { class: 'nav-arrow next', 'aria-label': 'Next', onclick: () => go(1) }, '›'));
      }
      const bar = el('div', { class: 'bar' }, el('span'));
      stage.append(el('p', { class: 'mono small' }, 'Decrypting…'), bar);
      const parts = [];
      try {
        await eachPlainChunk(f, 'view', (pt) => parts.push(pt), (p) => (bar.firstChild.style.width = (p * 100).toFixed(1) + '%'));
      } catch (e) {
        if (await reverifyIfNeeded(e)) return;
        stage.replaceChildren(el('p', { class: 'form-msg' }, e.message));
        return;
      }
      if (my !== token) return;
      if (f.accessesLeft !== null) f.accessesLeft = Math.max(0, f.accessesLeft - 1);
      const blob = new Blob(parts, { type: f.type });
      stage.replaceChildren();
      try {
        if (isImage(f)) {
          const img = await createImageBitmap(blob);
          const scale = Math.min(1, 3000 / Math.max(img.width, img.height));
          const cv = el('canvas', { class: 'page' + (secret ? ' veiled' : '') });
          cv.width = Math.round(img.width * scale); cv.height = Math.round(img.height * scale);
          const g = cv.getContext('2d');
          g.drawImage(img, 0, 0, cv.width, cv.height);
          img.close && img.close();
          burn(g, cv.width, cv.height, secret);
          stage.append(cv);
          if (secret) holdToReveal(stage, cv);
        } else if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
          const pdfjs = await loadPdfJs();
          const doc = await pdfjs.getDocument({ data: new Uint8Array(await blob.arrayBuffer()), isEvalSupported: false }).promise;
          const width = Math.min(1100, stage.clientWidth - 40 || 900);
          for (let n = 1; n <= doc.numPages && my === token && overlay.isConnected; n++) {
            const page = await doc.getPage(n);
            const v1 = page.getViewport({ scale: 1 });
            const dpr = Math.min(2, window.devicePixelRatio || 1);
            const vp = page.getViewport({ scale: (width / v1.width) * dpr });
            const cv = el('canvas', { class: 'page' + (secret ? ' veiled' : '') });
            cv.width = Math.floor(vp.width); cv.height = Math.floor(vp.height);
            cv.style.width = Math.floor(vp.width / dpr) + 'px';
            stage.append(cv);
            const g = cv.getContext('2d');
            await page.render({ canvasContext: g, viewport: vp }).promise;
            burn(g, cv.width, cv.height, secret);
          }
          doc.destroy();
          if (secret) holdToReveal(stage);
        } else if (TEXTY.test(f.type)) {
          stage.append(el('pre', { class: 'textview' }, await blob.text()));
        } else if (/^(video|audio)\//.test(f.type)) {
          const u = URL.createObjectURL(blob); urls.push(u);
          stage.append(el(f.type.startsWith('video') ? 'video' : 'audio', {
            src: u, controls: true, controlslist: 'nodownload noplaybackrate noremoteplayback', disablepictureinpicture: true, disableremoteplayback: true, class: 'media',
          }));
        } else {
          stage.append(el('p', null, 'Preview is not available for this file type.'));
        }
      } catch (e) {
        stage.append(el('p', { class: 'form-msg' }, 'Could not display this file: ' + (e.message || e)));
      }
      if (secret && msg.viewSeconds) {
        let left = msg.viewSeconds;
        timer.hidden = false;
        const paint = () => { timer.textContent = `${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')}`; };
        paint();
        tick = setInterval(() => {
          left--; paint();
          if (left <= 0) { shut(); toast('Viewing time is over for this photo.', 'bad'); }
        }, 1000);
      }
    }

    function holdToReveal(st) {
      st.classList.remove('revealing');
      st.append(el('div', { class: 'hold-hint' }, el('span', null, 'Press and hold to view')));
      const on = (e) => { e.preventDefault(); st.classList.add('revealing'); st.querySelectorAll('canvas.page').forEach((c) => c.classList.remove('veiled')); };
      const off = () => { st.classList.remove('revealing'); st.querySelectorAll('canvas.page').forEach((c) => c.classList.add('veiled')); };
      st.addEventListener('pointerdown', on);
      ['pointerup', 'pointerleave', 'pointercancel', 'blur'].forEach((ev) => st.addEventListener(ev, off));
      window.addEventListener('blur', off);
      document.addEventListener('keydown', (e) => { if (e.code === 'Space' && overlay.isConnected) on(e); });
      document.addEventListener('keyup', (e) => { if (e.code === 'Space') off(); });
    }

    show();
  }

  /* ------------------------------------------------------- deterrents */
  let protectedOn = false;
  function protect() {
    if (protectedOn) return;
    protectedOn = true;
    document.body.classList.add('sef-protect');
    const shield = (ms) => {
      document.body.classList.add('shielded');
      if (ms) setTimeout(() => { if (document.hasFocus() && !document.hidden) document.body.classList.remove('shielded'); }, ms);
    };
    const unshield = () => document.body.classList.remove('shielded');
    window.addEventListener('blur', () => shield());
    window.addEventListener('focus', unshield);
    document.addEventListener('visibilitychange', () => (document.hidden ? shield() : unshield()));
    ['contextmenu', 'dragstart', 'copy', 'cut', 'selectstart'].forEach((ev) =>
      document.addEventListener(ev, (e) => { if (!e.target.closest('input,textarea')) e.preventDefault(); }));
    document.addEventListener('keydown', (e) => {
      const k = (e.key || '').toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (k === 'printscreen' || (e.metaKey && e.shiftKey) || (mod && e.shiftKey && k === 's')) shield(2500);
      if (mod && ['p', 's', 'c', 'u', 'a'].includes(k)) { e.preventDefault(); toast('This action is disabled for secure messages.', 'bad'); }
    });
    document.addEventListener('keyup', (e) => {
      if ((e.key || '').toLowerCase() === 'printscreen') {
        shield(2500);
        try { navigator.clipboard.writeText('Screenshots of secure messages are not permitted. Access is logged.'); } catch (x) { /* ignore */ }
      }
    });
    window.addEventListener('beforeprint', () => document.body.classList.add('shielded'));
    window.addEventListener('afterprint', unshield);
  }

  start().catch((e) => stop('Something went wrong', e.message));
})();
