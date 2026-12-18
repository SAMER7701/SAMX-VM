/**
 * SAMX-VM: Cloudflare Worker API & Storage Backend
 * Architecture: Edge Worker with Cloudflare D1 (SQLite) and Cloudflare R2 (Object Storage)
 * Version: 1.7.10
 */

// ==================== إعدادات CORS المسموح بها ====================
function isAllowedOrigin(origin, requestUrl, env) {
  if (!origin) return false;
  try {
    const parsedOrigin = new URL(origin);
    const reqUrlObj = typeof requestUrl === 'string' ? new URL(requestUrl) : requestUrl;
    if (reqUrlObj && parsedOrigin.origin === reqUrlObj.origin) return true;

    const host = parsedOrigin.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') return true;

    const extraAllowed = String(env?.ALLOWED_ORIGINS || '')
      .split(',')
      .map(s => s.trim())
      .filter(Boolean);
    if (extraAllowed.includes(parsedOrigin.origin)) return true;
  } catch (e) {
    return false;
  }
  return false;
}

function getCorsHeaders(request, env) {
  const origin = request.headers.get('Origin') || '';
  const headers = {
    'Access-Control-Allow-Methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Requested-With',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
  if (origin && isAllowedOrigin(origin, request.url, env)) {
    headers['Access-Control-Allow-Origin'] = origin;
  }
  return headers;
}

// Helper: Response JSON
function jsonResponse(data, status = 200, request = null, env = null, extraHeaders = {}) {
  const cors = request ? getCorsHeaders(request, env) : { 'Vary': 'Origin' };
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ...cors,
      ...extraHeaders,
    },
  });
}

// Helper: Response Error
function errorResponse(message, status = 400, request = null, env = null) {
  return jsonResponse({ success: false, error: message }, status, request, env);
}

// ==================== أدوات التشفير والجلسات (WebCrypto PBKDF2 + HMAC-SHA256) ====================
const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder();

function getSessionSecretBytes(env) {
  const envSecret = String(env?.SESSION_SECRET || '').trim();
  if (!envSecret) {
    const err = new Error('إعداد SESSION_SECRET مفقود في بيئة الخادم؛ تعذر توقيع أو التحقق من الجلسات.');
    err.code = 'MISSING_SESSION_SECRET';
    err.statusCode = 503;
    throw err;
  }
  return textEncoder.encode(envSecret);
}

function bytesToHex(bytes) {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('');
}

