import { defineConfig, Plugin } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

/**
 * محاكي وتزامن خدمات Cloudflare D1 المباشرة في بيئة التطوير
 * يحقق مزامنة محلية كاملة على بيئة التطوير بدون أي اتصال بخادم الإنتاج
 */
function cloudflareD1ApiPlugin(): Plugin {
  const storePath = path.resolve(process.cwd(), 'data/d1_store.json');
  const localR2Root = path.resolve(process.cwd(), 'data/local_r2');
  const fallbackSessionSecret = crypto.randomBytes(32);

  function getSessionSecret(): Buffer {
    const envSecret = String(process.env.SESSION_SECRET || '').trim();
    return envSecret ? Buffer.from(envSecret, 'utf8') : fallbackSessionSecret;
  }

  function isAllowedOrigin(origin: string | undefined, reqHost: string | undefined): boolean {
    if (!origin) return false;
    try {
      const parsed = new URL(origin);
      const host = parsed.hostname.toLowerCase();
      if (reqHost && parsed.host.toLowerCase() === reqHost.toLowerCase()) return true;
      if (host === 'localhost' || host === '127.0.0.1' || host === '0.0.0.0') return true;
      if (host.endsWith('.run.app')) return true;
      const extraAllowed = String(process.env.ALLOWED_ORIGINS || '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      return extraAllowed.includes(parsed.origin);
    } catch {
      return false;
    }
  }

  function applyCorsHeaders(req: any, res: any) {
    const origin = String(req.headers?.origin || '');
    const reqHost = String(req.headers?.host || '');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Requested-With');
    res.setHeader('Access-Control-Max-Age', '86400');
    res.setHeader('Vary', 'Origin');
    if (origin && isAllowedOrigin(origin, reqHost)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
    }
  }

  function sendJson(res: any, status: number, payload: any) {
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.statusCode = status;
    return res.end(JSON.stringify(payload));
  }

  function readJsonBody(req: any): Promise<any> {
    return new Promise((resolve, reject) => {
      let body = '';
      req.on('data', (chunk: any) => { body += chunk; });
      req.on('end', () => {
        try {
          resolve(JSON.parse(body || '{}'));
        } catch (err) {
          reject(err);
        }
      });
      req.on('error', reject);
    });
  }

  function base64UrlEncode(buf: Buffer | Uint8Array): string {
    return Buffer.from(buf).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function base64UrlDecode(str: string): Buffer {
    let b64 = String(str || '').replace(/-/g, '+').replace(/_/g, '/');
    while (b64.length % 4) b64 += '=';
    return Buffer.from(b64, 'base64');
  }

  function constantTimeStrEqual(a: string, b: string): boolean {
    const aBuf = Buffer.from(a, 'utf8');
    const bBuf = Buffer.from(b, 'utf8');
    if (aBuf.length !== bBuf.length) return false;
    return crypto.timingSafeEqual(aBuf, bBuf);
  }

  function hashPassword(plainPassword: string): string {
    const saltHex = crypto.randomBytes(16).toString('hex');
    const hashHex = crypto.pbkdf2Sync(String(plainPassword), saltHex, 100000, 32, 'sha256').toString('hex');
    return `pbkdf2$100000$${saltHex}$${hashHex}`;
  }

  function verifyPassword(plainPassword: string, storedPassword: string): { valid: boolean; needsUpgrade: boolean } {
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

      const derived = crypto.pbkdf2Sync(plain, saltHex, iterations, 32, 'sha256');
      const expected = Buffer.from(expectedHex, 'hex');
      if (derived.length !== expected.length) return { valid: false, needsUpgrade: false };
      return {
        valid: crypto.timingSafeEqual(derived, expected),
        needsUpgrade: false,
      };
    }

    const valid = constantTimeStrEqual(plain, stored);
    return { valid, needsUpgrade: valid };
  }

  function signHmacToken(payload: any, ttlSeconds = 86400): string {
    const now = Math.floor(Date.now() / 1000);
    const headerB64 = base64UrlEncode(Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })));
    const payloadB64 = base64UrlEncode(Buffer.from(JSON.stringify({ ...payload, iat: now, exp: now + ttlSeconds })));
    const signingInput = `${headerB64}.${payloadB64}`;
    const sig = crypto.createHmac('sha256', getSessionSecret()).update(signingInput).digest();
    return `${signingInput}.${base64UrlEncode(sig)}`;
  }

  function verifyHmacToken(token: string): any | null {
    if (!token || typeof token !== 'string') return null;
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const signingInput = `${parts[0]}.${parts[1]}`;
    let actualSig: Buffer;
    try {
      actualSig = base64UrlDecode(parts[2]);
    } catch {
      return null;
    }
    const expectedSig = crypto.createHmac('sha256', getSessionSecret()).update(signingInput).digest();
    if (actualSig.length !== expectedSig.length || !crypto.timingSafeEqual(actualSig, expectedSig)) {
      return null;
    }
    try {
      const parsed = JSON.parse(base64UrlDecode(parts[1]).toString('utf8'));
      const now = Math.floor(Date.now() / 1000);
      if (!parsed || typeof parsed.exp !== 'number' || parsed.exp <= now) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function issueUserSessionToken(user: any): string {
    return signHmacToken({
      purpose: 'session',
      sub: String(user.username).toLowerCase(),
      role: user.role || 'specialist',
      displayName: user.displayName || user.username,
      assignedBranches: Array.isArray(user.assignedBranches) ? user.assignedBranches : [],
    }, 86400);
  }

  function authenticateRequest(req: any, store: any): any | null {
    const authHeader = String(req.headers?.authorization || '');
    if (!authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    const payload = verifyHmacToken(token);
    if (!payload || payload.purpose !== 'session' || !payload.sub) return null;

    const username = String(payload.sub).toLowerCase();
    const dbUser = (store.users || []).find((u: any) => String(u.username || '').toLowerCase() === username);
    if (!dbUser) return null;

    return {
      username: String(dbUser.username).toLowerCase(),
      displayName: dbUser.displayName,
      role: dbUser.role || 'specialist',
      assignedBranches: Array.isArray(dbUser.assignedBranches) ? dbUser.assignedBranches : [],
    };
  }

  function sanitizeUserForClient(u: any) {
    return {
      username: u.username,
      displayName: u.displayName,
      role: u.role || 'specialist',
      assignedBranches: Array.isArray(u.assignedBranches) ? u.assignedBranches : [],
      updatedAt: u.updatedAt,
    };
  }

  const ALLOWED_IMAGE_MIME_TO_EXT: Record<string, string> = {
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/png': 'png',
    'image/webp': 'webp',
    'image/gif': 'gif',
  };
  const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

  function verifyImageMagicBytes(buf: Buffer, mimeType: string): boolean {
    if (!Buffer.isBuffer(buf) || buf.length < 12) return false;
    if (mimeType === 'image/jpeg' || mimeType === 'image/jpg') {
      return buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff;
    }
    if (mimeType === 'image/png') {
      return buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47;
    }
    if (mimeType === 'image/gif') {
      return buf[0] === 0x47 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x38;
    }
    if (mimeType === 'image/webp') {
      return (
        buf[0] === 0x52 && buf[1] === 0x49 && buf[2] === 0x46 && buf[3] === 0x46 &&
        buf[8] === 0x57 && buf[9] === 0x45 && buf[10] === 0x42 && buf[11] === 0x50
      );
    }
    return false;
  }

  function getDefaultStore() {
    return {
      branches: [
        { id: 'br_1', name: 'فرع النخيل مول', code: 'NKH-01', city: 'الرياض' },
        { id: 'br_2', name: 'فرع بانوراما مول', code: 'PAN-02', city: 'الرياض' },
        { id: 'br_3', name: 'فرع رد سي مول', code: 'RSM-03', city: 'جدة' },
        { id: 'br_4', name: 'فرع مجمع العرب', code: 'ARB-04', city: 'جدة' },
        { id: 'br_5', name: 'فرع الظهران مول', code: 'DHR-05', city: 'الظهران' }
      ],
      specialists: [
        { id: 'sp_1', name: 'سمير سلطان', email: 'sameer@samx.vm', phone: '0501234567' },
        { id: 'sp_2', name: 'أحمد الغامدي', email: 'ahmed@samx.vm', phone: '0502345678' },
        { id: 'sp_3', name: 'فيصل العتيبي', email: 'faisal@samx.vm', phone: '0503456789' },
        { id: 'sp_4', name: 'محمد الشهري', email: 'mohammed@samx.vm', phone: '0504567890' }
      ],
      users: [],
      webauthnCredentials: [],
      sections: [],
      audits: [],
      tours: []
    };
  }

  function getStore() {
    const defaults = getDefaultStore();
    try {
      if (fs.existsSync(storePath)) {
        const raw = fs.readFileSync(storePath, 'utf8');
        const parsed = JSON.parse(raw);
        return {
          ...defaults,
          ...parsed,
          branches: Array.isArray(parsed?.branches) ? parsed.branches : defaults.branches,
          specialists: Array.isArray(parsed?.specialists) ? parsed.specialists : defaults.specialists,
          users: Array.isArray(parsed?.users) ? parsed.users : [],
          webauthnCredentials: Array.isArray(parsed?.webauthnCredentials) ? parsed.webauthnCredentials : [],
          sections: Array.isArray(parsed?.sections) ? parsed.sections : [],
          audits: Array.isArray(parsed?.audits) ? parsed.audits : [],
          tours: Array.isArray(parsed?.tours) ? parsed.tours : [],
        };
      }
    } catch (e) {}
    return defaults;
  }

  function saveStore(data: any) {
    try {
      const dir = path.dirname(storePath);
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(storePath, JSON.stringify(data, null, 2), 'utf8');
    } catch (e) {
      console.error('Failed to save d1 store:', e);
    }
  }

  return {
    name: 'cloudflare-d1-api-dev',
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split('?')[0] || '';
        const method = (req.method || 'GET').toUpperCase();

        if (!url.startsWith('/api/')) {
          return next();
        }

        applyCorsHeaders(req, res);
        if (method === 'OPTIONS') {
          res.statusCode = 204;
          return res.end();
        }

        // 1. مسار فحص الحالة (عام)
        if (url === '/api/health') {
          return sendJson(res, 200, {
            status: 'healthy',
            app: 'SAMX-VM',
            version: '1.7.7',
            mode: 'local-dev',
            storage: 'local-json',
            hasD1: false,
            hasR2: false,
            timestamp: new Date().toISOString(),
          });
        }

        const store = getStore();

        // 2. حالة التهيئة الأولية لحساب المدير (عام)
        if (url === '/api/auth/bootstrap-status' && method === 'GET') {
          const hasAdmin = (store.users || []).some((u: any) => String(u.role || '').toLowerCase() === 'admin');
          const hasEnvPasscode = Boolean(String(process.env.ADMIN_PASSCODE || '').trim());
          return sendJson(res, 200, {
            success: true,
            needsAdminSetup: !hasAdmin && !hasEnvPasscode,
          });
        }

        // 3. إعداد حساب المدير الأول لمرة واحدة عند خلو النظام (عام فقط عندما يحتاج النظام لتهيئة)
        if (url === '/api/auth/setup-admin' && method === 'POST') {
          const hasEnvPasscode = Boolean(String(process.env.ADMIN_PASSCODE || '').trim());
          const hasAdmin = (store.users || []).some((u: any) => String(u.role || '').toLowerCase() === 'admin');
          if (hasEnvPasscode || hasAdmin) {
            return sendJson(res, 403, { success: false, error: 'تم إعداد حساب المدير مسبقاً' });
          }
          try {
            const parsed = await readJsonBody(req);
            const rawUsername = String(parsed.username || 'sam').trim().toLowerCase();
            const displayName = String(parsed.displayName || 'مدير النظام').trim();
            const password = String(parsed.password || '').trim();

            if (!/^[a-z0-9_.-]{2,32}$/.test(rawUsername)) {
              return sendJson(res, 400, { success: false, error: 'اسم المستخدم غير صالح' });
            }
            if (!displayName || password.length < 4) {
              return sendJson(res, 400, { success: false, error: 'الاسم الكامل وكلمة مرور لا تقل عن 4 أحرف حقول مطلوبة' });
            }

            const newAdmin = {
              username: rawUsername,
              password: hashPassword(password),
              displayName,
              role: 'admin',
              assignedBranches: ['*'],
              updatedAt: new Date().toISOString(),
            };
            store.users.push(newAdmin);
            saveStore(store);

            const userObj = sanitizeUserForClient(newAdmin);
            const token = issueUserSessionToken(userObj);
            return sendJson(res, 201, { success: true, token, user: userObj });
          } catch (err: any) {
            return sendJson(res, 400, { success: false, error: err.message });
          }
        }

        // 4. مسار تسجيل الدخول الموحد (/api/login) (عام)
        if (url === '/api/login' && method === 'POST') {
          try {
            const parsed = await readJsonBody(req);
            const username = String(parsed.username || '').trim().toLowerCase();
            const password = String(parsed.password || '').trim();

            if (!username || !password) {
              return sendJson(res, 400, { success: false, error: 'اسم المستخدم وكلمة المرور مطلوبان' });
            }

            const envPasscode = String(process.env.ADMIN_PASSCODE || '').trim();
            const foundIdx = (store.users || []).findIndex((u: any) => String(u.username || '').toLowerCase() === username);

            if (foundIdx !== -1) {
              const found = store.users[foundIdx];
              let verified = verifyPassword(password, String(found.password || ''));
              let matchedEnvOverride = false;

              if (!verified.valid && username === 'sam' && envPasscode && constantTimeStrEqual(password, envPasscode)) {
                verified = { valid: true, needsUpgrade: true };
                matchedEnvOverride = true;
              }

              if (verified.valid) {
                if (verified.needsUpgrade || matchedEnvOverride) {
                  store.users[foundIdx].password = hashPassword(password);
                  store.users[foundIdx].updatedAt = new Date().toISOString();
                  saveStore(store);
                }

                const userObj = sanitizeUserForClient(found);
                const token = issueUserSessionToken(userObj);
                return sendJson(res, 200, { success: true, token, user: userObj });
              }
            } else if (username === 'sam' && envPasscode && constantTimeStrEqual(password, envPasscode)) {
              const newAdmin = {
                username: 'sam',
                password: hashPassword(password),
                displayName: 'سمير سلطان (مدير النظام)',
                role: 'admin',
                assignedBranches: ['*'],
                updatedAt: new Date().toISOString(),
              };
              store.users.unshift(newAdmin);
              saveStore(store);

              const userObj = sanitizeUserForClient(newAdmin);
              const token = issueUserSessionToken(userObj);
              return sendJson(res, 200, { success: true, token, user: userObj });
            }

            return sendJson(res, 401, { success: false, error: 'بيانات الدخول غير صحيحة' });
          } catch (err: any) {
            return sendJson(res, 400, { success: false, error: err.message });
          }
        }

        // 5. مسارات التحقق من البصمة عبر الخادم (WebAuthn Challenge & Verify)
        if (url === '/api/auth/webauthn/challenge' && method === 'POST') {
          try {
            const parsed = await readJsonBody(req);
            const username = String(parsed.username || '').trim().toLowerCase();
            const credentialId = String(parsed.credentialId || '').trim();
            if (!username || !credentialId) {
              return sendJson(res, 400, { success: false, error: 'بيانات البصمة المطلوبة غير مكتملة' });
            }

            const cred = (store.webauthnCredentials || []).find(
              (c: any) => c.id === credentialId && String(c.username || '').toLowerCase() === username
            );
            const userExists = (store.users || []).some((u: any) => String(u.username || '').toLowerCase() === username);
            if (!cred || !userExists) {
              return sendJson(res, 404, {
                success: false,
                error: 'لم يتم ربط هذه البصمة على الخادم؛ يرجى الدخول بكلمة المرور ثم إعادة ربط البصمة',
              });
            }

            const challenge = base64UrlEncode(crypto.randomBytes(32));
            const challengeToken = signHmacToken({
              purpose: 'webauthn_challenge',
              sub: username,
              credId: credentialId,
              challenge,
            }, 120);

            return sendJson(res, 200, { success: true, challenge, challengeToken });
          } catch (err: any) {
            return sendJson(res, 400, { success: false, error: err.message });
          }
        }

        if (url === '/api/auth/webauthn/verify' && method === 'POST') {
          try {
            const parsed = await readJsonBody(req);
            const username = String(parsed.username || '').trim().toLowerCase();
            const credentialId = String(parsed.credentialId || '').trim();
            const challengeToken = String(parsed.challengeToken || '').trim();
            const clientDataJSONB64 = String(parsed.clientDataJSON || '').trim();
            const authenticatorDataB64 = String(parsed.authenticatorData || '').trim();
            const signatureB64 = String(parsed.signature || '').trim();

            if (!username || !credentialId || !challengeToken || !clientDataJSONB64 || !authenticatorDataB64 || !signatureB64) {
              return sendJson(res, 400, { success: false, error: 'حقول التحقق من البصمة غير مكتملة' });
            }

            const chPayload = verifyHmacToken(challengeToken);
            if (
              !chPayload ||
              chPayload.purpose !== 'webauthn_challenge' ||
              chPayload.sub !== username ||
              chPayload.credId !== credentialId
            ) {
              return sendJson(res, 401, { success: false, error: 'تحدي البصمة منتهي الصلاحية أو غير صالح' });
            }

            const clientDataBuf = base64UrlDecode(clientDataJSONB64);
            const authDataBuf = base64UrlDecode(authenticatorDataB64);
            const sigBuf = base64UrlDecode(signatureB64);
            const clientData = JSON.parse(clientDataBuf.toString('utf8'));

            if (
              clientData.type !== 'webauthn.get' ||
              clientData.challenge !== chPayload.challenge ||
              !isAllowedOrigin(clientData.origin, String(req.headers?.host || ''))
            ) {
              return sendJson(res, 401, { success: false, error: 'فشل التحقق من مصدر أو تحدي البصمة' });
            }

            const cred = (store.webauthnCredentials || []).find(
              (c: any) => c.id === credentialId && String(c.username || '').toLowerCase() === username
            );
            if (!cred || !cred.publicKeySpki) {
              return sendJson(res, 401, { success: false, error: 'المفتاح العام للبصمة غير مسجل على الخادم' });
            }

            const spkiDer = Buffer.from(cred.publicKeySpki, 'base64');
            const keyObject = crypto.createPublicKey({ key: spkiDer, format: 'der', type: 'spki' });
            const clientHash = crypto.createHash('sha256').update(clientDataBuf).digest();
            const signedData = Buffer.concat([authDataBuf, clientHash]);
            const isVerified = crypto.verify('sha256', signedData, keyObject, sigBuf);

            if (!isVerified) {
              return sendJson(res, 401, { success: false, error: 'فشل التحقق التشفيري من توقيع البصمة' });
            }

            const dbUser = (store.users || []).find((u: any) => String(u.username || '').toLowerCase() === username);
            if (!dbUser) {
              return sendJson(res, 401, { success: false, error: 'حساب المستخدم غير موجود' });
            }

            const userObj = sanitizeUserForClient(dbUser);
            const token = issueUserSessionToken(userObj);
            return sendJson(res, 200, { success: true, token, user: userObj });
          } catch (err: any) {
            return sendJson(res, 400, { success: false, error: err.message });
          }
        }

        // 6. قراءة الصور المحلية المخزنة (محصور في MIME الصور الحقيقية ومؤمّن من اجتياز المسار)
        if (url.startsWith('/api/images/') && method === 'GET') {
          let rawKey = '';
          try {
            rawKey = decodeURIComponent(url.replace('/api/images/', '').trim());
          } catch {
            return sendJson(res, 400, { success: false, error: 'مفتاح الصورة غير صالح' });
          }

          if (!rawKey || rawKey.includes('..') || /\.svg$/i.test(rawKey)) {
            res.statusCode = 404;
            return res.end('الصورة غير موجودة');
          }

          const filePath = path.resolve(localR2Root, rawKey);
          if (!filePath.startsWith(localR2Root + path.sep) || !fs.existsSync(filePath)) {
            res.statusCode = 404;
            return res.end('الصورة غير موجودة');
          }

          const ext = path.extname(filePath).toLowerCase();
          const mimeMap: Record<string, string> = {
            '.jpg': 'image/jpeg',
            '.jpeg': 'image/jpeg',
            '.png': 'image/png',
            '.webp': 'image/webp',
            '.gif': 'image/gif',
          };
          const outMime = mimeMap[ext];
          if (!outMime) {
            res.statusCode = 403;
            return res.end('نوع الملف غير مسموح');
          }

          res.setHeader('Content-Type', outMime);
          res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
          res.setHeader('X-Content-Type-Options', 'nosniff');
          res.setHeader('Content-Security-Policy', "default-src 'none'");
          res.statusCode = 200;
          return res.end(fs.readFileSync(filePath));
        }

        // =========================================================================
        // بوابة التحقق الإلزامية لكافة المسارات المحمية
        // =========================================================================
        const authUser = authenticateRequest(req, store);
        if (!authUser) {
          return sendJson(res, 401, { success: false, error: 'يرجى تسجيل الدخول للوصول إلى هذه الخدمة' });
        }

        // ربط بصمة الجهاز بالخادم للمستخدم المصادق
        if (url === '/api/auth/webauthn/register' && method === 'POST') {
          try {
            const parsed = await readJsonBody(req);
            const credentialId = String(parsed.credentialId || '').trim();
            const publicKeySpki = String(parsed.publicKeySpki || '').trim();
            if (!credentialId || !publicKeySpki) {
              return sendJson(res, 400, { success: false, error: 'معرف البصمة والمفتاح العام مطلوبان' });
            }

            try {
              crypto.createPublicKey({
                key: Buffer.from(publicKeySpki, 'base64'),
                format: 'der',
                type: 'spki',
              });
            } catch {
              return sendJson(res, 400, { success: false, error: 'تنسيق المفتاح العام للبصمة غير مدعوم' });
            }

            store.webauthnCredentials = store.webauthnCredentials || [];
            const idx = store.webauthnCredentials.findIndex((c: any) => c.id === credentialId);
            const rec = {
              id: credentialId,
              username: authUser.username,
              publicKeySpki,
              createdAt: new Date().toISOString(),
            };
            if (idx !== -1) store.webauthnCredentials[idx] = rec;
            else store.webauthnCredentials.push(rec);
            saveStore(store);

            return sendJson(res, 200, { success: true, message: 'تم ربط بصمة الجهاز بالخادم بنجاح' });
          } catch (err: any) {
            return sendJson(res, 400, { success: false, error: err.message });
          }
        }

        // 7. مسارات الفروع
        if (url === '/api/branches') {
          if (method === 'GET') {
            let data = store.branches || [];
            if (authUser.role !== 'admin' && !authUser.assignedBranches.includes('*')) {
              data = data.filter((b: any) => authUser.assignedBranches.includes(b.name));
            }
            return sendJson(res, 200, { success: true, data });
          }

          if (method === 'POST') {
            if (authUser.role !== 'admin') {
              return sendJson(res, 403, { success: false, error: 'تعديل الفروع مخصص لمدير النظام فقط' });
            }
            try {
              const parsed = await readJsonBody(req);
              const name = String(parsed.name || '').trim();
              if (!name) {
                return sendJson(res, 400, { success: false, error: 'اسم الفرع مطلوب' });
              }

              const rawId = parsed.id;
              const id = (typeof rawId === 'number' && !isNaN(rawId))
                ? rawId
                : (parseInt(rawId, 10) || Date.now());

              const newBranch = {
                id,
                name,
                code: parsed.code || '',
                city: parsed.city || 'الرياض',
                created_at: new Date().toISOString(),
              };

              const existingIdx = store.branches.findIndex((b: any) => String(b.id) === String(id) || b.name === name);
              if (existingIdx !== -1) store.branches[existingIdx] = newBranch;
              else store.branches.push(newBranch);

              saveStore(store);
              return sendJson(res, 201, { success: true, data: newBranch });
            } catch (err: any) {
              return sendJson(res, 400, { success: false, error: err.message });
            }
          }
        }

        if (url.startsWith('/api/branches/')) {
          const rawTarget = decodeURIComponent(url.replace('/api/branches/', '').trim());
          if (method === 'DELETE') {
            if (authUser.role !== 'admin') {
              return sendJson(res, 403, { success: false, error: 'حذف الفروع مخصص لمدير النظام فقط' });
            }
            store.branches = store.branches.filter((b: any) => String(b.id) !== rawTarget && b.name !== rawTarget);
            saveStore(store);
            return sendJson(res, 200, { success: true, message: 'تم حذف الفرع بنجاح' });
          }
        }

        // 8. مسارات أخصائيي الـ VM
        if (url === '/api/specialists') {
          if (method === 'GET') {
            if (authUser.role !== 'admin') {
              return sendJson(res, 200, {
                success: true,
                data: [{ id: `sp_${authUser.username}`, name: authUser.displayName, email: '', phone: '' }],
              });
            }
            return sendJson(res, 200, { success: true, data: store.specialists });
          }

          if (method === 'POST') {
            if (authUser.role !== 'admin') {
              return sendJson(res, 403, { success: false, error: 'تعديل الأخصائيين مخصص لمدير النظام فقط' });
            }
            try {
              const parsed = await readJsonBody(req);
              const name = String(parsed.name || '').trim();
              if (!name) {
                return sendJson(res, 400, { success: false, error: 'اسم الأخصائي مطلوب' });
              }

              const rawId = parsed.id;
              const id = (typeof rawId === 'number' && !isNaN(rawId))
                ? rawId
                : (parseInt(rawId, 10) || Date.now());

              const newSpecialist = {
                id,
                name,
                email: parsed.email || '',
                phone: parsed.phone || '',
                created_at: new Date().toISOString(),
              };

              const existingIdx = store.specialists.findIndex((s: any) => String(s.id) === String(id) || s.name === name);
              if (existingIdx !== -1) store.specialists[existingIdx] = newSpecialist;
              else store.specialists.push(newSpecialist);

              saveStore(store);
              return sendJson(res, 201, { success: true, data: newSpecialist });
            } catch (err: any) {
              return sendJson(res, 400, { success: false, error: err.message });
            }
          }
        }

        if (url.startsWith('/api/specialists/')) {
          const rawTarget = decodeURIComponent(url.replace('/api/specialists/', '').trim());
          if (method === 'DELETE') {
            if (authUser.role !== 'admin') {
              return sendJson(res, 403, { success: false, error: 'حذف الأخصائيين مخصص لمدير النظام فقط' });
            }
            store.specialists = store.specialists.filter((s: any) =>
              String(s.id).trim() !== rawTarget && String(s.name || '').trim() !== rawTarget
            );
            saveStore(store);
            return sendJson(res, 200, { success: true, message: 'تم حذف الأخصائي بنجاح' });
          }
        }

        // 9. مسارات إدارة فريق العمل والمستخدمين (/api/users) - للمدير فقط بدون إرجاع كلمات المرور
        if (url === '/api/users') {
          if (authUser.role !== 'admin') {
            return sendJson(res, 403, { success: false, error: 'إدارة المستخدمين مخصصة لمدير النظام فقط' });
          }

          if (method === 'GET') {
            return sendJson(res, 200, {
              success: true,
              data: (store.users || []).map(sanitizeUserForClient),
            });
          }

          if (method === 'POST') {
            try {
              const parsed = await readJsonBody(req);
              const rawUsername = String(parsed.username || '').trim().toLowerCase();
              const rawPassword = String(parsed.password || '').trim();
              const displayName = String(parsed.displayName || parsed.name || '').trim();
              let role = parsed.role === 'admin' ? 'admin' : 'specialist';
              const assignedBranches = Array.isArray(parsed.assignedBranches) ? parsed.assignedBranches : [];

              if (!rawUsername || !displayName) {
                return sendJson(res, 400, { success: false, error: 'اسم المستخدم والاسم الثلاثي حقول إجبارية' });
              }
              if (!/^[a-z0-9_.-]{2,32}$/.test(rawUsername)) {
                return sendJson(res, 400, { success: false, error: 'اسم المستخدم غير صالح' });
              }
              if (rawUsername === 'sam') role = 'admin';

              const existingIdx = (store.users || []).findIndex((u: any) => String(u.username || '').toLowerCase() === rawUsername);
              const existingUser = existingIdx !== -1 ? store.users[existingIdx] : null;

              let passwordToStore = '';
              if (rawPassword) {
                if (rawPassword.length < 4) {
                  return sendJson(res, 400, { success: false, error: 'كلمة المرور يجب أن لا تقل عن 4 أحرف' });
                }
                passwordToStore = hashPassword(rawPassword);
              } else if (existingUser && existingUser.password) {
                passwordToStore = existingUser.password;
              } else {
                return sendJson(res, 400, { success: false, error: 'كلمة المرور مطلوبة عند إنشاء حساب جديد' });
              }

              const finalBranches = role === 'admin' ? ['*'] : assignedBranches;
              if (role !== 'admin' && finalBranches.length === 0) {
                return sendJson(res, 400, { success: false, error: 'يجب تخصيص فرع واحد على الأقل للأخصائي' });
              }

              const newUser = {
                username: rawUsername,
                password: passwordToStore,
                displayName,
                role,
                assignedBranches: finalBranches,
                updatedAt: new Date().toISOString(),
              };

              if (existingIdx !== -1) store.users[existingIdx] = newUser;
              else store.users.push(newUser);

              if (role === 'specialist') {
                const spIdx = store.specialists.findIndex((s: any) => s.name === displayName);
                if (spIdx === -1) {
                  store.specialists.push({
                    id: `sp_${rawUsername}`,
                    name: displayName,
                    email: '',
                    phone: '',
                    created_at: new Date().toISOString(),
                  });
                }
              }

              saveStore(store);
              return sendJson(res, 201, { success: true, user: sanitizeUserForClient(newUser) });
            } catch (err: any) {
              return sendJson(res, 400, { success: false, error: err.message });
            }
          }
        }

        if (url.startsWith('/api/users/')) {
          if (authUser.role !== 'admin') {
            return sendJson(res, 403, { success: false, error: 'حذف المستخدمين مخصص لمدير النظام فقط' });
          }
          const targetUsername = decodeURIComponent(url.replace('/api/users/', '').trim()).toLowerCase();
          if (method === 'DELETE') {
            if (targetUsername === 'sam') {
              return sendJson(res, 403, { success: false, error: 'لا يمكن حذف حساب مدير النظام الفائق (sam)' });
            }
            store.users = (store.users || []).filter((u: any) => String(u.username || '').toLowerCase() !== targetUsername);
            store.webauthnCredentials = (store.webauthnCredentials || []).filter(
              (c: any) => String(c.username || '').toLowerCase() !== targetUsername
            );
            saveStore(store);
            return sendJson(res, 200, { success: true, message: 'تم حذف المستخدم بنجاح' });
          }
        }

        // 10. مسارات جولات التدقيق الميداني (/api/tours - مع عزل الملكية الصارم)
        if (url === '/api/tours') {
          if (method === 'GET') {
            const searchParams = new URL(req.url || '', 'http://localhost').searchParams;
            const specialistParam = searchParams.get('specialist') || 'all';

            let filtered = store.tours || [];
            if (authUser.role !== 'admin') {
              filtered = filtered.filter((t: any) => String(t.ownerUsername || '').toLowerCase() === authUser.username);
            } else if (specialistParam && specialistParam !== 'all') {
              filtered = filtered.filter(
                (t: any) => t.specialistName === specialistParam || String(t.ownerUsername || '').toLowerCase() === specialistParam.toLowerCase()
              );
            }

            const summaries = filtered.map((t: any) => ({
              id: t.id,
              ownerUsername: t.ownerUsername || 'sam',
              specialistName: t.specialistName || t.auditorName || 'سمير سلطان',
              auditorName: t.auditorName || t.specialistName || 'سمير سلطان',
              branchName: t.branchName,
              weekNumber: t.weekNumber,
              auditDate: t.auditDate,
              monthKey: t.monthKey,
              monthName: t.monthName,
              sectionsCount: Array.isArray(t.sections) ? t.sections.length : 0,
              visitSummary: t.visitSummary || '',
              updatedAt: t.savedAt || t.updatedAt,
            }));

            return sendJson(res, 200, { success: true, data: summaries });
          }

          if (method === 'POST') {
            try {
              const tour = await readJsonBody(req);
              if (!tour || !tour.id) {
                return sendJson(res, 400, { success: false, error: 'بيانات الجولة غير صالحة' });
              }

              const existingIdx = store.tours.findIndex((t: any) => t.id === tour.id);
              if (existingIdx !== -1 && authUser.role !== 'admin') {
                const existingOwner = String(store.tours[existingIdx].ownerUsername || '').toLowerCase();
                if (existingOwner !== authUser.username) {
                  return sendJson(res, 403, { success: false, error: 'لا تملك صلاحية تعديل جولة مستخدم آخر' });
                }
              }

              const branchName = String(tour.branchName || '');
              if (authUser.role !== 'admin' && !authUser.assignedBranches.includes('*') && !authUser.assignedBranches.includes(branchName)) {
                return sendJson(res, 403, { success: false, error: 'لا تملك صلاحية حفظ جولة لفرع غير مخصص لك' });
              }

              const ownerUsername = authUser.role === 'admin'
                ? String(tour.ownerUsername || store.tours[existingIdx]?.ownerUsername || authUser.username).toLowerCase()
                : authUser.username;
              const specialistName = authUser.role === 'admin'
                ? (tour.specialistName || tour.auditorName || authUser.displayName)
                : (authUser.displayName || authUser.username);

              const sanitizedTour = {
                ...tour,
                ownerUsername,
                specialistName,
                auditorName: specialistName,
              };

              if (existingIdx !== -1) store.tours[existingIdx] = sanitizedTour;
              else store.tours.unshift(sanitizedTour);

              saveStore(store);
              return sendJson(res, 201, { success: true, id: tour.id, message: 'تم حفظ الجولة محلياً بنجاح' });
            } catch (err: any) {
              return sendJson(res, 400, { success: false, error: err.message });
            }
          }
        }

        if (url.startsWith('/api/tours/')) {
          const tourId = decodeURIComponent(url.replace('/api/tours/', '').trim());
          const found = (store.tours || []).find((t: any) => t.id === tourId);

          if (!found) {
            return sendJson(res, 404, { success: false, error: 'الجولة غير موجودة' });
          }
          if (authUser.role !== 'admin' && String(found.ownerUsername || '').toLowerCase() !== authUser.username) {
            return sendJson(res, 403, { success: false, error: 'لا تملك صلاحية الوصول إلى جولة مستخدم آخر' });
          }

          if (method === 'GET') {
            return sendJson(res, 200, { success: true, data: found });
          }

          if (method === 'DELETE') {
            store.tours = store.tours.filter((t: any) => t.id !== tourId);
            saveStore(store);
            return sendJson(res, 200, { success: true, message: 'تم حذف الجولة بنجاح' });
          }
        }

        // 11. مسارات أقسام المعرض ومعايير الـ VM (/api/sections)
        if (url === '/api/sections') {
          if (method === 'GET') {
            const sorted = [...(store.sections || [])].sort((a: any, b: any) =>
              String(a?.name || '').localeCompare(String(b?.name || ''), 'ar')
            );
            return sendJson(res, 200, { success: true, data: sorted });
          }

          if (method === 'POST') {
            if (authUser.role !== 'admin') {
              return sendJson(res, 403, { success: false, error: 'إدارة أقسام المعرض مخصصة لمدير النظام فقط' });
            }
            try {
              const parsed = await readJsonBody(req);
              const name = String(parsed.name || '').trim();
              const oldName = String(parsed.oldName || '').trim();
              if (!name) {
                return sendJson(res, 400, { success: false, error: 'اسم القسم مطلوب' });
              }

              const standards = Array.isArray(parsed.standards) ? parsed.standards : [];
              const now = new Date().toISOString();

              if (oldName && oldName !== name) {
                store.sections = (store.sections || []).filter((s: any) => String(s?.name || '').trim() !== oldName);
              }

              const existingIdx = (store.sections || []).findIndex(
                (s: any) => String(s?.name || '').trim() === name || (parsed.id && s?.id === parsed.id)
              );
              const id = parsed.id || (existingIdx !== -1 ? store.sections[existingIdx].id : `sec_${Date.now()}`);
              const createdAt = existingIdx !== -1 ? (store.sections[existingIdx].created_at || now) : now;

              const sectionRecord = {
                id,
                name,
                standards_json: JSON.stringify(standards),
                created_at: createdAt,
                updated_at: now,
              };

              if (existingIdx !== -1) store.sections[existingIdx] = sectionRecord;
              else store.sections.push(sectionRecord);

              saveStore(store);
              return sendJson(res, 201, { success: true, data: { id, name, standards } });
            } catch (err: any) {
              return sendJson(res, 400, { success: false, error: err.message });
            }
          }
        }

        if (url.startsWith('/api/sections/')) {
          if (authUser.role !== 'admin') {
            return sendJson(res, 403, { success: false, error: 'حذف الأقسام مخصص لمدير النظام فقط' });
          }
          const rawTarget = decodeURIComponent(url.replace('/api/sections/', '').trim());
          if (method === 'DELETE') {
            store.sections = (store.sections || []).filter(
              (s: any) => String(s?.id || '').trim() !== rawTarget && String(s?.name || '').trim() !== rawTarget
            );
            saveStore(store);
            return sendJson(res, 200, { success: true, message: 'تم حذف القسم بنجاح' });
          }
        }

        // 12. مسارات تقارير المعاينة (/api/audits)
        if (url === '/api/audits') {
          if (method === 'GET') {
            let list = [...(store.audits || [])];
            if (authUser.role !== 'admin') {
              list = list.filter((a: any) => String(a.owner_username || '').toLowerCase() === authUser.username);
            }
            const summaries = list
              .sort((a: any, b: any) => {
                const d = String(b?.audit_date || '').localeCompare(String(a?.audit_date || ''));
                if (d !== 0) return d;
                return String(b?.updated_at || '').localeCompare(String(a?.updated_at || ''));
              })
              .slice(0, 100)
              .map((a: any) => ({
                id: a.id,
                owner_username: a.owner_username,
                branch_name: a.branch_name,
                auditor_name: a.auditor_name,
                audit_date: a.audit_date,
                week_number: a.week_number,
                total_sections: a.total_sections,
                overall_status: a.overall_status,
                updated_at: a.updated_at,
              }));
            return sendJson(res, 200, { success: true, data: summaries });
          }

          if (method === 'POST') {
            try {
              const audit = await readJsonBody(req);
              if (!audit || !audit.id) {
                return sendJson(res, 400, { success: false, error: 'بيانات التقرير أو المعرف غير صالحة' });
              }

              const existingIdx = (store.audits || []).findIndex((a: any) => a.id === audit.id);
              if (existingIdx !== -1 && authUser.role !== 'admin') {
                const existingOwner = String(store.audits[existingIdx].owner_username || '').toLowerCase();
                if (existingOwner !== authUser.username) {
                  return sendJson(res, 403, { success: false, error: 'لا تملك صلاحية تعديل هذا التقرير' });
                }
              }

              const branchName = String(audit.branchName || 'غير محدد');
              if (authUser.role !== 'admin' && !authUser.assignedBranches.includes('*') && !authUser.assignedBranches.includes(branchName)) {
                return sendJson(res, 403, { success: false, error: 'لا تملك صلاحية حفظ تقرير لفرع غير مخصص لك' });
              }

              const ownerUsername = authUser.role === 'admin'
                ? String(audit.ownerUsername || store.audits[existingIdx]?.owner_username || authUser.username).toLowerCase()
                : authUser.username;
              const auditorName = authUser.role === 'admin'
                ? (audit.auditorName || authUser.displayName || 'غير محدد')
                : (authUser.displayName || authUser.username);

              const now = new Date().toISOString();
              const record = {
                id: audit.id,
                owner_username: ownerUsername,
                branch_name: branchName,
                auditor_name: auditorName,
                audit_date: audit.auditDate || now.split('T')[0],
                week_number: Number(audit.weekNumber) || 1,
                total_sections: Array.isArray(audit.sections) ? audit.sections.length : 0,
                overall_status: audit.overallStatus || 'completed',
                data_json: JSON.stringify({ ...audit, ownerUsername, auditorName }),
                updated_at: now,
              };

              if (existingIdx !== -1) store.audits[existingIdx] = record;
              else store.audits.unshift(record);

              saveStore(store);
              return sendJson(res, 200, { success: true, message: 'تم حفظ التقرير محلياً بنجاح', id: audit.id });
            } catch (err: any) {
              return sendJson(res, 400, { success: false, error: err.message });
            }
          }
        }

        if (url.startsWith('/api/audits/')) {
          const id = decodeURIComponent(url.replace('/api/audits/', '').trim());
          const record = (store.audits || []).find((a: any) => a.id === id);
          if (!record) {
            return sendJson(res, 404, { success: false, error: 'التقرير غير موجود' });
          }
          if (authUser.role !== 'admin' && String(record.owner_username || '').toLowerCase() !== authUser.username) {
            return sendJson(res, 403, { success: false, error: 'لا تملك صلاحية الوصول إلى هذا التقرير' });
          }

          if (method === 'GET') {
            let parsedData = record;
            try { parsedData = JSON.parse(record.data_json); } catch (_) {}
            return sendJson(res, 200, { success: true, data: parsedData });
          }

          if (method === 'DELETE') {
            store.audits = (store.audits || []).filter((a: any) => a.id !== id);
            saveStore(store);
            return sendJson(res, 200, { success: true, message: 'تم حذف التقرير بنجاح' });
          }
        }

        // 13. محاكي تخزين الصور المحلي (/api/upload-image مع التحقق الصارم)
        if (url === '/api/upload-image' && method === 'POST') {
          const contentTypeHeader = String(req.headers['content-type'] || '').toLowerCase();
          if (!contentTypeHeader.includes('application/json')) {
            return sendJson(res, 400, { success: false, error: 'نوع المحتوى غير مدعوم في بيئة التطوير (استخدم JSON Base64)' });
          }

          try {
            const parsed = await readJsonBody(req);
            const base64Data = String(parsed.image || '');
            if (!base64Data) {
              return sendJson(res, 400, { success: false, error: 'حقل الصورة base64 مفقود' });
            }

            const matches = base64Data.match(/^data:([A-Za-z0-9.+\-\/]+);base64,(.+)$/);
            if (!matches || matches.length !== 3) {
              return sendJson(res, 400, { success: false, error: 'صيغة Base64 Data URL غير صحيحة' });
            }

            const mimeType = matches[1].toLowerCase();
            const fileExt = ALLOWED_IMAGE_MIME_TO_EXT[mimeType];
            if (!fileExt) {
              return sendJson(res, 400, { success: false, error: 'نوع الصورة غير مدعوم (يُسمح فقط بـ JPEG وPNG وWebP وGIF)' });
            }

            const buffer = Buffer.from(matches[2], 'base64');
            if (buffer.byteLength > MAX_IMAGE_BYTES) {
              return sendJson(res, 400, { success: false, error: 'حجم الصورة يتجاوز الحد الأقصى المسموح (10MB)' });
            }

            if (!verifyImageMagicBytes(buffer, mimeType)) {
              return sendJson(res, 400, { success: false, error: 'محتوى الملف لا يطابق صيغة الصورة المحددة' });
            }

            const key = `audits/${new Date().toISOString().slice(0, 10)}/${Date.now()}_${crypto.randomUUID().slice(0, 8)}.${fileExt}`;
            const destPath = path.resolve(localR2Root, key);
            if (!destPath.startsWith(localR2Root + path.sep)) {
              return sendJson(res, 400, { success: false, error: 'مسار غير صالح' });
            }

            fs.mkdirSync(path.dirname(destPath), { recursive: true });
            fs.writeFileSync(destPath, buffer);

            return sendJson(res, 201, {
              success: true,
              key,
              url: `/api/images/${key}`,
              size: buffer.byteLength,
              mimeType,
            });
          } catch (err: any) {
            return sendJson(res, 400, { success: false, error: err.message });
          }
        }

        return sendJson(res, 404, { success: false, error: 'المسار المطلوب غير موجود' });
      });
    },
  };
}

export default defineConfig({
  plugins: [cloudflareD1ApiPlugin()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
  },
  server: {
    host: '0.0.0.0',
    port: 3000,
    allowedHosts: true,
    hmr: process.env.DISABLE_HMR !== 'true',
    watch: process.env.DISABLE_HMR === 'true' ? null : {},
  },
  preview: {
    allowedHosts: true,
  },
});
