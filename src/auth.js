/**
 * SAMX-VM Authentication & Biometric Security Engine
 * Version: 1.8.4
 * Features:
 * - Server-Verified PBKDF2 Authentication & Memory-Only Bearer Token
 * - Session Metadata Management & Role-Based Access Control (RBAC)
 * - Browser-Native WebAuthn Biometric Sensor Authentication with Server SPKI Verification
 * - Specialist Identity Lock, Offline Draft Continuation & Header Status Synchronization
 */

import {
  STORAGE_KEY_AUTH_SESSION,
  STORAGE_KEY_USERS_REGISTRY,
  STORAGE_KEY_BIOMETRIC_CRED,
  STORAGE_KEY_LAST_USER,
  currentAudit
} from './store.js';
import { loadActiveTourIDB } from './idb.js';

// التوكن السحابي يُحفظ في الذاكرة فقط ولا يُكتب أبداً في localStorage أو sessionStorage
let inMemoryAuthToken = null;
// وضع التوثيق المحلي أوفلاين (بدون أي توكن سحابي وبدون صلاحيات admin)
let isLocalOfflineDraftMode = false;
let serverUnreachableFlag = false;

const STORAGE_KEY_ACTIVE_STUB = 'samx_vm_active_stub';

function escapeHtmlAuth(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function getAuthToken() {
  return inMemoryAuthToken;
}

export function setAuthToken(token) {
  inMemoryAuthToken = token ? String(token).trim() : null;
  if (inMemoryAuthToken) {
    isLocalOfflineDraftMode = false;
  }
}

export function isOfflineDraftMode() {
  return Boolean(isLocalOfflineDraftMode && !inMemoryAuthToken);
}

export function setServerUnreachable(flag) {
  serverUnreachableFlag = Boolean(flag);
}

export function isServerUnreachable() {
  return serverUnreachableFlag;
}

export function getLocalOfflineDraftProfile() {
  return {
    username: 'local_offline',
    displayName: 'توثيق محلي (أوفلاين)',
    role: 'specialist',
    isOfflineLocalDraft: true,
    assignedBranches: ['*']
  };
}

/**
 * فحص سريع (متزامن) لوجود مسودة جولة محلية نشطة في الذاكرة أو samx_vm_active_stub
 */
export function hasLocalOfflineDraftSync() {
  try {
    if (
      currentAudit &&
      (String(currentAudit.branchName || '').trim() !== '' ||
        (Array.isArray(currentAudit.sections) && currentAudit.sections.length > 0))
    ) {
      return true;
    }
  } catch (e) {}

  if (typeof localStorage === 'undefined') return false;
  try {
    const rawStub = localStorage.getItem(STORAGE_KEY_ACTIVE_STUB);
    if (!rawStub) return false;
    const stub = JSON.parse(rawStub);
    if (!stub || typeof stub !== 'object') return false;
    return Boolean(
      String(stub.branchName || '').trim() !== '' ||
      Number(stub.sectionsCount || 0) > 0 ||
      (stub.id && String(stub.id).trim() !== '')
    );
  } catch (e) {
    return false;
  }
}

/**
 * فحص شامل لوجود مسودة جولة نشطة في IndexedDB أو samx_vm_active_stub
 */
export async function hasLocalOfflineDraft() {
  if (hasLocalOfflineDraftSync()) return true;
  if (typeof indexedDB === 'undefined') return false;
  try {
    const tour = await loadActiveTourIDB();
    if (!tour || typeof tour !== 'object') return false;
    return Boolean(
      String(tour.branchName || '').trim() !== '' ||
      (Array.isArray(tour.sections) && tour.sections.length > 0)
    );
  } catch (e) {
    return false;
  }
}

/**
 * الدخول في وضع التوثيق المحلي أوفلاين فقط (بدون أي توكن سحابي وهمي وبدون صلاحيات admin)
 */
export function enterLocalOfflineDraftMode() {
  inMemoryAuthToken = null;
  isLocalOfflineDraftMode = true;
  if (typeof sessionStorage !== 'undefined') {
    try {
      sessionStorage.removeItem(STORAGE_KEY_AUTH_SESSION);
    } catch (e) {}
  }
  return getLocalOfflineDraftProfile();
}

export function exitLocalOfflineDraftMode() {
  isLocalOfflineDraftMode = false;
}

/**
 * تنظيف كائنات المستخدمين من أي كلمات مرور مخزنة محلياً مسبقاً
 */
function stripSensitiveUserFields(u) {
  if (!u || typeof u !== 'object') return null;
  return {
    username: String(u.username || '').trim().toLowerCase(),
    displayName: String(u.displayName || u.display_name || u.username || '').trim(),
    role: u.role === 'admin' ? 'admin' : 'specialist',
    assignedBranches: Array.isArray(u.assignedBranches) ? u.assignedBranches : ['*'],
    updatedAt: u.updatedAt || null
  };
}

/**
 * الحصول على سجل المستخدمين غير الحساس المخزن محلياً (للعرض السريع فقط دون أي كلمات مرور)
 */
export function getUsersRegistry() {
  if (typeof localStorage === 'undefined') return [];
  try {
    const raw = localStorage.getItem(STORAGE_KEY_USERS_REGISTRY);
    let users = [];
    if (raw) {
      users = JSON.parse(raw);
    }
    if (!Array.isArray(users)) return [];
    let hadLegacyPassword = false;
    const sanitized = users
      .map(u => {
        if (u && typeof u === 'object' && 'password' in u) {
          hadLegacyPassword = true;
        }
        return stripSensitiveUserFields(u);
      })
      .filter(u => u && u.username);

    if (hadLegacyPassword) {
      try {
        localStorage.setItem(STORAGE_KEY_USERS_REGISTRY, JSON.stringify(sanitized));
      } catch (e) {}
    }
    return sanitized;
  } catch (e) {
    console.warn('getUsersRegistry error:', e);
    return [];
  }
}

/**
 * فحص الجلسة النشطة الحالية للمستخدم (تتطلب توكن صالح في الذاكرة)
 */
export function getActiveAuthSession() {
  if (!inMemoryAuthToken) {
    if (typeof sessionStorage !== 'undefined') {
      try {
        sessionStorage.removeItem(STORAGE_KEY_AUTH_SESSION);
      } catch (e) {}
    }
    return null;
  }
  if (typeof sessionStorage === 'undefined') return null;
  try {
    const raw = sessionStorage.getItem(STORAGE_KEY_AUTH_SESSION);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (session && session.username) {
      return session;
    }
    return null;
  } catch (e) {
    return null;
  }
}

/**
 * حفظ جلسة المستخدم النشطة
 */
export function saveActiveAuthSession(user) {
  if (!user || !user.username) return false;
  try {
    const sessionData = {
      username: String(user.username).toLowerCase(),
      role: user.role || 'specialist',
      displayName: user.displayName || user.username,
      assignedBranches: user.assignedBranches || ['*'],
      loginTime: new Date().toISOString()
    };
    sessionStorage.setItem(STORAGE_KEY_AUTH_SESSION, JSON.stringify(sessionData));
    localStorage.setItem(STORAGE_KEY_LAST_USER, JSON.stringify({
      username: sessionData.username,
      displayName: sessionData.displayName,
      role: sessionData.role
    }));
    return sessionData;
  } catch (e) {
    console.error('saveActiveAuthSession error:', e);
    return null;
  }
}

/**
 * إنهاء وقفل الجلسة (Logout / Lock)
 */
export function clearActiveAuthSession() {
  inMemoryAuthToken = null;
  isLocalOfflineDraftMode = false;
  try {
    sessionStorage.removeItem(STORAGE_KEY_AUTH_SESSION);
    sessionStorage.removeItem('samx_splash_shown');
    return true;
  } catch (e) {
    return false;
  }
}

/**
 * تفعيل الجلسة المصادق عليها وتخزين التوكن بالذاكرة وتحديث سجل العرض المحلي
 */
export function activateAuthenticatedUser(userObj, token) {
  if (!userObj || !userObj.username || !token) return null;
  setAuthToken(token);
  isLocalOfflineDraftMode = false;
  serverUnreachableFlag = false;
  const cleanUser = stripSensitiveUserFields(userObj);
  if (userObj.loginMethod) cleanUser.loginMethod = userObj.loginMethod;

  try {
    const registry = getUsersRegistry();
    const existingIdx = registry.findIndex(u => u.username === cleanUser.username);
    if (existingIdx !== -1) {
      registry[existingIdx] = cleanUser;
    } else {
      registry.push(cleanUser);
    }
    localStorage.setItem(STORAGE_KEY_USERS_REGISTRY, JSON.stringify(registry));
  } catch (e) {}

  return saveActiveAuthSession(cleanUser);
}

/**
 * التحقق من بيانات الدخول عبر الخادم حصراً (اسم المستخدم وكلمة المرور)
 */
export async function authenticateWithCredentials(usernameInput, passwordInput) {
  const cleanUsername = String(usernameInput || '').trim().toLowerCase();
  const cleanPassword = String(passwordInput || '').trim();

  if (!cleanUsername || !cleanPassword) {
    return {
      success: false,
      message: 'يرجى إدخال اسم المستخدم وكلمة المرور'
    };
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    serverUnreachableFlag = true;
    return {
      success: false,
      networkError: true,
      message: 'لا يوجد اتصال بالإنترنت حالياً؛ تعذر التحقق من بيانات الدخول عبر الخادم'
    };
  }

  try {
    const { loginCloud } = await import('./api.js');
    const cloudRes = await loginCloud(cleanUsername, cleanPassword);
    if (cloudRes && cloudRes.success && cloudRes.user && cloudRes.token) {
      serverUnreachableFlag = false;
      const session = activateAuthenticatedUser(cloudRes.user, cloudRes.token);
      if (session) {
        return { success: true, user: session };
      }
    }
    const isNetworkIssue = !cloudRes || cloudRes.status === 0 || cloudRes.networkError === true;
    if (isNetworkIssue) {
      serverUnreachableFlag = true;
    } else {
      serverUnreachableFlag = false;
    }
    return {
      success: false,
      networkError: isNetworkIssue,
      message: (cloudRes && cloudRes.error) ? cloudRes.error : 'بيانات الدخول غير صحيحة، يرجى التأكد من اسم المستخدم وكلمة المرور'
    };
  } catch (cloudErr) {
    console.warn('Cloud login attempt error:', cloudErr);
    serverUnreachableFlag = true;
    return {
      success: false,
      networkError: true,
      message: 'تعذر الاتصال بالخادم للتحقق من بيانات الدخول'
    };
  }
}

// ==================== محرك المصادقة البيومترية الحقيقية (WebAuthn Native API) ====================

/**
 * فحص دعم المتصفح والنظام لمستشعر البصمة البيومتري
 */
export function isBiometricAuthSupported() {
  return typeof window !== 'undefined' && 
         Boolean(window.PublicKeyCredential && navigator.credentials && typeof navigator.credentials.create === 'function');
}

/**
 * تحويل ArrayBuffer إلى Base64URL
 */
function bufferToBase64Url(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary)
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

/**
 * تحويل Base64URL إلى ArrayBuffer
 */
function base64UrlToBuffer(base64Url) {
  let base64 = base64Url.replace(/-/g, '+').replace(/_/g, '/');
  while (base64.length % 4) {
    base64 += '=';
  }
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes.buffer;
}

function bufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.byteLength; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * استرجاع بيانات البصمة المسجلة مسبقاً على هذا الجهاز
 */
export function getRegisteredBiometricCredential() {
  if (typeof localStorage === 'undefined') return null;
  try {
    const raw = localStorage.getItem(STORAGE_KEY_BIOMETRIC_CRED);
    if (!raw) return null;
    return JSON.parse(raw);
  } catch (e) {
    return null;
  }
}

/**
 * ربط وتفعيل بصمة هذا الجهاز وحفظ المفتاح العام SPKI في الخادم
 */
export async function registerDeviceBiometric(targetUser = null) {
  if (!isBiometricAuthSupported()) {
    return {
      success: false,
      message: 'مستشعر البصمة البيومتري غير مدعوم في هذا المتصفح أو الجهاز.'
    };
  }

  const currentUser = targetUser || getActiveAuthSession();
  if (!currentUser || !inMemoryAuthToken) {
    return {
      success: false,
      message: 'يرجى تسجيل الدخول أولاً قبل ربط البصمة بهذا الجهاز.'
    };
  }

  try {
    const challenge = new Uint8Array(32);
    window.crypto.getRandomValues(challenge);
    const userIdBytes = new TextEncoder().encode(currentUser.username);

    const credential = await navigator.credentials.create({
      publicKey: {
        challenge,
        rp: {
          name: 'SAMX-VM Security Portal',
          id: window.location.hostname || 'localhost'
        },
        user: {
          id: userIdBytes,
          name: currentUser.username,
          displayName: currentUser.displayName || currentUser.username
        },
        pubKeyCredParams: [
          { alg: -7, type: 'public-key' } // ECDSA P-256 (ES256) متوافق مع تحقق الخادم
        ],
        authenticatorSelection: {
          authenticatorAttachment: 'platform',
          userVerification: 'preferred',
          requireResidentKey: false
        },
        timeout: 60000,
        attestation: 'none'
      }
    });

    if (!credential || !credential.rawId) {
      return { success: false, message: 'لم يتم استكمال عملية التحقق من البصمة.' };
    }

    const spkiBuffer = typeof credential.response?.getPublicKey === 'function'
      ? credential.response.getPublicKey()
      : null;
    if (!spkiBuffer) {
      return { success: false, message: 'المتصفح الحالي لا يدعم استخراج المفتاح العام الآمن للبصمة.' };
    }

    const credIdBase64Url = bufferToBase64Url(credential.rawId);
    const publicKeySpki = bufferToBase64(spkiBuffer);

    const { registerWebAuthnCloud } = await import('./api.js');
    const serverReg = await registerWebAuthnCloud({
      credentialId: credIdBase64Url,
      publicKeySpki
    });

    if (!serverReg || !serverReg.success) {
      return {
        success: false,
        message: (serverReg && serverReg.error) || 'تعذر تسجيل البصمة في الخادم.'
      };
    }

    const storedCred = {
      id: credIdBase64Url,
      username: currentUser.username,
      displayName: currentUser.displayName,
      role: currentUser.role,
      assignedBranches: currentUser.assignedBranches || ['*'],
      registeredAt: new Date().toISOString()
    };

    localStorage.setItem(STORAGE_KEY_BIOMETRIC_CRED, JSON.stringify(storedCred));
    return { success: true, credential: storedCred };
  } catch (err) {
    console.warn('WebAuthn biometric registration error:', err);
    if (err.name === 'NotAllowedError') {
      return { success: false, message: 'تم إلغاء طلب مسح البصمة من قبل المستخدم.' };
    }
    return { success: false, message: 'تعذر ربط البصمة: ' + (err.message || 'خطأ غير معروف') };
  }
}

/**
 * المصادقة والدخول السريع عبر بصمة الجهاز مع تحقق تشفيري كامل على الخادم
 */
export async function authenticateWithDeviceBiometric() {
  if (!isBiometricAuthSupported()) {
    return {
      success: false,
      reason: 'unsupported',
      message: 'المتصفح لا يدعم المصادقة البيومترية.'
    };
  }

  const registered = getRegisteredBiometricCredential();
  if (!registered || !registered.id || !registered.username) {
    return {
      success: false,
      reason: 'not_enrolled',
      message: 'يرجى تسجيل الدخول بكلمة المرور أولاً لتفعيل البصمة على هذا الجهاز'
    };
  }

  try {
    const { getWebAuthnChallengeCloud, verifyWebAuthnCloud } = await import('./api.js');
    const challengeRes = await getWebAuthnChallengeCloud(registered.username, registered.id);
    if (!challengeRes || !challengeRes.success || !challengeRes.challenge || !challengeRes.challengeToken) {
      return {
        success: false,
        reason: 'challenge_failed',
        message: (challengeRes && challengeRes.error) || 'تعذر بدء تحدي البصمة من الخادم؛ يرجى الدخول بكلمة المرور'
      };
    }

    const challengeBuf = base64UrlToBuffer(challengeRes.challenge);
    const credBuffer = base64UrlToBuffer(registered.id);

    const assertion = await navigator.credentials.get({
      publicKey: {
        challenge: challengeBuf,
        allowCredentials: [{
          id: credBuffer,
          type: 'public-key',
          transports: ['internal']
        }],
        userVerification: 'preferred',
        timeout: 60000
      }
    });

    if (!assertion || !assertion.response) {
      return { success: false, message: 'تعذر التحقق من البصمة.' };
    }

    const verifyRes = await verifyWebAuthnCloud({
      username: registered.username,
      credentialId: registered.id,
      challengeToken: challengeRes.challengeToken,
      clientDataJSON: bufferToBase64Url(assertion.response.clientDataJSON),
      authenticatorData: bufferToBase64Url(assertion.response.authenticatorData),
      signature: bufferToBase64Url(assertion.response.signature)
    });

    if (verifyRes && verifyRes.success && verifyRes.user && verifyRes.token) {
      const session = activateAuthenticatedUser(
        { ...verifyRes.user, loginMethod: 'biometric' },
        verifyRes.token
      );
      if (session) {
        return { success: true, user: session };
      }
    }

    return {
      success: false,
      message: (verifyRes && verifyRes.error) || 'فشل التحقق التشفيري من البصمة على الخادم.'
    };
  } catch (err) {
    console.warn('WebAuthn biometric authentication error:', err);
    if (err.name === 'NotAllowedError') {
      return { success: false, message: 'تم إلغاء عملية مسح البصمة.' };
    }
    return { success: false, message: 'فشل التحقق من البصمة البيومترية.' };
  }
}

// ==================== تطبيق الصلاحيات وتحديث الواجهة (RBAC & UI Binding) ====================

/**
 * تطبيق قيود وصلاحيات المستخدم النشط على حقول ومكونات التدقيق
 */
export function applyUserRolePermissions(user) {
  if (!user) return;

  const specialistSelect = document.getElementById('select-specialist');
  const manageSpecialistsBtn = document.getElementById('btn-manage-specialists');
  const manageBranchesBtn = document.getElementById('btn-manage-branches');
  const specialistLockBadge = document.getElementById('specialist-locked-badge');
  const teamNavTab = document.getElementById('tab-nav-team');
  const teamMobileTab = document.getElementById('mobile-nav-team');
  const teamView = document.getElementById('view-team');
  const branchSelect = document.getElementById('select-branch');
  const archiveSpecialistFilter = document.getElementById('bulk-specialist-filter-container');

  // وضع التوثيق المحلي أوفلاين: لا يعرض لوحات المدير ولا يُنشئ توكن سحابي
  if (user.isOfflineLocalDraft) {
    if (teamNavTab) teamNavTab.style.display = 'none';
    if (teamMobileTab) teamMobileTab.style.display = 'none';
    if (teamView) teamView.classList.add('hidden');
    if (archiveSpecialistFilter) archiveSpecialistFilter.style.display = 'none';
    if (manageSpecialistsBtn) manageSpecialistsBtn.style.display = 'none';
    if (manageBranchesBtn) manageBranchesBtn.style.display = 'none';
    if (specialistLockBadge) specialistLockBadge.classList.add('hidden');

    if (specialistSelect) {
      specialistSelect.disabled = false;
      specialistSelect.title = 'وضع التوثيق المحلي أوفلاين (حفظ في IndexedDB فقط)';
      specialistSelect.classList.remove('opacity-80', 'cursor-not-allowed', 'bg-corp-900');
    }

    syncUserHeaderUI(user);
    return;
  }

  if (user.role === 'specialist') {
    // 1. إخفاء تبويب إدارة الفريق للأخصائي تماماً
    if (teamNavTab) teamNavTab.style.display = 'none';
    if (teamMobileTab) teamMobileTab.style.display = 'none';
    if (teamView) teamView.classList.add('hidden');
    if (archiveSpecialistFilter) archiveSpecialistFilter.style.display = 'none';

    // 2. قفل اسم الأخصائي لمنع انتحال صفة زميل آخر
    const specialistName = user.displayName || user.username;
    currentAudit.auditorName = specialistName;

    if (specialistSelect) {
      let optionExists = false;
      for (let i = 0; i < specialistSelect.options.length; i++) {
        if (specialistSelect.options[i].value === specialistName) {
          optionExists = true;
          break;
        }
      }
      if (!optionExists) {
        const opt = document.createElement('option');
        opt.value = specialistName;
        opt.textContent = specialistName;
        specialistSelect.appendChild(opt);
      }
      specialistSelect.value = specialistName;
      specialistSelect.disabled = true;
      specialistSelect.title = 'اسم الأخصائي مقفل تلقائياً وفقاً لحساب الدخول النشط';
      specialistSelect.classList.add('opacity-80', 'cursor-not-allowed', 'bg-corp-900');
    }

    if (manageSpecialistsBtn) manageSpecialistsBtn.style.display = 'none';
    if (manageBranchesBtn) manageBranchesBtn.style.display = 'none';
    if (specialistLockBadge) specialistLockBadge.classList.remove('hidden');

    // 3. ربط وتخصيص الفروع للأخصائي (Branch-to-Specialist Binding)
    if (branchSelect && Array.isArray(user.assignedBranches) && !user.assignedBranches.includes('*')) {
      const assigned = user.assignedBranches;
      if (assigned.length > 0) {
        branchSelect.textContent = '';
        assigned.forEach(bName => {
          const opt = document.createElement('option');
          opt.value = bName;
          opt.textContent = bName;
          if (bName === currentAudit.branchName) opt.selected = true;
          branchSelect.appendChild(opt);
        });
        if (!assigned.includes(currentAudit.branchName)) {
          currentAudit.branchName = assigned[0];
          branchSelect.value = assigned[0];
        }
      }
    }
  } else {
    // المدير الفائق (sam / admin): إظهار تبويب إدارة الفريق وكافة الصلاحيات
    if (teamNavTab) teamNavTab.style.display = 'flex';
    if (teamMobileTab) teamMobileTab.style.display = 'flex';
    if (archiveSpecialistFilter) archiveSpecialistFilter.style.display = 'block';

    if (specialistSelect) {
      specialistSelect.disabled = false;
      specialistSelect.title = '';
      specialistSelect.classList.remove('opacity-80', 'cursor-not-allowed', 'bg-corp-900');
    }
    if (manageSpecialistsBtn) manageSpecialistsBtn.style.display = 'inline-flex';
    if (manageBranchesBtn) manageBranchesBtn.style.display = 'inline-flex';
    if (specialistLockBadge) specialistLockBadge.classList.add('hidden');
  }

  syncUserHeaderUI(user);
}

/**
 * مزامنة شارة المستخدم في الشريط العلوي للشاشة
 */
export function syncUserHeaderUI(user = null) {
  const activeUser = user || getActiveAuthSession() || (isOfflineDraftMode() ? getLocalOfflineDraftProfile() : null);
  const badgeContainer = document.getElementById('header-user-badge');
  const bindBiometricBtn = document.getElementById('header-bind-biometric-btn');
  const logoutBtn = document.getElementById('header-logout-btn');

  if (!badgeContainer) return;

  if (!activeUser) {
    badgeContainer.innerHTML = '';
    badgeContainer.classList.add('hidden');
    if (bindBiometricBtn) bindBiometricBtn.classList.add('hidden');
    if (logoutBtn) logoutBtn.classList.add('hidden');
    return;
  }

  badgeContainer.classList.remove('hidden');
  if (logoutBtn) logoutBtn.classList.remove('hidden');

  if (activeUser.isOfflineLocalDraft) {
    badgeContainer.innerHTML = `
      <button type="button" onclick="openLoginForSync()" class="group flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-xs font-bold bg-amber-500/15 hover:bg-amber-500/25 border border-amber-500/40 text-amber-300 shadow-sm select-none whitespace-nowrap shrink-0 transition active:scale-95 cursor-pointer" title="وضع التوثيق المحلي أوفلاين — اضغط لتسجيل الدخول والمزامنة">
        <span class="w-2 h-2 rounded-full bg-amber-400 shrink-0"></span>
        <span class="whitespace-nowrap">أوفلاين محلي</span>
        <span class="hidden sm:inline text-[11px] text-amber-200/90 font-semibold">• دخول للمزامنة</span>
      </button>
    `;
    if (bindBiometricBtn) bindBiometricBtn.classList.add('hidden');
    return;
  }

  if (activeUser.role === 'admin') {
    badgeContainer.innerHTML = `
      <button type="button" onclick="openUserSettingsModal()" class="group flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-xl text-xs font-black bg-gradient-to-r from-amber-500/20 via-gold-500/15 to-amber-600/10 hover:from-amber-500/30 hover:to-gold-500/20 border border-gold-500/40 hover:border-gold-400 text-gold-300 shadow-sm shadow-gold-500/5 select-none whitespace-nowrap shrink-0 transition active:scale-95 cursor-pointer" title="إعدادات الحساب وجلسة مدير النظام">
        <span class="text-amber-400 shrink-0 text-sm">👑</span>
        <span class="hidden sm:inline text-gold-400 font-bold whitespace-nowrap">المدير:</span>
        <span class="text-white whitespace-nowrap font-mono">${escapeHtmlAuth(activeUser.username)}</span>
        <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0 shadow-sm shadow-emerald-400/50" title="متصل"></span>
        <span class="text-[10px] text-slate-400 group-hover:text-amber-300 transition-colors mr-0.5">⚙️</span>
      </button>
    `;
  } else {
    badgeContainer.innerHTML = `
      <button type="button" onclick="openUserSettingsModal()" class="group flex items-center gap-1.5 px-2 sm:px-2.5 py-1.5 rounded-xl text-xs font-bold bg-sky-500/15 hover:bg-sky-500/25 border border-sky-500/30 hover:border-sky-400/50 text-sky-300 shadow-sm select-none whitespace-nowrap shrink-0 transition active:scale-95 cursor-pointer" title="إعدادات الحساب وجلسة أخصائي الـ VM">
        <span class="shrink-0 text-sm">👤</span>
        <span class="hidden sm:inline text-sky-400 whitespace-nowrap">أخصائي:</span>
        <span class="text-white truncate max-w-[85px] sm:max-w-[130px] whitespace-nowrap">${escapeHtmlAuth(activeUser.displayName || activeUser.username)}</span>
        <span class="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0 shadow-sm shadow-emerald-400/50" title="متصل"></span>
        <span class="text-[10px] text-slate-400 group-hover:text-sky-300 transition-colors mr-0.5">⚙️</span>
      </button>
    `;
  }

  // فحص حالة زر ربط البصمة في الشريط العلوي (إن وجد)
  if (bindBiometricBtn) {
    const isSupported = isBiometricAuthSupported();
    const cred = getRegisteredBiometricCredential();
    const isLinkedForThisUser = cred && cred.username === activeUser.username;

    if (isSupported && !isLinkedForThisUser) {
      bindBiometricBtn.classList.remove('hidden');
      bindBiometricBtn.title = 'ربط بصمة إصبع أو وجه هذا الجهاز للدخول السريع';
    } else {
      bindBiometricBtn.classList.add('hidden');
    }
  }
}
