/**
 * Cloudflare Worker REST API cho DuoSpace D1 Database
 * Hỗ trợ đồng bộ dữ liệu (Sync) 2 chiều giữa Client (LocalStorage) và D1,
 * lấy giá bạc DOJI live và gửi Web Push Notification cho To-Do tới hạn.
 */
import { sendWebPush, buildDueTodosNotification } from "./webPush.js";

const ALLOWED_CORS_ORIGIN_PATTERNS = [
  /^https:\/\/lephuocduc\.github\.io$/i,
  /^http:\/\/localhost(?::\d+)?$/i,
  /^http:\/\/127\.0\.0\.1(?::\d+)?$/i
];

export function isAllowedCorsOrigin(origin) {
  if (!origin) return false;
  return ALLOWED_CORS_ORIGIN_PATTERNS.some((re) => re.test(String(origin).trim()));
}

export function getCorsHeaders(request) {
  const origin = request?.headers?.get("Origin") || "";
  const headers = {
    "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization, X-User-Code, X-App-Secret, X-Base-Version, X-Shortcut-Key, If-None-Match, If-Modified-Since",
    "Access-Control-Expose-Headers": "ETag, X-Data-Version, X-Updated-At",
    "Vary": "Origin"
  };
  if (isAllowedCorsOrigin(origin)) {
    headers["Access-Control-Allow-Origin"] = origin;
  }
  return headers;
}

const ALLOWED_SYNC_TABLES = new Set([
  "todos",
  "investments",
  "bike_maintenances",
  "health_logs",
  "shopping_list",
  "events",
  "notes"
]);

/**
 * Chỉ xóa các bản ghi thực sự bị xóa khỏi bảng thay vì DELETE FROM toàn bảng,
 * giúp tiết kiệm tối đa hạn mức rows written trên Cloudflare D1.
 */
export async function appendDeleteRemovedStatements(statements, db, tableName, incomingIds, allowEmpty = false) {
  if (!ALLOWED_SYNC_TABLES.has(tableName)) return;
  const idList = [...new Set((incomingIds || []).filter(Boolean))];
  if (idList.length === 0) {
    if (allowEmpty === true) {
      statements.push(db.prepare(`DELETE FROM ${tableName}`));
    }
    return;
  }
  if (idList.length <= 90) {
    const placeholders = idList.map(() => "?").join(", ");
    statements.push(db.prepare(`DELETE FROM ${tableName} WHERE id NOT IN (${placeholders})`).bind(...idList));
    return;
  }
  const existingRes = await db.prepare(`SELECT id FROM ${tableName}`).all();
  const keepSet = new Set(idList);
  for (const row of (existingRes?.results || [])) {
    if (row.id && !keepSet.has(row.id)) {
      statements.push(db.prepare(`DELETE FROM ${tableName} WHERE id = ?`).bind(row.id));
    }
  }
}

export const DEFAULT_SHORTCUT_NOTE_TITLE = "Ghi Chú Chung";
export const DEFAULT_SHORTCUT_NOTE_ID = "note-shortcut-ghi-chu-chung";

function timingSafeEqualStr(a, b) {
  const strA = String(a || "");
  const strB = String(b || "");
  if (!strA || strA.length !== strB.length) return false;
  let diff = 0;
  for (let i = 0; i < strA.length; i++) {
    diff |= strA.charCodeAt(i) ^ strB.charCodeAt(i);
  }
  return diff === 0;
}

export function verifyShortcutKey(request, env, bodyKey = null) {
  const expected = env && env.SHORTCUT_API_KEY ? String(env.SHORTCUT_API_KEY).trim() : "";
  if (!expected) {
    return { ok: false, status: 503, error: "SHORTCUT_API_KEY chưa được cấu hình trên Worker" };
  }
  const headerKey = request.headers.get("X-Shortcut-Key");
  const authHeader = request.headers.get("Authorization") || "";
  const bearerKey = authHeader.startsWith("Bearer ") ? authHeader.slice(7).trim() : null;
  const provided = (headerKey || bearerKey || bodyKey || "").trim();

  if (!provided || !timingSafeEqualStr(provided, expected)) {
    return { ok: false, status: 401, error: "Unauthorized: Sai hoặc thiếu X-Shortcut-Key" };
  }
  return { ok: true };
}

export function formatShortcutNoteLine(noteText, now = new Date()) {
  const clean = String(noteText || "").trim();
  if (!clean) return "";
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  const dd = String(vn.getUTCDate()).padStart(2, "0");
  const mm = String(vn.getUTCMonth() + 1).padStart(2, "0");
  const yyyy = vn.getUTCFullYear();
  const hh = String(vn.getUTCHours()).padStart(2, "0");
  const min = String(vn.getUTCMinutes()).padStart(2, "0");
  return `- [${dd}/${mm}/${yyyy} ${hh}:${min}] ${clean}`;
}

export function appendShortcutNoteContent(existingContent, line) {
  const cleanLine = String(line || "").trim();
  if (!cleanLine) return String(existingContent || "");
  const existing = String(existingContent || "").replace(/\s+$/, "");
  return existing ? `${existing}\n${cleanLine}` : cleanLine;
}

// Cấu hình bảo mật DuoSpace
const FIREBASE_PROJECT_ID = "duospace-94616";
const ALLOWED_EMAILS = [
  "leducst1@gmail.com",
  "suongtranst1@gmail.com"
];

// Cache Google Public Keys trong bộ nhớ Worker instance
let cachedJwks = null;
let cachedJwksExpiry = 0;