function hexToBytes(hex) {
  const clean = String(hex || '').trim();
  if (clean.length % 2 !== 0) return new Uint8Array(0);
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function base64UrlEncode(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(str) {
  let b64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  const binary = atob(b64);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

function constantTimeEqual(aBytes, bBytes) {
  if (!(aBytes instanceof Uint8Array) || !(bBytes instanceof Uint8Array)) return false;
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

async function hashPassword(plainPassword) {
  const saltBytes = crypto.getRandomValues(new Uint8Array(16));
  const saltHex = bytesToHex(saltBytes);
  const keyMaterial = await crypto.subtle.importKey(
    'raw',
    textEncoder.encode(String(plainPassword)),
    'PBKDF2',
    false,
    ['deriveBits']
  );
  const derivedBits = await crypto.subtle.deriveBits(
    {
      name: 'PBKDF2',
      salt: textEncoder.encode(saltHex),
      iterations: 100000,
      hash: 'SHA-256',
    },
    keyMaterial,
    256
  );
  const hashHex = bytesToHex(new Uint8Array(derivedBits));
  return `pbkdf2$100000$${saltHex}$${hashHex}`;
}

async function verifyPassword(plainPassword, storedPassword) {
  const plain = String(plainPassword ?? '');
  const stored = String(storedPassword ?? '');
  if (!plain || !stored) return { valid: false, needsUpgrade: false };

  if (stored.startsWith('pbkdf2$')) {
    const parts = stored.split('$');
    if (parts.length !== 4) return { valid: false, needsUpgrade: false };
    const iterations = parseInt(parts[1], 10);
    const saltHex = parts[2];
    const expectedHex = parts[3];
    if (!iterations || !saltHex || !expectedHex) return { valid: false, needsUpgrade: false };

    const keyMaterial = await crypto.subtle.importKey(
      'raw',
      textEncoder.encode(plain),
      'PBKDF2',
      false,
      ['deriveBits']
    );
    const derivedBits = await crypto.subtle.deriveBits(
      {
        name: 'PBKDF2',
        salt: textEncoder.encode(saltHex),
        iterations,
        hash: 'SHA-256',
      },
      keyMaterial,
      256
    );
    const actualBytes = new Uint8Array(derivedBits);
    const expectedBytes = hexToBytes(expectedHex);
    return {
      valid: constantTimeEqual(actualBytes, expectedBytes),
      needsUpgrade: false,
    };
  }

  // توافق مرحلي مع كلمات المرور النصية السابقة مع الترقية التلقائية عند أول تسجيل دخول ناجح
  const isMatch = constantTimeEqual(textEncoder.encode(plain), textEncoder.encode(stored));
  return { valid: isMatch, needsUpgrade: isMatch };
}

async function signHmacToken(payload, env, ttlSeconds = 86400) {
  const now = Math.floor(Date.now() / 1000);
  const headerB64 = base64UrlEncode(textEncoder.encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
  const fullPayload = {
    ...payload,
    iat: now,
    exp: now + ttlSeconds,
  };
  const payloadB64 = base64UrlEncode(textEncoder.encode(JSON.stringify(fullPayload)));
  const signingInput = `${headerB64}.${payloadB64}`;

  const hmacKey = await crypto.subtle.importKey(
    'raw',
    getSessionSecretBytes(env),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', hmacKey, textEncoder.encode(signingInput));
  return `${signingInput}.${base64UrlEncode(new Uint8Array(sig))}`;
}

async function verifyHmacToken(token, env) {
  if (!token || typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const signingInput = `${parts[0]}.${parts[1]}`;
  let sigBytes;
  try {
    sigBytes = base64UrlDecode(parts[2]);
  } catch (e) {
    return null;
  }

  const hmacKey = await crypto.subtle.importKey(
    'raw',
    getSessionSecretBytes(env),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const expectedSig = new Uint8Array(await crypto.subtle.sign('HMAC', hmacKey, textEncoder.encode(signingInput)));
  if (!constantTimeEqual(sigBytes, expectedSig)) return null;

  try {
    const payload = JSON.parse(textDecoder.decode(base64UrlDecode(parts[1])));
    const now = Math.floor(Date.now() / 1000);
    if (!payload || typeof payload.exp !== 'number' || payload.exp <= now) {
      return null;
    }
    return payload;
  } catch (e) {
    return null;
  }
}

async function issueUserSessionToken(user, env) {
  return await signHmacToken(
    {
      purpose: 'session',
      sub: String(user.username).toLowerCase(),
      role: user.role || 'specialist',
      displayName: user.displayName || user.username,
      assignedBranches: Array.isArray(user.assignedBranches) ? user.assignedBranches : [],
    },
    env,
    86400
  );
}

async function authenticateRequest(request, env) {
  const authHeader = request.headers.get('Authorization') || '';
  if (!authHeader.startsWith('Bearer ')) return null;
  const token = authHeader.slice(7).trim();
  const payload = await verifyHmacToken(token, env);
  if (!payload || payload.purpose !== 'session' || !payload.sub) return null;

  const username = String(payload.sub).toLowerCase();
  if (env.DB) {
    try {
      const dbUser = await env.DB.prepare(
        'SELECT username, display_name, role, branches_json FROM users WHERE LOWER(username) = ?'
      ).bind(username).first();
      if (!dbUser) return null;
      let assignedBranches = [];
      try {
        assignedBranches = JSON.parse(dbUser.branches_json || '[]');
      } catch (e) {}
      return {
        username: String(dbUser.username).toLowerCase(),
        displayName: dbUser.display_name,
        role: dbUser.role || 'specialist',
        assignedBranches: Array.isArray(assignedBranches) ? assignedBranches : [],
      };
    } catch (e) {
      if (e && e.code === 'MISSING_SESSION_SECRET') throw e;
      return null;
    }
  }

  return {
    username,
    displayName: payload.displayName || username,
    role: payload.role || 'specialist',
    assignedBranches: Array.isArray(payload.assignedBranches) ? payload.assignedBranches : [],
  };
}

// تحويل توقيع ECDSA ASN.1 DER إلى الصيغة الخام IEEE P1363 (64 بايت) المطلوبة في WebCrypto
function derSignatureToP1363(derBytes) {
  if (!(derBytes instanceof Uint8Array)) return null;
  if (derBytes.length === 64) return derBytes;
  if (derBytes.length < 8 || derBytes[0] !== 0x30) return null;

  let offset = 2;
  if (derBytes[1] & 0x80) {
    const lenBytes = derBytes[1] & 0x7f;
    offset = 2 + lenBytes;
  }
  if (derBytes[offset] !== 0x02) return null;
  const rLen = derBytes[offset + 1];
  const rStart = offset + 2;
  const rBytes = derBytes.slice(rStart, rStart + rLen);

  offset = rStart + rLen;
  if (derBytes[offset] !== 0x02) return null;
  const sLen = derBytes[offset + 1];
  const sStart = offset + 2;
  const sBytes = derBytes.slice(sStart, sStart + sLen);

  const normalizeCoord = (coord) => {
    let trimmed = coord;
    while (trimmed.length > 32 && trimmed[0] === 0) {
      trimmed = trimmed.slice(1);
    }
    if (trimmed.length > 32) return null;
    const out = new Uint8Array(32);
    out.set(trimmed, 32 - trimmed.length);
    return out;
  };

  const rNorm = normalizeCoord(rBytes);
  const sNorm = normalizeCoord(sBytes);
  if (!rNorm || !sNorm) return null;

  const result = new Uint8Array(64);
  result.set(rNorm, 0);
  result.set(sNorm, 32);
  return result;
}

// ==================== فحص أنواع الصور والبايتات السحرية ====================
const ALLOWED_IMAGE_MIME_TO_EXT = {
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
  'image/gif': 'gif',
};
const MAX_IMAGE_BYTES = 10 * 1024 * 1024; // 10MB

function verifyImageMagicBytes(bytes, mimeType) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 12) return false;
  if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
    return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  }
  if (mimeType === 'image/png') {
    return bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
  }
  if (mimeType === 'image/gif') {
    return bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38;
  }
  if (mimeType === 'image/webp') {
    return (
      bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
      bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
    );
  }
  return false;
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const pathname = url.pathname;
    const method = request.method.toUpperCase();

    // 1. التعامل مع طلبات CORS Preflight
    if (method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: getCorsHeaders(request, env),
      });
    }

    // 2. توجيه مسارات الـ API
    if (pathname.startsWith('/api/')) {
      try {
        return await handleApiRequest(pathname, method, request, env);
      } catch (err) {
        console.error('API Error:', err);
        if (err && err.code === 'MISSING_SESSION_SECRET') {
          return errorResponse(err.message, 503, request, env);
        }
        return errorResponse('حدث خطأ داخلي في الخادم', 500, request, env);
      }
    }

    // 3. خدمة الملفات الثابتة (Static Assets - Frontend SPA)
    if (env.ASSETS) {
      const assetRes = await env.ASSETS.fetch(request);
      const acceptHeader = (request.headers.get('Accept') || '').toLowerCase();
      const isControlAsset =
        pathname === '/' ||
        pathname === '/index.html' ||
        pathname === '/service-worker.js' ||
        pathname === '/manifest.json' ||
        acceptHeader.includes('text/html');

      if (isControlAsset) {
        const headers = new Headers(assetRes.headers);
        headers.set('Cache-Control', 'no-cache, no-store, must-revalidate');
        headers.set('Pragma', 'no-cache');
        headers.set('Expires', '0');
        return new Response(assetRes.body, {
          status: assetRes.status,
          statusText: assetRes.statusText,
          headers,
        });
      }

      return assetRes;
    }

    return new Response('SAMX-VM Worker Active', { status: 200 });
  },
};

/**
 * ضمان إنشاء وتحديث جداول قاعدة بيانات Cloudflare D1 تلقائياً
 */
let schemaInitialized = false;
async function ensureDatabaseSchema(db) {
  if (!db || schemaInitialized) return;

  try {
    // 1. جدول الفروع
    await db.prepare(`CREATE TABLE IF NOT EXISTS branches (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      code TEXT,
      city TEXT DEFAULT 'الرياض',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`).run();
  } catch (e) {}

  try { await db.prepare('ALTER TABLE branches ADD COLUMN code TEXT').run(); } catch (e) {}
  try { await db.prepare("ALTER TABLE branches ADD COLUMN city TEXT DEFAULT 'الرياض'").run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE branches ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP').run(); } catch (e) {}

  try {
    // 2. جدول أخصائيي الـ VM
    await db.prepare(`CREATE TABLE IF NOT EXISTS specialists (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      email TEXT,
      phone TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`).run();
  } catch (e) {}

  try { await db.prepare('ALTER TABLE specialists ADD COLUMN email TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE specialists ADD COLUMN phone TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE specialists ADD COLUMN updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP').run(); } catch (e) {}

  try {
    // 3. جدول أقسام المعرض والمعايير
    await db.prepare(`CREATE TABLE IF NOT EXISTS store_sections (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL UNIQUE,
      standards_json TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`).run();
  } catch (e) {}

  try {
    // 4. جدول تقارير التدقيق
    await db.prepare(`CREATE TABLE IF NOT EXISTS audit_reports (
      id TEXT PRIMARY KEY,
      owner_username TEXT,
      branch_name TEXT NOT NULL,
      auditor_name TEXT NOT NULL,
      audit_date TEXT NOT NULL,
      week_number INTEGER DEFAULT 1,
      total_sections INTEGER DEFAULT 0,
      overall_status TEXT DEFAULT 'pending',
      data_json TEXT NOT NULL,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`).run();
  } catch (e) {}

  try { await db.prepare('ALTER TABLE audit_reports ADD COLUMN owner_username TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE audit_reports ADD COLUMN auditor_name TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE audit_reports ADD COLUMN branch_name TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE audit_reports ADD COLUMN audit_date TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE audit_reports ADD COLUMN week_number INTEGER DEFAULT 1').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE audit_reports ADD COLUMN total_sections INTEGER DEFAULT 0').run(); } catch (e) {}
  try { await db.prepare("ALTER TABLE audit_reports ADD COLUMN overall_status TEXT DEFAULT 'pending'").run(); } catch (e) {}

  try {
    // 5. جدول المستخدمين والأخصائيين (بدون أي كلمات مرور صلبة افتراضية)
    await db.prepare(`CREATE TABLE IF NOT EXISTS users (
      username TEXT PRIMARY KEY,
      password TEXT NOT NULL,
      display_name TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'specialist',
      branches_json TEXT DEFAULT '[]',
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`).run();
  } catch (e) {}

  try {
    // 5.1 جدول مفاتيح البصمة الحيوية (WebAuthn Server Verification)
    await db.prepare(`CREATE TABLE IF NOT EXISTS webauthn_credentials (
      id TEXT PRIMARY KEY,
      username TEXT NOT NULL,
      public_key_spki TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`).run();
    await db.prepare('CREATE INDEX IF NOT EXISTS idx_webauthn_user ON webauthn_credentials(username)').run();
  } catch (e) {}

  try {
    // 6. جدول جولات التدقيق الميداني السحابية
    await db.prepare(`CREATE TABLE IF NOT EXISTS tours (
      id TEXT PRIMARY KEY,
      owner_username TEXT NOT NULL,
      specialist_name TEXT NOT NULL,
      branch_name TEXT NOT NULL,
      week_num INTEGER DEFAULT 1,
      audit_date TEXT NOT NULL,
      summary_json TEXT,
      r2_payload_key TEXT,
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    )`).run();
  } catch (e) {}

  try { await db.prepare('ALTER TABLE tours ADD COLUMN summary_json TEXT').run(); } catch (e) {}
  try { await db.prepare('ALTER TABLE tours ADD COLUMN r2_payload_key TEXT').run(); } catch (e) {}

  schemaInitialized = true;
}

/**
 * معالج طلبات الـ API المركزية
 */
async function handleApiRequest(pathname, method, request, env) {
  if (env.DB) {
    try {
      await ensureDatabaseSchema(env.DB);
    } catch (err) {
      console.warn('ensureDatabaseSchema warning:', err);
    }
  }

  // 1. فحص جاهزية النظام (عام)
  if (pathname === '/api/health') {
    return jsonResponse({
      status: 'healthy',
      app: 'SAMX-VM',
      version: '1.8.4',
      hasD1: Boolean(env.DB),
      hasR2: Boolean(env.STORAGE_BUCKET),
      timestamp: new Date().toISOString(),
    }, 200, request, env);
  }

  // 2. حالة التهيئة الأولية لحساب المدير (عام)
  if (pathname === '/api/auth/bootstrap-status' && method === 'GET') {
    let hasAdmin = false;
    if (env.DB) {
      try {
        const adminRow = await env.DB.prepare(
          "SELECT username FROM users WHERE LOWER(role) = 'admin' LIMIT 1"
        ).first();
        hasAdmin = Boolean(adminRow);
      } catch (e) {}
    }
    const hasEnvPasscode = Boolean(String(env?.ADMIN_PASSCODE || '').trim());
    return jsonResponse({
      success: true,
      needsAdminSetup: !hasAdmin,
      requiresAdminPasscode: !hasAdmin && hasEnvPasscode,
    }, 200, request, env);
  }

  // 3. إعداد حساب المدير الأول لمرة واحدة عند خلو النظام (يتحقق من ADMIN_PASSCODE كرمز تفعيل إذا كان مضبوطاً)
  if (pathname === '/api/auth/setup-admin' && method === 'POST') {
    if (!env.DB) {
      return errorResponse('قاعدة البيانات غير مهيأة', 500, request, env);
    }

    const existingAdmin = await env.DB.prepare(
      "SELECT username FROM users WHERE LOWER(role) = 'admin' LIMIT 1"
    ).first();
    if (existingAdmin) {
      return errorResponse('تم إعداد حساب المدير مسبقاً؛ لا يمكن استخدام التهيئة مرة أخرى', 403, request, env);
    }

    const body = await request.json();
    const envPasscode = String(env?.ADMIN_PASSCODE || '').trim();
    if (envPasscode) {
      const providedCode = String(body.activationCode || body.passcode || '').trim();
      if (!providedCode || !constantTimeEqual(textEncoder.encode(providedCode), textEncoder.encode(envPasscode))) {
        return errorResponse('رمز التفعيل الإداري (ADMIN_PASSCODE) غير صحيح أو مفقود', 403, request, env);
      }
    }

    // التحقق المبكر من توفر SESSION_SECRET قبل كتابة الحساب في القاعدة
    getSessionSecretBytes(env);

    const rawUsername = String(body.username || 'sam').trim().toLowerCase();
    const displayName = String(body.displayName || 'مدير النظام').trim();
    const password = String(body.password || '').trim();

    if (!/^[a-z0-9_.-]{2,32}$/.test(rawUsername)) {
      return errorResponse('اسم المستخدم يجب أن يحتوي على أحرف إنجليزية أو أرقام (2 إلى 32 خانة)', 400, request, env);
    }
    if (!displayName || password.length < 4) {
      return errorResponse('الاسم الكامل وكلمة مرور لا تقل عن 4 أحرف حقول مطلوبة', 400, request, env);
    }

    const hashed = await hashPassword(password);
    await env.DB.prepare(
      `INSERT INTO users (username, password, display_name, role, branches_json, updated_at)
       VALUES (?, ?, ?, 'admin', '["*"]', CURRENT_TIMESTAMP)`
    ).bind(rawUsername, hashed, displayName).run();

    const userObj = {
      username: rawUsername,
      displayName,
      role: 'admin',
      assignedBranches: ['*'],
    };
    const token = await issueUserSessionToken(userObj, env);
    return jsonResponse({ success: true, token, user: userObj }, 201, request, env);
  }

  // 4. تسجيل الدخول عبر كلمة المرور المحفوظة فقط (عام)
  if (pathname === '/api/login' && method === 'POST') {
    const body = await request.json();
    const username = String(body.username || '').trim().toLowerCase();
    const password = String(body.password || '').trim();

    if (!username || !password) {
      return errorResponse('اسم المستخدم وكلمة المرور مطلوبان', 400, request, env);
    }

    if (env.DB) {
      try {
        const user = await env.DB.prepare(
          'SELECT username, password, display_name, role, branches_json FROM users WHERE LOWER(username) = ?'
        ).bind(username).first();

        if (user) {
          const verified = await verifyPassword(password, user.password);

          if (verified.valid) {
            // التحقق من توفر مفتاح التوقيع قبل إصدار الجلسة
            getSessionSecretBytes(env);

            if (verified.needsUpgrade) {
              try {
                const newHash = await hashPassword(password);
                await env.DB.prepare(
                  'UPDATE users SET password = ?, updated_at = CURRENT_TIMESTAMP WHERE LOWER(username) = ?'
                ).bind(newHash, user.username.toLowerCase()).run();
              } catch (upErr) {}
            }

            let assignedBranches = ['*'];
            try {
              assignedBranches = JSON.parse(user.branches_json || '["*"]');
            } catch (e) {}

            const userObj = {
              username: user.username,
              displayName: user.display_name,
              role: user.role,
              assignedBranches,
            };
            const token = await issueUserSessionToken(userObj, env);
            return jsonResponse({ success: true, token, user: userObj }, 200, request, env);
          }
        }
      } catch (err) {
        if (err && err.code === 'MISSING_SESSION_SECRET') throw err;
        console.error('D1 login query error:', err);
      }
    }

    return errorResponse('بيانات الدخول غير صحيحة، يرجى التأكد من اسم المستخدم وكلمة المرور', 401, request, env);
  }

  // 5. مصادقة البصمة الحيوية عبر الخادم (WebAuthn Challenge & Verify - عام للمستخدم المسجل)
  if (pathname === '/api/auth/webauthn/challenge' && method === 'POST') {
    if (!env.DB) {
      return errorResponse('قاعدة البيانات غير مهيأة', 500, request, env);
    }
    const body = await request.json();
    const username = String(body.username || '').trim().toLowerCase();
    const credentialId = String(body.credentialId || '').trim();
    if (!username || !credentialId) {
      return errorResponse('بيانات البصمة المطلوبة غير مكتملة', 400, request, env);
    }

    const cred = await env.DB.prepare(
      'SELECT id, username, public_key_spki FROM webauthn_credentials WHERE id = ? AND LOWER(username) = ?'
    ).bind(credentialId, username).first();
    const dbUser = await env.DB.prepare(
      'SELECT username FROM users WHERE LOWER(username) = ?'
    ).bind(username).first();

    if (!cred || !dbUser) {
      return errorResponse('لم يتم ربط هذه البصمة على الخادم؛ يرجى الدخول بكلمة المرور ثم إعادة ربط البصمة', 404, request, env);
    }

    const challengeBytes = crypto.getRandomValues(new Uint8Array(32));
    const challenge = base64UrlEncode(challengeBytes);
    const challengeToken = await signHmacToken(
      {
        purpose: 'webauthn_challenge',
        sub: username,
        credId: credentialId,
        challenge,
      },
      env,
      120
    );

    return jsonResponse({ success: true, challenge, challengeToken }, 200, request, env);
  }

  if (pathname === '/api/auth/webauthn/verify' && method === 'POST') {
    if (!env.DB) {
      return errorResponse('قاعدة البيانات غير مهيأة', 500, request, env);
    }
    const body = await request.json();
    const username = String(body.username || '').trim().toLowerCase();
    const credentialId = String(body.credentialId || '').trim();
    const challengeToken = String(body.challengeToken || '').trim();
    const clientDataJSONB64 = String(body.clientDataJSON || '').trim();
    const authenticatorDataB64 = String(body.authenticatorData || '').trim();
    const signatureB64 = String(body.signature || '').trim();

    if (!username || !credentialId || !challengeToken || !clientDataJSONB64 || !authenticatorDataB64 || !signatureB64) {
      return errorResponse('حقول التحقق من البصمة غير مكتملة', 400, request, env);
    }

    const chPayload = await verifyHmacToken(challengeToken, env);
    if (
      !chPayload ||
      chPayload.purpose !== 'webauthn_challenge' ||
      chPayload.sub !== username ||
      chPayload.credId !== credentialId
    ) {
      return errorResponse('تحدي البصمة منتهي الصلاحية أو غير صالح', 401, request, env);
    }

    let clientDataBytes;
    let authDataBytes;
    let sigBytes;
    try {
      clientDataBytes = base64UrlDecode(clientDataJSONB64);
      authDataBytes = base64UrlDecode(authenticatorDataB64);
      sigBytes = base64UrlDecode(signatureB64);
    } catch (e) {
      return errorResponse('بيانات توقيع البصمة مشوهة', 400, request, env);
    }

    let clientData;
    try {
      clientData = JSON.parse(textDecoder.decode(clientDataBytes));
    } catch (e) {
      return errorResponse('بيانات العميل غير صالحة', 400, request, env);
    }

    if (
      clientData.type !== 'webauthn.get' ||
      clientData.challenge !== chPayload.challenge ||
      !isAllowedOrigin(clientData.origin, request.url, env)
    ) {
      return errorResponse('فشل التحقق من مصدر أو تحدي البصمة', 401, request, env);
    }

    const cred = await env.DB.prepare(
      'SELECT id, username, public_key_spki FROM webauthn_credentials WHERE id = ? AND LOWER(username) = ?'
    ).bind(credentialId, username).first();
    if (!cred || !cred.public_key_spki) {
      return errorResponse('المفتاح العام للبصمة غير مسجل على الخادم', 401, request, env);
    }

    let publicKeyVerified = false;
    try {
      const spkiBytes = base64UrlDecode(cred.public_key_spki.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
      const cryptoPubKey = await crypto.subtle.importKey(
        'spki',
        spkiBytes,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
      const clientHash = new Uint8Array(await crypto.subtle.digest('SHA-256', clientDataBytes));
      const signedData = new Uint8Array(authDataBytes.length + clientHash.length);
      signedData.set(authDataBytes, 0);
      signedData.set(clientHash, authDataBytes.length);

      const rawSig = derSignatureToP1363(sigBytes);
      if (rawSig) {
        publicKeyVerified = await crypto.subtle.verify(
          { name: 'ECDSA', hash: 'SHA-256' },
          cryptoPubKey,
          rawSig,
          signedData
        );
      }
    } catch (verifyErr) {
      console.warn('WebAuthn verify error:', verifyErr);
      publicKeyVerified = false;
    }

    if (!publicKeyVerified) {
      return errorResponse('فشل التحقق التشفيري من توقيع البصمة', 401, request, env);
    }

    const dbUser = await env.DB.prepare(
      'SELECT username, display_name, role, branches_json FROM users WHERE LOWER(username) = ?'
    ).bind(username).first();
    if (!dbUser) {
      return errorResponse('حساب المستخدم غير موجود', 401, request, env);
    }

    let assignedBranches = [];
    try {
      assignedBranches = JSON.parse(dbUser.branches_json || '[]');
    } catch (e) {}

    const userObj = {
      username: dbUser.username,
      displayName: dbUser.display_name,
      role: dbUser.role,
      assignedBranches: Array.isArray(assignedBranches) ? assignedBranches : [],
    };
    const token = await issueUserSessionToken(userObj, env);
    return jsonResponse({ success: true, token, user: userObj }, 200, request, env);
  }

  // 6. مسار جلب الصور المخزنة في R2 (عام لقراءة وسوم <img> مع حظر SVG والاختراقات)
  if (pathname.startsWith('/api/images/') && method === 'GET') {
    if (!env.STORAGE_BUCKET) {
      return errorResponse('Cloudflare R2 Bucket is not configured', 500, request, env);
    }

    let key = '';
    try {
      key = decodeURIComponent(pathname.replace('/api/images/', '').trim());
    } catch (e) {
      return errorResponse('مفتاح الصورة غير صالح', 400, request, env);
    }

    if (!key || key.includes('..') || key.startsWith('/') || /[\x00-\x1f]/.test(key) || /\.svg$/i.test(key)) {
      return errorResponse('مفتاح الصورة غير صالح', 400, request, env);
    }

    const object = await env.STORAGE_BUCKET.get(key);
    if (!object) {
      return new Response('الصورة غير موجودة', { status: 404, headers: getCorsHeaders(request, env) });
    }

    const headers = new Headers();
    object.writeHttpMetadata(headers);
    const storedContentType = (headers.get('content-type') || '').toLowerCase();
    if (storedContentType.includes('svg') || storedContentType.includes('html')) {
      return errorResponse('نوع الملف غير مسموح', 403, request, env);
    }
    headers.set('etag', object.httpEtag);
    headers.set('Cache-Control', 'public, max-age=31536000, immutable');
    headers.set('X-Content-Type-Options', 'nosniff');
    headers.set('Content-Security-Policy', "default-src 'none'");
    const cors = getCorsHeaders(request, env);
    Object.entries(cors).forEach(([k, v]) => headers.set(k, v));

    return new Response(object.body, { headers });
  }

  // =========================================================================
  // بوابة التحقق الإلزامية لكافة مسارات الـ API المحمية (Bearer Token Auth)
  // =========================================================================
  const authUser = await authenticateRequest(request, env);
  if (!authUser) {
    return errorResponse('يرجى تسجيل الدخول للوصول إلى هذه الخدمة', 401, request, env);
  }

  // ربط بصمة الجهاز بالخادم للمستخدم الحالي المصادق
  if (pathname === '/api/auth/webauthn/register' && method === 'POST') {
    if (!env.DB) {
      return errorResponse('قاعدة البيانات غير مهيأة', 500, request, env);
    }
    const body = await request.json();
    const credentialId = String(body.credentialId || '').trim();
    const publicKeySpki = String(body.publicKeySpki || '').trim();
    if (!credentialId || !publicKeySpki) {
      return errorResponse('معرف البصمة والمفتاح العام مطلوبان', 400, request, env);
    }

    // التأكد من صلاحية المفتاح العام SPKI قبل تخزينه
    try {
      const spkiBytes = base64UrlDecode(publicKeySpki.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''));
      await crypto.subtle.importKey(
        'spki',
        spkiBytes,
        { name: 'ECDSA', namedCurve: 'P-256' },
        false,
        ['verify']
      );
    } catch (e) {
      return errorResponse('تنسيق المفتاح العام للبصمة غير مدعوم', 400, request, env);
    }

    await env.DB.prepare(
      `INSERT INTO webauthn_credentials (id, username, public_key_spki, created_at)
       VALUES (?, ?, ?, CURRENT_TIMESTAMP)
       ON CONFLICT(id) DO UPDATE SET username=excluded.username, public_key_spki=excluded.public_key_spki`
    ).bind(credentialId, authUser.username, publicKeySpki).run();

    return jsonResponse({ success: true, message: 'تم ربط بصمة الجهاز بالخادم بنجاح' }, 200, request, env);
  }

  // مسار إعادة تهيئة وهجرة المخطط (للمدير فقط)
  if (pathname === '/api/migrate') {
    if (authUser.role !== 'admin') {
      return errorResponse('هذه الصلاحية مخصصة لمدير النظام فقط', 403, request, env);
    }
    schemaInitialized = false;
    await ensureDatabaseSchema(env.DB);
    return jsonResponse({ success: true, message: 'تم فحص وترقية جداول D1 بنجاح' }, 200, request, env);
  }

  // ==========================================
  // مسارات الفروع (BRANCHES CRUD)
  // ==========================================
  if (pathname === '/api/branches') {
    if (method === 'GET') {
      let rows = [];
      try {
        const { results } = await env.DB.prepare(
          'SELECT id, name, code, city, created_at FROM branches ORDER BY name ASC'
        ).all();
        rows = results || [];
      } catch (err) {
        const { results } = await env.DB.prepare(
          'SELECT id, name, created_at FROM branches ORDER BY name ASC'
        ).all();
        rows = (results || []).map(r => ({
          id: r.id,
          name: r.name,
          code: r.code || '',
          city: r.city || 'الرياض',
          created_at: r.created_at,
        }));
      }

      if (authUser.role !== 'admin' && !authUser.assignedBranches.includes('*')) {
        rows = rows.filter(b => authUser.assignedBranches.includes(b.name));
      }

      return jsonResponse({ success: true, data: rows }, 200, request, env);
    }

    if (method === 'POST') {
      if (authUser.role !== 'admin') {
        return errorResponse('تعديل الفروع مخصص لمدير النظام فقط', 403, request, env);
      }
      const body = await request.json();
      const name = String(body.name || '').trim();
      const rawId = body.id;
      let id;
      if (typeof rawId === 'number' && !isNaN(rawId)) {
        id = rawId;
      } else if (typeof rawId === 'string' && /^\d+$/.test(rawId.trim())) {
        id = parseInt(rawId.trim(), 10);
      } else {
        id = Date.now();
      }
      const code = body.code || '';
      const city = body.city || 'الرياض';

      if (!name) {
        return errorResponse('اسم الفرع مطلوب', 400, request, env);
      }

      try {
        await env.DB.prepare(
          'INSERT INTO branches (id, name, code, city) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, city=excluded.city'
        ).bind(id, name, code, city).run();
      } catch (err) {
        try {
          await env.DB.prepare(
            'UPDATE branches SET code = ?, city = ? WHERE name = ?'
          ).bind(code, city, name).run();
        } catch (err2) {
          await env.DB.prepare(
            'INSERT INTO branches (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name'
          ).bind(id, name).run();
        }
      }

      return jsonResponse({ success: true, data: { id, name, code, city } }, 201, request, env);
    }
  }

  if (pathname.startsWith('/api/branches/')) {
    const rawTarget = decodeURIComponent(pathname.replace('/api/branches/', '').trim());
    if (method === 'DELETE') {
      if (authUser.role !== 'admin') {
        return errorResponse('حذف الفروع مخصص لمدير النظام فقط', 403, request, env);
      }
      const numTarget = parseInt(rawTarget, 10);
      if (!isNaN(numTarget)) {
        await env.DB.prepare('DELETE FROM branches WHERE id = ? OR name = ?').bind(numTarget, rawTarget).run();
      } else {
        await env.DB.prepare('DELETE FROM branches WHERE name = ? OR id = ?').bind(rawTarget, rawTarget).run();
      }
      return jsonResponse({ success: true, message: 'تم حذف الفرع بنجاح' }, 200, request, env);
    }
  }

  // ==========================================
  // مسارات أخصائيي الـ VM (SPECIALISTS CRUD)
  // ==========================================
  if (pathname === '/api/specialists') {
    if (method === 'GET') {
      if (authUser.role !== 'admin') {
        return jsonResponse({
          success: true,
          data: [{ id: `sp_${authUser.username}`, name: authUser.displayName, email: '', phone: '' }],
        }, 200, request, env);
      }
      try {
        const { results } = await env.DB.prepare(
          'SELECT id, name, email, phone, created_at FROM specialists ORDER BY name ASC'
        ).all();
        return jsonResponse({ success: true, data: results || [] }, 200, request, env);
      } catch (err) {
        const { results } = await env.DB.prepare(
          'SELECT id, name, created_at FROM specialists ORDER BY name ASC'
        ).all();
        return jsonResponse({
          success: true,
          data: (results || []).map(r => ({
            id: r.id,
            name: r.name,
            email: r.email || '',
            phone: r.phone || '',
            created_at: r.created_at,
          })),
        }, 200, request, env);
      }
    }

    if (method === 'POST') {
      if (authUser.role !== 'admin') {
        return errorResponse('تعديل الأخصائيين مخصص لمدير النظام فقط', 403, request, env);
      }
      const body = await request.json();
      const name = String(body.name || '').trim();
      const rawId = body.id;
      let id;
      if (typeof rawId === 'number' && !isNaN(rawId)) {
        id = rawId;
      } else if (typeof rawId === 'string' && /^\d+$/.test(rawId.trim())) {
        id = parseInt(rawId.trim(), 10);
      } else {
        id = Date.now();
      }
      const email = body.email || '';
      const phone = body.phone || '';

      if (!name) {
        return errorResponse('اسم الأخصائي مطلوب', 400, request, env);
      }

      try {
        await env.DB.prepare(
          'INSERT INTO specialists (id, name, email, phone) VALUES (?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name'
        ).bind(id, name, email, phone).run();
      } catch (err) {
        try {
          await env.DB.prepare(
            'UPDATE specialists SET email = ?, phone = ? WHERE name = ?'
          ).bind(email, phone, name).run();
        } catch (err2) {
          await env.DB.prepare(
            'INSERT INTO specialists (id, name) VALUES (?, ?) ON CONFLICT(id) DO UPDATE SET name=excluded.name'
          ).bind(id, name).run();
        }
      }

      return jsonResponse({ success: true, data: { id, name, email, phone } }, 201, request, env);
    }
  }

  if (pathname.startsWith('/api/specialists/')) {
    const rawTarget = decodeURIComponent(pathname.replace('/api/specialists/', '').trim());
    if (method === 'DELETE') {
      if (authUser.role !== 'admin') {
        return errorResponse('حذف الأخصائيين مخصص لمدير النظام فقط', 403, request, env);
      }
      const numTarget = parseInt(rawTarget, 10);
      if (!isNaN(numTarget)) {
        await env.DB.prepare('DELETE FROM specialists WHERE id = ? OR name = ?').bind(numTarget, rawTarget).run();
      } else {
        await env.DB.prepare('DELETE FROM specialists WHERE name = ? OR id = ?').bind(rawTarget, rawTarget).run();
      }
      return jsonResponse({ success: true, message: 'تم حذف الأخصائي بنجاح' }, 200, request, env);
    }
  }

  // ==========================================
  // مسارات أقسام المعرض ومعايير الـ VM (SECTIONS & STANDARDS CRUD)
  // ==========================================
  if (pathname === '/api/sections') {
    try {
      await env.DB.prepare(
        `CREATE TABLE IF NOT EXISTS store_sections (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL UNIQUE,
          standards_json TEXT,
          created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
        )`
      ).run();
    } catch (e) {}

    if (method === 'GET') {
      const { results } = await env.DB.prepare(
        'SELECT id, name, standards_json, created_at, updated_at FROM store_sections ORDER BY name ASC'
      ).all();
      return jsonResponse({ success: true, data: results || [] }, 200, request, env);
    }

    if (method === 'POST') {
      if (authUser.role !== 'admin') {
        return errorResponse('إدارة أقسام المعرض ومعايير الـ VM مخصصة لمدير النظام فقط', 403, request, env);
      }
      const body = await request.json();
      const name = String(body.name || '').trim();
      const oldName = String(body.oldName || '').trim();
      const id = body.id || `sec_${Date.now()}`;
      const standardsJson = JSON.stringify(body.standards || []);

      if (!name) {
        return errorResponse('اسم القسم مطلوب', 400, request, env);
      }

      if (oldName && oldName !== name) {
        await env.DB.prepare('DELETE FROM store_sections WHERE name = ?').bind(oldName).run();
      }

      await env.DB.prepare(
        `INSERT INTO store_sections (id, name, standards_json, updated_at)
         VALUES (?, ?, ?, CURRENT_TIMESTAMP)
         ON CONFLICT(name) DO UPDATE SET
           standards_json = excluded.standards_json,
           updated_at = CURRENT_TIMESTAMP`
      ).bind(id, name, standardsJson).run();

      return jsonResponse({ success: true, data: { id, name, standards: body.standards || [] } }, 201, request, env);
    }
  }

  if (pathname.startsWith('/api/sections/')) {
    const rawTarget = decodeURIComponent(pathname.replace('/api/sections/', '').trim());
    if (method === 'DELETE') {
      if (authUser.role !== 'admin') {
        return errorResponse('حذف الأقسام مخصص لمدير النظام فقط', 403, request, env);
      }
      await env.DB.prepare('DELETE FROM store_sections WHERE id = ? OR name = ?').bind(rawTarget, rawTarget).run();
      return jsonResponse({ success: true, message: 'تم حذف القسم بنجاح' }, 200, request, env);
    }
  }

  // ==========================================
  // مسارات تقارير المعاينة (AUDIT REPORTS)
  // ==========================================
  if (pathname === '/api/audits') {
    if (method === 'GET') {
      let stmt;
      if (authUser.role === 'admin') {
        stmt = env.DB.prepare(
          `SELECT id, owner_username, branch_name, auditor_name, audit_date, week_number, total_sections, overall_status, updated_at
           FROM audit_reports
           ORDER BY audit_date DESC, updated_at DESC LIMIT 100`
        );
      } else {
        stmt = env.DB.prepare(
          `SELECT id, owner_username, branch_name, auditor_name, audit_date, week_number, total_sections, overall_status, updated_at
           FROM audit_reports
           WHERE LOWER(owner_username) = ?
           ORDER BY audit_date DESC, updated_at DESC LIMIT 100`
        ).bind(authUser.username);
      }
      const { results } = await stmt.all();
      return jsonResponse({ success: true, data: results || [] }, 200, request, env);
    }

    if (method === 'POST') {
      const audit = await request.json();
      if (!audit || !audit.id) {
        return errorResponse('بيانات التقرير أو المعرف غير صالحة', 400, request, env);
      }

      const id = String(audit.id);
      const existing = await env.DB.prepare('SELECT owner_username FROM audit_reports WHERE id = ?').bind(id).first();
      if (existing && authUser.role !== 'admin' && String(existing.owner_username || '').toLowerCase() !== authUser.username) {
        return errorResponse('لا تملك صلاحية تعديل هذا التقرير', 403, request, env);
      }

      const branchName = String(audit.branchName || 'غير محدد');
      if (authUser.role !== 'admin' && !authUser.assignedBranches.includes('*') && !authUser.assignedBranches.includes(branchName)) {
        return errorResponse('لا تملك صلاحية التدقيق لهذا الفرع', 403, request, env);
      }

      const ownerUsername = authUser.role === 'admin'
        ? String(audit.ownerUsername || existing?.owner_username || authUser.username).toLowerCase()
        : authUser.username;
      const auditorName = authUser.role === 'admin'
        ? (audit.auditorName || authUser.displayName || 'غير محدد')
        : (authUser.displayName || authUser.username);
      const auditDate = audit.auditDate || new Date().toISOString().split('T')[0];
      const weekNumber = Number(audit.weekNumber) || 1;
      const totalSections = Array.isArray(audit.sections) ? audit.sections.length : 0;
      const overallStatus = audit.overallStatus || 'completed';
      const dataJson = JSON.stringify({ ...audit, ownerUsername, auditorName });
      const now = new Date().toISOString();

      await env.DB.prepare(
        `INSERT INTO audit_reports (id, owner_username, branch_name, auditor_name, audit_date, week_number, total_sections, overall_status, data_json, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(id) DO UPDATE SET
           owner_username=excluded.owner_username,
           branch_name=excluded.branch_name,
           auditor_name=excluded.auditor_name,
           audit_date=excluded.audit_date,
           week_number=excluded.week_number,
           total_sections=excluded.total_sections,
           overall_status=excluded.overall_status,
           data_json=excluded.data_json,
           updated_at=excluded.updated_at`
      ).bind(id, ownerUsername, branchName, auditorName, auditDate, weekNumber, totalSections, overallStatus, dataJson, now).run();

      return jsonResponse({ success: true, message: 'تم حفظ التقرير سحابياً بنجاح', id }, 200, request, env);
    }
  }

  if (pathname.startsWith('/api/audits/')) {
    const id = decodeURIComponent(pathname.replace('/api/audits/', '').trim());
    if (method === 'GET') {
      const auditRecord = await env.DB.prepare('SELECT * FROM audit_reports WHERE id = ?').bind(id).first();
      if (!auditRecord) {
        return errorResponse('التقرير غير موجود', 404, request, env);
      }
      if (authUser.role !== 'admin' && String(auditRecord.owner_username || '').toLowerCase() !== authUser.username) {
        return errorResponse('لا تملك صلاحية عرض هذا التقرير', 403, request, env);
      }

      let parsedData = null;
      try {
        parsedData = JSON.parse(auditRecord.data_json);
      } catch (e) {
        parsedData = auditRecord;
      }

      return jsonResponse({ success: true, data: parsedData }, 200, request, env);
    }

    if (method === 'DELETE') {
      const existing = await env.DB.prepare('SELECT owner_username FROM audit_reports WHERE id = ?').bind(id).first();
      if (existing && authUser.role !== 'admin' && String(existing.owner_username || '').toLowerCase() !== authUser.username) {
        return errorResponse('لا تملك صلاحية حذف هذا التقرير', 403, request, env);
      }
      await env.DB.prepare('DELETE FROM audit_reports WHERE id = ?').bind(id).run();
      return jsonResponse({ success: true, message: 'تم حذف التقرير بنجاح' }, 200, request, env);
    }
  }

  // ==========================================
  // رفع الصور إلى Cloudflare R2 (مع التحقق الصارم من النوع والبايتات السحرية)
  // ==========================================
  if (pathname === '/api/upload-image' && method === 'POST') {
    if (!env.STORAGE_BUCKET) {
      return errorResponse('Cloudflare R2 Bucket not configured (STORAGE_BUCKET missing)', 500, request, env);
    }

    const contentTypeHeader = (request.headers.get('content-type') || '').toLowerCase();
    let rawBytes = null;
    let mimeType = '';

    if (contentTypeHeader.includes('application/json')) {
      const body = await request.json();
      const base64Data = String(body.image || '');
      if (!base64Data) {
        return errorResponse('حقل الصورة base64 مفقود', 400, request, env);
      }

      const matches = base64Data.match(/^data:([A-Za-z0-9.+\-\/]+);base64,(.+)$/);
      if (!matches || matches.length !== 3) {
        return errorResponse('صيغة Base64 Data URL غير صحيحة', 400, request, env);
      }

      mimeType = matches[1].toLowerCase();
      if (!ALLOWED_IMAGE_MIME_TO_EXT[mimeType]) {
        return errorResponse('نوع الصورة غير مدعوم (يُسمح فقط بـ JPEG وPNG وWebP وGIF)', 400, request, env);
      }

      const binaryString = atob(matches[2]);
      if (binaryString.length > MAX_IMAGE_BYTES) {
        return errorResponse('حجم الصورة يتجاوز الحد الأقصى المسموح (10MB)', 400, request, env);
      }
      rawBytes = new Uint8Array(binaryString.length);
      for (let i = 0; i < binaryString.length; i++) {
        rawBytes[i] = binaryString.charCodeAt(i);
      }
    } else if (contentTypeHeader.includes('multipart/form-data')) {
      const formData = await request.formData();
      const file = formData.get('file');
      if (!file || typeof file === 'string') {
        return errorResponse('ملف الصورة غير موجود في النموذج', 400, request, env);
      }
      mimeType = String(file.type || '').toLowerCase();
      if (!ALLOWED_IMAGE_MIME_TO_EXT[mimeType]) {
        return errorResponse('نوع الصورة غير مدعوم (يُسمح فقط بـ JPEG وPNG وWebP وGIF)', 400, request, env);
      }
      const arrBuf = await file.arrayBuffer();
      if (arrBuf.byteLength > MAX_IMAGE_BYTES) {
        return errorResponse('حجم الصورة يتجاوز الحد الأقصى المسموح (10MB)', 400, request, env);
      }
      rawBytes = new Uint8Array(arrBuf);
    } else {
      return errorResponse('نوع المحتوى غير مدعوم (استخدم JSON Base64 أو FormData)', 400, request, env);
    }

    if (!verifyImageMagicBytes(rawBytes, mimeType)) {
      return errorResponse('محتوى الملف لا يطابق صيغة الصورة المحددة', 400, request, env);
    }

    const fileExt = ALLOWED_IMAGE_MIME_TO_EXT[mimeType];
    const key = `audits/${new Date().toISOString().slice(0, 10)}/${Date.now()}_${crypto.randomUUID().slice(0, 8)}.${fileExt}`;

    await env.STORAGE_BUCKET.put(key, rawBytes.buffer, {
      httpMetadata: {
        contentType: mimeType === 'image/jpg' ? 'image/jpeg' : mimeType,
        cacheControl: 'public, max-age=31536000, immutable',
      },
    });

    return jsonResponse({
      success: true,
      key,
      url: `/api/images/${key}`,
      size: rawBytes.byteLength,
      mimeType,
    }, 201, request, env);
  }

  // ==========================================
  // مسارات إدارة فريق العمل والمستخدمين (USERS CRUD - للمدير فقط وبدون إرجاع كلمات المرور)
  // ==========================================
  if (pathname === '/api/users') {
    if (authUser.role !== 'admin') {
      return errorResponse('إدارة المستخدمين مخصصة لمدير النظام فقط', 403, request, env);
    }

    if (method === 'GET') {
      try {
        const { results } = await env.DB.prepare(
          'SELECT username, display_name, role, branches_json, updated_at FROM users ORDER BY role ASC, display_name ASC'
        ).all();

        const formatted = (results || []).map(u => {
          let branches = [];
          try { branches = JSON.parse(u.branches_json || '[]'); } catch (e) {}
          return {
            username: u.username,
            displayName: u.display_name,
            role: u.role,
            assignedBranches: branches,
            updatedAt: u.updated_at,
          };
        });

        return jsonResponse({ success: true, data: formatted }, 200, request, env);
      } catch (err) {
        return errorResponse(`فشل جلب المستخدمين: ${err.message}`, 500, request, env);
      }
    }

    if (method === 'POST') {
      const body = await request.json();
      const rawUsername = String(body.username || '').trim().toLowerCase();
      const rawPassword = String(body.password || '').trim();
      const displayName = String(body.displayName || body.name || '').trim();
      let role = body.role === 'admin' ? 'admin' : 'specialist';
      const assignedBranches = Array.isArray(body.assignedBranches) ? body.assignedBranches : [];

      if (!rawUsername || !displayName) {
        return errorResponse('اسم المستخدم والاسم الثلاثي حقول إجبارية', 400, request, env);
      }
      if (!/^[a-z0-9_.-]{2,32}$/.test(rawUsername)) {
        return errorResponse('اسم المستخدم غير صالح', 400, request, env);
      }
      if (rawUsername === 'sam') {
        role = 'admin';
      }

      const existing = await env.DB.prepare(
        'SELECT username, password FROM users WHERE LOWER(username) = ?'
      ).bind(rawUsername).first();

      let passwordToStore = '';
      if (rawPassword) {
        if (rawPassword.length < 4) {
          return errorResponse('كلمة المرور يجب أن لا تقل عن 4 أحرف', 400, request, env);
        }
        passwordToStore = await hashPassword(rawPassword);
      } else if (existing && existing.password) {
        passwordToStore = existing.password;
      } else {
        return errorResponse('كلمة المرور مطلوبة عند إنشاء حساب جديد', 400, request, env);
      }

      const finalBranches = role === 'admin' ? ['*'] : assignedBranches;
      if (role !== 'admin' && finalBranches.length === 0) {
        return errorResponse('يجب تخصيص فرع واحد على الأقل للأخصائي', 400, request, env);
      }

      const branchesJson = JSON.stringify(finalBranches);

      try {
        await env.DB.prepare(
          `INSERT INTO users (username, password, display_name, role, branches_json, updated_at)
           VALUES (?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(username) DO UPDATE SET
             password = excluded.password,
             display_name = excluded.display_name,
             role = excluded.role,
             branches_json = excluded.branches_json,
             updated_at = CURRENT_TIMESTAMP`
        ).bind(rawUsername, passwordToStore, displayName, role, branchesJson).run();

        if (role === 'specialist') {
          try {
            await env.DB.prepare(
              `INSERT INTO specialists (id, name, updated_at) VALUES (?, ?, CURRENT_TIMESTAMP)
               ON CONFLICT(id) DO UPDATE SET name=excluded.name`
            ).bind(`sp_${rawUsername}`, displayName).run();
          } catch (e) {}
        }

        return jsonResponse({
          success: true,
          user: {
            username: rawUsername,
            displayName,
            role,
            assignedBranches: finalBranches,
          },
        }, 201, request, env);
      } catch (err) {
        return errorResponse(`فشل حفظ المستخدم: ${err.message}`, 500, request, env);
      }
    }
  }

  if (pathname.startsWith('/api/users/')) {
    if (authUser.role !== 'admin') {
      return errorResponse('حذف المستخدمين مخصص لمدير النظام فقط', 403, request, env);
    }
    const targetUsername = decodeURIComponent(pathname.replace('/api/users/', '').trim()).toLowerCase();
    if (method === 'DELETE') {
      if (targetUsername === 'sam') {
        return errorResponse('لا يمكن حذف حساب مدير النظام الفائق (sam)', 403, request, env);
      }

      try {
        await env.DB.prepare('DELETE FROM users WHERE LOWER(username) = ?').bind(targetUsername).run();
        await env.DB.prepare('DELETE FROM webauthn_credentials WHERE LOWER(username) = ?').bind(targetUsername).run();
        return jsonResponse({ success: true, message: 'تم حذف المستخدم بنجاح' }, 200, request, env);
      } catch (err) {
        return errorResponse(`فشل حذف المستخدم: ${err.message}`, 500, request, env);
      }
    }
  }

  // ==========================================
  // مسارات جولات التدقيق الميداني السحابية (TOURS CRUD - مع عزل الملكية الصارم)
  // ==========================================
  if (pathname === '/api/tours') {
    const urlObj = new URL(request.url);
    const specialistParam = urlObj.searchParams.get('specialist') || 'all';

    if (method === 'GET') {
      try {
        let query = 'SELECT id, owner_username, specialist_name, branch_name, week_num, audit_date, summary_json, r2_payload_key, updated_at FROM tours';
        const params = [];

        // تجاهل user/role في Query Params والاعتماد الحصري على هوية التوكن الموثقة
        if (authUser.role !== 'admin') {
          query += ' WHERE LOWER(owner_username) = ?';
          params.push(authUser.username);
        } else if (specialistParam && specialistParam !== 'all') {
          query += ' WHERE specialist_name = ? OR LOWER(owner_username) = ?';
          params.push(specialistParam, specialistParam.toLowerCase());
        }

        query += ' ORDER BY audit_date DESC, updated_at DESC LIMIT 200';

        let stmt = env.DB.prepare(query);
        if (params.length > 0) {
          stmt = stmt.bind(...params);
        }
        const { results } = await stmt.all();

        const toursList = (results || []).map(r => {
          let summary = {};
          try { summary = JSON.parse(r.summary_json || '{}'); } catch (e) {}
          return {
            id: r.id,
            ownerUsername: r.owner_username,
            specialistName: r.specialist_name,
            auditorName: r.specialist_name,
            branchName: r.branch_name,
            weekNumber: r.week_num,
            auditDate: r.audit_date,
            updatedAt: r.updated_at,
            monthKey: summary.monthKey,
            monthName: summary.monthName,
            sectionsCount: summary.sectionsCount,
            visitSummary: summary.visitSummary,
            ...(typeof summary.readinessScore === 'number' && !isNaN(summary.readinessScore) ? { readinessScore: summary.readinessScore } : {}),
            r2Key: r.r2_payload_key,
          };
        });

        return jsonResponse({ success: true, data: toursList }, 200, request, env);
      } catch (err) {
        return errorResponse(`فشل جلب الجولات: ${err.message}`, 500, request, env);
      }
    }

    if (method === 'POST') {
      const tour = await request.json();
      if (!tour || !tour.id) {
        return errorResponse('بيانات الجولة أو المعرف غير صالحة', 400, request, env);
      }

      const id = String(tour.id);
      const existing = await env.DB.prepare('SELECT owner_username FROM tours WHERE id = ?').bind(id).first();
      if (existing && authUser.role !== 'admin' && String(existing.owner_username || '').toLowerCase() !== authUser.username) {
        return errorResponse('لا تملك صلاحية تعديل جولة مستخدم آخر', 403, request, env);
      }

      const branchName = String(tour.branchName || 'معرض غير محدد');
      if (authUser.role !== 'admin' && !authUser.assignedBranches.includes('*') && !authUser.assignedBranches.includes(branchName)) {
        return errorResponse('لا تملك صلاحية حفظ جولة لفرع غير مخصص لك', 403, request, env);
      }

      const ownerUsername = authUser.role === 'admin'
        ? String(tour.ownerUsername || existing?.owner_username || authUser.username).toLowerCase()
        : authUser.username;
      const specialistName = authUser.role === 'admin'
        ? (tour.specialistName || tour.auditorName || authUser.displayName || authUser.username || 'أخصائي الـ VM')
        : (authUser.displayName || authUser.username);
      const weekNum = Number(tour.weekNumber) || 43;
      const auditDate = tour.auditDate || new Date().toISOString().split('T')[0];
      const r2Key = `tours/${ownerUsername}/${id}.json`;

      const summaryObj = {
        monthKey: tour.monthKey,
        monthName: tour.monthName,
        sectionsCount: Array.isArray(tour.sections) ? tour.sections.length : 0,
        visitSummary: tour.visitSummary || '',
      };
      if (typeof tour.readinessScore === 'number' && !isNaN(tour.readinessScore)) {
        summaryObj.readinessScore = Math.max(0, Math.min(100, Math.round(tour.readinessScore)));
      }
      const summaryJson = JSON.stringify(summaryObj);

      const sanitizedTour = {
        ...tour,
        ownerUsername,
        specialistName,
        auditorName: specialistName,
      };

      if (env.STORAGE_BUCKET) {
        try {
          await env.STORAGE_BUCKET.put(r2Key, JSON.stringify(sanitizedTour), {
            httpMetadata: { contentType: 'application/json; charset=utf-8' },
          });
        } catch (r2Err) {
          console.warn('R2 tour payload write warning:', r2Err.message);
        }
      }

      try {
        await env.DB.prepare(
          `INSERT INTO tours (id, owner_username, specialist_name, branch_name, week_num, audit_date, summary_json, r2_payload_key, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
           ON CONFLICT(id) DO UPDATE SET
             owner_username = excluded.owner_username,
             specialist_name = excluded.specialist_name,
             branch_name = excluded.branch_name,
             week_num = excluded.week_num,
             audit_date = excluded.audit_date,
             summary_json = excluded.summary_json,
             r2_payload_key = excluded.r2_payload_key,
             updated_at = CURRENT_TIMESTAMP`
        ).bind(id, ownerUsername, specialistName, branchName, weekNum, auditDate, summaryJson, r2Key).run();

        try {
          await env.DB.prepare(
            `INSERT INTO audit_reports (id, owner_username, branch_name, auditor_name, audit_date, week_number, total_sections, data_json, updated_at)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
             ON CONFLICT(id) DO UPDATE SET
               owner_username = excluded.owner_username,
               branch_name = excluded.branch_name,
               auditor_name = excluded.auditor_name,
               audit_date = excluded.audit_date,
               week_number = excluded.week_number,
               total_sections = excluded.total_sections,
               data_json = excluded.data_json,
               updated_at = CURRENT_TIMESTAMP`
          ).bind(id, ownerUsername, branchName, specialistName, auditDate, weekNum, Array.isArray(tour.sections) ? tour.sections.length : 0, JSON.stringify(sanitizedTour)).run();
        } catch (e) {}

        return jsonResponse({ success: true, id, message: 'تم حفظ الجولة سحابياً بنجاح' }, 201, request, env);
      } catch (err) {
        return errorResponse(`فشل حفظ الجولة: ${err.message}`, 500, request, env);
      }
    }
  }

  if (pathname.startsWith('/api/tours/')) {
    const tourId = decodeURIComponent(pathname.replace('/api/tours/', '').trim());

    if (method === 'GET') {
      const rec = await env.DB.prepare('SELECT owner_username, r2_payload_key FROM tours WHERE id = ?').bind(tourId).first();
      const auditRec = !rec
        ? await env.DB.prepare('SELECT owner_username, data_json FROM audit_reports WHERE id = ?').bind(tourId).first()
        : null;

      if (!rec && !auditRec) {
        return errorResponse('الجولة غير موجودة', 404, request, env);
      }

      const ownerUsername = String(rec?.owner_username || auditRec?.owner_username || '').toLowerCase();
      if (authUser.role !== 'admin' && ownerUsername !== authUser.username) {
        return errorResponse('لا تملك صلاحية عرض جولة مستخدم آخر', 403, request, env);
      }

      if (rec && rec.r2_payload_key && env.STORAGE_BUCKET) {
        try {
          const r2Obj = await env.STORAGE_BUCKET.get(rec.r2_payload_key);
          if (r2Obj) {
            const fullJson = await r2Obj.json();
            return jsonResponse({ success: true, data: fullJson }, 200, request, env);
          }
        } catch (e) {}
      }

      try {
        const fallbackRec = auditRec || await env.DB.prepare('SELECT data_json FROM audit_reports WHERE id = ?').bind(tourId).first();
        if (fallbackRec && fallbackRec.data_json) {
          return jsonResponse({ success: true, data: JSON.parse(fallbackRec.data_json) }, 200, request, env);
        }
      } catch (e) {}

      return errorResponse('الجولة غير موجودة', 404, request, env);
    }

    if (method === 'DELETE') {
      try {
        const rec = await env.DB.prepare('SELECT owner_username, r2_payload_key FROM tours WHERE id = ?').bind(tourId).first();
        const auditRec = !rec
          ? await env.DB.prepare('SELECT owner_username FROM audit_reports WHERE id = ?').bind(tourId).first()
          : null;

        if (!rec && !auditRec) {
          return errorResponse('الجولة غير موجودة', 404, request, env);
        }

        const ownerUsername = String(rec?.owner_username || auditRec?.owner_username || '').toLowerCase();
        if (authUser.role !== 'admin' && ownerUsername !== authUser.username) {
          return errorResponse('لا تملك صلاحية حذف جولة مستخدم آخر', 403, request, env);
        }

        if (rec && rec.r2_payload_key && env.STORAGE_BUCKET) {
          try { await env.STORAGE_BUCKET.delete(rec.r2_payload_key); } catch (e) {}
        }

        await env.DB.prepare('DELETE FROM tours WHERE id = ?').bind(tourId).run();
        await env.DB.prepare('DELETE FROM audit_reports WHERE id = ?').bind(tourId).run();

        return jsonResponse({ success: true, message: 'تم حذف الجولة بنجاح' }, 200, request, env);
      } catch (err) {
        return errorResponse(`فشل حذف الجولة: ${err.message}`, 500, request, env);
      }
    }
  }

  return errorResponse('المسار المطلوب غير موجود', 404, request, env);
}
