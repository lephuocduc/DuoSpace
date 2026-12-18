/**
 * DuoSpace - Zero-dependency Web Push (RFC 8291 aes128gcm + RFC 8292 VAPID ES256)
 * Chạy trực tiếp trên Cloudflare Workers & Node.js 20+ bằng Web Crypto API chuẩn.
 */

const textEncoder = new TextEncoder();

export function base64UrlEncode(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let bin = '';
  for (let i = 0; i < arr.length; i++) bin += String.fromCharCode(arr[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function base64UrlDecode(str) {
  let b64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

function concatBytes(...arrays) {
  const total = arrays.reduce((sum, a) => sum + a.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

async function hmacSha256(keyBytes, dataBytes) {
  const key = await crypto.subtle.importKey(
    'raw',
    keyBytes,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, dataBytes));
}

async function hkdfExtractAndExpand(salt, ikm, info, length) {
  const prk = await hmacSha256(salt, ikm);
  const infoWithCounter = concatBytes(info, new Uint8Array([1]));
  const okm = await hmacSha256(prk, infoWithCounter);
  return okm.slice(0, length);
}

/**
 * Tạo VAPID Authorization header (RFC 8292) ký bằng ECDSA P-256 (ES256).
 */
export async function createVapidAuthHeader(endpoint, subject, publicKeyB64Url, privateJwk) {
  const origin = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;

  const headerB64 = base64UrlEncode(textEncoder.encode(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const claimsB64 = base64UrlEncode(textEncoder.encode(JSON.stringify({ aud: origin, exp, sub: subject })));
  const unsignedToken = `${headerB64}.${claimsB64}`;

  const jwk = typeof privateJwk === 'string' ? JSON.parse(privateJwk) : privateJwk;
  const signingKey = await crypto.subtle.importKey(
    'jwk',
    jwk,
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );

  // Web Crypto ECDSA sign trả về chữ ký raw r||s (64 bytes), đúng chuẩn JWT ES256!
  const sigBuf = await crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    signingKey,
    textEncoder.encode(unsignedToken)
  );
  const sigB64 = base64UrlEncode(new Uint8Array(sigBuf));
  return `vapid t=${unsignedToken}.${sigB64}, k=${publicKeyB64Url}`;
}

/**
 * Mã hóa payload Web Push theo chuẩn RFC 8291 (Content-Encoding: aes128gcm).
 */
export async function encryptWebPushPayload(plaintext, uaPublicKeyB64Url, authSecretB64Url) {
  const uaPublicBytes = base64UrlDecode(uaPublicKeyB64Url);
  const authSecretBytes = base64UrlDecode(authSecretB64Url);

  const uaPublicKey = await crypto.subtle.importKey(
    'raw',
    uaPublicBytes,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );

  const serverKeyPair = await crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const serverPublicBytes = new Uint8Array(await crypto.subtle.exportKey('raw', serverKeyPair.publicKey));

  const sharedSecret = new Uint8Array(
    await crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPublicKey },
      serverKeyPair.privateKey,
      256
    )
  );

  // IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_public || as_public, len=32)
  const keyInfo = concatBytes(
    textEncoder.encode('WebPush: info\0'),
    uaPublicBytes,
    serverPublicBytes
  );
  const ikm = await hkdfExtractAndExpand(authSecretBytes, sharedSecret, keyInfo, 32);

  // Salt ngẫu nhiên 16 bytes cho bản ghi aes128gcm
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const cek = await hkdfExtractAndExpand(salt, ikm, textEncoder.encode('Content-Encoding: aes128gcm\0'), 16);
  const nonce = await hkdfExtractAndExpand(salt, ikm, textEncoder.encode('Content-Encoding: nonce\0'), 12);

  // Delimiter 0x02 đánh dấu bản ghi cuối cùng theo RFC 8188
  const payloadBytes = typeof plaintext === 'string' ? textEncoder.encode(plaintext) : new Uint8Array(plaintext);
  const paddedPlaintext = concatBytes(payloadBytes, new Uint8Array([2]));

  const aesKey = await crypto.subtle.importKey('raw', cek, { name: 'AES-GCM' }, false, ['encrypt']);
  const ciphertext = new Uint8Array(
    await crypto.subtle.encrypt({ name: 'AES-GCM', iv: nonce }, aesKey, paddedPlaintext)
  );

  // Header RFC 8188: salt(16) || rs(4, big-endian 4096) || idlen(1, 65) || keyid(65)
  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  const header = concatBytes(salt, rsBytes, new Uint8Array([serverPublicBytes.length]), serverPublicBytes);

  return concatBytes(header, ciphertext);
}

/**
 * Gửi 1 Web Push Notification tới endpoint (Apple Push / FCM / Mozilla).
 */
export async function sendWebPush(subscription, payloadObj, vapidConfig) {
  const { endpoint, p256dh, auth } = subscription;
  const { subject, publicKey, privateJwk } = vapidConfig;

  const authHeader = await createVapidAuthHeader(endpoint, subject, publicKey, privateJwk);
  const body = await encryptWebPushPayload(JSON.stringify(payloadObj), p256dh, auth);

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Authorization': authHeader,
      'Content-Encoding': 'aes128gcm',
      'Content-Type': 'application/octet-stream',
      'TTL': '86400',
      'Urgency': 'high'
    },
    body
  });

  return {
    ok: res.ok,
    status: res.status,
    gone: res.status === 404 || res.status === 410
  };
}

/**
 * Tạo nội dung thông báo nhắc việc To-Do sắp đến hạn / quá hạn cho từng người dùng (Đ / S).
 * @param {Array} todos - Danh sách todos chưa xong (có due_date)
 * @param {string} userCode - 'Đ' hoặc 'S'
 * @param {string} todayStr - Ngày hiện tại theo giờ VN 'YYYY-MM-DD'
 */
export function buildDueTodosNotification(todos, userCode, todayStr) {
  const normalizedUser = userCode === 'D' ? 'Đ' : (userCode || 'Đ');
  const todayMs = new Date(`${todayStr}T00:00:00Z`).getTime();
  const DAY_MS = 24 * 60 * 60 * 1000;

  const relevant = (todos || []).filter(t => {
    if (t.done) return false;
    const due = String(t.due_date || t.dueDate || '').slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(due)) return false;
    const assignee = t.user === 'D' ? 'Đ' : (t.user || 'Both');
    return assignee === 'Both' || assignee === normalizedUser;
  });

  const overdue = [];
  const dueToday = [];
  const dueTomorrow = [];

  for (const t of relevant) {
    const due = String(t.due_date || t.dueDate).slice(0, 10);
    const diffDays = Math.round((new Date(`${due}T00:00:00Z`).getTime() - todayMs) / DAY_MS);
    if (diffDays < 0) overdue.push(t);
    else if (diffDays === 0) dueToday.push(t);
    else if (diffDays === 1) dueTomorrow.push(t);
  }

  const totalCount = overdue.length + dueToday.length + dueTomorrow.length;
  if (totalCount === 0) return null;

  const lines = [];
  if (overdue.length > 0) {
    lines.push(`🔴 Quá hạn (${overdue.length}): ${overdue.slice(0, 2).map(t => t.title).join(', ')}${overdue.length > 2 ? '...' : ''}`);
  }
  if (dueToday.length > 0) {
    lines.push(`⏰ Hôm nay (${dueToday.length}): ${dueToday.slice(0, 2).map(t => t.title).join(', ')}${dueToday.length > 2 ? '...' : ''}`);
  }
  if (dueTomorrow.length > 0) {
    lines.push(`📅 Ngày mai (${dueTomorrow.length}): ${dueTomorrow.slice(0, 2).map(t => t.title).join(', ')}${dueTomorrow.length > 2 ? '...' : ''}`);
  }

  const title = overdue.length > 0
    ? `DuoSpace: ${overdue.length} việc quá hạn${dueToday.length > 0 ? `, ${dueToday.length} việc hôm nay` : ''}`
    : dueToday.length > 0
      ? `DuoSpace: ${dueToday.length} việc cần làm hôm nay`
      : `DuoSpace: ${dueTomorrow.length} việc đến hạn ngày mai`;

  return {
    title,
    body: lines.join('\n'),
    url: './#todo',
    tag: `duospace-due-${todayStr}`
  };
}
