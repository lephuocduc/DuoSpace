const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

async function loadWebPush() {
  const url = pathToFileURL(path.resolve(__dirname, '..', 'cloudflare-d1', 'webPush.js')).href;
  return import(url);
}

test('createVapidAuthHeader generates a valid ES256 VAPID JWT verifiable with public key', async () => {
  const { createVapidAuthHeader, base64UrlEncode, base64UrlDecode } = await loadWebPush();

  const kp = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const pubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', kp.publicKey));
  const pubB64Url = base64UrlEncode(pubRaw);
  const privJwk = await crypto.subtle.exportKey('jwk', kp.privateKey);

  const authHeader = await createVapidAuthHeader(
    'https://web.push.apple.com/Q123456',
    'mailto:leducst1@gmail.com',
    pubB64Url,
    privJwk
  );

  assert.ok(authHeader.startsWith('vapid t='));
  assert.ok(authHeader.includes(`, k=${pubB64Url}`));

  const token = authHeader.slice('vapid t='.length, authHeader.indexOf(', k='));
  const [headerB64, claimsB64, sigB64] = token.split('.');
  const header = JSON.parse(new TextDecoder().decode(base64UrlDecode(headerB64)));
  const claims = JSON.parse(new TextDecoder().decode(base64UrlDecode(claimsB64)));

  assert.equal(header.alg, 'ES256');
  assert.equal(header.typ, 'JWT');
  assert.equal(claims.aud, 'https://web.push.apple.com');
  assert.equal(claims.sub, 'mailto:leducst1@gmail.com');

  const sigBytes = base64UrlDecode(sigB64);
  assert.equal(sigBytes.length, 64);

  const valid = await crypto.subtle.verify(
    { name: 'ECDSA', hash: 'SHA-256' },
    kp.publicKey,
    sigBytes,
    new TextEncoder().encode(`${headerB64}.${claimsB64}`)
  );
  assert.equal(valid, true);
});

test('encryptWebPushPayload outputs valid RFC 8291 aes128gcm binary payload', async () => {
  const { encryptWebPushPayload, base64UrlEncode } = await loadWebPush();

  const clientKp = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const clientPubRaw = new Uint8Array(await crypto.subtle.exportKey('raw', clientKp.publicKey));
  const authSecret = crypto.getRandomValues(new Uint8Array(16));

  const encrypted = await encryptWebPushPayload(
    JSON.stringify({ title: 'DuoSpace', body: 'Nhắc việc hôm nay' }),
    base64UrlEncode(clientPubRaw),
    base64UrlEncode(authSecret)
  );

  // Header: 16 (salt) + 4 (rs=4096) + 1 (idlen=65) + 65 (server ephemeral pubkey) = 86 bytes
  assert.ok(encrypted.length > 86 + 16);
  const rs = new DataView(encrypted.buffer, encrypted.byteOffset + 16, 4).getUint32(0, false);
  assert.equal(rs, 4096);
  assert.equal(encrypted[20], 65);
  assert.equal(encrypted[21], 0x04); // uncompressed P-256 point
});

test('buildDueTodosNotification groups overdue/today/tomorrow and filters by assignee', async () => {
  const { buildDueTodosNotification } = await loadWebPush();
  const todos = [
    { id: '1', title: 'Đóng tiền điện', user: 'Both', due_date: '2026-12-17', done: 0 }, // overdue
    { id: '2', title: 'Thay nhớt NMAX', user: 'Đ', due_date: '2026-12-18', done: 0 },    // today for Đ
    { id: '3', title: 'Khám răng', user: 'S', due_date: '2026-12-18', done: 0 },         // today for S only
    { id: '4', title: 'Mua quà', user: 'Both', due_date: '2026-12-19', done: 0 },        // tomorrow
    { id: '5', title: 'Việc xa', user: 'Both', due_date: '2026-12-25', done: 0 },        // far future
    { id: '6', title: 'Đã xong', user: 'Both', due_date: '2026-12-18', done: 1 }         // done
  ];

  const notifDuc = buildDueTodosNotification(todos, 'Đ', '2026-12-18');
  assert.ok(notifDuc);
  assert.ok(notifDuc.body.includes('Đóng tiền điện'));
  assert.ok(notifDuc.body.includes('Thay nhớt NMAX'));
  assert.ok(notifDuc.body.includes('Mua quà'));
  assert.equal(notifDuc.body.includes('Khám răng'), false);
  assert.equal(notifDuc.body.includes('Việc xa'), false);
  assert.equal(notifDuc.body.includes('Đã xong'), false);

  const notifSuong = buildDueTodosNotification(todos, 'S', '2026-12-18');
  assert.ok(notifSuong.body.includes('Khám răng'));
  assert.equal(notifSuong.body.includes('Thay nhớt NMAX'), false);

  // Returns null when no todos are due soon
  assert.equal(buildDueTodosNotification([{ id: '7', title: 'Xa', user: 'Both', due_date: '2027-01-01', done: 0 }], 'Đ', '2026-12-18'), null);
});
