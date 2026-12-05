/* SEF sender console: compose & send, sent register (with identity checks), received, admin */
(function () {
  'use strict';
  const { api, el, fmtBytes, fmtDate, toast, config, authFlow, logout } = SEF;
  const C = SEFCrypto;
  const main = document.getElementById('main');
  const userBox = document.getElementById('user');
  let me, cfg;

  // Personal links live only in this browser (they contain the key)
  const LINKS_KEY = 'sef.links.v2';
  function savedLinks() { try { return JSON.parse(localStorage.getItem(LINKS_KEY) || '{}'); } catch (e) { return {}; } }
  function saveLinks(id, map) { try { const m = savedLinks(); m[id] = map; localStorage.setItem(LINKS_KEY, JSON.stringify(m)); } catch (e) { /* blocked */ } }
  async function copy(text, what) {
    try { await navigator.clipboard.writeText(text); toast((what || 'Link') + ' copied', 'good'); } catch (e) { toast('Copy failed — your browser blocked the clipboard', 'bad'); }
  }

  async function start() {
    cfg = await config();
    me = await api('/api/me');
    if (!me.loggedIn) {
      const card = el('section', { class: 'sheet narrow' });
      main.replaceChildren(card);
      await authFlow(card, {
        purpose: 'sender', returnTo: '/app', title: 'Sender sign-in',
        intro: 'Senders are approved by the ACRI administrator. Enter your email and we will send you a one-time Secure Token.',
      });
      me = await api('/api/me');
    }
    userBox.replaceChildren(el('span', { class: 'who' }, me.email), el('button', { class: 'btn small', onclick: logout }, 'Sign out'));
    if (!me.sender) {
      main.replaceChildren(el('section', { class: 'sheet narrow' },
        el('div', { class: 'label' }, 'Not registered'),
        el('h1', { style: 'margin:6px 0 14px' }, 'This address cannot send'),
        el('p', null, me.email + ' is verified, but it is not on the list of approved senders. Ask ', el('a', { href: 'mailto:' + cfg.supportEmail }, cfg.supportEmail), ' to add you.'),
        el('p', { class: 'muted' }, 'If you received a Secure Private Message, open it with the button in your email.')));
      return;
    }
    renderShell();
  }

  /* ------------------------------------------------------------ shell */
  let tabsEl, viewEl;
  function renderShell() {
    const tabs = [['compose', 'New message'], ['sent', 'Sent'], ['inbox', 'Received']];
    if (me.role === 'admin') tabs.push(['admin', 'Administration']);
    tabsEl = el('nav', { class: 'tabs', role: 'tablist' }, tabs.map(([k, label]) => el('button', { role: 'tab', 'data-k': k, onclick: () => go(k) }, label)));
    viewEl = el('div');
    main.replaceChildren(tabsEl, viewEl);
    go((location.hash || '#compose').slice(1));
  }
  function go(k) {
    if (!['compose', 'sent', 'inbox', 'admin'].includes(k) || (k === 'admin' && me.role !== 'admin')) k = 'compose';
    history.replaceState(null, '', '#' + k);
    tabsEl.querySelectorAll('button').forEach((b) => b.setAttribute('aria-selected', String(b.dataset.k === k)));
    ({ compose: renderCompose, sent: renderSent, inbox: renderInbox, admin: renderAdmin })[k]();
  }

  /* ---------------------------------------------------------- compose */
  const EMAIL_RE = /^[^\s@<>]+@[^\s@<>]+\.[a-z]{2,}$/i;

  function renderCompose() {
    let files = [];
    let kind = 'work';

    // --- classification
    const choice = (value, stampText, title, points, extraClass) => {
      const input = el('input', { type: 'radio', name: 'kind', value, checked: value === 'work' });
      input.addEventListener('change', () => { kind = value; applyKind(); });
      return el('label', { class: 'choice ' + (extraClass || '') }, input,
        el('span', { class: 'stamp ' + (value === 'secret' ? 'secret' : 'work') }, stampText),
        el('span', { class: 'choice-title' }, title),
        el('ul', null, points.map((p) => el('li', null, p))));
    };
    const classify = el('div', { class: 'field' },
      el('div', { class: 'label', id: 'kind-label', style: 'margin-bottom:8px' }, 'What are you sending?'),
      el('div', { class: 'classify', role: 'radiogroup', 'aria-labelledby': 'kind-label' },
      choice('work', 'Work file', 'Documents & work photos', ['View and download (you can switch to view-only)', 'Up to 30 days', 'Watermarked, logged']),
      choice('secret', 'Confidential', 'Secret photos & sensitive files', ['View only — never downloadable', 'Counted views and a timer per view', 'Press-and-hold to reveal, red watermark', 'Location + live photo every 15 minutes', 'Expires within 7 days'], 'secret')));

    // --- people
    const people = el('div', { class: 'people' });
    function addPerson(name = '', email = '') {
      const n = el('input', { class: 'pname', placeholder: 'Full name', value: name, autocomplete: 'off' });
      const e = el('input', { class: 'email', type: 'email', placeholder: 'email@example.com', value: email, autocomplete: 'off' });
      const row = el('div', { class: 'person' }, el('span', { class: 'n' }), n, e,
        el('button', { type: 'button', class: 'x', 'aria-label': 'Remove person', onclick: () => { row.remove(); renumber(); if (!people.children.length) addPerson(); } }, '×'));
      people.append(row); renumber();
      return n;
    }
    function renumber() { [...people.children].forEach((r, i) => (r.querySelector('.n').textContent = String(i + 1).padStart(2, '0'))); }
    addPerson();
    const paste = el('textarea', { rows: 3, placeholder: 'Priya Shah <priya@example.org>\nRahul Mehta, rahul@example.com', hidden: true });
    const pasteBtn = el('button', { type: 'button', class: 'btn small bare' }, 'Paste a list');
    pasteBtn.addEventListener('click', () => {
      if (paste.hidden) { paste.hidden = false; paste.focus(); pasteBtn.textContent = 'Add these people'; return; }
      const lines = paste.value.split(/\n+/).map((l) => l.trim()).filter(Boolean);
      let added = 0;
      for (const l of lines) {
        const m = l.match(/[^\s<>,;]+@[^\s<>,;]+\.[a-z]{2,}/i);
        if (!m) continue;
        const name = l.replace(m[0], '').replace(/[<>,;"]/g, ' ').replace(/\s+/g, ' ').trim();
        const blank = [...people.children].find((r) => !r.querySelector('.email').value && !r.querySelector('.pname').value);
        if (blank) { blank.querySelector('.pname').value = name; blank.querySelector('.email').value = m[0]; } else addPerson(name, m[0]);
        added++;
      }
      paste.value = ''; paste.hidden = true; pasteBtn.textContent = 'Paste a list';
      toast(added ? `${added} ${added === 1 ? 'person' : 'people'} added` : 'No email addresses found', added ? 'good' : 'bad');
    });

    // --- message
    const subject = el('input', { id: 'subject', maxlength: 200, placeholder: 'e.g. Executive summary of the research report' });
    const body = el('textarea', { id: 'body', rows: 6, placeholder: 'Write your message. It is encrypted before it leaves this computer.' });

    // --- files
    const fileInput = el('input', { type: 'file', multiple: true, hidden: true });
    const list = el('ul', { class: 'file-list' });
    const dropText = el('div', { class: 'muted small' });
    const drop = el('div', { class: 'drop', tabindex: 0, role: 'button' }, el('strong', null, 'Drop files or photos here'), el('span', null, ' — or click to choose'), dropText);
    const thumbs = new Map();
    function refreshList() {
      list.replaceChildren(...files.map((f, i) => {
        let t = el('span', { class: 'thumb' }, (f.name.split('.').pop() || '').slice(0, 4).toUpperCase());
        if (/^image\//.test(f.type) && f.size < 30 * 1048576) {
          if (!thumbs.has(f)) thumbs.set(f, URL.createObjectURL(f));
          t = el('img', { class: 'thumb', src: thumbs.get(f), alt: '' });
        }
        return el('li', null, t, el('span', { class: 'fname' }, f.name), el('span', { class: 'mono small muted' }, fmtBytes(f.size)),
          el('button', { type: 'button', class: 'link', onclick: () => { files.splice(i, 1); refreshList(); } }, 'Remove'));
      }));
    }
    function addFiles(fl) {
      for (const f of fl) {
        if (f.size > cfg.maxFileBytes) { toast(`${f.name} is larger than ${fmtBytes(cfg.maxFileBytes)}`, 'bad'); continue; }
        if (files.some((x) => x.name === f.name && x.size === f.size)) continue;
        files.push(f);
      }
      if (files.reduce((a, f) => a + f.size, 0) > cfg.maxMessageBytes) toast('Total size is over the per-message limit.', 'bad');
      refreshList();
    }
    drop.addEventListener('click', () => fileInput.click());
    drop.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
    ['dragenter', 'dragover'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.add('over'); }));
    ['dragleave', 'drop'].forEach((ev) => drop.addEventListener(ev, (e) => { e.preventDefault(); drop.classList.remove('over'); }));
    drop.addEventListener('drop', (e) => addFiles(e.dataTransfer.files));

    // --- options (change with classification)
    const expires = el('select', { id: 'expires' });
    const access = el('select', { id: 'access' }, el('option', { value: 'download' }, 'View and download'), el('option', { value: 'view' }, 'View only (watermarked)'));
    const views = el('select', { id: 'views' });
    const seconds = el('select', { id: 'seconds' }, [15, 30, 60, 120, 300].map((s) => el('option', { value: s, selected: s === 60 }, s < 60 ? s + ' seconds' : s / 60 + (s === 60 ? ' minute' : ' minutes'))));
    const verify = el('input', { type: 'checkbox', id: 'verify', checked: true });
    const pass = el('input', { id: 'pass', type: 'password', autocomplete: 'new-password', placeholder: 'Optional — give it to them by phone' });
    const fAccess = el('div', { class: 'field' }, el('label', { for: 'access' }, 'Recipients can'), access);
    const fSeconds = el('div', { class: 'field' }, el('label', { for: 'seconds' }, 'Time allowed per view'), seconds);
    const fVerify = el('div', { class: 'field' }, el('label', null, 'Identity check'),
      el('label', { class: 'switch', for: 'verify' }, verify, el('span', null, 'Ask for location and a live photo before opening')));
    function applyKind() {
      const secret = kind === 'secret';
      expires.replaceChildren(...(secret ? [1, 2, 3, 7] : [1, 3, 7, 14, 30]).map((d) => el('option', { value: d, selected: d === (secret ? 1 : 14) }, d + (d === 1 ? ' day' : ' days'))));
      views.replaceChildren(...(secret ? [1, 2, 3, 5] : [0, 1, 3, 5, 10]).map((n) => el('option', { value: n }, n === 0 ? 'No limit' : n + (n === 1 ? ' view' : ' views'))));
      fAccess.hidden = secret; fSeconds.hidden = !secret;
      verify.checked = true; verify.disabled = secret;
      dropText.textContent = secret
        ? 'Confidential photos are shown only inside SEF: never downloadable, each view counted and timed.'
        : `Up to ${fmtBytes(cfg.maxFileBytes)} per file · ${fmtBytes(cfg.maxMessageBytes)} per message`;
      send.textContent = secret ? 'Encrypt & send confidential →' : 'Encrypt & send →';
      send.className = 'btn ' + (secret ? 'seal' : 'primary');
    }

    const msgEl = el('p', { class: 'form-msg', role: 'alert' });
    const send = el('button', { class: 'btn primary', type: 'submit' });
    const progress = el('div', { class: 'progress-box', hidden: true });

    const form = el('form', { class: 'sheet', novalidate: true },
      el('div', { class: 'sheet-head' }, el('div', null, el('div', { class: 'label' }, 'New Secure Private Message'), el('h2', { style: 'margin-top:4px' }, 'Compose'))),
      classify,
      el('div', { class: 'field' },
        el('div', { class: 'row', style: 'justify-content:space-between;margin-bottom:6px' }, el('span', { class: 'label' }, 'To — each person gets a personal link'), pasteBtn),
        people, paste,
        el('button', { type: 'button', class: 'btn small', style: 'margin-top:10px', onclick: () => addPerson().focus() }, '+ Add person')),
      el('div', { class: 'field' }, el('label', { for: 'subject' }, 'Subject'), subject, el('div', { class: 'hint' }, 'The subject appears in the notification email — keep sensitive details for the message itself.')),
      el('div', { class: 'field' }, el('label', { for: 'body' }, 'Message'), body),
      el('div', { class: 'field' }, el('span', { class: 'label', style: 'display:block;margin-bottom:6px' }, 'Files & photos'), drop, fileInput, list),
      el('div', { class: 'ruled' },
        el('div', { class: 'label', style: 'margin-bottom:12px' }, 'Protection'),
        el('div', { class: 'options' },
          el('div', { class: 'field' }, el('label', { for: 'expires' }, 'Expires after'), expires),
          fAccess,
          el('div', { class: 'field' }, el('label', { for: 'views' }, 'Views per file, per person'), views),
          fSeconds,
          el('div', { class: 'field' }, el('label', { for: 'pass' }, 'Extra passphrase'), pass),
          fVerify)),
      el('div', { class: 'row' }, send), msgEl, progress);
    viewEl.replaceChildren(form);
    applyKind();

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      msgEl.textContent = '';
      const rows = [...people.children].map((r) => ({ name: r.querySelector('.pname').value.trim(), email: r.querySelector('.email').value.trim().toLowerCase() }))
        .filter((p) => p.name || p.email);
      const bad = rows.filter((p) => !EMAIL_RE.test(p.email));
      if (!rows.length) return (msgEl.textContent = 'Add at least one person.');
      if (bad.length) return (msgEl.textContent = 'Check these email addresses: ' + bad.map((p) => p.email || '(empty, ' + p.name + ')').join(', '));
      if (rows.some((p) => !p.name)) return (msgEl.textContent = 'Please give every person a name — it appears in their email and on their watermark.');
      if (new Set(rows.map((p) => p.email)).size !== rows.length) return (msgEl.textContent = 'The same email address appears twice.');
      if (rows.length > cfg.maxRecipients) return (msgEl.textContent = `At most ${cfg.maxRecipients} people per message.`);
      if (!subject.value.trim()) return (msgEl.textContent = 'Add a subject.');
      if (pass.value && pass.value.length < 8) return (msgEl.textContent = 'The passphrase must be at least 8 characters.');
      if (!files.length && !body.value.trim()) return (msgEl.textContent = 'Write a message or add at least one file.');
      if (kind === 'secret' && !files.length) return (msgEl.textContent = 'Add the photos or files you want to send confidentially.');

      form.querySelectorAll('input,textarea,select,button').forEach((x) => (x.disabled = true));
      progress.hidden = false;
      window.onbeforeunload = () => 'Upload in progress';
      try {
        const res = await encryptAndSend({
          recipients: rows, subject: subject.value.trim(), body: body.value, files, classification: kind,
          expiresDays: Number(expires.value), allowDownload: kind !== 'secret' && access.value === 'download',
          maxDownloads: Number(views.value) || 0, viewSeconds: Number(seconds.value), requireVerify: verify.checked, passphrase: pass.value,
        }, progress);
        window.onbeforeunload = null;
        thumbs.forEach((u) => URL.revokeObjectURL(u));
        showSent(res, kind);
      } catch (x) {
        window.onbeforeunload = null;
        msgEl.textContent = x.message || 'Sending failed.';
        form.querySelectorAll('input,textarea,select,button').forEach((y) => (y.disabled = false));
        applyKind();
      }
    });
  }

  async function retry(fn, label, tries = 6) {
    let last;
    for (let i = 0; i < tries; i++) {
      try { return await fn(); } catch (e) {
        last = e;
        if (e.status && e.status < 500 && e.status !== 408 && e.status !== 429) throw e;
        await new Promise((r) => setTimeout(r, Math.min(15000, 800 * 2 ** i)));
      }
    }
    throw new Error((label ? label + ': ' : '') + ((last && last.message) || 'failed after several attempts'));
  }

  async function encryptAndSend(o, box) {
    const rawKey = C.newRawKey();
    const key = await C.importKey(rawKey);
    const totalBytes = o.files.reduce((a, f) => a + f.size, 0) || 1;
    let doneBytes = 0;
    const bar = el('div', { class: 'bar' }, el('span'));
    const label = el('div', { class: 'mono small' }, 'Encrypting in your browser…');
    box.replaceChildren(label, bar);
    const setP = () => { bar.firstChild.style.width = Math.min(100, (doneBytes / totalBytes) * 100).toFixed(1) + '%'; };

    let passSalt, wrappedKey;
    if (o.passphrase) {
      label.textContent = 'Locking the key with your passphrase…';
      const w = await C.wrapRaw(o.passphrase, rawKey);
      passSalt = w.salt; wrappedKey = w.wrapped;
    }
    const bodyEnc = await C.encText(key, o.body || '');
    const { id } = await retry(() => api('/api/messages', {
      method: 'POST',
      json: {
        recipients: o.recipients, subject: o.subject, bodyEnc, classification: o.classification,
        expiresDays: o.expiresDays, allowDownload: o.allowDownload, maxDownloads: o.maxDownloads, viewSeconds: o.viewSeconds,
        requireVerify: o.requireVerify, passSalt, wrappedKey,
      },
    }), 'Create message');

    for (const file of o.files) {
      label.textContent = `Encrypting & uploading ${file.name}…`;
      const ivBase = C.newIvBase();
      const meta = {
        nameEnc: await C.encText(key, file.name),
        typeEnc: await C.encText(key, file.type || 'application/octet-stream'),
        size: file.size, chunkSize: C.CHUNK, ivBase: C.b64u(ivBase),
      };
      const { fileId, chunks } = await retry(() => api(`/api/messages/${id}/files`, { method: 'POST', json: meta }), file.name);
      let next = 1;
      const worker = async () => {
        while (next <= chunks) {
          const n = next++;
          const i = n - 1;
          const start = i * C.CHUNK;
          const end = Math.min(start + C.CHUNK, file.size);
          const ct = await C.encChunk(key, ivBase, i, n === chunks, await file.slice(start, end).arrayBuffer());
          await retry(() => api(`/api/messages/${id}/files/${fileId}/parts/${n}`, { method: 'PUT', body: ct, headers: { 'content-type': 'application/octet-stream' } }), `${file.name} part ${n}`);
          doneBytes += end - start;
          setP();
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      await retry(() => api(`/api/messages/${id}/files/${fileId}/complete`, { method: 'POST', json: {} }), file.name);
    }
    doneBytes = totalBytes; setP();
    label.textContent = 'Sending personal links…';
    const linkKey = o.passphrase ? undefined : C.b64u(rawKey);
    const res = await retry(() => api(`/api/messages/${id}/send`, { method: 'POST', json: { linkKey } }), 'Send');
    const links = {};
    for (const p of res.links) links[p.email] = `${location.origin}${location.pathname.replace(/[^/]*$/, '')}message.html?m=${id}&r=${p.r}${linkKey ? '#k=' + linkKey : ''}`;
    saveLinks(id, links);
    return { ...res, links, people: res.links, passphrase: !!o.passphrase };
  }

  function showSent(res, kind) {
    viewEl.replaceChildren(el('section', { class: 'sheet' },
      el('div', { class: 'sheet-head' },
        el('div', null, el('div', { class: 'label' }, 'Sent · ' + res.id), el('h2', { style: 'margin-top:4px' }, 'Your secure message is on its way')),
        el('span', { class: 'stamp ' + (kind === 'secret' ? 'secret' : 'active') }, kind === 'secret' ? 'Confidential' : 'Delivered')),
      el('p', null, `${res.delivered} of ${res.people.length} personal emails sent. Each person must confirm their email with a Secure Token before the message opens.`),
      res.failed && res.failed.length ? el('p', { class: 'form-msg' }, 'Could not email: ' + res.failed.join(', ') + '. Copy their personal link below and send it another way.') : null,
      res.passphrase ? el('p', { class: 'notice seal' }, 'Remember to give recipients the passphrase separately — by phone or in person, never in the same email.') : null,
      el('table', { class: 'links-table' }, el('tbody', null, res.people.map((p) => el('tr', null,
        el('td', null, el('strong', null, p.name || '—')), el('td', { class: 'mono small' }, p.email),
        el('td', { style: 'text-align:right' }, el('button', { class: 'btn small', onclick: () => copy(res.links[p.email], `${p.name || p.email}'s link`) }, 'Copy personal link')))))),
      el('p', { class: 'hint' }, 'Personal links contain the decryption key and are kept only in this browser. Our servers cannot read your files.'),
      el('div', { class: 'row', style: 'margin-top:18px' }, el('button', { class: 'btn primary', onclick: () => go('sent') }, 'Open the sent register →'), el('button', { class: 'btn', onclick: () => go('compose') }, 'New message'))));
  }

  /* ------------------------------------------------------------- sent */
  async function renderSent() {
    viewEl.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
    let d;
    try { d = await api('/api/messages?box=sent'); } catch (e) { viewEl.replaceChildren(el('p', { class: 'form-msg' }, e.message)); return; }
    if (!d.messages.length) { viewEl.replaceChildren(el('div', { class: 'empty' }, 'Nothing sent yet.')); return; }
    const links = savedLinks();
    viewEl.replaceChildren(el('div', { class: 'register' }, d.messages.map((m) => {
      const live = m.status === 'sent' && m.expires_at > Date.now();
      const secret = m.classification === 'secret';
      const record = el('div', { class: 'record', hidden: true });
      const revoke = el('button', { class: 'btn small seal', hidden: !live, onclick: async () => {
        if (revoke.dataset.armed !== '1') { revoke.dataset.armed = '1'; revoke.textContent = 'Click again to withdraw'; setTimeout(() => { revoke.dataset.armed = ''; revoke.textContent = 'Withdraw'; }, 4000); return; }
        try { await api(`/api/messages/${m.id}/revoke`, { method: 'POST', json: {} }); toast('Withdrawn — files deleted', 'good'); renderSent(); } catch (e) { toast(e.message, 'bad'); }
      } }, 'Withdraw');
      const myLinks = links[m.id] || {};
      return el('article', { class: 'entry' },
        el('h3', null, m.subject),
        el('div', { class: 'row', style: 'justify-content:flex-end' },
          secret ? el('span', { class: 'stamp secret' }, 'Confidential') : null,
          el('span', { class: 'stamp ' + (live ? 'active' : 'ended') }, live ? 'Active' : m.status === 'revoked' ? 'Withdrawn' : 'Expired')),
        el('div', { class: 'meta' },
          el('span', null, m.id), el('span', null, 'Sent ' + fmtDate(m.sent_at)), el('span', null, (live ? 'Expires ' : 'Ended ') + fmtDate(m.expires_at)),
          el('span', null, `${m.files} file${m.files === 1 ? '' : 's'} · ${fmtBytes(m.bytes)}`),
          el('span', null, secret ? `view only · ${m.max_downloads} view(s) · ${m.view_seconds}s` : m.allow_download ? 'view & download' : 'view only'),
          m.require_verify ? el('span', null, 'location + photo check') : null),
        el('div', { class: 'people-line' }, m.recipients.map((r) => el('span', { class: 'chip' + (r.openedAt ? ' opened' : '') },
          el('span', { class: 'dot' }), el('span', null, r.name || r.email),
          el('span', { class: 'mono small muted' }, r.openedAt ? 'opened ' + fmtDate(r.openedAt) : 'not opened'),
          myLinks[r.email] && live ? el('button', { onclick: () => copy(myLinks[r.email], `${r.name || r.email}'s link`) }, 'copy link') : null))),
        el('div', { class: 'row actions' },
          el('button', { class: 'btn small', onclick: async () => {
            if (!record.hidden) { record.hidden = true; return; }
            record.hidden = false; record.replaceChildren(el('p', { class: 'muted small' }, 'Loading…'));
            try {
              const [v, a] = await Promise.all([api(`/api/messages/${m.id}/verifications`), api(`/api/messages/${m.id}/activity`)]);
              record.replaceChildren(
                el('div', { class: 'label' }, `Identity checks · ${v.checks.length}`),
                v.checks.length ? el('div', { class: 'checks' }, v.checks.map(checkCard)) : el('p', { class: 'muted small' }, 'No one has completed the identity check yet.'),
                el('div', { class: 'label', style: 'margin:14px 0 4px' }, 'Activity'), activityTable(a.events));
            } catch (e) { record.replaceChildren(el('p', { class: 'form-msg' }, e.message)); }
          } }, 'Access record'),
          revoke),
        record);
    })));
  }

  // Identity photos are private in Drive: fetch them through the API and show them as data URLs
  function photoImg(c) {
    const img = el('img', { alt: 'Photo of ' + (c.name || c.email) });
    api(`/api/verifications/${c.id}/photo`).then((d) => { img.src = `data:${d.mime};base64,${d.b64}`; }).catch(() => { img.alt = 'Photo unavailable'; });
    return img;
  }

  function checkCard(c) {
    const map = `https://www.openstreetmap.org/?mlat=${c.lat}&mlon=${c.lon}#map=17/${c.lat}/${c.lon}`;
    return el('div', { class: 'check' },
      photoImg(c),
      el('div', null,
        el('div', { class: 'who' }, c.name || c.email),
        el('span', { class: 'mono' }, fmtDate(c.at)),
        el('a', { class: 'mono', href: map, target: '_blank', rel: 'noopener noreferrer' }, `${c.lat.toFixed(5)}, ${c.lon.toFixed(5)} ±${Math.round(c.accuracy || 0)} m ↗`),
                el('span', { class: 'mono' }, c.face ? 'face detected by browser' : 'face check: review photo')));
  }

  function activityTable(events) {
    if (!events.length) return el('p', { class: 'muted small' }, 'No activity yet.');
    return el('div', { class: 'table-wrap' }, el('table', { class: 'table' },
      el('thead', null, el('tr', null, ['When', 'Who', 'Action', 'Detail'].map((h) => el('th', null, h)))),
      el('tbody', null, events.map((e) => el('tr', null,
        el('td', { class: 'mono' }, fmtDate(e.at)), el('td', null, e.actor || ''), el('td', { class: 'mono' }, e.action),
        el('td', null, e.detail || ''))))));
  }

  /* ------------------------------------------------------------ inbox */
  async function renderInbox() {
    viewEl.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
    let d;
    try { d = await api('/api/messages?box=inbox'); } catch (e) { viewEl.replaceChildren(el('p', { class: 'form-msg' }, e.message)); return; }
    if (!d.messages.length) { viewEl.replaceChildren(el('div', { class: 'empty' }, 'No secure messages have been sent to ' + me.email + '.')); return; }
    viewEl.replaceChildren(
      el('p', { class: 'hint' }, 'Open each message with the button in its email — that personal link carries the decryption key.'),
      el('div', { class: 'register' }, d.messages.map((m) => {
        const live = m.status === 'sent' && m.expires_at > Date.now();
        return el('article', { class: 'entry' },
          el('h3', null, m.subject),
          el('span', { class: 'stamp ' + (live ? 'active' : 'ended') }, live ? 'Active' : 'Closed'),
          el('div', { class: 'meta' }, el('span', null, 'From ' + m.sender_email), el('span', null, 'Sent ' + fmtDate(m.sent_at)),
            el('span', null, `${m.files} file${m.files === 1 ? '' : 's'}`), el('span', null, m.first_opened_at ? 'Opened ' + fmtDate(m.first_opened_at) : 'Not opened')));
      })));
  }

  /* ------------------------------------------------------------ admin */
  async function renderAdmin() {
    viewEl.replaceChildren(el('p', { class: 'muted' }, 'Loading…'));
    const email = el('input', { type: 'email', placeholder: 'staff@acriindia.org.in', required: true });
    const name = el('input', { placeholder: 'Full name' });
    const role = el('select', null, el('option', { value: 'sender' }, 'Sender'), el('option', { value: 'admin' }, 'Administrator'));
    const msg = el('p', { class: 'form-msg', role: 'alert' });
    const add = el('form', { class: 'sheet' },
      el('div', { class: 'label' }, 'Approved senders'), el('h2', { style: 'margin:4px 0 16px' }, 'Add or update a sender'),
      el('div', { class: 'options' },
        el('div', { class: 'field' }, el('label', null, 'Email'), email),
        el('div', { class: 'field' }, el('label', null, 'Name'), name),
        el('div', { class: 'field' }, el('label', null, 'Role'), role)),
      el('button', { class: 'btn primary', type: 'submit' }, 'Save'), msg);
    add.addEventListener('submit', async (e) => {
      e.preventDefault(); msg.textContent = '';
      try { await api('/api/admin/users', { method: 'POST', json: { email: email.value, name: name.value, role: role.value } }); toast('Saved', 'good'); renderAdmin(); }
      catch (x) { msg.textContent = x.message; }
    });
    let users, audit;
    try { [users, audit] = await Promise.all([api('/api/admin/users'), api('/api/admin/audit')]); } catch (e) { viewEl.replaceChildren(el('p', { class: 'form-msg' }, e.message)); return; }
    viewEl.replaceChildren(add,
      el('section', { class: 'sheet' }, el('div', { class: 'label', style: 'margin-bottom:10px' }, 'Senders'),
        el('div', { class: 'table-wrap' }, el('table', { class: 'table' },
          el('thead', null, el('tr', null, ['Email', 'Name', 'Role', 'Status', 'Added', ''].map((h) => el('th', null, h)))),
          el('tbody', null, users.users.map((u) => el('tr', null,
            el('td', { class: 'mono' }, u.email), el('td', null, u.name), el('td', null, u.role),
            el('td', null, u.active ? 'Active' : 'Disabled'), el('td', { class: 'mono' }, fmtDate(u.created_at)),
            el('td', null, u.email === me.email ? '' : el('button', { class: 'btn small' + (u.active ? ' seal' : ''), onclick: async () => {
              try { await api('/api/admin/users', { method: 'POST', json: { email: u.email, name: u.name, role: u.role, active: !u.active } }); renderAdmin(); } catch (x) { toast(x.message, 'bad'); }
            } }, u.active ? 'Disable' : 'Enable')))))))),
      el('section', { class: 'sheet' }, el('div', { class: 'label', style: 'margin-bottom:10px' }, 'All activity · latest 300'), activityTable(audit.events)));
  }

  start().catch((e) => main.replaceChildren(el('section', { class: 'sheet narrow' }, el('h1', null, 'Something went wrong'), el('p', null, e.message))));
})();
