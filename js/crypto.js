/* SEF client-side encryption (AES-256-GCM via WebCrypto).
 * Files are split into 4 MiB chunks; each chunk is sealed separately with
 * IV = 8 random bytes (per file) + 4-byte chunk index, and additional data that
 * binds the chunk's position and whether it is the last one (stops reordering
 * and truncation). The server never sees keys or plaintext. */
(function (global) {
  'use strict';
  const CHUNK = 4 * 1024 * 1024; // must match CFG.CHUNK in apps-script/Code.gs
  const TAG = 16;
  const te = new TextEncoder();
  const td = new TextDecoder();
  const subtle = global.crypto.subtle;

  function b64u(bytes) {
    bytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }
  function fromB64u(str) {
    str = String(str).replace(/-/g, '+').replace(/_/g, '/');
    while (str.length % 4) str += '=';
    const bin = atob(str);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  const rand = (n) => global.crypto.getRandomValues(new Uint8Array(n));

  function chunkIv(base8, i) {
    const iv = new Uint8Array(12);
    iv.set(base8, 0);
    new DataView(iv.buffer).setUint32(8, i, false);
    return iv;
  }
  const aad = (i, last) => te.encode('sef:' + i + ':' + (last ? 1 : 0));

  const SEFCrypto = {
    CHUNK,
    TAG,
    b64u,
    fromB64u,
    rand,
    newRawKey: () => rand(32),
    newIvBase: () => rand(8),
    importKey: (raw) => subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']),

    chunkCount: (size) => Math.max(1, Math.ceil(size / CHUNK)),
    encSize: (size) => size + Math.max(1, Math.ceil(size / CHUNK)) * TAG,
    encRange(i, encSize) {
      const start = i * (CHUNK + TAG);
      return [start, Math.min(start + CHUNK + TAG, encSize) - 1];
    },

    async encChunk(key, base8, i, last, data) {
      return new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv: chunkIv(base8, i), additionalData: aad(i, last) }, key, data));
    },
    async decChunk(key, base8, i, last, data) {
      return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: chunkIv(base8, i), additionalData: aad(i, last) }, key, data));
    },

    async encText(key, text) {
      const iv = rand(12);
      const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode('sef:text') }, key, te.encode(text)));
      const out = new Uint8Array(12 + ct.length);
      out.set(iv); out.set(ct, 12);
      return b64u(out);
    },
    async decText(key, s) {
      if (!s) return '';
      const all = fromB64u(s);
      const pt = await subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12), additionalData: te.encode('sef:text') }, key, all.subarray(12));
      return td.decode(pt);
    },

    // Passphrase mode: wrap the random message key with a key derived from the passphrase
    async passKey(pass, salt) {
      const base = await subtle.importKey('raw', te.encode(pass.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
      return subtle.deriveKey({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: 600000 }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    },
    async wrapRaw(pass, raw) {
      const salt = rand(16);
      const k = await this.passKey(pass, salt);
      const iv = rand(12);
      const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: te.encode('sef:wrap') }, k, raw));
      const out = new Uint8Array(12 + ct.length);
      out.set(iv); out.set(ct, 12);
      return { salt: b64u(salt), wrapped: b64u(out) };
    },
    async unwrapRaw(pass, saltB64, wrappedB64) {
      const k = await this.passKey(pass, fromB64u(saltB64));
      const all = fromB64u(wrappedB64);
      return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: all.subarray(0, 12), additionalData: te.encode('sef:wrap') }, k, all.subarray(12)));
    },
  };

  global.SEFCrypto = SEFCrypto;
})(typeof window !== 'undefined' ? window : globalThis);