// Đảm bảo các bảng mới (notes, shopping_list, events, savings_goals) luôn tồn tại trên D1
let extendedTablesEnsured = false;
async function ensureExtendedTables(db) {
  if (extendedTablesEnsured) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS savings_goals (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, target_amount REAL DEFAULT 0, current_amount REAL DEFAULT 0,
      icon TEXT, target_date DATE, notes TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS shopping_list (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, done INTEGER DEFAULT 0, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS events (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, date DATE NOT NULL, type TEXT DEFAULT 'event',
      amount REAL DEFAULT 0, user TEXT DEFAULT 'Both', notes TEXT, created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS notes (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, content TEXT, sensitive INTEGER DEFAULT 0, pinned INTEGER DEFAULT 0, sort_order INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`),
    db.prepare(`CREATE TABLE IF NOT EXISTS push_subscriptions (
      endpoint TEXT PRIMARY KEY, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      user_code TEXT DEFAULT 'Đ', user_agent TEXT DEFAULT '',
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP, updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )`)
  ]);
  try {
    await db.prepare("ALTER TABLE notes ADD COLUMN sensitive INTEGER DEFAULT 0").run();
  } catch (_) {}
  try {
    await db.prepare("ALTER TABLE notes ADD COLUMN pinned INTEGER DEFAULT 0").run();
  } catch (_) {}
  try {
    await db.prepare("ALTER TABLE notes ADD COLUMN sort_order INTEGER").run();
  } catch (_) {}
  extendedTablesEnsured = true;
}

/**
 * Kiểm tra xung đột phiên bản (Optimistic Concurrency Control) cho POST /api/sync.
 * Chặn tuyệt đối máy cũ / trình duyệt cache JS cũ (không gửi baseVersion hoặc baseVersion < serverVersion)
 * ghi đè dữ liệu mới hơn trên Cloudflare D1.
 */
export function checkSyncVersionConflict(serverVersion, payload = {}, headerBaseVersion = null) {
  const srvVer = Number(serverVersion) || 0;
  if (srvVer <= 0) return { ok: true };
  if (payload && payload.forceOverwrite === true) return { ok: true };

  const rawBase = (payload && payload.baseVersion !== undefined && payload.baseVersion !== null)
    ? payload.baseVersion
    : headerBaseVersion;

  if (rawBase === undefined || rawBase === null || rawBase === "") {
    return {
      ok: false,
      reason: "missing_base_version",
      serverVersion: srvVer,
      error: "Outdated client: missing baseVersion. Please refresh to pull latest Cloud data."
    };
  }

  const clientBase = Number(rawBase);
  if (!Number.isFinite(clientBase) || clientBase < srvVer) {
    return {
      ok: false,
      reason: "stale_version",
      clientBase,
      serverVersion: srvVer,
      error: `Version conflict: client baseVersion (${clientBase}) is behind Cloud version (${srvVer}).`
    };
  }

  return { ok: true };
}

// Cache giá bạc trong nước (5 phút)
let cachedSilverPrice = null;
let cachedSilverExpiry = 0;

const DOJI_TABLE_API = 'https://banggia.doji.vn/api/TablePrice/GetTablePrice';
const DOJI_TABLE_KEY_HEX = '7a4b8c3d1e9f2a5b6c0d4e8f3a7b1c5d9e2f6a0b4c8d3e7f1a5b9c2d6e0f4a8b';

function hexToBytes(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function base64ToBytes(b64) {
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

export function parseDojiSilverTable(rows) {
  if (!Array.isArray(rows)) return null;
  const silverRows = rows.filter(r => r && r.type === 'S');
  const target = silverRows.find(r => String(r.materialCode) === '14')
    || silverRows.find(r => /1\s*lượng/i.test(r.materialName || ''))
    || silverRows[0];
  if (!target) return null;

  let buy = Number(target.priceDojiBuyIn || 0);
  let sell = Number(target.priceDojiSellOut || 0);
  // DOJI niêm yết theo nghìn VNĐ (vd: 1541 -> 1.541.000 VNĐ/lượng)
  if (buy > 0 && buy < 100000) buy = Math.round(buy * 1000);
  if (sell > 0 && sell < 100000) sell = Math.round(sell * 1000);
  if (buy < 100000 || buy > 50000000) return null;

  return {
    product: target.materialName || 'BẠC DOJI 99.9 - 1 LƯỢNG',
    unit: 'lượng',
    buy,
    sell: sell >= 100000 ? sell : buy,
    updatedAt: target.updateDate || new Date().toISOString()
  };
}

async function fetchDojiSilverPrice() {
  const res = await fetch(DOJI_TABLE_API, {
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DuoSpaceBot/1.0)' }
  });
  if (!res.ok) return null;
  const payload = await res.json();
  if (!payload || !payload.status || !payload.data) return null;

  const raw = base64ToBytes(payload.data);
  if (raw.length <= 16) return null;
  const iv = raw.slice(0, 16);
  const ciphertext = raw.slice(16);
  const key = await crypto.subtle.importKey('raw', hexToBytes(DOJI_TABLE_KEY_HEX), { name: 'AES-CBC' }, false, ['decrypt']);
  const plainBuf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv }, key, ciphertext);
  const rows = JSON.parse(new TextDecoder().decode(plainBuf));
  const parsed = parseDojiSilverTable(rows);
  if (!parsed) return null;

  return {
    success: true,
    source: 'banggia.doji.vn',
    ...parsed
  };
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

export function parseVnSilverHtml(html) {
  const rows = String(html || '').match(/<tr[\s\S]*?<\/tr>/gi) || [];
  for (const row of rows) {
    const cells = [...row.matchAll(/<td[^>]*>([\s\S]*?)<\/td>/gi)].map(m =>
      decodeHtmlEntities(m[1].replace(/<[^>]+>/g, ' '))
    );
    if (cells.length < 3) continue;
    const product = cells[0].toLowerCase();
    const unit = (cells[1] || '').toLowerCase();
    const isTaelRow = unit.includes('lượng') || product.includes('1 lượng');
    const isKgRow = unit.includes('kg') || product.includes('kilo');
    if (!isTaelRow || isKgRow) continue;

    // Lấy 2 cột số cuối cùng (Mua vào, Bán ra)
    const numericCells = cells.slice(2)
      .map(c => Number(c.replace(/[^0-9]/g, '')))
      .filter(n => n >= 100000 && n <= 50000000);

    if (numericCells.length >= 1) {
      return {
        product: cells[0],
        unit: 'lượng',
        buy: numericCells[0],
        sell: numericCells[1] || numericCells[0],
      };
    }
  }
  return null;
}

async function fetchLiveVnSilverPrice() {
  const now = Date.now();
  if (cachedSilverPrice && now < cachedSilverExpiry) {
    return cachedSilverPrice;
  }

  // 1. Primary: Bảng giá Bạc DOJI chính thức (banggia.doji.vn)
  try {
    const doji = await fetchDojiSilverPrice();
    if (doji) {
      cachedSilverPrice = doji;
      cachedSilverExpiry = now + 5 * 60 * 1000;
      return cachedSilverPrice;
    }
  } catch (_) {}

  // 2. Fallback: Bảng giá Bạc Phú Quý / giabac.vn
  const sources = [
    { name: 'giabac.phuquygroup.vn', url: 'https://giabac.phuquygroup.vn/' },
    { name: 'giabac.vn', url: 'https://giabac.vn/' },
  ];

  for (const src of sources) {
    try {
      const res = await fetch(src.url, {
        headers: { 'User-Agent': 'Mozilla/5.0 (compatible; DuoSpaceBot/1.0)' }
      });
      if (!res.ok) continue;
      const html = await res.text();
      const parsed = parseVnSilverHtml(html);
      if (parsed) {
        cachedSilverPrice = {
          success: true,
          source: src.name,
          ...parsed,
          updatedAt: new Date().toISOString()
        };
        cachedSilverExpiry = now + 5 * 60 * 1000;
        return cachedSilverPrice;
      }
    } catch (_) {}
  }

  return null;
}

function jsonResponse(data, status = 200, customHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...customHeaders
    }
  });
}

function base64UrlDecode(str) {
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) base64 += "=";
  const bin = atob(base64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

function base64UrlToUint8Array(str) {
  let base64 = str.replace(/-/g, "+").replace(/_/g, "/");
  while (base64.length % 4) base64 += "=";
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

async function getGoogleJwks() {
  const now = Date.now();
  if (cachedJwks && now < cachedJwksExpiry) {
    return cachedJwks;
  }
  const res = await fetch("https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com");
  if (!res.ok) {
    throw new Error(`Failed to fetch Google JWKS: ${res.status}`);
  }
  const jwks = await res.json();
  // Cache trong 1 giờ
  cachedJwks = jwks;
  cachedJwksExpiry = now + 3600 * 1000;
  return jwks;
}

/**
 * Xác thực Firebase Auth ID Token với Google public certificates
 * Đảm bảo: chữ ký đúng RS256, chưa hết hạn, đúng project, và email thuộc Whitelist.
 */
async function authenticateRequest(request, env) {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return { ok: false, status: 401, error: "Unauthorized: Missing or invalid Authorization header (Bearer token required)" };
  }

  const token = authHeader.substring(7).trim();
  const parts = token.split(".");
  if (parts.length !== 3) {
    return { ok: false, status: 401, error: "Unauthorized: Invalid JWT format" };
  }

  let header, payload;
  try {
    header = JSON.parse(base64UrlDecode(parts[0]));
    payload = JSON.parse(base64UrlDecode(parts[1]));
  } catch (e) {
    return { ok: false, status: 401, error: "Unauthorized: Malformed JWT token" };
  }

  // 1. Kiểm tra claims cơ bản
  const nowSec = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp < nowSec) {
    return { ok: false, status: 401, error: "Unauthorized: Token has expired" };
  }

  const expectedIssuer = `https://securetoken.google.com/${FIREBASE_PROJECT_ID}`;
  if (payload.iss !== expectedIssuer) {
    return { ok: false, status: 401, error: "Unauthorized: Invalid token issuer" };
  }

  if (payload.aud !== FIREBASE_PROJECT_ID) {
    return { ok: false, status: 401, error: "Unauthorized: Invalid token audience" };
  }

  // 2. Kiểm tra email trong Whitelist (Chỉ Đức và Sương)
  const userEmail = (payload.email || "").toLowerCase().trim();
  if (!userEmail || !ALLOWED_EMAILS.includes(userEmail)) {
    return { ok: false, status: 403, error: `Forbidden: Email '${userEmail}' is not authorized to access DuoSpace database` };
  }

  // 3. Xác thực chữ ký mã hóa RS256 với Google Public JWKS
  try {
    const jwks = await getGoogleJwks();
    const keyMatch = jwks.keys?.find(k => k.kid === header.kid);
    if (!keyMatch) {
      return { ok: false, status: 401, error: "Unauthorized: Unknown signing key kid" };
    }

    const cryptoKey = await crypto.subtle.importKey(
      "jwk",
      keyMatch,
      { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" },
      false,
      ["verify"]
    );

    const encoder = new TextEncoder();
    const dataToVerify = encoder.encode(`${parts[0]}.${parts[1]}`);
    const signatureBytes = base64UrlToUint8Array(parts[2]);

    const isValid = await crypto.subtle.verify(
      "RSASSA-PKCS1-v1_5",
      cryptoKey,
      signatureBytes,
      dataToVerify
    );

    if (!isValid) {
      return { ok: false, status: 401, error: "Unauthorized: Invalid token signature" };
    }
  } catch (err) {
    console.error("Token signature verification failed:", err);
    return { ok: false, status: 401, error: `Unauthorized: Token verification failed (${err.message})` };
  }

  return { ok: true, user: payload };
}

export default {
  async fetch(request, env) {
    const corsHeaders = getCorsHeaders(request);
    const reply = (data, status = 200, customHeaders = {}) =>
      jsonResponse(data, status, { ...corsHeaders, ...customHeaders });

    if (request.method === "OPTIONS") {
      const origin = request.headers.get("Origin");
      if (origin && !isAllowedCorsOrigin(origin)) {
        return new Response(null, { status: 403, headers: corsHeaders });
      }
      return new Response(null, { status: 204, headers: corsHeaders });
    }

    const url = new URL(request.url);
    const path = url.pathname;

    // Public read-only endpoint: Lấy giá bạc trong nước (VND/lượng) có CORS
    if (request.method === "GET" && path === "/api/prices/silver") {
      const data = await fetchLiveVnSilverPrice();
      if (!data) {
        return reply({ success: false, error: "Không thể lấy giá bạc trong nước lúc này" }, 502);
      }
      return reply(data, 200, { "Cache-Control": "public, max-age=300" });
    }

    // Public read-only endpoint: Lấy VAPID Public Key cho Web Push
    if (request.method === "GET" && path === "/api/push/vapid-public-key") {
      if (!env.VAPID_PUBLIC_KEY) {
        return reply({ success: false, error: "Web Push chưa được cấu hình VAPID_PUBLIC_KEY" }, 503);
      }
      return reply({ success: true, publicKey: env.VAPID_PUBLIC_KEY }, 200, { "Cache-Control": "public, max-age=3600" });
    }

    // Apple Shortcut endpoint: Ghi nhanh vào sổ tay "Ghi Chú Chung" (bảo vệ bằng X-Shortcut-Key)
    if (request.method === "POST" && path === "/api/shortcut/note") {
      let body = {};
      try {
        body = await request.json();
      } catch (_) {
        return reply({ success: false, error: "Body JSON không hợp lệ" }, 400);
      }

      const keyCheck = verifyShortcutKey(request, env, body?.key);
      if (!keyCheck.ok) {
        return reply({ success: false, error: keyCheck.error }, keyCheck.status);
      }

      const rawNote = body?.note ?? body?.text ?? body?.content ?? "";
      const line = formatShortcutNoteLine(rawNote);
      if (!line) {
        return reply({ success: false, error: "Thiếu nội dung ghi chú (trường 'note')" }, 400);
      }

      const targetTitle = String(body?.title || DEFAULT_SHORTCUT_NOTE_TITLE).trim() || DEFAULT_SHORTCUT_NOTE_TITLE;
      const db = env.DB || env.duospace_db;
      if (!db) {
        return reply({ success: false, error: "D1 database binding 'DB' hoặc 'duospace_db' is missing" }, 500);
      }

      try {
        await ensureExtendedTables(db);
        const existingNotesRes = await db.prepare("SELECT id, title, content FROM notes").all();
        const existingNotes = existingNotesRes.results || [];
        const normalizedTarget = targetTitle.toLowerCase();
        const isDefaultTitle = normalizedTarget === DEFAULT_SHORTCUT_NOTE_TITLE.toLowerCase();

        const matchedNote = existingNotes.find(n => String(n.title || "").trim().toLowerCase() === normalizedTarget)
          || (isDefaultTitle ? existingNotes.find(n => n.id === DEFAULT_SHORTCUT_NOTE_ID) : null);

        const nowIso = new Date().toISOString();
        const newContent = appendShortcutNoteContent(matchedNote?.content || "", line);
        const noteId = matchedNote ? matchedNote.id : (isDefaultTitle
          ? DEFAULT_SHORTCUT_NOTE_ID
          : `note-shortcut-${Date.now().toString(36)}`);
        const newChecksum = `${Date.now()}-shortcut`;

        const statements = [];
        if (matchedNote) {
          if (isDefaultTitle) {
            statements.push(
              db.prepare("UPDATE notes SET content = ?, pinned = 1, updated_at = ? WHERE id = ?")
                .bind(newContent, nowIso, noteId)
            );
          } else {
            statements.push(
              db.prepare("UPDATE notes SET content = ?, updated_at = ? WHERE id = ?")
                .bind(newContent, nowIso, noteId)
            );
          }
        } else {
          const initialPinned = isDefaultTitle ? 1 : 0;
          const initialSortOrder = isDefaultTitle ? 0 : null;
          statements.push(
            db.prepare(`
              INSERT INTO notes (id, title, content, sensitive, pinned, sort_order, created_at, updated_at)
              VALUES (?, ?, ?, 0, ?, ?, ?, ?)
            `).bind(noteId, targetTitle, newContent, initialPinned, initialSortOrder, nowIso, nowIso)
          );
        }

        // Tăng version trong app_state để các thiết bị DuoSpace tự động kéo note mới về
        statements.push(
          db.prepare(`
            INSERT INTO app_state (id, usd_rate, settings_json, version, checksum, updated_by, updated_at)
            VALUES ('duospace_global_state', 25400, '{}', 1, ?, 'Shortcut', CURRENT_TIMESTAMP)
            ON CONFLICT(id) DO UPDATE SET
              version = COALESCE(app_state.version, 0) + 1,
              checksum = excluded.checksum,
              updated_by = 'Shortcut',
              updated_at = CURRENT_TIMESTAMP
          `).bind(newChecksum)
        );

        await db.batch(statements);

        return reply({
          success: true,
          noteId,
          title: matchedNote ? matchedNote.title : targetTitle,
          line,
          created: !matchedNote
        }, 200);
      } catch (err) {
        return reply({ success: false, error: err.message || String(err) }, 500);
      }
    }

    // Xác thực Google Firebase Auth Token (Chỉ Đức & Sương)
    const authResult = await authenticateRequest(request, env);
    if (!authResult.ok) {
      return reply({ error: authResult.error }, authResult.status);
    }

    const db = env.DB || env.duospace_db; // Binding Cloudflare D1

    if (!db) {
      return reply({ error: "D1 database binding 'DB' hoặc 'duospace_db' is missing" }, 500);
    }

    try {
      await ensureExtendedTables(db);
      // 1. GET /api/sync/check: Kiểm tra nhanh phiên bản và thay đổi trên D1 (chỉ tốn 1 read nhẹ)
      if (request.method === "GET" && path === "/api/sync/check") {
        const clientVersion = parseInt(url.searchParams.get("v") || "0", 10);
        const ifNoneMatch = request.headers.get("If-None-Match");
        const appState = await db.prepare("SELECT version, checksum, updated_at, updated_by FROM app_state WHERE id = 'duospace_global_state'").first();

        const currentVersion = appState ? (appState.version || 1) : 1;
        const currentEtag = `W/"${currentVersion}-${appState?.checksum || 'v1'}"`;

        if (ifNoneMatch && ifNoneMatch === currentEtag) {
          return new Response(null, {
            status: 304,
            headers: {
              ...corsHeaders,
              "ETag": currentEtag,
              "X-Data-Version": String(currentVersion),
              "X-Updated-At": appState?.updated_at || ""
            }
          });
        }

        const isChanged = !appState || (clientVersion !== currentVersion);
        return reply({
          success: true,
          changed: isChanged,
          version: currentVersion,
          updatedAt: appState?.updated_at || null,
          updatedBy: appState?.updated_by || null
        }, 200, {
          "ETag": currentEtag,
          "X-Data-Version": String(currentVersion),
          "X-Updated-At": appState?.updated_at || ""
        });
      }

      // 2. GET /api/sync: Lấy toàn bộ dữ liệu từ D1 về client (merge với local)
      if (request.method === "GET" && path === "/api/sync") {
        const ifNoneMatch = request.headers.get("If-None-Match");

        // Kiểm tra ETag trước để tránh đọc 10 bảng nếu không có gì thay đổi
        const stateCheck = await db.prepare("SELECT version, checksum, updated_at, updated_by FROM app_state WHERE id = 'duospace_global_state'").first();
        const currentVersion = stateCheck ? (stateCheck.version || 1) : 1;
        const currentEtag = `W/"${currentVersion}-${stateCheck?.checksum || 'v1'}"`;

        if (ifNoneMatch && ifNoneMatch === currentEtag) {
          return new Response(null, {
            status: 304,
            headers: {
              ...corsHeaders,
              "ETag": currentEtag,
              "X-Data-Version": String(currentVersion),
              "X-Updated-At": stateCheck?.updated_at || ""
            }
          });
        }

        const [
          appState,
          todos,
          transactions,
          investments,
          netWorth,
          budgets,
          cats,
          bikes,
          logs,
          healthLogs,
          savingsGoals,
          shoppingList,
          events,
          notes
        ] = await Promise.all([
          db.prepare("SELECT * FROM app_state WHERE id = 'duospace_global_state'").first(),
          db.prepare("SELECT * FROM todos ORDER BY created_at DESC").all(),
          db.prepare("SELECT * FROM transactions ORDER BY date DESC, created_at DESC").all(),
          db.prepare("SELECT * FROM investments").all(),
          db.prepare("SELECT date, value FROM net_worth_history ORDER BY date ASC").all(),
          db.prepare("SELECT * FROM monthly_budgets").all(),
          db.prepare("SELECT date, mun, bong FROM cat_weights ORDER BY date ASC").all(),
          db.prepare("SELECT * FROM bike_maintenances ORDER BY date DESC").all(),
          db.prepare("SELECT * FROM system_logs ORDER BY date DESC LIMIT 250").all(),
          db.prepare("SELECT * FROM health_logs ORDER BY date DESC").all(),
          db.prepare("SELECT * FROM savings_goals").all(),
          db.prepare("SELECT * FROM shopping_list ORDER BY created_at ASC").all(),
          db.prepare("SELECT * FROM events ORDER BY date ASC").all(),
          db.prepare("SELECT * FROM notes ORDER BY updated_at DESC").all()
        ]);

        const expenses = [];
        const incomes = [];
        for (const t of (transactions.results || [])) {
          const item = {
            id: t.id,
            amount: t.amount,
            desc: t.description,
            user: t.user,
            notes: t.notes || "",
            date: t.date,
            createdAt: t.created_at || t.date,
            category: t.category || ""
          };
          if (t.type === "income") incomes.push(item);
          else expenses.push(item);
        }

        const invMap = new Map();
        for (const i of (investments.results || [])) {
          const key = (i.name || '').trim().toLowerCase();
          if (!key) continue;
          invMap.set(key, {
            id: i.id,
            name: i.name,
            type: i.type,
            quantity: i.quantity,
            buyPrice: i.buy_price,
            currentPrice: i.current_price,
            isUsd: Boolean(i.is_usd),
            targetWeight: i.target_weight,
            notes: i.notes || "",
            purchases: i.purchases_json ? JSON.parse(i.purchases_json) : [],
            priceSource: i.price_source_json ? JSON.parse(i.price_source_json) : null
          });
        }
        const invList = Array.from(invMap.values());

        let parsedSettings = {};
        if (appState && appState.settings_json) {
          try { parsedSettings = JSON.parse(appState.settings_json); } catch(e){}
        }

        const dataVersion = appState ? (appState.version || 1) : 1;
        const responseEtag = `W/"${dataVersion}-${appState?.checksum || 'v1'}"`;

        return reply({
          success: true,
          version: dataVersion,
          data: {
            usdRate: appState?.usd_rate || 25400,
            settings: parsedSettings,
            todos: (todos.results || []).map(t => ({
              id: t.id,
              title: t.title,
              category: t.category,
              user: t.user,
              priority: t.priority,
              notes: t.notes || "",
              done: Boolean(t.done),
              startDate: t.start_date || null,
              dueDate: t.due_date || null,
              date: t.date,
              createdAt: t.created_at || t.date
            })),
            incomes,
            expenses,
            investments: invList,
            netWorthHistory: netWorth.results || [],
            monthlyBudgets: budgets.results || [],
            catWeights: cats.results || [],
            bikeMaintenances: bikes.results || [],
            healthLogs: (healthLogs.results || []).map(h => ({
              id: h.id,
              user: h.user,
              date: h.date,
              weight: h.weight,
              height: h.height,
              waterMl: h.water_ml,
              steps: h.steps,
              notes: h.notes || "",
              createdAt: h.created_at
            })),
            logs: (logs.results || []).map(l => ({
              id: l.id,
              title: l.title,
              notes: l.notes || "",
              type: l.type || "system",
              date: l.date
            })),
            savingsGoals: (savingsGoals.results || []).map(g => ({
              id: g.id,
              title: g.title,
              targetAmount: g.target_amount,
              currentAmount: g.current_amount,
              icon: g.icon,
              targetDate: g.target_date,
              notes: g.notes || "",
              createdAt: g.created_at,
              updatedAt: g.updated_at
            })),
            shoppingList: (shoppingList.results || []).map(s => ({
              id: s.id,
              title: s.title,
              done: Boolean(s.done),
              createdAt: s.created_at
            })),
            events: (events.results || []).map(e => ({
              id: e.id,
              title: e.title,
              date: e.date,
              type: e.type,
              amount: e.amount,
              user: e.user,
              notes: e.notes || "",
              createdAt: e.created_at
            })),
            notes: (notes.results || []).map(n => ({
              id: n.id,
              title: n.title,
              content: n.content,
              sensitive: Boolean(n.sensitive),
              pinned: Boolean(n.pinned),
              sortOrder: n.sort_order !== undefined && n.sort_order !== null ? Number(n.sort_order) : null,
              createdAt: n.created_at,
              updatedAt: n.updated_at
            }))
          }
        }, 200, {
          "ETag": responseEtag,
          "X-Data-Version": String(dataVersion),
          "X-Updated-At": appState?.updated_at || ""
        });
      }

      // 3. POST /api/sync: Đồng bộ toàn bộ state từ client lên D1 (batch transaction có tăng version)
      if (request.method === "POST" && path === "/api/sync") {
        const payload = await request.json();
        const userCode = request.headers.get("X-User-Code") || payload.userCode || "Đ";

        // BẢO VỆ CHỐNG MÁY CŨ GHI ĐÈ: kiểm tra baseVersion so với version hiện tại trên D1 trước khi ghi
        const currentState = await db.prepare("SELECT version, updated_at FROM app_state WHERE id = 'duospace_global_state'").first();
        const serverVersion = currentState ? (currentState.version || 0) : 0;
        const versionCheck = checkSyncVersionConflict(serverVersion, payload, request.headers.get("X-Base-Version"));
        if (!versionCheck.ok) {
          return reply({
            success: false,
            conflict: true,
            reason: versionCheck.reason,
            error: versionCheck.error,
            serverVersion: versionCheck.serverVersion,
            updatedAt: currentState?.updated_at || null
          }, 409, {
            "X-Data-Version": String(versionCheck.serverVersion),
            "X-Updated-At": currentState?.updated_at || ""
          });
        }

        const statements = [];

        // Tạo checksum mới từ mốc thời gian và tổng lượng item
        const countItems = (payload.todos?.length || 0)
          + (payload.expenses?.length || 0)
          + (payload.incomes?.length || 0)
          + (payload.notes?.length || 0)
          + (payload.shoppingList?.length || 0)
          + (payload.events?.length || 0);
        const newChecksum = `${Date.now()}-${countItems}`;

        // Save app state (luôn tăng version để các client khác nhận biết thay đổi)
        statements.push(
          db.prepare(`
            INSERT OR REPLACE INTO app_state (id, usd_rate, settings_json, version, checksum, updated_by, updated_at)
            VALUES ('duospace_global_state', ?, ?, 1, ?, ?, CURRENT_TIMESTAMP)
            ON CONFLICT(id) DO UPDATE SET
              usd_rate = excluded.usd_rate,
              settings_json = excluded.settings_json,
              version = COALESCE(app_state.version, 0) + 1,
              checksum = excluded.checksum,
              updated_by = excluded.updated_by,
              updated_at = CURRENT_TIMESTAMP
          `).bind(
            payload.usdRate || 25400,
            JSON.stringify(payload.settings || {}),
            newChecksum,
            userCode
          )
        );

        // Sync Todos (chỉ xóa bản ghi bị xóa & chỉ update bản ghi thay đổi để tiết kiệm D1 writes)
        if (Array.isArray(payload.todos)) {
          const todoRows = payload.todos.map((item) => ({
            id: item.id || `todo-${Math.random().toString(36).substr(2, 9)}`,
            title: item.title || "",
            category: item.category || "Khác",
            user: item.user || "Đ",
            priority: item.priority || "medium",
            notes: item.notes || "",
            done: item.done ? 1 : 0,
            startDate: item.startDate || null,
            dueDate: item.dueDate || null,
            date: item.date || new Date().toISOString(),
            createdAt: item.createdAt || item.date || new Date().toISOString()
          }));
          await appendDeleteRemovedStatements(statements, db, "todos", todoRows.map(r => r.id), payload.allowEmptyTodos === true);
          for (const r of todoRows) {
            statements.push(
              db.prepare(`
                INSERT INTO todos (id, title, category, user, priority, notes, done, start_date, due_date, date, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  title = excluded.title,
                  category = excluded.category,
                  user = excluded.user,
                  priority = excluded.priority,
                  notes = excluded.notes,
                  done = excluded.done,
                  start_date = excluded.start_date,
                  due_date = excluded.due_date,
                  date = excluded.date
                WHERE todos.title IS NOT excluded.title
                   OR todos.category IS NOT excluded.category
                   OR todos.user IS NOT excluded.user
                   OR todos.priority IS NOT excluded.priority
                   OR todos.notes IS NOT excluded.notes
                   OR todos.done IS NOT excluded.done
                   OR todos.start_date IS NOT excluded.start_date
                   OR todos.due_date IS NOT excluded.due_date
                   OR todos.date IS NOT excluded.date
              `).bind(r.id, r.title, r.category, r.user, r.priority, r.notes, r.done, r.startDate, r.dueDate, r.date, r.createdAt)
            );
          }
        }

        // Sync Incomes & Expenses
        if (Array.isArray(payload.incomes) || Array.isArray(payload.expenses)) {
                    for (const inc of (payload.incomes || [])) {
            const id = inc.id || `inc-${Math.random().toString(36).substr(2, 9)}`;
            const createdAt = inc.createdAt || inc.date || new Date().toISOString();
            statements.push(
              db.prepare(`
                INSERT OR REPLACE INTO transactions (id, type, amount, description, category, user, notes, date, created_at)
                VALUES (?, 'income', ?, ?, ?, ?, ?, ?, ?)
              `).bind(id, inc.amount || 0, inc.desc || "", inc.category || "Lương", inc.user || "Đ", inc.notes || "", inc.date || new Date().toISOString(), createdAt)
            );
          }
          for (const exp of (payload.expenses || [])) {
            const id = exp.id || `exp-${Math.random().toString(36).substr(2, 9)}`;
            const createdAt = exp.createdAt || exp.date || new Date().toISOString();
            statements.push(
              db.prepare(`
                INSERT OR REPLACE INTO transactions (id, type, amount, description, category, user, notes, date, created_at)
                VALUES (?, 'expense', ?, ?, ?, ?, ?, ?, ?)
              `).bind(id, exp.amount || 0, exp.desc || "", exp.category || "📦 Khác", exp.user || "Đ", exp.notes || "", exp.date || new Date().toISOString(), createdAt)
            );
          }
        }

        // Sync Investments (chống trùng lặp theo tên, chỉ xóa/ghi bản ghi thay đổi để tiết kiệm D1 writes)
        if (Array.isArray(payload.investments)) {
          const uniqueInvestments = new Map();
          for (const inv of payload.investments) {
            const key = (inv.name || "").trim().toLowerCase();
            if (!key) continue;
            uniqueInvestments.set(key, inv);
          }
          const invRows = [];
          for (const [key, inv] of uniqueInvestments.entries()) {
            invRows.push({
              id: inv.id || `inv-${key.replace(/[^a-z0-9]+/g, '-')}`,
              name: inv.name || "",
              type: inv.type || "",
              quantity: inv.quantity || 0,
              buyPrice: inv.buyPrice || 0,
              currentPrice: inv.currentPrice || 0,
              isUsd: inv.isUsd ? 1 : 0,
              targetWeight: inv.targetWeight || 0,
              notes: inv.notes || "",
              purchasesJson: JSON.stringify(inv.purchases || []),
              priceSourceJson: JSON.stringify(inv.priceSource || null)
            });
          }
          await appendDeleteRemovedStatements(statements, db, "investments", invRows.map(r => r.id), payload.allowEmptyInvestments === true);
          for (const r of invRows) {
            statements.push(
              db.prepare(`
                INSERT INTO investments (id, name, type, quantity, buy_price, current_price, is_usd, target_weight, notes, purchases_json, price_source_json, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
                ON CONFLICT(id) DO UPDATE SET
                  name = excluded.name,
                  type = excluded.type,
                  quantity = excluded.quantity,
                  buy_price = excluded.buy_price,
                  current_price = excluded.current_price,
                  is_usd = excluded.is_usd,
                  target_weight = excluded.target_weight,
                  notes = excluded.notes,
                  purchases_json = excluded.purchases_json,
                  price_source_json = excluded.price_source_json,
                  updated_at = CURRENT_TIMESTAMP
                WHERE investments.name IS NOT excluded.name
                   OR investments.type IS NOT excluded.type
                   OR investments.quantity IS NOT excluded.quantity
                   OR investments.buy_price IS NOT excluded.buy_price
                   OR investments.current_price IS NOT excluded.current_price
                   OR investments.is_usd IS NOT excluded.is_usd
                   OR investments.target_weight IS NOT excluded.target_weight
                   OR investments.notes IS NOT excluded.notes
                   OR investments.purchases_json IS NOT excluded.purchases_json
                   OR investments.price_source_json IS NOT excluded.price_source_json
              `).bind(r.id, r.name, r.type, r.quantity, r.buyPrice, r.currentPrice, r.isUsd, r.targetWeight, r.notes, r.purchasesJson, r.priceSourceJson)
            );
          }
        }

        // Sync Net Worth History
        if (Array.isArray(payload.netWorthHistory)) {
                    for (const nw of payload.netWorthHistory) {
            if (nw.date && nw.value !== undefined) {
              statements.push(
                db.prepare(`
                  INSERT OR REPLACE INTO net_worth_history (date, value)
                  VALUES (?, ?)
                `).bind(nw.date, nw.value)
              );
            }
          }
        }

        // Sync Monthly Budgets
        if (Array.isArray(payload.monthlyBudgets)) {
                    for (const b of payload.monthlyBudgets) {
            if (b.month) {
              statements.push(
                db.prepare(`
                  INSERT OR REPLACE INTO monthly_budgets (month, budget, spent, updated_at)
                  VALUES (?, ?, ?, CURRENT_TIMESTAMP)
                `).bind(b.month, b.budget || 0, b.spent || 0)
              );
            }
          }
        }

        // Sync Cat Weights
        if (Array.isArray(payload.catWeights)) {
                    for (const c of payload.catWeights) {
            if (c.date) {
              statements.push(
                db.prepare(`
                  INSERT OR REPLACE INTO cat_weights (date, mun, bong)
                  VALUES (?, ?, ?)
                `).bind(c.date, c.mun || 0, c.bong || 0)
              );
            }
          }
        }

        // Sync Bike Maintenances (chỉ xóa/ghi bản ghi thay đổi)
        if (Array.isArray(payload.bikeMaintenances)) {
          const bikeRows = payload.bikeMaintenances.map((bm) => ({
            id: bm.id || `bike-${Math.random().toString(36).substr(2, 9)}`,
            bike: bm.bike || "NMAX",
            title: bm.title || "",
            odo: bm.odo || 0,
            cost: bm.cost || 0,
            date: bm.date || "",
            notes: bm.notes || ""
          }));
          await appendDeleteRemovedStatements(statements, db, "bike_maintenances", bikeRows.map(r => r.id), payload.allowEmptyBikeMaintenances === true);
          for (const r of bikeRows) {
            statements.push(
              db.prepare(`
                INSERT INTO bike_maintenances (id, bike, title, odo, cost, date, notes)
                VALUES (?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  bike = excluded.bike,
                  title = excluded.title,
                  odo = excluded.odo,
                  cost = excluded.cost,
                  date = excluded.date,
                  notes = excluded.notes
                WHERE bike_maintenances.bike IS NOT excluded.bike
                   OR bike_maintenances.title IS NOT excluded.title
                   OR bike_maintenances.odo IS NOT excluded.odo
                   OR bike_maintenances.cost IS NOT excluded.cost
                   OR bike_maintenances.date IS NOT excluded.date
                   OR bike_maintenances.notes IS NOT excluded.notes
              `).bind(r.id, r.bike, r.title, r.odo, r.cost, r.date, r.notes)
            );
          }
        }

        // Sync Health Logs (chỉ xóa/ghi bản ghi thay đổi)
        if (Array.isArray(payload.healthLogs)) {
          const healthRows = payload.healthLogs.map((h) => ({
            id: h.id || `health-${Math.random().toString(36).substr(2, 9)}`,
            user: h.user || "Đ",
            date: h.date || new Date().toISOString().slice(0, 10),
            weight: h.weight !== undefined && h.weight !== null ? Number(h.weight) : null,
            height: h.height !== undefined && h.height !== null ? Number(h.height) : null,
            waterMl: Number(h.waterMl) || 0,
            steps: Number(h.steps) || 0,
            notes: h.notes || "",
            createdAt: h.createdAt || h.date || new Date().toISOString()
          }));
          await appendDeleteRemovedStatements(statements, db, "health_logs", healthRows.map(r => r.id), payload.allowEmptyHealthLogs === true);
          for (const r of healthRows) {
            statements.push(
              db.prepare(`
                INSERT INTO health_logs (id, user, date, weight, height, water_ml, steps, notes, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  user = excluded.user,
                  date = excluded.date,
                  weight = excluded.weight,
                  height = excluded.height,
                  water_ml = excluded.water_ml,
                  steps = excluded.steps,
                  notes = excluded.notes
                WHERE health_logs.user IS NOT excluded.user
                   OR health_logs.date IS NOT excluded.date
                   OR health_logs.weight IS NOT excluded.weight
                   OR health_logs.height IS NOT excluded.height
                   OR health_logs.water_ml IS NOT excluded.water_ml
                   OR health_logs.steps IS NOT excluded.steps
                   OR health_logs.notes IS NOT excluded.notes
              `).bind(r.id, r.user, r.date, r.weight, r.height, r.waterMl, r.steps, r.notes, r.createdAt)
            );
          }
        }

        // Sync System Logs (chống trùng lặp và tự động giữ tối đa 300 log gần nhất)
        if (Array.isArray(payload.logs)) {
          const seenLogs = new Set();
          for (const l of payload.logs.slice(-200)) {
            const logDate = l.date || new Date().toISOString();
            const dedupeKey = `${logDate}|${l.title || ""}|${l.notes || ""}`;
            if (seenLogs.has(dedupeKey)) continue;
            seenLogs.add(dedupeKey);
            const id = l.id || `log-${logDate}-${(l.title || "").slice(0, 20)}`;
            statements.push(
              db.prepare(`
                INSERT OR IGNORE INTO system_logs (id, title, notes, type, date)
                VALUES (?, ?, ?, ?, ?)
              `).bind(id, l.title || "", l.notes || "", l.type || "system", logDate)
            );
          }
          statements.push(
            db.prepare("DELETE FROM system_logs WHERE id NOT IN (SELECT id FROM system_logs ORDER BY date DESC LIMIT 300)")
          );
        }

        // Sync Savings Goals
        if (Array.isArray(payload.savingsGoals)) {
          for (const g of payload.savingsGoals) {
            const id = g.id || `goal-${Math.random().toString(36).substr(2, 9)}`;
            const createdAt = g.createdAt || new Date().toISOString();
            statements.push(
              db.prepare(`
                INSERT OR REPLACE INTO savings_goals (id, title, target_amount, current_amount, icon, target_date, notes, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
              `).bind(
                id, g.title || "", g.targetAmount || 0, g.currentAmount || 0, g.icon || "", g.targetDate || null, g.notes || "", createdAt
              )
            );
          }
        }

        // Sync Shopping List (chỉ xóa/ghi bản ghi thay đổi)
        if (Array.isArray(payload.shoppingList)) {
          const shopRows = payload.shoppingList.map((s) => ({
            id: s.id || `shop-${Math.random().toString(36).substr(2, 9)}`,
            title: s.title || "",
            done: s.done ? 1 : 0,
            createdAt: s.createdAt || new Date().toISOString()
          }));
          await appendDeleteRemovedStatements(statements, db, "shopping_list", shopRows.map(r => r.id), payload.allowEmptyShoppingList === true);
          for (const r of shopRows) {
            statements.push(
              db.prepare(`
                INSERT INTO shopping_list (id, title, done, created_at)
                VALUES (?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  title = excluded.title,
                  done = excluded.done
                WHERE shopping_list.title IS NOT excluded.title
                   OR shopping_list.done IS NOT excluded.done
              `).bind(r.id, r.title, r.done, r.createdAt)
            );
          }
        }

        // Sync Events (chỉ xóa/ghi bản ghi thay đổi)
        if (Array.isArray(payload.events)) {
          const eventRows = payload.events.map((e) => ({
            id: e.id || `event-${Math.random().toString(36).substr(2, 9)}`,
            title: e.title || "",
            date: e.date || new Date().toISOString().slice(0, 10),
            type: e.type || "event",
            amount: e.amount || 0,
            user: e.user || "Both",
            notes: e.notes || "",
            createdAt: e.createdAt || e.date || new Date().toISOString()
          }));
          await appendDeleteRemovedStatements(statements, db, "events", eventRows.map(r => r.id), payload.allowEmptyEvents === true);
          for (const r of eventRows) {
            statements.push(
              db.prepare(`
                INSERT INTO events (id, title, date, type, amount, user, notes, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  title = excluded.title,
                  date = excluded.date,
                  type = excluded.type,
                  amount = excluded.amount,
                  user = excluded.user,
                  notes = excluded.notes
                WHERE events.title IS NOT excluded.title
                   OR events.date IS NOT excluded.date
                   OR events.type IS NOT excluded.type
                   OR events.amount IS NOT excluded.amount
                   OR events.user IS NOT excluded.user
                   OR events.notes IS NOT excluded.notes
              `).bind(r.id, r.title, r.date, r.type, r.amount, r.user, r.notes, r.createdAt)
            );
          }
        }

        // Sync Notes (chỉ xóa/ghi bản ghi thay đổi)
        if (Array.isArray(payload.notes)) {
          const noteRows = payload.notes.map((n) => {
            const createdAt = n.createdAt || new Date().toISOString();
            const updatedAt = n.updatedAt || createdAt;
            return {
              id: n.id || `note-${Math.random().toString(36).substr(2, 9)}`,
              title: n.title || "",
              content: n.content || "",
              sensitive: n.sensitive ? 1 : 0,
              pinned: n.pinned ? 1 : 0,
              sortOrderVal: (typeof n.sortOrder === "number" && Number.isFinite(n.sortOrder)) ? n.sortOrder : null,
              createdAt,
              updatedAt
            };
          });
          await appendDeleteRemovedStatements(statements, db, "notes", noteRows.map(r => r.id), payload.allowEmptyNotes === true);
          for (const r of noteRows) {
            statements.push(
              db.prepare(`
                INSERT INTO notes (id, title, content, sensitive, pinned, sort_order, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(id) DO UPDATE SET
                  title = excluded.title,
                  content = excluded.content,
                  sensitive = excluded.sensitive,
                  pinned = excluded.pinned,
                  sort_order = excluded.sort_order,
                  updated_at = excluded.updated_at
                WHERE notes.title IS NOT excluded.title
                   OR notes.content IS NOT excluded.content
                   OR notes.sensitive IS NOT excluded.sensitive
                   OR notes.pinned IS NOT excluded.pinned
                   OR notes.sort_order IS NOT excluded.sort_order
                   OR notes.updated_at IS NOT excluded.updated_at
              `).bind(r.id, r.title, r.content, r.sensitive, r.pinned, r.sortOrderVal, r.createdAt, r.updatedAt)
            );
          }
        }

        // Execute batch atomic transaction in D1
        if (statements.length > 0) {
          await db.batch(statements);
        }

        // Lấy lại version mới nhất sau khi update
        const updatedState = await db.prepare("SELECT version, checksum, updated_at FROM app_state WHERE id = 'duospace_global_state'").first();
        const finalVersion = updatedState ? (updatedState.version || 1) : 1;
        const finalEtag = `W/"${finalVersion}-${updatedState?.checksum || newChecksum}"`;

        return reply({
          success: true,
          message: "Sync successful",
          version: finalVersion,
          updatedAt: updatedState?.updated_at || new Date().toISOString()
        }, 200, {
          "ETag": finalEtag,
          "X-Data-Version": String(finalVersion),
          "X-Updated-At": updatedState?.updated_at || ""
        });
      }

      // 4. POST /api/push/subscribe: Lưu đăng ký nhận Web Push của thiết bị vào D1
      if (request.method === "POST" && path === "/api/push/subscribe") {
        const body = await request.json();
        const sub = body.subscription || body;
        const endpoint = sub?.endpoint;
        const p256dh = sub?.keys?.p256dh;
        const auth = sub?.keys?.auth;
        if (!endpoint || !p256dh || !auth) {
          return reply({ success: false, error: "Thiếu thông tin push subscription hợp lệ" }, 400);
        }
        const email = (authResult.user?.email || "").toLowerCase();
        const userCode = email.includes("suong") ? "S" : "Đ";
        const ua = (request.headers.get("User-Agent") || "").slice(0, 200);

        await db.prepare(`
          INSERT OR REPLACE INTO push_subscriptions (endpoint, p256dh, auth, user_code, user_agent, updated_at)
          VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
        `).bind(endpoint, p256dh, auth, userCode, ua).run();

        return reply({ success: true, userCode });
      }

      // 5. POST /api/push/unsubscribe: Hủy đăng ký Web Push của thiết bị
      if (request.method === "POST" && path === "/api/push/unsubscribe") {
        const body = await request.json();
        const endpoint = body?.endpoint;
        if (endpoint) {
          await db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(endpoint).run();
        }
        return reply({ success: true });
      }

      // 6. POST /api/push/test: Gửi thông báo thử nghiệm tới thiết bị hiện tại (hoặc tất cả thiết bị của user)
      if (request.method === "POST" && path === "/api/push/test") {
        if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK) {
          return reply({ success: false, error: "Web Push chưa được cấu hình VAPID keys trên Worker" }, 503);
        }
        const body = await request.json().catch(() => ({}));
        const email = (authResult.user?.email || "").toLowerCase();
        const userCode = email.includes("suong") ? "S" : "Đ";
        const subsRes = body.endpoint
          ? await db.prepare("SELECT * FROM push_subscriptions WHERE endpoint = ?").bind(body.endpoint).all()
          : await db.prepare("SELECT * FROM push_subscriptions WHERE user_code = ?").bind(userCode).all();
        const subs = subsRes.results || [];
        if (subs.length === 0) {
          return reply({ success: false, error: "Thiết bị chưa đăng ký nhận thông báo" }, 404);
        }

        const vapidConfig = {
          subject: env.VAPID_SUBJECT || "mailto:leducst1@gmail.com",
          publicKey: env.VAPID_PUBLIC_KEY,
          privateJwk: env.VAPID_PRIVATE_JWK
        };
        const payload = {
          title: "DuoSpace: Thông báo hoạt động tốt! 🔔",
          body: "Bạn sẽ tự động nhận nhắc việc To-Do sắp đến hạn lúc 08:00 sáng mỗi ngày.",
          url: "./#todo",
          tag: "duospace-test"
        };

        let sent = 0;
        for (const sub of subs) {
          const res = await sendWebPush(sub, payload, vapidConfig);
          if (res.ok) sent++;
          else if (res.gone) {
            await db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(sub.endpoint).run();
          }
        }
        return reply({ success: sent > 0, sent, total: subs.length });
      }

      return reply({ error: "Endpoint not found" }, 404);
    } catch (error) {
      return reply({ error: error.message || String(error) }, 500);
    }
  },

  /**
   * Cron Trigger (01:00 UTC = 08:00 giờ Việt Nam mỗi ngày):
   * Kiểm tra các công việc To-Do chưa xong sắp đến hạn / quá hạn và gửi Web Push tới các thiết bị đã đăng ký.
   */
  async scheduled(event, env, ctx) {
    const db = env.DB || env.duospace_db;
    if (!db || !env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_JWK) return;

    await ensureExtendedTables(db);
    const [subsRes, todosRes] = await Promise.all([
      db.prepare("SELECT * FROM push_subscriptions").all(),
      db.prepare("SELECT id, title, user, due_date, done FROM todos WHERE done = 0 AND due_date IS NOT NULL AND due_date != ''").all()
    ]);

    const subs = subsRes.results || [];
    const todos = todosRes.results || [];
    if (subs.length === 0 || todos.length === 0) return;

    // Tính ngày hiện tại theo giờ Việt Nam (UTC+7)
    const vnNow = new Date(Date.now() + 7 * 60 * 60 * 1000);
    const todayStr = vnNow.toISOString().slice(0, 10);

    const vapidConfig = {
      subject: env.VAPID_SUBJECT || "mailto:leducst1@gmail.com",
      publicKey: env.VAPID_PUBLIC_KEY,
      privateJwk: env.VAPID_PRIVATE_JWK
    };

    for (const sub of subs) {
      const notif = buildDueTodosNotification(todos, sub.user_code, todayStr);
      if (!notif) continue;
      try {
        const res = await sendWebPush(sub, notif, vapidConfig);
        if (res.gone) {
          await db.prepare("DELETE FROM push_subscriptions WHERE endpoint = ?").bind(sub.endpoint).run();
        }
      } catch (err) {
        console.error("[WebPush Cron] Failed for endpoint:", err);
      }
    }
  }
};
