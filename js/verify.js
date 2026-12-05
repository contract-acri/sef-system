/* SEF identity check: location + live camera photo in a round frame.
 * The photo is rejected (cancelled) if it is dark, blank, covered, or — where the browser
 * can detect faces — if no single clear face is in the circle. */
(function (global) {
  'use strict';
  const { api, el } = global.SEF;
  const SIZE = 520;           // saved photo is SIZE x SIZE, circle-masked
  const PAPER = '#f3f1ea';

  function stats(ctx, size) {
    // luminance mean / std-dev and edge energy inside the circle
    const d = ctx.getImageData(0, 0, size, size).data;
    const c = size / 2, r2 = (size * 0.46) ** 2;
    let n = 0, sum = 0, sum2 = 0, edge = 0, prev = null;
    for (let y = 0; y < size; y += 2) {
      prev = null;
      for (let x = 0; x < size; x += 2) {
        if ((x - c) ** 2 + (y - c) ** 2 > r2) { prev = null; continue; }
        const i = (y * size + x) * 4;
        const Y = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
        sum += Y; sum2 += Y * Y; n++;
        if (prev !== null) edge += Math.abs(Y - prev);
        prev = Y;
      }
    }
    const mean = sum / n;
    return { brightness: mean, contrast: Math.sqrt(Math.max(0, sum2 / n - mean * mean)), edge: edge / n };
  }

  function verdict(s) {
    if (s.brightness < 40) return 'Too dark — face a window or a lamp.';
    if (s.contrast < 14 || s.edge < 1.2) return 'Camera looks covered or blank.';
    if (s.brightness > 235) return 'Too bright — move away from the light behind you.';
    return '';
  }

  function guideSvg() {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 100 100');
    s.setAttribute('class', 'guide');
    s.innerHTML =
      '<ellipse cx="50" cy="47" rx="22" ry="29" fill="none" stroke="#fff" stroke-width=".6" stroke-dasharray="2 1.6" opacity=".85"/>' +
      '<line x1="33" y1="41" x2="67" y2="41" stroke="#fff" stroke-width=".35" stroke-dasharray="1 1.2" opacity=".7"/>' +
      '<path d="M24 41 q-4 6 0 13 M76 41 q4 6 0 13" fill="none" stroke="#fff" stroke-width=".8" opacity=".9"/>' +
      '<text x="50" y="92" fill="#fff" font-size="4" text-anchor="middle" font-family="monospace" letter-spacing=".4">EYES · EARS · NO MASK</text>';
    return s;
  }

  /** Runs the whole check; resolves after the server accepted it. */
  function run(container, { messageId, classification, name, sender }) {
    return new Promise((resolve) => {
      let pos = null, stream = null, loop = null;
      const steps = el('ol', null, el('li', null, 'Email'), el('li', null, 'Location'), el('li', null, 'Live photo'));
      const body = el('div', { class: 'idbody' });
      container.replaceChildren(el('section', { class: 'idcheck' }, el('aside', { class: 'idsteps' }, steps), body));
      const mark = (i) => [...steps.children].forEach((li, k) => { li.className = k < i ? 'done' : k === i ? 'now' : ''; });
      const stopCam = () => { clearInterval(loop); if (stream) stream.getTracks().forEach((t) => t.stop()); stream = null; };
      window.addEventListener('pagehide', stopCam);

      function consent() {
        mark(1);
        body.replaceChildren(
          el('div', { class: 'label' }, 'Step 2 of 3 · Identity check'),
          el('h1', { style: 'margin:6px 0 14px' }, name ? `${name.split(' ')[0]}, one more check` : 'One more check'),
          el('p', null, `${sender} has asked recipients to confirm where they are and who is opening this message${classification === 'secret' ? ' (confidential photos)' : ''}. Before anything opens we will record:`),
          el('ul', { class: 'rules' },
            el('li', null, 'your location, from this device'),
            el('li', null, 'one photo of your face, taken live with your camera')),
          el('p', { class: 'notice' }, 'Only the sender and ACRI administrators can see these. They are kept with the access record and deleted 30 days after the message ends. If you do not agree, simply close this page.'),
          el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: location_ }, 'I agree — share my location →'))
        );
      }

      function blocked(title, text, retry) {
        body.replaceChildren(
          el('div', { class: 'label' }, 'Access paused'),
          el('h1', { style: 'margin:6px 0 14px' }, title),
          el('p', null, text),
          el('p', { class: 'notice seal' }, 'To allow it: click the lock / settings icon next to the address bar → Site settings → set Location and Camera to “Allow”, then press Try again. On a phone, also check that the browser itself may use location and camera in your phone settings.'),
          el('button', { class: 'btn primary', onclick: retry }, 'Try again'));
      }

      function location_() {
        mark(1);
        body.replaceChildren(el('div', { class: 'label' }, 'Step 2 of 3 · Location'), el('h1', { style: 'margin:6px 0 14px' }, 'Allow location'),
          el('p', null, 'Your browser will now ask for permission to use your location. Choose ', el('strong', null, 'Allow'), '.'),
          el('p', { class: 'muted small' }, 'Waiting for your browser…'));
        if (!navigator.geolocation) return blocked('Location not available', 'This browser cannot share a location. Please open the link in Chrome, Edge, Safari or Firefox.', location_);
        navigator.geolocation.getCurrentPosition(
          (p) => { pos = p.coords; camera(); },
          (e) => blocked(
            e.code === 1 ? 'Location was blocked' : 'Could not find your location',
            e.code === 1 ? 'This message can only be opened after you allow location access.' : 'Make sure location services are on, then try again.',
            location_),
          { enableHighAccuracy: true, timeout: 20000, maximumAge: 0 });
      }

      async function camera(errText) {
        mark(2);
        const video = el('video', { autoplay: true, playsinline: true, muted: true });
        const frame = el('div', { class: 'cam' }, video, guideSvg());
        const status = el('div', { class: 'cam-status', role: 'status' }, 'Starting camera…');
        const shoot = el('button', { class: 'btn primary', disabled: true }, 'Take photo');
        const err = el('p', { class: 'form-msg', role: 'alert' }, errText || '');
        body.replaceChildren(
          el('div', { class: 'label' }, 'Step 3 of 3 · Live photo'),
          el('h1', { style: 'margin:6px 0 10px' }, 'Look into the camera'),
          el('ul', { class: 'rules' },
            el('li', null, 'Fit your whole face inside the dotted oval.'),
            el('li', null, 'Both eyes and both ears must be visible — no cap, mask or sunglasses.'),
            el('li', null, 'Face a light. Dark, black or covered photos are cancelled.')),
          frame, status, el('div', { class: 'row', style: 'justify-content:center;margin-top:10px' }, shoot), err);
        try {
          stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 1280 }, height: { ideal: 720 } }, audio: false });
        } catch (e) {
          return blocked(
            e.name === 'NotAllowedError' ? 'Camera was blocked' : 'Camera not available',
            e.name === 'NotAllowedError' ? 'A live photo is required to open this message. Please allow the camera.' : 'No usable camera was found. Use a device with a front camera.',
            () => camera());
        }
        video.srcObject = stream;
        await video.play().catch(() => {});
        const probe = document.createElement('canvas');
        probe.width = probe.height = 96;
        const pctx = probe.getContext('2d', { willReadFrequently: true });
        loop = setInterval(() => {
          if (!video.videoWidth) return;
          drawSquare(pctx, video, 96, false);
          const v = verdict(stats(pctx, 96));
          status.textContent = v || 'Looks good — hold still and take the photo.';
          status.className = 'cam-status ' + (v ? 'bad' : 'good');
          frame.className = 'cam ' + (v ? 'bad' : 'good');
          shoot.disabled = false;
        }, 350);
        shoot.addEventListener('click', () => capture(video));
      }

      function drawSquare(ctx, video, size, mask) {
        const w = video.videoWidth, h = video.videoHeight, m = Math.min(w, h);
        // A slightly wider crop than the oval so the ears stay in the picture
        ctx.save();
        ctx.translate(size, 0); ctx.scale(-1, 1); // keep it as the person saw it (mirror)
        ctx.drawImage(video, (w - m) / 2, (h - m) / 2, m, m, 0, 0, size, size);
        ctx.restore();
        if (mask) {
          ctx.save();
          ctx.globalCompositeOperation = 'destination-in';
          ctx.beginPath(); ctx.arc(size / 2, size / 2, size / 2 - 2, 0, Math.PI * 2); ctx.fill();
          ctx.globalCompositeOperation = 'destination-over';
          ctx.fillStyle = PAPER; ctx.fillRect(0, 0, size, size);
          ctx.restore();
          ctx.strokeStyle = '#17181c'; ctx.lineWidth = 4;
          ctx.beginPath(); ctx.arc(size / 2, size / 2, size / 2 - 3, 0, Math.PI * 2); ctx.stroke();
        }
      }

      async function capture(video) {
        const cv = document.createElement('canvas');
        cv.width = cv.height = SIZE;
        const ctx = cv.getContext('2d', { willReadFrequently: true });
        drawSquare(ctx, video, SIZE, false);
        // judge on a small copy so the result matches the live check (edge energy depends on scale)
        const small = document.createElement('canvas');
        small.width = small.height = 96;
        const sctx = small.getContext('2d', { willReadFrequently: true });
        sctx.drawImage(cv, 0, 0, 96, 96);
        const s = stats(sctx, 96);
        const bad = verdict(s);
        if (bad) return cancelled(bad);
        let face = null;
        if ('FaceDetector' in window) {
          try {
            const faces = await new window.FaceDetector({ fastMode: false, maxDetectedFaces: 3 }).detect(cv);
            if (faces.length !== 1) return cancelled(faces.length ? 'More than one face is in the picture.' : 'No face found inside the circle.');
            const b = faces[0].boundingBox;
            if (b.width < SIZE * 0.26) return cancelled('Move closer — your face is too small.');
            const eyes = (faces[0].landmarks || []).filter((l) => l.type === 'eye').length;
            if (faces[0].landmarks && faces[0].landmarks.length && eyes < 2) return cancelled('Both eyes must be visible.');
            face = true;
          } catch (e) { face = null; }
        }
        drawSquare(ctx, video, SIZE, true);
        const dataUrl = cv.toDataURL('image/jpeg', 0.9);
        stopCam();
        const img = el('img', { src: dataUrl, alt: 'Your photo' });
        const use = el('button', { class: 'btn primary' }, 'Use this photo →');
        const again = el('button', { class: 'btn' }, 'Retake');
        const err = el('p', { class: 'form-msg', role: 'alert' });
        body.replaceChildren(
          el('div', { class: 'label' }, 'Step 3 of 3 · Check your photo'),
          el('h1', { style: 'margin:6px 0 10px' }, 'Is this clear?'),
          el('p', null, 'Your eyes and both ears should be visible. If not, retake it.'),
          el('div', { class: 'cam good' }, img),
          el('div', { class: 'row', style: 'justify-content:center;margin-top:12px' }, again, use), err);
        again.addEventListener('click', () => camera());
        use.addEventListener('click', async () => {
          use.disabled = again.disabled = true; use.textContent = 'Saving…';
          try {
            await api(`/api/messages/${messageId}/verify`, {
              method: 'POST',
              json: { lat: pos.latitude, lon: pos.longitude, accuracy: pos.accuracy, photo: dataUrl, brightness: s.brightness, contrast: s.contrast, face },
            });
            mark(3);
            window.removeEventListener('pagehide', stopCam);
            resolve({ lat: pos.latitude, lon: pos.longitude });
          } catch (x) {
            if (x.status === 422) return camera(x.message);
            err.textContent = x.message;
            use.disabled = again.disabled = false; use.textContent = 'Use this photo →';
          }
        });
      }

      function cancelled(reason) {
        stopCam();
        camera('Photo cancelled: ' + reason);
      }

      consent();
    });
  }

  global.SEFVerify = { run };
})(window);
