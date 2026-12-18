/**
 * SAMX-VM Client-Side PDF Generation Engine & Pre-Export Asset Preflight
 * Version: 1.8.5
 * Generates high-fidelity downloadable A4 Landscape PDF reports reflecting custom brand identity,
 * unified Pre-Export Asset Preflight (WebP/R2 conversion + corruption fallback), live progress overlay,
 * Cairo BiDi typography, Executive Matrix (M2), 1-page Summary, 1-page-per-Section layout,
 * shrink-wrapped adaptive image frames, and bottom-anchored compliance footer.
 */

import { jsPDF } from 'jspdf';
import html2canvas from 'html2canvas';
import {
  currentAudit,
  getBrandingSettings,
  getSectionStatuses,
  getSectionSubOptions,
  saveAuditToStorage,
  calculateReadinessScore,
  calculateCurrentWeek
} from './store.js';
import {
  showToast,
  getDynamicJustifications,
  sanitizeCorporateText,
  sanitizeSectionTitle,
  getEffectiveVisitSummary,
  formatSummaryPointHtml,
  isNegativeOrUnappliedFinding,
  formatNegativeChecklistLabel,
  analyzeSectionSemantics,
  wrapEnglishBidiHtml,
  escapeHtml,
  safeImgSrc
} from './renderers.js';
import { ALSHIAK_LOGO_BASE64 } from './logo.js';
export { parseJustificationNotes } from './renderers.js';

const A4_PDF_WIDTH_PX = 1123;
const A4_PDF_HEIGHT_PX = 794;
const EXPORT_ASSET_FETCH_TIMEOUT_MS = 12000;
const EXPORT_JPEG_QUALITY = 0.88;

// الحد الأدنى الصالح لصورة 1x1 PNG وJPEG للبيئات غير الرسومية (اختبارات Node)
const FALLBACK_1X1_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const FALLBACK_1X1_JPEG_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=';

/**
 * إتاحة إطار رسم للمتصفح حتى ينعكس تحديث شريط التقدّم الحي بسلاسة على الشاشة
 */
export function yieldToBrowserFrame() {
  if (typeof requestAnimationFrame === 'function') {
    return new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)));
  }
  return Promise.resolve();
}

/**
 * التحكم في طبقة التقدّم الحي للتصدير (#export-progress-overlay)
 */
export function showExportProgressOverlay(title = 'جارٍ تجهيز الملف التنفيذي', stage = 'جارٍ فحص وتحضير الأصول...', percent = 5) {
  if (typeof document === 'undefined') return;
  const overlay = document.getElementById('export-progress-overlay');
  if (!overlay) return;
  overlay.classList.remove('hidden');
  updateExportProgressOverlay(stage, percent, title);
}

export function updateExportProgressOverlay(stage = '', percent = null, title = null) {
  if (typeof document === 'undefined') return;
  const titleEl = document.getElementById('export-progress-title');
  const stageEl = document.getElementById('export-progress-stage');
  const barEl = document.getElementById('export-progress-bar');
  const pctEl = document.getElementById('export-progress-percent');

  if (title && titleEl) {
    titleEl.textContent = title;
  }
  if (typeof stage === 'string' && stage && stageEl) {
    stageEl.textContent = stage;
  }
  if (typeof percent === 'number' && Number.isFinite(percent)) {
    const clamped = Math.max(0, Math.min(100, Math.round(percent)));
    if (barEl) barEl.style.width = `${Math.max(4, clamped)}%`;
    if (pctEl) pctEl.textContent = `${clamped}%`;
  }
}

export function hideExportProgressOverlay() {
  if (typeof document === 'undefined') return;
  const overlay = document.getElementById('export-progress-overlay');
  if (overlay) {
    overlay.classList.add('hidden');
  }
}

/**
 * الكشف عن صيغة الصورة الحقيقية من البصمة السحرية لبيانات Base64
 */
export function detectExportBase64Mime(b64Body) {
  if (!b64Body || typeof b64Body !== 'string') return null;
  const clean = b64Body.replace(/[\r\n\s]/g, '');
  if (clean.startsWith('/9j/')) return 'image/jpeg';
  if (clean.startsWith('iVBORw0KGgo')) return 'image/png';
  if (clean.startsWith('R0lGOD')) return 'image/gif';
  if (clean.startsWith('UklGR')) return 'image/webp';
  if (clean.startsWith('Qk')) return 'image/bmp';
  if (clean.startsWith('PHN2Zy') || clean.startsWith('PD94bWw')) return 'image/svg+xml';
  return null;
}

/**
 * توحيد ترويسة image/jpg إلى image/jpeg عند التحقق
 */
export function normalizeStrictExportImageDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const trimmed = dataUrl.trim();
  const m = trimmed.match(/^data:image\/(jpeg|jpg|png);base64,([\s\S]+)$/i);
  if (!m) return null;
  const mime = m[1].toLowerCase() === 'png' ? 'image/png' : 'image/jpeg';
  const body = m[2].replace(/[\r\n\s]/g, '');
  const normalized = `data:${mime};base64,${body}`;
  return isStrictPptxImageDataUrl(normalized) ? normalized : null;
}

/**
 * تحقق صارم بأن السلسلة Data URL صالحة من نوع image/jpeg أو image/png فقط ببيانات Base64 غير فارغة ومطابقة للبصمة السحرية
 * (يرفض تماماً WebP أو SVG أو GIF أو الروابط الخام أو السلاسل التالفة)
 */
export function isStrictPptxImageDataUrl(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return false;
  const trimmed = dataUrl.trim();
  const match = trimmed.match(/^data:image\/(jpeg|png);base64,([\s\S]+)$/i);
  if (!match) return false;
  const declaredType = match[1].toLowerCase();
  const body = match[2].replace(/[\r\n\s]/g, '');
  if (body.length < 32) return false;
  if (!/^[A-Za-z0-9+/=]+$/.test(body)) return false;
  const detectedMime = detectExportBase64Mime(body);
  if (declaredType === 'jpeg' && detectedMime !== 'image/jpeg') return false;
  if (declaredType === 'png' && detectedMime !== 'image/png') return false;
  return true;
}

/**
 * توليد صورة بديلة نظيفة ومحايدة عند تعذّر تحميل صورة بعينها، لضمان عدم توقف التصدير أو تلف الملف
 */
export function createFailedImagePlaceholderDataUrl(label = 'تعذر تحميل الصورة', options = {}) {
  const format = options.format === 'png' ? 'png' : 'jpeg';
  const width = options.width || 800;
  const height = options.height || 500;

  if (typeof document === 'undefined') {
    return format === 'png' ? FALLBACK_1X1_PNG_DATA_URL : FALLBACK_1X1_JPEG_DATA_URL;
  }

  try {
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return format === 'png' ? FALLBACK_1X1_PNG_DATA_URL : FALLBACK_1X1_JPEG_DATA_URL;
    }

    // خلفية محايدة فاتحة ونظيفة
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(0, 0, width, height);

    // إطار متقطع هادئ
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 4;
    ctx.setLineDash([12, 8]);
    ctx.strokeRect(18, 18, width - 36, height - 36);
    ctx.setLineDash([]);

    // أيقونة إطار صورة محايدة في المنتصف
    const cx = width / 2;
    const cy = height / 2 - 26;
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 4;
    ctx.strokeRect(cx - 38, cy - 28, 76, 56);
    ctx.beginPath();
    ctx.moveTo(cx - 26, cy + 16);
    ctx.lineTo(cx - 8, cy - 4);
    ctx.lineTo(cx + 8, cy + 10);
    ctx.lineTo(cx + 24, cy - 8);
    ctx.lineTo(cx + 32, cy + 16);
    ctx.stroke();

    // خط مائل خفيف يدل على تعذّر التحميل
    ctx.strokeStyle = '#cbd5e1';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(cx - 44, cy - 34);
    ctx.lineTo(cx + 44, cy + 34);
    ctx.stroke();

    // النص العربي النظيف
    ctx.fillStyle = '#64748b';
    ctx.font = '700 24px "Cairo", "Tajawal", system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.direction = 'rtl';
    ctx.fillText(label || 'تعذر تحميل الصورة', cx, cy + 58);

    const out = format === 'png'
      ? canvas.toDataURL('image/png')
      : canvas.toDataURL('image/jpeg', EXPORT_JPEG_QUALITY);

    if (isStrictPptxImageDataUrl(out)) return out;
  } catch (_) {}

  return format === 'png' ? FALLBACK_1X1_PNG_DATA_URL : FALLBACK_1X1_JPEG_DATA_URL;
}

/**
 * قراءة وتحويل Blob عبر Canvas خارج الشاشة إلى JPEG (بجودة 0.88 وخلفية بيضاء) أو PNG (للشعار)
 */
async function convertBlobViaOffscreenCanvas(blob, { isLogo = false } = {}) {
  if (!blob || typeof document === 'undefined') return null;
  let bitmap = null;
  let objectUrl = null;

  try {
    const canvas = document.createElement('canvas');

    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(blob);
        if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          if (!isLogo) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx.drawImage(bitmap, 0, 0);
          const dataUrl = isLogo
            ? canvas.toDataURL('image/png')
            : canvas.toDataURL('image/jpeg', EXPORT_JPEG_QUALITY);
          if (isStrictPptxImageDataUrl(dataUrl)) {
            return { dataUrl, width: canvas.width, height: canvas.height };
          }
        }
      } catch (_) {
        // التراجع إلى مسار Image
      }
    }

    if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return null;
    }

    objectUrl = URL.createObjectURL(blob);
    return await decodeImageElementToCanvas(objectUrl, { isLogo, timeoutMs: EXPORT_ASSET_FETCH_TIMEOUT_MS, useCrossOrigin: false });
  } catch (_) {
    return null;
  } finally {
    if (bitmap && typeof bitmap.close === 'function') {
      try { bitmap.close(); } catch (_) {}
    }
    if (objectUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try { URL.revokeObjectURL(objectUrl); } catch (_) {}
    }
  }
}

/**
 * تحميل عنصر Image مع crossOrigin='anonymous' وتحويله عبر Canvas خارج الشاشة
 */
function decodeImageElementToCanvas(src, { isLogo = false, timeoutMs = EXPORT_ASSET_FETCH_TIMEOUT_MS, useCrossOrigin = true } = {}) {
  if (!src || typeof document === 'undefined' || typeof Image === 'undefined') {
    return Promise.resolve(null);
  }

  return new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    try {
      const img = new Image();
      if (useCrossOrigin && !src.startsWith('data:') && !src.startsWith('blob:')) {
        img.crossOrigin = 'anonymous';
      }
      const timer = setTimeout(() => finish(null), timeoutMs);

      img.onload = () => {
        clearTimeout(timer);
        try {
          const w = img.naturalWidth || img.width || 0;
          const h = img.naturalHeight || img.height || 0;
          if (w <= 0 || h <= 0) return finish(null);

          const canvas = document.createElement('canvas');
          canvas.width = w;
          canvas.height = h;
          const ctx = canvas.getContext('2d');
          if (!ctx) return finish(null);

          if (!isLogo) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, w, h);
          }
          ctx.drawImage(img, 0, 0, w, h);
          const dataUrl = isLogo
            ? canvas.toDataURL('image/png')
            : canvas.toDataURL('image/jpeg', EXPORT_JPEG_QUALITY);

          if (isStrictPptxImageDataUrl(dataUrl)) {
            return finish({ dataUrl, width: w, height: h });
          }
          finish(null);
        } catch (_) {
          // حماية ضد Tainted Canvas أو خطأ ترميز
          finish(null);
        }
      };

      img.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };

      img.src = src;
    } catch (_) {
      finish(null);
    }
  });
}

/**
 * جلب رابط سحابي (مثل /api/images/... في Cloudflare R2) بمهلة 12 ثانية وإعادة محاولة واحدة عند الفشل المؤقت
 * يرفض فوراً استجابات HTML/JSON (مثل صفحات الخطأ أو SPA fallback) ولا يعيد المحاولة على 404/403 الدائمة
 */
async function fetchRemoteAssetBlobWithRetry(url, { timeoutMs = EXPORT_ASSET_FETCH_TIMEOUT_MS, retries = 1 } = {}) {
  if (typeof fetch !== 'function') return { blob: null, permanentFailure: false };

  const isSameOriginRelative = url.startsWith('/') && !url.startsWith('//');
  const totalAttempts = Math.max(1, 1 + retries);

  for (let attempt = 0; attempt < totalAttempts; attempt++) {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
    try {
      const fetchOpts = isSameOriginRelative
        ? { credentials: 'same-origin', cache: 'no-store' }
        : { mode: 'cors', credentials: 'omit', cache: 'no-store' };
      if (controller) fetchOpts.signal = controller.signal;

      const resp = await fetch(url, fetchOpts);
      if (resp) {
        if (resp.status === 404 || resp.status === 403 || resp.status === 401 || resp.status === 410) {
          return { blob: null, permanentFailure: true };
        }
        if (resp.ok) {
          const contentType = (resp.headers && typeof resp.headers.get === 'function'
            ? (resp.headers.get('content-type') || '')
            : '').toLowerCase();
          if (contentType && (contentType.includes('text/html') || contentType.includes('application/json') || contentType.includes('text/plain'))) {
            return { blob: null, permanentFailure: true };
          }
          const blob = await resp.blob();
          const blobType = (blob?.type || '').toLowerCase();
          if (blobType.includes('text/html') || blobType.includes('application/json')) {
            return { blob: null, permanentFailure: true };
          }
          if (blob && blob.size >= 16) {
            return { blob, permanentFailure: false };
          }
        }
      }
    } catch (_) {
      // إعادة محاولة واحدة عند فشل الشبكة أو انتهاء المهلة المؤقت
    } finally {
      if (timer) clearTimeout(timer);
    }

    if (attempt < totalAttempts - 1) {
      await new Promise((res) => setTimeout(res, 350));
    }
  }
  return { blob: null, permanentFailure: false };
}

/**
 * التحضير الموحّد لصورة واحدة قبل التصدير (PDF أو PowerPoint):
 * - يحوّل WebP وأي صيغة غير قياسية عبر Canvas إلى JPEG (0.88 بخلفية بيضاء) لصور المعرض، وإلى PNG للشعار
 * - يجلب روابط Cloudflare R2 بمهلة 12000ms مع crossOrigin='anonymous' وإعادة محاولة واحدة
 * - يولّد صورة بديلة محايدة عند الفشل النهائي لحماية الملف من التلف
 */
export async function prepareExportImageAsset(src, options = {}) {
  const isLogo = Boolean(options.isLogo);
  const timeoutMs = options.timeoutMs || EXPORT_ASSET_FETCH_TIMEOUT_MS;
  const retries = typeof options.retries === 'number' ? options.retries : 1;
  const generatePlaceholder = options.generatePlaceholder !== false;

  if (!src || typeof src !== 'string') {
    return { ok: false, empty: true, failed: false, dataUrl: null, width: 0, height: 0 };
  }
  const trimmed = src.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed.includes('placehold.co')) {
    return { ok: false, empty: true, failed: false, dataUrl: null, width: 0, height: 0 };
  }

  // 1. مسار Data URL
  if (/^data:/i.test(trimmed)) {
    const markerIdx = trimmed.toLowerCase().indexOf('base64,');
    if (markerIdx !== -1) {
      const body = trimmed.slice(markerIdx + 7).replace(/[\r\n\s]/g, '');
      const realMime = detectExportBase64Mime(body);

      // بيئة غير متصفح (اختبارات Node): قبول JPEG/PNG الصالحة مباشرة فقط
      if (typeof document === 'undefined') {
        const targetMime = realMime === 'image/png' ? 'image/png' : (realMime === 'image/jpeg' ? 'image/jpeg' : null);
        if (targetMime) {
          const normalized = `data:${targetMime};base64,${body}`;
          if (isStrictPptxImageDataUrl(normalized)) {
            return { ok: true, empty: false, failed: false, dataUrl: normalized, width: 0, height: 0 };
          }
        }
        return {
          ok: false,
          empty: false,
          failed: true,
          dataUrl: (!isLogo && generatePlaceholder) ? createFailedImagePlaceholderDataUrl('تعذر تحميل الصورة', { format: 'jpeg' }) : null,
          width: 800,
          height: 500
        };
      }

      // في المتصفح: فك التحويل عبر Canvas لضمان عدم تسريب WebP/SVG/GIF وتوحيد الشفافية والخلفية البيضاء والتحقق من عدم تلف البايتات
      const safeDeclared = realMime ? `data:${realMime};base64,${body}` : trimmed;
      const decoded = await decodeImageElementToCanvas(safeDeclared, { isLogo, timeoutMs, useCrossOrigin: false });
      if (decoded && isStrictPptxImageDataUrl(decoded.dataUrl)) {
        // إذا كانت الصورة الأصلية JPEG سليمة بالفعل وليست شعاراً (ولا تحتاج تحويل WebP/PNG)، احتفظ بالأصل لتجنب ضغط مزدوج
        if (!isLogo && realMime === 'image/jpeg') {
          const origNormalized = `data:image/jpeg;base64,${body}`;
          if (isStrictPptxImageDataUrl(origNormalized)) {
            return { ok: true, empty: false, failed: false, dataUrl: origNormalized, width: decoded.width, height: decoded.height };
          }
        }
        if (isLogo && realMime === 'image/png') {
          const origPng = `data:image/png;base64,${body}`;
          if (isStrictPptxImageDataUrl(origPng)) {
            return { ok: true, empty: false, failed: false, dataUrl: origPng, width: decoded.width, height: decoded.height };
          }
        }
        return { ok: true, empty: false, failed: false, dataUrl: decoded.dataUrl, width: decoded.width, height: decoded.height };
      }

      // محاولة إضافية عبر fetch(dataUrl) -> Blob -> createImageBitmap (مفيدة لبعض صيغ WebP)
      if (typeof fetch === 'function') {
        try {
          const resp = await fetch(safeDeclared);
          if (resp && resp.ok) {
            const blob = await resp.blob();
            const conv = await convertBlobViaOffscreenCanvas(blob, { isLogo });
            if (conv && isStrictPptxImageDataUrl(conv.dataUrl)) {
              return { ok: true, empty: false, failed: false, dataUrl: conv.dataUrl, width: conv.width, height: conv.height };
            }
          }
        } catch (_) {}
      }

      return {
        ok: false,
        empty: false,
        failed: true,
        dataUrl: (!isLogo && generatePlaceholder) ? createFailedImagePlaceholderDataUrl('تعذر تحميل الصورة', { format: 'jpeg' }) : null,
        width: 800,
        height: 500
      };
    }
  }

  // 2. مسار الروابط السحابية (Cloudflare R2 /api/images/... أو http(s):// أو blob:)
  const cleanUrl = safeImgSrc(trimmed, '');
  if (cleanUrl && (cleanUrl.startsWith('/') || cleanUrl.startsWith('http://') || cleanUrl.startsWith('https://') || cleanUrl.startsWith('blob:'))) {
    if (typeof document !== 'undefined') {
      const fetchRes = await fetchRemoteAssetBlobWithRetry(cleanUrl, { timeoutMs, retries });
      if (fetchRes.blob) {
        const conv = await convertBlobViaOffscreenCanvas(fetchRes.blob, { isLogo });
        if (conv && isStrictPptxImageDataUrl(conv.dataUrl)) {
          return { ok: true, empty: false, failed: false, dataUrl: conv.dataUrl, width: conv.width, height: conv.height };
        }
      }

      // مسار احتياطي عبر Image + crossOrigin='anonymous' فقط إذا لم يكن الفشل دائماً (مثل 404 أو استجابة HTML)
      if (!fetchRes.permanentFailure) {
        for (let attempt = 0; attempt <= retries; attempt++) {
          const decoded = await decodeImageElementToCanvas(cleanUrl, { isLogo, timeoutMs, useCrossOrigin: true });
          if (decoded && isStrictPptxImageDataUrl(decoded.dataUrl)) {
            return { ok: true, empty: false, failed: false, dataUrl: decoded.dataUrl, width: decoded.width, height: decoded.height };
          }
          if (attempt < retries) {
            await new Promise((res) => setTimeout(res, 300));
          }
        }
      }
    }
  }

  return {
    ok: false,
    empty: false,
    failed: true,
    dataUrl: (!isLogo && generatePlaceholder) ? createFailedImagePlaceholderDataUrl('تعذر تحميل الصورة', { format: 'jpeg' }) : null,
    width: 800,
    height: 500
  };
}

/**
 * خطوة التحضير المسبق والتحقق الموحّد من جميع الصور والشعار قبل تصدير PDF أو PowerPoint
 */
export async function preflightExportAssets(auditsOrAudit, brandingInput = null, options = {}) {
  const audits = Array.isArray(auditsOrAudit) ? auditsOrAudit : [auditsOrAudit].filter(Boolean);
  const branding = brandingInput || getBrandingSettings();
  const onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;
  const generatePlaceholder = options.generatePlaceholder !== false;

  const uniqueJobs = [];
  const seenKeys = new Set();

  const rawLogoSrc = (branding?.logoData && branding.logoData !== '/assets/alshiak_logo_2x.png')
    ? branding.logoData
    : ALSHIAK_LOGO_BASE64;

  if (rawLogoSrc) {
    uniqueJobs.push({ key: `__logo__:${rawLogoSrc}`, rawSrc: rawLogoSrc, isLogo: true });
  }

  audits.forEach((aud) => {
    (aud?.sections || []).forEach((sec) => {
      const candidates = [
        sec?.beforeImg || sec?.imgBefore,
        sec?.afterImg || sec?.imgAfter
      ];
      candidates.forEach((rawSrc) => {
        if (!rawSrc || typeof rawSrc !== 'string') return;
        const trimmed = rawSrc.trim();
        if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed.includes('placehold.co')) return;
        if (!seenKeys.has(trimmed)) {
          seenKeys.add(trimmed);
          uniqueJobs.push({ key: trimmed, rawSrc: trimmed, isLogo: false });
        }
      });
    });
  });

  const totalImages = uniqueJobs.length;
  const imageMap = new Map();
  const dimsMap = new Map();
  let completed = 0;
  let failedCount = 0;
  let logoDataUrl = ALSHIAK_LOGO_BASE64;
  let logoWidth = 0;
  let logoHeight = 0;

  if (onProgress) {
    onProgress(0, totalImages);
  }

  for (const job of uniqueJobs) {
    const res = await prepareExportImageAsset(job.rawSrc, {
      isLogo: job.isLogo,
      timeoutMs: options.timeoutMs || EXPORT_ASSET_FETCH_TIMEOUT_MS,
      retries: typeof options.retries === 'number' ? options.retries : 1,
      generatePlaceholder
    });

    if (job.isLogo) {
      if (res.ok && res.dataUrl && isStrictPptxImageDataUrl(res.dataUrl)) {
        logoDataUrl = res.dataUrl;
        logoWidth = res.width || 0;
        logoHeight = res.height || 0;
      } else {
        // عند فشل الشعار المخصص نعود بأمان إلى الشعار الافتراضي الصالح
        const fallbackLogo = await prepareExportImageAsset(ALSHIAK_LOGO_BASE64, { isLogo: true, generatePlaceholder: false });
        logoDataUrl = (fallbackLogo.ok && fallbackLogo.dataUrl) ? fallbackLogo.dataUrl : ALSHIAK_LOGO_BASE64;
        logoWidth = fallbackLogo.width || 0;
        logoHeight = fallbackLogo.height || 0;
        if (job.rawSrc !== ALSHIAK_LOGO_BASE64 && res.failed) {
          failedCount++;
        }
      }
    } else {
      if (res.failed) failedCount++;
      imageMap.set(job.rawSrc, res);
      if (res.dataUrl && res.width > 0 && res.height > 0) {
        const dim = { w: res.width, h: res.height };
        dimsMap.set(res.dataUrl, dim);
        dimsMap.set(job.rawSrc, dim);
      }
    }

    completed++;
    if (onProgress) {
      onProgress(completed, totalImages);
    }
    if (completed % 2 === 0) {
      await yieldToBrowserFrame();
    }
  }

  return {
    logoDataUrl,
    logoWidth,
    logoHeight,
    imageMap,
    dimsMap,
    totalImages,
    failedCount
  };
}

/**
 * استنساخ سطحي للأقسام مع حقن الصور المحضّرة من خطوة Preflight دون تعديل الحالة الحية (currentAudit)
 */
export function applyPreflightToSections(sections = [], imageMap = null) {
  if (!Array.isArray(sections)) return [];
  return sections.map((sec) => {
    const rawBefore = sec?.beforeImg || sec?.imgBefore || null;
    const rawAfter = sec?.afterImg || sec?.imgAfter || null;
    const resolvedBefore = rawBefore && imageMap && imageMap.has(rawBefore.trim())
      ? imageMap.get(rawBefore.trim()).dataUrl
      : rawBefore;
    const resolvedAfter = rawAfter && imageMap && imageMap.has(rawAfter.trim())
      ? imageMap.get(rawAfter.trim()).dataUrl
      : rawAfter;
    return {
      ...sec,
      beforeImg: resolvedBefore,
      afterImg: resolvedAfter
    };
  });
}

/**
 * التأكد من تحميل خطوط Cairo العربية بالكامل قبل التقاط الصفحات بـ html2canvas
 */
export async function ensureCairoFontsLoaded() {
  try {
    if (typeof document !== 'undefined' && document.fonts) {
      if (typeof document.fonts.load === 'function') {
        await Promise.allSettled([
          document.fonts.load('400 12px "Cairo"'),
          document.fonts.load('600 12px "Cairo"'),
          document.fonts.load('700 12px "Cairo"'),
          document.fonts.load('800 12px "Cairo"'),
          document.fonts.load('900 12px "Cairo"')
        ]);
      }
      if (document.fonts.ready) {
        await Promise.race([
          document.fonts.ready,
          new Promise((res) => setTimeout(res, 2500))
        ]);
      }
    }
  } catch (_) {}
}

/**
 * حساب الأبعاد الدقيقة داخل الحاوية مع الحفاظ الكامل على نسبة أبعاد الصورة الطبيعية
 */
export function fitPdfContainDimensions(maxW, maxH, natW, natH) {
  if (!natW || !natH || natW <= 0 || natH <= 0) {
    return { w: Math.round(maxW), h: Math.round(maxH), known: false };
  }
  const boxRatio = maxW / maxH;
  const imgRatio = natW / natH;
  let w = maxW;
  let h = maxH;
  if (imgRatio > boxRatio) {
    w = maxW;
    h = maxW / imgRatio;
  } else {
    h = maxH;
    w = maxH * imgRatio;
  }
  return {
    w: Math.max(40, Math.round(w)),
    h: Math.max(40, Math.round(h)),
    known: true
  };
}

/**
 * أدوات مساعدة نصية محفوظة للتوافق البرمجي الخارجي (بدون تقسيم قسري للملخص أو الأقسام)
 */
export function splitLongPdfTextItem(text, maxChars = 220) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks = [];
  let rest = clean;
  while (rest.length > maxChars) {
    let splitIdx = -1;
    const minSearch = Math.max(40, Math.floor(maxChars * 0.45));
    const windowStr = rest.slice(0, maxChars + 1);
    const separators = ['\n', '، ', '؛ ', '. ', ' - ', ' '];
    for (const sep of separators) {
      const pos = windowStr.lastIndexOf(sep);
      if (pos >= minSearch) {
        splitIdx = pos + (sep === ' ' ? 0 : sep.trimEnd().length);
        break;
      }
    }
    if (splitIdx <= 0) splitIdx = maxChars;

    const head = rest.slice(0, splitIdx).trim();
    if (head) chunks.push(head);
    rest = rest.slice(splitIdx).trim();
  }
  if (rest) chunks.push(rest);
  return chunks;
}

export function expandLongPdfStringItems(items, maxCharsPerItem = 220) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const expanded = [];
  for (const raw of items) {
    const parts = splitLongPdfTextItem(raw, maxCharsPerItem);
    parts.forEach((p, idx) => {
      expanded.push(parts.length > 1 && idx > 0 ? `${p}` : p);
    });
  }
  return expanded;
}

function paginateTextItems(items, maxItemsPerPage = 10, maxCharsPerPage = 1100) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const pages = [];
  let current = [];
  let currentChars = 0;

  for (const item of items) {
    const itemLen = (typeof item === 'string' ? item.length : 80) + 60;
    if (current.length > 0 && (current.length >= maxItemsPerPage || (currentChars + itemLen) > maxCharsPerPage)) {
      pages.push(current);
      current = [];
      currentChars = 0;
    }
    current.push(item);
    currentChars += itemLen;
  }
  if (current.length > 0) pages.push(current);
  return pages;
}

export function paginatePdfStringItems(items, maxItemsPerPage = 10, maxCharsPerPage = 1100, maxCharsPerItem = 220) {
  const expanded = expandLongPdfStringItems(items, maxCharsPerItem);
  return paginateTextItems(expanded, maxItemsPerPage, maxCharsPerPage);
}

export function packPdfSectionJustifications(rawJustifications, checklist = []) {
  const cleanList = Array.isArray(rawJustifications) ? rawJustifications.slice() : [];
  return {
    expanded: cleanList,
    firstSlice: cleanList,
    remaining: [],
    contChunks: [],
    checklistCount: Array.isArray(checklist) ? checklist.length : 0
  };
}

function summarizePdfMatrixText(text, maxChars = 110) {
  const s = String(text || '').replace(/\s+/g, ' ').trim();
  if (!s || s.length <= maxChars) return s;
  const clauses = s.split(/\s*(?:•|؛|\|)\s*|\.\s+/).map(c => c.trim()).filter(Boolean);
  if (clauses.length > 1) {
    let acc = '';
    for (const cl of clauses) {
      const candidate = acc ? `${acc} • ${cl}` : cl;
      if (candidate.length <= maxChars) acc = candidate;
      else if (!acc) { acc = cl; break; }
      else break;
    }
    if (acc && acc.length <= maxChars) return acc;
  }
  const cut = s.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const safe = lastSpace > Math.floor(maxChars * 0.55) ? cut.slice(0, lastSpace) : cut;
  return `${safe.replace(/[،:\-\s•]+$/, '')}…`;
}

function getReadinessScoreStyle(scoreResult, hasSections) {
  if (!hasSections || !scoreResult || scoreResult.label === '—') {
    return { bg: '#f1f5f9', border: '#cbd5e1', color: '#475569' };
  }
  const pct = Number(scoreResult.percent || 0);
  if (pct >= 88) {
    return { bg: '#d1fae5', border: '#6ee7b7', color: '#065f46' };
  }
  if (pct >= 75) {
    return { bg: '#fef3c7', border: '#fcd34d', color: '#92400e' };
  }
  return { bg: '#ffe4e6', border: '#fda4af', color: '#9f1239' };
}

/**
 * بناء HTML ترويسة الصفحة الموحدة بمقاس A4 أفقي
 */
function renderPdfPageHeaderHtml({
  isFirstPage,
  companyName,
  companySubtitle,
  branchName,
  auditorName,
  auditDate,
  totalSections,
  officialLogo,
  secIndex,
  showReadinessScore,
  readinessResult
}) {
  const escCompanyName = wrapEnglishBidiHtml(companyName);
  const escCompanySubtitle = wrapEnglishBidiHtml(companySubtitle);
  const escBranch = wrapEnglishBidiHtml(branchName);
  const escAuditor = wrapEnglishBidiHtml(auditorName);
  const escDate = escapeHtml(auditDate);
  const safeLogo = escapeHtml(safeImgSrc(officialLogo, ALSHIAK_LOGO_BASE64));

  const scoreStyle = getReadinessScoreStyle(readinessResult, totalSections > 0);
  const scoreDisplay = totalSections === 0 ? '—' : (readinessResult?.text || `${readinessResult?.percent ?? 0}%`);

  const readinessRowHtml = (isFirstPage && showReadinessScore) ? `
    <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px; padding-top: 2px; border-top: 1px solid #e2e8f0;">
      <span style="color: #475569; font-weight: 700; white-space: nowrap;">مؤشر الجاهزية:</span>
      <strong style="color: ${scoreStyle.color}; font-weight: 900; font-size: 8.5px; background: ${scoreStyle.bg}; padding: 1px 6px; border-radius: 4px; border: 1px solid ${scoreStyle.border}; white-space: nowrap;" dir="rtl">${wrapEnglishBidiHtml(scoreDisplay)}</strong>
    </div>
  ` : '';

  const counterLabel = isFirstPage ? 'إجمالي الأقسام:' : 'القسم الموثق:';
  const counterBadge = isFirstPage
    ? `<strong style="color: #9a3412; font-weight: 900; font-size: 9px; background: #ffedd5; padding: 1px 7px; border-radius: 4px; border: 1px solid #fdba74; white-space: nowrap; font-variant-numeric: tabular-nums;">${totalSections} أقسام</strong>`
    : `<strong style="color: #854d0e; font-weight: 900; font-size: 9px; background: #fef08a; padding: 1px 7px; border-radius: 4px; border: 1px solid #facc15; white-space: nowrap; font-variant-numeric: tabular-nums;">القسم ${secIndex + 1} من ${totalSections}</strong>`;

  return `
    <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 2.5px solid #0f172a; padding-bottom: ${isFirstPage ? '8px' : '6px'}; margin-bottom: ${isFirstPage ? '8px' : '6px'}; width: 100%; flex-shrink: 0;">
      <div style="display: flex; flex-direction: column; align-items: flex-start; text-align: right; min-width: 220px; flex-shrink: 0;" dir="rtl">
        <div style="display: inline-flex; align-items: center; gap: 5px; background: #0f172a; color: #facc15; font-size: ${isFirstPage ? '9.5px' : '9px'}; font-weight: 900; padding: 2px 9px; border-radius: 9999px; border: 1.5px solid #1e293b; margin-bottom: 3px; white-space: nowrap;">
          <span style="color: #facc15;">${escCompanyName}</span>
          <span style="color: #64748b; font-weight: normal;">|</span>
          <span style="color: #cbd5e1; font-weight: 700;">تدقيق أسبوعي</span>
        </div>
        <h2 style="margin: 0; font-size: ${isFirstPage ? '17px' : '15px'}; font-weight: 900; color: #020617; letter-spacing: -0.2px; line-height: 1.2;">
          ${escBranch}
        </h2>
        <p style="margin: 1.5px 0 0 0; font-size: ${isFirstPage ? '10px' : '9px'}; color: #334155; font-weight: 700; line-height: 1.25;">
          ${escCompanySubtitle}
        </p>
        <p style="margin: 1px 0 0 0; font-size: ${isFirstPage ? '8px' : '7.5px'}; color: #64748b; font-weight: 500; letter-spacing: 0.25px; line-height: 1.15; direction: ltr; text-align: right;">
          Visual Merchandising &amp; Commercial Styling
        </p>
      </div>

      <div style="flex: 1; display: flex; align-items: center; justify-content: center; padding: 0 12px; min-width: 0;">
        <img src="${safeLogo}" alt="${escapeHtml(companyName)}" style="max-height: ${isFirstPage ? '50px' : '42px'}; max-width: 205px; width: auto; height: auto; object-fit: contain; display: block;" />
      </div>

      <div style="text-align: right; direction: rtl; font-size: 8.5px; line-height: 1.4; background: #f8fafc; padding: 5px 10px; border-radius: 9px; border: 1.5px solid #cbd5e1; min-width: 198px; flex-shrink: 0; display: flex; flex-direction: column; gap: 2.5px; box-shadow: 0 1px 2px rgba(0,0,0,0.03);">
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px;">
          <span style="color: #475569; font-weight: 700; white-space: nowrap;">اسم المعرض:</span>
          <strong style="color: #020617; font-weight: 900; font-size: 9px;">${escBranch}</strong>
        </div>
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px;">
          <span style="color: #475569; font-weight: 700; white-space: nowrap;">أخصائي الـ <bdi dir="ltr">VM</bdi>:</span>
          <strong style="color: #020617; font-weight: 900; font-size: 9px;">${escAuditor}</strong>
        </div>
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px;">
          <span style="color: #475569; font-weight: 700; white-space: nowrap;">تاريخ التدقيق:</span>
          <strong style="color: #020617; font-weight: 900; font-size: 9px; font-variant-numeric: tabular-nums;" dir="ltr">${escDate}</strong>
        </div>
        <div style="display: flex; justify-content: space-between; align-items: center; gap: 10px;">
          <span style="color: #475569; font-weight: 700; white-space: nowrap;">${counterLabel}</span>
          ${counterBadge}
        </div>
        ${readinessRowHtml}
      </div>
    </div>
  `;
}

/**
 * توليد HTML تذييل التقرير القانوني المعتمد (يوضع في أسفل آخر شريحة/صفحة تحتوي على محتوى فقط)
 */
function renderPdfComplianceFooterHtml(footerDisclaimer, showFooterCompliance) {
  if (!showFooterCompliance || !footerDisclaimer || !footerDisclaimer.trim()) return '';
  return `
    <div style="width: 100%; border-top: 1px dashed #cbd5e1; padding-top: 4px; margin-top: 4px; text-align: center; font-size: 8.5px; color: #64748b; font-weight: 600; flex-shrink: 0; direction: rtl;">
      ${wrapEnglishBidiHtml(footerDisclaimer.trim())}
    </div>
  `;
}

/**
 * بناء HTML بطاقة التوقيعات الرسمية (لصفحة التقرير الأخيرة فقط عندما يكون خيار التوقيعات مفعلاً)
 */
function renderPdfSignaturesBlockHtml({ auditorName, branchName, auditDate, compact = false }) {
  const escAuditor = wrapEnglishBidiHtml(auditorName);
  const escBranch = wrapEnglishBidiHtml(branchName);
  const escDate = escapeHtml(auditDate);
  const pad = compact ? '6px 10px' : '8px 12px';
  const boxH = compact ? '28px' : '36px';

  return `
    <div style="border: 1.5px solid #cbd5e1; border-radius: 10px; background: #ffffff; padding: ${pad}; margin-top: 5px; width: 100%; box-sizing: border-box; flex-shrink: 0;">
      <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #e2e8f0; padding-bottom: 3px; margin-bottom: 5px;">
        <div style="display: flex; align-items: center; gap: 6px; font-weight: 800; font-size: 9.5px; color: #0f172a;">
          <span style="display: inline-flex; align-items: center; justify-content: center; width: 15px; height: 15px; border-radius: 4px; background: #0f172a; color: #facc15; font-size: 8.5px;">✍</span>
          <span>محضر الاعتماد الميداني والتسليم الرسمي (<bdi dir="ltr">Official VM Sign-off</bdi>)</span>
        </div>
        <span style="font-size: 8px; color: #64748b; font-weight: 600;">معتمد ومطابق للمعايير</span>
      </div>
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px;">
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 5px 8px; display: flex; flex-direction: column; justify-content: space-between;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 2px;">
            <strong style="color: #0f172a; font-size: 9px;">إعداد واعتماد أخصائي الـ <bdi dir="ltr">VM</bdi>:</strong>
            <span style="font-size: 8px; color: #334155;">الأخصائي: <strong>${escAuditor}</strong> • <span dir="ltr">${escDate}</span></span>
          </div>
          <div style="height: ${boxH}; border: 1.5px dashed #94a3b8; border-radius: 6px; background: #ffffff; display: flex; align-items: flex-end; justify-content: space-between; padding: 3px 7px; font-size: 7.5px; color: #94a3b8;">
            <span>التوقيع الميداني / الرقمي</span>
            <span>............................</span>
          </div>
        </div>
        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 5px 8px; display: flex; flex-direction: column; justify-content: space-between;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 2px;">
            <strong style="color: #0f172a; font-size: 9px;">ملاحظات واعتماد مدير المعرض:</strong>
            <span style="font-size: 8px; color: #334155;">المعرض: <strong>${escBranch}</strong></span>
          </div>
          <div style="height: ${boxH}; border: 1.5px dashed #94a3b8; border-radius: 6px; background: #ffffff; display: flex; align-items: center; justify-content: center; padding: 3px 7px; font-size: 7.5px; color: #94a3b8; text-align: center;">
            <span>مكان الختم الرسمي لإدارة المعرض والتوقيع</span>
          </div>
        </div>
      </div>
    </div>
  `;
}

/**
 * توليد HTML صفحة الملخص التنفيذي الكاملة (صفحة واحدة فقط بدون تجزئة، مع دعم عمود واحد أو عمودين تلقائياً)
 */
function renderPdfSummaryPageContentHtml(visitSummaryPoints, {
  twoCol = false,
  fontPt = 9.8,
  gapPx = 4,
  lineHeight = 1.35
} = {}) {
  const count = visitSummaryPoints.length;
  const badgeStyle = `display: inline-flex; align-items: center; justify-content: center; min-width: 19px; width: auto; height: 17px; padding: 0 4px; border-radius: 9999px; background: #0f172a; color: #facc15; font-size: 8.5px; font-weight: 900; line-height: 1; flex-shrink: 0; margin-top: 2px; white-space: nowrap; font-variant-numeric: tabular-nums; box-sizing: border-box;`;

  const renderItem = (pt, num) => `
    <div style="display: flex; align-items: flex-start; gap: 7px; font-size: ${fontPt}px; color: #1e293b; line-height: ${lineHeight}; text-align: right; direction: rtl; padding: 1.5px 0; min-width: 0;">
      <span dir="ltr" style="${badgeStyle}">${num}</span>
      <div style="flex: 1; min-width: 0; text-align: right; direction: rtl; word-break: break-word; overflow-wrap: break-word;">${formatSummaryPointHtml(pt)}</div>
    </div>
  `;

  let bodyHtml = '';
  if (count === 0) {
    bodyHtml = `<div style="text-align: center; color: #64748b; font-size: 10.5px; padding: 18px 0;">لم يتم تدوين نقاط ملخص للزيارة الميدانية في هذا التقرير حتى الآن.</div>`;
  } else if (!twoCol) {
    bodyHtml = `
      <div style="display: flex; flex-direction: column; gap: ${gapPx}px;">
        ${visitSummaryPoints.map((pt, i) => renderItem(pt, i + 1)).join('')}
      </div>
    `;
  } else {
    const midIdx = Math.ceil(count / 2);
    const rightCol = visitSummaryPoints.slice(0, midIdx);
    const leftCol = visitSummaryPoints.slice(midIdx);
    bodyHtml = `
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 18px; align-items: start; direction: rtl;">
        <div style="display: flex; flex-direction: column; gap: ${gapPx}px; border-left: 1px solid #e2e8f0; padding-left: 12px;">
          ${rightCol.map((pt, i) => renderItem(pt, i + 1)).join('')}
        </div>
        <div style="display: flex; flex-direction: column; gap: ${gapPx}px;">
          ${leftCol.map((pt, i) => renderItem(pt, midIdx + i + 1)).join('')}
        </div>
      </div>
    `;
  }

  return `
    <div style="width: 100%; box-sizing: border-box; background: #ffffff; border: 1.5px solid #cbd5e1; border-top: 4px solid #0f172a; border-radius: 12px; padding: 12px 16px; margin: auto 0; box-shadow: 0 1px 3px rgba(0,0,0,0.03); direction: rtl;">
      <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 1.5px solid #e2e8f0; padding-bottom: 6px; margin-bottom: 8px;">
        <div style="display: flex; align-items: center; gap: 7px; font-weight: 900; font-size: 13px; color: #0f172a;">
          <span style="display: inline-flex; align-items: center; justify-content: center; width: 22px; height: 22px; border-radius: 6px; background: #0f172a; color: #facc15; font-size: 11px; font-weight: 900;">★</span>
          <span>ملخص إنجازات وتعديلات الزيارة الميدانية <bdi dir="ltr" style="font-size: 11px; color: #64748b; font-weight: 600;">(Executive Visit Summary)</bdi></span>
        </div>
        <span style="display: inline-flex; align-items: center; gap: 5px; font-size: 9.5px; color: #15803d; font-weight: 800; background: #dcfce7; border: 1px solid #86efac; padding: 2px 9px; border-radius: 9999px; white-space: nowrap; font-variant-numeric: tabular-nums;">
          <span style="display: inline-block; width: 6px; height: 6px; border-radius: 9999px; background: #16a34a; flex-shrink: 0;"></span>
          <span>${count} نقاط</span>
        </span>
      </div>
      ${bodyHtml}
    </div>
  `;
}

/**
 * توليد HTML صفحة مصفوفة التدقيق التنفيذي المزدوجة (M2) في صفحة A4 واحدة فقط
 */
export function renderPdfExecutiveMatrixPageHtml(audit, sections = [], {
  compactLevel = 0
} = {}) {
  const RESOLVED_FLAW_PREFIX_REGEX = /^(تداخل|عشوائية|تكدس|خاطئة|ازدحام|تبعثر|تراكم|فوضى|اختلاط|عدم\s+ترتيب|سوء\s+تنظيم)(?:\s|$)/i;
  const formatResolvedStrengthClause = (clause) => {
    const cleanClause = (clause || '').trim();
    if (!cleanClause) return '';
    if (/^(?:تمت\s+معالجة|تم\s+إنجاز|تمت\s+إزالة|معالجة\s+وإنهاء)/i.test(cleanClause)) {
      return cleanClause;
    }
    if (RESOLVED_FLAW_PREFIX_REGEX.test(cleanClause)) {
      return `تمت معالجة وإنهاء ملاحظة: ${cleanClause}`;
    }
    return cleanClause;
  };

  const strengthsList = [];
  const pendingList = [];

  sections.forEach((sec, idx) => {
    const sem = analyzeSectionSemantics(sec, idx);
    if (sem.executedAchievements.length > 0 && sem.nature !== 'negative') {
      const framedAchievements = sem.executedAchievements.map(formatResolvedStrengthClause).filter(Boolean);
      const achSummary = framedAchievements.join(' • ');
      const tagsLine = sem.tags.length > 0 ? sem.tags.join(' • ') : '';
      const displaySummary = achSummary || tagsLine;
      if (displaySummary) {
        const isDual = sem.nature === 'dual';
        strengthsList.push({
          num: idx + 1,
          title: sem.cleanTitle,
          standardsSummary: displaySummary,
          statusText: isDual ? 'منجز + متابعة' : 'منجز ميدانياً',
          isDual
        });
      }
    }
    if (sem.nature === 'dual' || sem.nature === 'negative') {
      pendingList.push({
        num: idx + 1,
        title: sem.cleanTitle,
        actionNotes: sem.fullPendingText || sem.primaryPending || 'متابعة المعايير اليومية والتشغيلية بالقسم',
        assignee: sem.assignee,
        dueDate: sem.dueDate || 'خلال أسبوع',
        statusLabel: sem.isAction ? 'طلب صيانة / إدارة' : 'متابعة المعرض',
        isAction: Boolean(sem.isAction)
      });
    }
  });

  const branchName = sanitizeCorporateText(audit?.branchName, 'معرض غير محدد');
  const auditDate = audit?.auditDate || new Date().toISOString().split('T')[0];
  const auditWeek = audit?.auditWeek || (typeof calculateCurrentWeek === 'function' ? calculateCurrentWeek() : '');

  const fontMap = [9.2, 8.4, 7.7, 7.0];
  const padMap = ['4.5px 6px', '3px 5px', '2px 4px', '1.5px 3.5px'];
  const fPt = fontMap[Math.min(compactLevel, fontMap.length - 1)];
  const cellPad = padMap[Math.min(compactLevel, padMap.length - 1)];
  const summarizeRows = compactLevel >= 3;

  return `
    <div style="width: 100%; display: flex; flex-direction: column; justify-content: flex-start; direction: rtl;">
      <!-- شريط الترويسة للمصفوفة M2 -->
      <div style="display: flex; align-items: center; justify-content: space-between; padding-bottom: 6px; margin-bottom: 8px; border-bottom: 2px solid #0f172a; gap: 10px;">
        <div style="display: flex; align-items: center; gap: 8px; min-width: 0;">
          <span dir="ltr" style="min-width: 32px; width: auto; height: 26px; padding: 0 6px; border-radius: 7px; background: #0f172a; color: #facc15; display: inline-flex; align-items: center; justify-content: center; font-size: 11px; font-weight: 900; border: 1px solid #f59e0b; white-space: nowrap; font-variant-numeric: tabular-nums; flex-shrink: 0;">M2</span>
          <div style="min-width: 0;">
            <div style="display: flex; align-items: center; gap: 7px; flex-wrap: wrap;">
              <h3 style="margin: 0; font-size: 13px; font-weight: 900; color: #0f172a; line-height: 1.2;">مصفوفة التدقيق التنفيذي: نقاط القوة والبنود المعلقة</h3>
              <span style="display: inline-flex; align-items: center; gap: 5px; background: #0f172a; color: #fcd34d; border: 1px solid #f59e0b; padding: 1.5px 7px; border-radius: 5px; font-size: 9px; font-weight: 700; white-space: nowrap;">
                <span style="display: inline-block; width: 5px; height: 5px; border-radius: 9999px; background: #fbbf24;"></span>
                <span>${wrapEnglishBidiHtml(branchName)}</span>
                <span style="color: #64748b;">|</span>
                <span dir="ltr" style="color: #e2e8f0; font-variant-numeric: tabular-nums;">${escapeHtml(auditDate)}</span>
                ${auditWeek ? `<span style="color: #64748b;">|</span><span style="color: #fcd34d;">${wrapEnglishBidiHtml(auditWeek)}</span>` : ''}
              </span>
            </div>
            <p style="margin: 1px 0 0 0; font-size: 8.5px; color: #64748b; font-weight: 500;">
              <bdi dir="ltr">Executive Action Matrix</bdi> • مقارنة متوازنة للإنجازات الميدانية المعتمدة وبنود المتابعة والتكليف
            </p>
          </div>
        </div>

        <div style="display: flex; align-items: center; gap: 6px; font-size: 9px; font-weight: 700; flex-shrink: 0;">
          <span style="display: inline-flex; align-items: center; gap: 4px; background: #f1f5f9; color: #1e293b; border: 1px solid #cbd5e1; padding: 3px 8px; border-radius: 6px; white-space: nowrap;">
            <span style="display: inline-block; width: 6px; height: 6px; border-radius: 9999px; background: #475569;"></span>
            <span>إجمالي الأقسام:</span>
            <strong dir="ltr" style="font-weight: 900; font-variant-numeric: tabular-nums;">${sections.length}</strong>
          </span>
          <span style="display: inline-flex; align-items: center; gap: 4px; background: #ecfdf5; color: #064e3b; border: 1px solid #6ee7b7; padding: 3px 8px; border-radius: 6px; white-space: nowrap;">
            <span style="display: inline-block; width: 6px; height: 6px; border-radius: 9999px; background: #059669;"></span>
            <span>المكتمل:</span>
            <strong dir="ltr" style="font-weight: 900; font-variant-numeric: tabular-nums;">${strengthsList.length}</strong>
          </span>
          <span style="display: inline-flex; align-items: center; gap: 4px; background: #fffbeb; color: #78350f; border: 1px solid #fcd34d; padding: 3px 8px; border-radius: 6px; white-space: nowrap;">
            <span style="display: inline-block; width: 6px; height: 6px; border-radius: 9999px; background: #f59e0b;"></span>
            <span>المعلقات:</span>
            <strong dir="ltr" style="font-weight: 900; font-variant-numeric: tabular-nums;">${pendingList.length}</strong>
          </span>
        </div>
      </div>

      <!-- الجدولان المتجاوران -->
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 10px; align-items: start; width: 100%;" dir="rtl">
        <!-- جدول نقاط القوة (يمين) -->
        <div style="border: 1.5px solid #6ee7b7; border-radius: 10px; background: #ffffff; overflow: hidden;">
          <div style="background: linear-gradient(90deg, #064e3b, #065f46, #115e59); color: #ffffff; padding: 5px 10px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #047857;">
            <span style="font-weight: 900; font-size: 10px; display: inline-flex; align-items: center; gap: 5px;">
              <span style="display: inline-block; width: 6px; height: 6px; border-radius: 9999px; background: #6ee7b7;"></span>
              <span>نقاط القوة والإنجازات الميدانية</span>
            </span>
            <span style="background: rgba(2,44,34,0.75); color: #a7f3d0; font-size: 8.5px; font-weight: 800; padding: 1px 6px; border-radius: 4px; border: 1px solid rgba(16,185,129,0.5); white-space: nowrap; font-variant-numeric: tabular-nums;">${strengthsList.length} بنود</span>
          </div>
          ${strengthsList.length === 0 ? `
            <div style="padding: 18px; text-align: center; color: #94a3b8; font-size: 10px;">لم تُسجل بنود إنجاز ميداني مكتملة حتى الآن في هذه الجولة</div>
          ` : `
            <table style="width: 100%; border-collapse: collapse; table-layout: fixed; text-align: right;">
              <thead>
                <tr style="background: #d1fae5; border-bottom: 1.5px solid #6ee7b7; color: #022c22; font-size: 8.5px; font-weight: 900;">
                  <th style="padding: ${cellPad}; text-align: center; width: 24px;">#</th>
                  <th style="padding: ${cellPad}; width: 20%;">القسم</th>
                  <th style="padding: ${cellPad}; width: 62%;">أبرز الإنجازات والمعايير</th>
                  <th style="padding: ${cellPad}; text-align: center; width: 18%;">الحالة</th>
                </tr>
              </thead>
              <tbody>
                ${strengthsList.map((item, rIdx) => {
                  const summaryTxt = summarizeRows ? summarizePdfMatrixText(item.standardsSummary, 88) : item.standardsSummary;
                  return `
                    <tr style="border-bottom: 1px solid #d1fae5; background: ${rIdx % 2 === 1 ? '#f7fefa' : '#ffffff'}; vertical-align: top;">
                      <td style="padding: ${cellPad}; text-align: center; font-weight: 800; color: #065f46; font-size: ${fPt}px; font-variant-numeric: tabular-nums;" dir="ltr">${item.num}</td>
                      <td style="padding: ${cellPad}; font-weight: 900; color: #0f172a; font-size: ${fPt}px; line-height: 1.28; word-break: break-word;">${wrapEnglishBidiHtml(item.title)}</td>
                      <td style="padding: ${cellPad}; color: #334155; font-weight: 600; font-size: ${fPt}px; line-height: 1.3; word-break: break-word;">${wrapEnglishBidiHtml(summaryTxt)}</td>
                      <td style="padding: ${cellPad}; text-align: center; vertical-align: middle;">
                        <span style="display: inline-flex; align-items: center; justify-content: center; gap: 3px; font-size: ${Math.max(7, fPt - 1)}px; font-weight: 800; padding: 1.5px 5px; border-radius: 4px; background: ${item.isDual ? '#f0fdfa' : '#ecfdf5'}; color: ${item.isDual ? '#115e59' : '#065f46'}; border: 1px solid ${item.isDual ? '#5eead4' : '#6ee7b7'}; white-space: nowrap;">
                          ${escapeHtml(item.statusText)}
                        </span>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          `}
        </div>

        <!-- جدول البنود المعلقة والمتابعة (يسار) -->
        <div style="border: 1.5px solid #fcd34d; border-radius: 10px; background: #ffffff; overflow: hidden;">
          <div style="background: linear-gradient(90deg, #0f172a, #451a03, #4c0519); color: #ffffff; padding: 5px 10px; display: flex; align-items: center; justify-content: space-between; border-bottom: 1px solid #92400e;">
            <span style="font-weight: 900; font-size: 10px; display: inline-flex; align-items: center; gap: 5px;">
              <span style="display: inline-block; width: 6px; height: 6px; border-radius: 9999px; background: #fbbf24;"></span>
              <span>البنود المعلقة وجدول التكليف والمتابعة</span>
            </span>
            <span style="background: rgba(2,6,23,0.8); color: #fcd34d; font-size: 8.5px; font-weight: 800; padding: 1px 6px; border-radius: 4px; border: 1px solid rgba(245,158,11,0.45); white-space: nowrap; font-variant-numeric: tabular-nums;">${pendingList.length} بنود</span>
          </div>
          ${pendingList.length === 0 ? `
            <div style="padding: 18px; text-align: center; color: #15803d; font-size: 10px; font-weight: 800; background: #f0fdf4;">جاهزية ميدانية كاملة 100% — لا توجد بنود معلقة أو ملاحظات تصحيحية حرجة</div>
          ` : `
            <table style="width: 100%; border-collapse: collapse; table-layout: fixed; text-align: right;">
              <thead>
                <tr style="background: #fef3c7; border-bottom: 1.5px solid #fcd34d; color: #451a03; font-size: 8.5px; font-weight: 900;">
                  <th style="padding: ${cellPad}; text-align: center; width: 24px;">#</th>
                  <th style="padding: ${cellPad}; width: 20%;">القسم</th>
                  <th style="padding: ${cellPad}; width: 60%;">الإجراء والملاحظة المطلوبة</th>
                  <th style="padding: ${cellPad}; text-align: center; width: 20%;">التكليف والموعد</th>
                </tr>
              </thead>
              <tbody>
                ${pendingList.map((item, rIdx) => {
                  const noteTxt = summarizeRows ? summarizePdfMatrixText(item.actionNotes, 94) : item.actionNotes;
                  return `
                    <tr style="border-bottom: 1px solid #fef3c7; background: ${rIdx % 2 === 1 ? '#fffcf5' : '#ffffff'}; vertical-align: top;">
                      <td style="padding: ${cellPad}; text-align: center; font-weight: 800; color: #92400e; font-size: ${fPt}px; font-variant-numeric: tabular-nums;" dir="ltr">${item.num}</td>
                      <td style="padding: ${cellPad}; font-weight: 900; color: #0f172a; font-size: ${fPt}px; line-height: 1.28; word-break: break-word;">${wrapEnglishBidiHtml(item.title)}</td>
                      <td style="padding: ${cellPad}; color: #881337; font-weight: 700; font-size: ${fPt}px; line-height: 1.3; word-break: break-word;">${wrapEnglishBidiHtml(noteTxt)}</td>
                      <td style="padding: ${cellPad}; text-align: center; vertical-align: middle;">
                        <div style="display: flex; flex-direction: column; align-items: center; gap: 1px;">
                          <span style="display: inline-flex; align-items: center; gap: 2px; font-size: ${Math.max(6.8, fPt - 1.2)}px; font-weight: 800; padding: 1px 4px; border-radius: 4px; background: ${item.isAction ? '#fef2f2' : '#fffbeb'}; color: ${item.isAction ? '#9f1239' : '#92400e'}; border: 1px solid ${item.isAction ? '#fca5a5' : '#fcd34d'}; white-space: nowrap;">
                            ${escapeHtml(item.statusLabel)}
                          </span>
                          <span style="font-size: ${Math.max(7, fPt - 1.0)}px; font-weight: 800; color: #1e293b;">${wrapEnglishBidiHtml(item.assignee)}</span>
                          <span dir="ltr" style="font-size: ${Math.max(6.8, fPt - 1.2)}px; font-weight: 600; color: #64748b; font-variant-numeric: tabular-nums;">${wrapEnglishBidiHtml(item.dueDate)}</span>
                        </div>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          `}
        </div>
      </div>
    </div>
  `;
}

/**
 * بناء إطار صورة متكيف بدقة مع النسبة الطبيعية (Shrink-wrapped بدون مساحات رمادية فارغة أو قص غير مطلوب)
 */
function renderAdaptivePdfPhotoSlot({
  src,
  dim,
  maxW,
  maxH,
  cfg,
  badgeSpec,
  emptyLabel
}) {
  const safeSrc = escapeHtml(safeImgSrc(src, ''));
  if (!safeSrc) {
    return `
      <div style="width: ${Math.round(maxW)}px; height: ${Math.min(Math.round(maxH), 165)}px; border-radius: 11px; border: 1.5px dashed #cbd5e1; background: #f8fafc; position: relative; display: flex; align-items: center; justify-content: center; color: #94a3b8; font-size: 10px; font-weight: 700;">
        ${badgeSpec ? badgeSpec.html : ''}
        <span>${escapeHtml(emptyLabel)}</span>
      </div>
    `;
  }

  const config = cfg || { aspectRatio: 'standard', scale: 100, align: 'center' };
  const scale = (typeof config.scale === 'number' ? config.scale : 100) / 100;
  const align = config.align || 'center';
  const pos = align === 'top' ? 'top center' : (align === 'bottom' ? 'bottom center' : 'center center');
  const isManualZoom = Math.abs(scale - 1) > 0.02;

  if (isManualZoom) {
    return `
      <div style="width: ${Math.round(maxW)}px; height: ${Math.round(maxH)}px; border-radius: 11px; overflow: hidden; position: relative; display: flex; align-items: center; justify-content: center; border: 1px solid rgba(15,23,42,0.12); background: #f8fafc; box-shadow: 0 3px 10px rgba(0,0,0,0.06);">
        ${badgeSpec ? badgeSpec.html : ''}
        <img src="${safeSrc}" alt="" style="width: 100%; height: 100%; object-fit: cover; object-position: ${pos}; transform: scale(${scale}); transform-origin: ${pos}; display: block;" />
      </div>
    `;
  }

  const fitted = dim ? fitPdfContainDimensions(maxW, maxH, dim.w, dim.h) : { w: maxW, h: maxH, known: false };
  const frameStyle = fitted.known
    ? `width: ${fitted.w}px; height: ${fitted.h}px; border-radius: 11px; overflow: hidden; position: relative; display: inline-flex; align-items: center; justify-content: center; border: 1px solid rgba(15,23,42,0.12); background: #f8fafc; box-shadow: 0 3px 10px rgba(0,0,0,0.06);`
    : `max-width: ${Math.round(maxW)}px; max-height: ${Math.round(maxH)}px; border-radius: 11px; overflow: hidden; position: relative; display: inline-flex; align-items: center; justify-content: center; border: 1px solid rgba(15,23,42,0.12); background: #f8fafc; box-shadow: 0 3px 10px rgba(0,0,0,0.06);`;

  const imgStyle = fitted.known
    ? `width: 100%; height: 100%; object-fit: contain; display: block;`
    : `width: auto; height: auto; max-width: ${Math.round(maxW)}px; max-height: ${Math.round(maxH)}px; object-fit: contain; display: block;`;

  return `
    <div style="${frameStyle}">
      ${badgeSpec ? badgeSpec.html : ''}
      <img src="${safeSrc}" alt="" style="${imgStyle}" />
    </div>
  `;
}

/**
 * توليد HTML بطاقة القسم الميداني الموثق كاملة (شريحة/صفحة واحدة لكل قسم — بدون أي تتمة أو قص للنصوص)
 */
export function renderPdfSectionCardHtml(sec, globalIndex, {
  hasSignatures = false,
  dimsMap = null,
  overrideImgMaxH = null,
  overrideStackedMaxH = null,
  justFontPtOverride = null,
  chipFontPtOverride = null
} = {}) {
  const layout = sec.layoutType || 'comparison';
  const isDualStacked = (layout === 'dual_panorama' && sec.panoramaOrientation === 'stacked_vertical');
  const checklistCount = (sec.checklist && sec.checklist.length) || 0;
  const secStatuses = getSectionStatuses(sec);
  const hasAction = Boolean(secStatuses.includes('store_followup') || secStatuses.includes('management_action'));
  const allJustifications = getDynamicJustifications(sec);
  const totalNotesChars = allJustifications.reduce((acc, s) => acc + String(s || '').length, 0) + (sec.checklist || []).join('').length;
  const isDenseContent = allJustifications.length >= 5 || checklistCount >= 5 || totalNotesChars >= 360 || hasAction;
  const isUltraDenseContent = allJustifications.length >= 8 || checklistCount >= 7 || totalNotesChars >= 560;

  let imgHeight;
  let stackedImgHeight;
  if (typeof overrideImgMaxH === 'number' && overrideImgMaxH > 0) {
    imgHeight = overrideImgMaxH;
    stackedImgHeight = overrideStackedMaxH || Math.round(overrideImgMaxH * 0.47);
  } else if (hasSignatures) {
    imgHeight = isUltraDenseContent ? 215 : (isDenseContent ? 265 : 320);
    stackedImgHeight = isUltraDenseContent ? 105 : (isDenseContent ? 128 : 155);
  } else {
    imgHeight = isUltraDenseContent ? 305 : (isDenseContent ? 365 : 430);
    stackedImgHeight = isUltraDenseContent ? 148 : (isDenseContent ? 176 : 210);
  }

  const justFontPt = justFontPtOverride || (isUltraDenseContent ? 8.6 : (isDenseContent ? 9.3 : 9.8));
  const chipFontPt = chipFontPtOverride || (isUltraDenseContent ? 8.0 : 8.7);

  // شارات الحالة الموحدة
  const statusBadgeHtml = secStatuses.map(st => {
    const rawSubs = getSectionSubOptions(sec, st);
    const subOptions = (st === 'resolved')
      ? rawSubs.filter(s => s !== 'معالجة كاملة 100%' && s !== 'معالجة كاملة' && !s.includes('100%'))
      : rawSubs;
    const hasSub = subOptions.length > 0;

    if (st === 'resolved') {
      const text = hasSub ? `تم المعالجة ميدانياً: ${subOptions.join('، ')}` : 'تم المعالجة ميدانياً';
      return `
        <span style="display: inline-flex; align-items: center; justify-content: center; gap: 4px; padding: 2px 9px; border-radius: 9999px; font-size: 9px; font-weight: 800; line-height: 1.2; background: #f0fdf4; color: #15803d; border: 1.5px solid #86efac; white-space: nowrap; direction: rtl;">
          <span>${wrapEnglishBidiHtml(text)}</span>
          <span style="font-size: 8px;">✅</span>
        </span>
      `;
    } else if (st === 'store_followup') {
      const text = hasSub ? `متابعة الفرع: ${subOptions.join('، ')}` : 'متابعة الفرع';
      return `
        <span style="display: inline-flex; align-items: center; justify-content: center; gap: 4px; padding: 2px 9px; border-radius: 9999px; font-size: 9px; font-weight: 800; line-height: 1.2; background: #fffbeb; color: #b45309; border: 1.5px solid #fde68a; white-space: nowrap; direction: rtl;">
          <span>${wrapEnglishBidiHtml(text)}</span>
          <span style="font-size: 8px;">⏳</span>
        </span>
      `;
    } else if (st === 'management_action') {
      const text = hasSub ? `تتطلب صيانة/إدارة: ${subOptions.join('، ')}` : 'طلب صيانة / إدارة';
      return `
        <span style="display: inline-flex; align-items: center; justify-content: center; gap: 4px; padding: 2px 9px; border-radius: 9999px; font-size: 9px; font-weight: 800; line-height: 1.2; background: #fef2f2; color: #b91c1c; border: 1.5px solid #fca5a5; white-space: nowrap; direction: rtl;">
          <span>${wrapEnglishBidiHtml(text)}</span>
          <span style="font-size: 8px;">⚠️</span>
        </span>
      `;
    }
    return '';
  }).filter(Boolean).join(' ');

  const tagsHtml = (sec.tags || []).map(t => `
    <span style="display: inline-flex; align-items: center; justify-content: center; padding: 2px 8px; border-radius: 9999px; font-size: 8.5px; font-weight: 700; line-height: 1.2; background: #f8fafc; color: #334155; border: 1px solid #cbd5e1; white-space: nowrap;">
      ${wrapEnglishBidiHtml(t)}
    </span>
  `).join(' ');

  const beforeDim = dimsMap ? dimsMap.get(sec.beforeImg) : null;
  const afterDim = dimsMap ? dimsMap.get(sec.afterImg) : null;
  const panoSrc = sec.afterImg || sec.beforeImg;
  const panoDim = dimsMap ? dimsMap.get(panoSrc) : (afterDim || beforeDim);

  const stageFullW = 1042;
  const stageHalfW = 510;

  const beforeBadge = {
    html: `<div style="position: absolute; top: 8px; right: 8px; z-index: 5; padding: 2.5px 12px; border-radius: 9999px; background: rgba(136,19,55,0.92); color: #ffffff; border: 1px solid rgba(244,63,94,0.85); font-size: 9px; font-weight: 800; line-height: 1.2; white-space: nowrap; direction: ltr;">Before</div>`
  };
  const afterBadge = {
    html: `<div style="position: absolute; top: 8px; left: 8px; z-index: 5; padding: 2.5px 12px; border-radius: 9999px; background: rgba(6,78,59,0.92); color: #ffffff; border: 1px solid rgba(16,185,129,0.85); font-size: 9px; font-weight: 800; line-height: 1.2; white-space: nowrap; direction: ltr;">After</div>`
  };

  let imagesHtml = '';
  if (layout === 'dual_panorama') {
    const customTitle = wrapEnglishBidiHtml(sec.panoramaTitle && sec.panoramaTitle.trim() ? sec.panoramaTitle.trim() : 'عرض بانورامي مزدوج (Dual Panorama View)');
    const titlePill = `<div style="position: absolute; top: 8px; left: 50%; transform: translateX(-50%); z-index: 6; display: inline-flex; align-items: center; gap: 5px; padding: 2.5px 13px; border-radius: 9999px; background: rgba(15,23,42,0.92); color: #fde68a; border: 1px solid rgba(245,158,11,0.8); font-size: 9px; font-weight: 800; white-space: nowrap; direction: rtl;">${customTitle}</div>`;
    if (isDualStacked) {
      imagesHtml = `
        <div style="display: flex; flex-direction: column; gap: 8px; width: 100%; position: relative; align-items: center; justify-content: center;">
          ${titlePill}
          ${renderAdaptivePdfPhotoSlot({ src: sec.beforeImg, dim: beforeDim, maxW: stageFullW, maxH: stackedImgHeight, cfg: sec.beforeConfig, emptyLabel: 'لا توجد صورة للعرض الأول' })}
          ${renderAdaptivePdfPhotoSlot({ src: sec.afterImg, dim: afterDim, maxW: stageFullW, maxH: stackedImgHeight, cfg: sec.afterConfig, emptyLabel: 'لا توجد صورة للعرض الثاني' })}
        </div>
      `;
    } else {
      imagesHtml = `
        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; width: 100%; position: relative; align-items: center; justify-items: center;">
          ${titlePill}
          ${renderAdaptivePdfPhotoSlot({ src: sec.beforeImg, dim: beforeDim, maxW: stageHalfW, maxH: imgHeight, cfg: sec.beforeConfig, emptyLabel: 'لا توجد صورة (1)' })}
          ${renderAdaptivePdfPhotoSlot({ src: sec.afterImg, dim: afterDim, maxW: stageHalfW, maxH: imgHeight, cfg: sec.afterConfig, emptyLabel: 'لا توجد صورة (2)' })}
        </div>
      `;
    }
  } else if (layout === 'single_panorama') {
    const customTitle = wrapEnglishBidiHtml(sec.panoramaTitle && sec.panoramaTitle.trim() ? sec.panoramaTitle.trim() : 'نظرة بانورامية شاملة (Panorama View)');
    const panoBadge = {
      html: `<div style="position: absolute; top: 8px; left: 50%; transform: translateX(-50%); z-index: 6; display: inline-flex; align-items: center; gap: 5px; padding: 2.5px 13px; border-radius: 9999px; background: rgba(15,23,42,0.92); color: #fde68a; border: 1px solid rgba(245,158,11,0.8); font-size: 9px; font-weight: 800; white-space: nowrap; direction: rtl;">${customTitle}</div>`
    };
    imagesHtml = `
      <div style="width: 100%; display: flex; align-items: center; justify-content: center;">
        ${renderAdaptivePdfPhotoSlot({ src: panoSrc, dim: panoDim, maxW: stageFullW, maxH: imgHeight, cfg: sec.afterConfig || sec.beforeConfig, badgeSpec: panoBadge, emptyLabel: 'لا توجد صورة مسجلة للبانوراما' })}
      </div>
    `;
  } else if (layout === 'stacked_panorama') {
    const customTitle = sec.panoramaTitle && sec.panoramaTitle.trim() ? wrapEnglishBidiHtml(sec.panoramaTitle.trim()) : null;
    const optionalPill = customTitle
      ? `<div style="position: absolute; top: 8px; left: 50%; transform: translateX(-50%); z-index: 6; padding: 2px 12px; border-radius: 9999px; background: rgba(15,23,42,0.92); color: #fde68a; border: 1px solid rgba(245,158,11,0.8); font-size: 8.5px; font-weight: 800; white-space: nowrap;">${customTitle}</div>`
      : '';
    imagesHtml = `
      <div style="display: flex; flex-direction: column; gap: 8px; width: 100%; position: relative; align-items: center; justify-content: center;">
        ${optionalPill}
        ${renderAdaptivePdfPhotoSlot({ src: sec.beforeImg, dim: beforeDim, maxW: stageFullW, maxH: stackedImgHeight, cfg: sec.beforeConfig, badgeSpec: beforeBadge, emptyLabel: 'لا توجد صورة سابقة مسجلة' })}
        ${renderAdaptivePdfPhotoSlot({ src: sec.afterImg, dim: afterDim, maxW: stageFullW, maxH: stackedImgHeight, cfg: sec.afterConfig, badgeSpec: afterBadge, emptyLabel: 'لا توجد صورة بعد التعديل مسجلة' })}
      </div>
    `;
  } else {
    imagesHtml = `
      <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 14px; width: 100%; position: relative; align-items: center; justify-items: center;">
        <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
          ${renderAdaptivePdfPhotoSlot({ src: sec.beforeImg, dim: beforeDim, maxW: stageHalfW, maxH: imgHeight, cfg: sec.beforeConfig, badgeSpec: beforeBadge, emptyLabel: 'لا توجد صورة سابقة مسجلة' })}
        </div>
        <div style="display: flex; align-items: center; justify-content: center; width: 100%;">
          ${renderAdaptivePdfPhotoSlot({ src: sec.afterImg, dim: afterDim, maxW: stageHalfW, maxH: imgHeight, cfg: sec.afterConfig, badgeSpec: afterBadge, emptyLabel: 'لا توجد صورة بعد التعديل مسجلة' })}
        </div>
      </div>
    `;
  }

  const cleanSecTitle = sanitizeSectionTitle(sec.title || `القسم ${globalIndex}`, globalIndex - 1);

  return `
    <div style="border: 1.5px solid #cbd5e1; border-radius: 12px; padding: 9px 14px; background: #ffffff; box-shadow: 0 1px 4px rgba(0,0,0,0.03); direction: rtl; box-sizing: border-box; width: 100%; display: flex; flex-direction: column; justify-content: space-between; gap: 6px;">
      <!-- 1. ترويسة القسم -->
      <div style="width: 100%; flex-shrink: 0;">
        <div style="display: flex; align-items: center; gap: 8px; margin-bottom: 4px; width: 100%;">
          <span dir="ltr" style="min-width: 26px; width: auto; height: 24px; padding: 0 6px; border-radius: 7px; background: #0f172a; color: #facc15; font-size: 11px; font-weight: 900; display: inline-flex; align-items: center; justify-content: center; text-align: center; line-height: 1; flex-shrink: 0; border: 1px solid #1e293b; white-space: nowrap; font-variant-numeric: tabular-nums;">
            ${globalIndex}
          </span>
          <h4 style="margin: 0; font-size: 14.5px; font-weight: 900; color: #0f172a; letter-spacing: -0.2px; line-height: 1.25;">
            ${wrapEnglishBidiHtml(cleanSecTitle)}
          </h4>
        </div>
        <div style="display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 6px; width: 100%; border-bottom: 1.5px solid #f1f5f9; padding-bottom: 5px;">
          <div style="display: flex; align-items: center; gap: 5px; flex-wrap: wrap;">
            ${statusBadgeHtml}
          </div>
          <div style="display: flex; align-items: center; gap: 4px; flex-wrap: wrap;">
            ${tagsHtml}
          </div>
        </div>
      </div>

      <!-- 2. ساحة الصور المتكيفة -->
      <div style="width: 100%; display: flex; align-items: center; justify-content: center; padding: 2px 0;">
        ${imagesHtml}
      </div>

      <!-- 3. اللوحة السفلية المدمجة: اليمين 42% (معايير + تكليف) | اليسار 58% (تفاصيل ومبررات كاملة) -->
      <div style="display: grid; grid-template-columns: 42% 58%; gap: 14px; border-top: 1.5px solid #e2e8f0; padding-top: 6px; box-sizing: border-box; width: 100%; flex-shrink: 0; line-height: 1.32;">
        <div style="display: flex; flex-direction: column; gap: 4px; min-width: 0;">
          ${checklistCount > 0 ? `
            <div>
              <div style="font-weight: 800; color: #334155; font-size: 9.5px; margin-bottom: 2.5px; display: flex; align-items: center; gap: 4px;">
                <span style="color: #ca8a04; font-weight: 900;">📋</span>
                <span>معايير وملاحظات الـ <bdi dir="ltr">VM</bdi> (${checklistCount}):</span>
              </div>
              <div style="display: flex; flex-wrap: wrap; gap: 3px;">
                ${sec.checklist.map(c => {
                  const isNeg = isNegativeOrUnappliedFinding(c, null);
                  const isResolvedSection = secStatuses.includes('resolved');
                  if (isNeg) {
                    return `
                      <span style="display: inline-flex; align-items: center; gap: 4px; background: #fff1f2; color: #9f1239; border: 1px solid #fecdd3; padding: 1.5px 6px; border-radius: 5px; font-size: ${chipFontPt}px; font-weight: 700; white-space: normal; word-break: break-word; max-width: 100%;">
                        <span style="display: inline-block; width: 5px; height: 5px; border-radius: 9999px; background: #e11d48; flex-shrink: 0;"></span>
                        <span>${wrapEnglishBidiHtml(formatNegativeChecklistLabel(c))}</span>
                      </span>
                    `;
                  }
                  if (!isResolvedSection) {
                    return `
                      <span style="display: inline-flex; align-items: center; gap: 3px; background: #f8fafc; color: #334155; border: 1px solid #cbd5e1; padding: 1.5px 6px; border-radius: 5px; font-size: ${chipFontPt}px; font-weight: 700; white-space: normal; word-break: break-word; max-width: 100%;">
                        <span>📋 معيار فحص: ${wrapEnglishBidiHtml(c)}</span>
                      </span>
                    `;
                  }
                  return `
                    <span style="display: inline-flex; align-items: center; gap: 3px; background: #fefce8; color: #713f12; border: 1px solid #fde047; padding: 1.5px 6px; border-radius: 5px; font-size: ${chipFontPt}px; font-weight: 700; white-space: normal; word-break: break-word; max-width: 100%;">
                      <span style="color: #ca8a04; font-weight: 900;">✓</span>
                      <span>معيار مؤكد: ${wrapEnglishBidiHtml(c)}</span>
                    </span>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}

          ${hasAction ? `
            <div style="background: ${secStatuses.includes('management_action') ? '#fef2f2' : '#fffbeb'}; border: 1.5px solid ${secStatuses.includes('management_action') ? '#fca5a5' : '#fde68a'}; border-radius: 7px; padding: 4px 8px; font-size: 9.5px; color: ${secStatuses.includes('management_action') ? '#991b1b' : '#92400e'};">
              <div style="font-weight: 800; margin-bottom: 1.5px;">
                ${secStatuses.includes('management_action') && secStatuses.includes('store_followup')
                  ? '⚠️ تكليف متابعة موجه لإدارة المعرض وطلب صيانة/إدارة'
                  : (secStatuses.includes('management_action') ? '🚨 طلب إجراء صيانة وتدخل إداري عاجل' : '⚠️ تكليف متابعة موجه لإدارة المعرض')
                }
              </div>
              <div style="display: flex; justify-content: space-between; gap: 8px; font-size: 9px;">
                <span>المسؤول: <strong style="text-decoration: underline;">${wrapEnglishBidiHtml(sec.actionAssignee || 'مدير المعرض')}</strong></span>
                <span>تاريخ الإنجاز: <strong dir="ltr" style="text-decoration: underline; font-variant-numeric: tabular-nums;">${wrapEnglishBidiHtml(sec.actionDueDate || 'خلال أسبوع')}</strong></span>
              </div>
            </div>
          ` : ''}
        </div>

        <div style="min-width: 0;">
          <div style="display: flex; align-items: center; gap: 5px; font-weight: 800; font-size: 9.5px; color: #0f172a; margin-bottom: 3.5px; border-bottom: 1px solid #e2e8f0; padding-bottom: 2px;">
            <span style="display: inline-flex; align-items: center; justify-content: center; width: 14px; height: 14px; border-radius: 3px; background: #0f172a; color: #facc15; font-size: 8px; line-height: 1;">📋</span>
            <span>تفاصيل ومبررات التعديل الميداني:</span>
          </div>
          <div style="display: flex; flex-direction: column; gap: 2.5px;">
            ${allJustifications.length === 0 ? `
              <span style="font-size: 9px; color: #94a3b8; font-style: italic;">لا توجد ملاحظات تفصيلية مدونة لهذا القسم.</span>
            ` : allJustifications.map(item => `
              <div style="display: flex; align-items: flex-start; gap: 6px; font-size: ${justFontPt}px; color: #1e293b; line-height: 1.3; text-align: right; direction: rtl; min-width: 0;">
                <span style="display: inline-flex; align-items: center; justify-content: center; width: 13px; height: 13px; border-radius: 9999px; background: #0f172a; color: #facc15; font-size: 7px; font-weight: 900; line-height: 1; flex-shrink: 0; margin-top: 1px;">
                  ✔
                </span>
                <span style="flex: 1; min-width: 0; font-weight: 600; word-break: break-word; overflow-wrap: break-word;">${wrapEnglishBidiHtml(item)}</span>
              </div>
            `).join('')}
          </div>
        </div>
      </div>
    </div>
  `;
}

/**
 * تصدير التقرير التنفيذي كملف PDF رقمي جاهز للتحميل أو المشاركة الأصلية عبر returnBlob
 * (صفحة ملخص واحدة + M2 واحدة + صفحة واحدة لكل قسم)
 */
export async function exportAuditToPdf(options = {}) {
  const returnBlob = Boolean(options && options.returnBlob);
  const sections = currentAudit.sections || [];
  if (sections.length === 0) {
    showToast('⚠️ لا توجد أقسام مسجلة في هذا التقرير لتصديرها كـ PDF!', 'error');
    return null;
  }

  const btn = returnBlob
    ? document.getElementById('btn-share-pdf')
    : document.getElementById('btn-export-pdf');
  const originalHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>${returnBlob ? 'جارٍ تجهيز المشاركة...' : 'جارٍ تجهيز PDF...'}</span>`;
    if (window.lucide && typeof lucide.createIcons === 'function') {
      try { lucide.createIcons(); } catch (e) {}
    }
  }

  let renderRoot = null;

  try {
    showExportProgressOverlay(
      returnBlob ? 'تجهيز التقرير للمشاركة (PDF)' : 'تصدير التقرير التنفيذي (PDF)',
      'جارٍ التحقق من تحميل الخطوط العربية...',
      4
    );
    await yieldToBrowserFrame();
    await ensureCairoFontsLoaded();

    const branding = getBrandingSettings();
    const companyName = branding.companyName || 'SAMX-VM';
    const companySubtitle = branding.companySubtitle || 'العرض المرئي والتنسيق التجاري';
    const footerDisclaimer = (branding.footerDisclaimer && branding.footerDisclaimer.trim()) || 'تقرير تدقيق معتمد صادر من منصة العرض المرئي الميداني SAMX-VM • سري وخاص بإدارة المعارض';
    const showFooterCompliance = branding.showFooterCompliance !== false && footerDisclaimer.length > 0;

    const showReadinessEl = document.getElementById('toggle-readiness-score');
    const showReadinessScore = showReadinessEl
      ? showReadinessEl.checked
      : (typeof localStorage === 'undefined' || localStorage.getItem('samx_show_readiness_score') !== 'false');

    const showMatrixEl = document.getElementById('toggle-matrix-page');
    const showMatrixPage = showMatrixEl
      ? showMatrixEl.checked
      : (typeof localStorage === 'undefined' || localStorage.getItem('samx_show_matrix_page') !== 'false');

    const toggleSigEl = document.getElementById('toggleSignatures') || document.getElementById('toggle-print-footer');
    const showSignatures = toggleSigEl ? Boolean(toggleSigEl.checked) : true;

    const cleanBranch = sanitizeCorporateText(currentAudit.branchName, 'فرع المعرض العام');
    const cleanAuditor = sanitizeCorporateText(currentAudit.auditorName, 'أخصائي العرض المرئي');
    const cleanDate = currentAudit.auditDate || new Date().toISOString().split('T')[0];
    const totalSections = sections.length;
    const readinessResult = calculateReadinessScore(currentAudit);

    const liveSummaryInput = document.getElementById('report-visit-summary-input');
    if (liveSummaryInput && liveSummaryInput.value && liveSummaryInput.value.trim()) {
      currentAudit.visitSummary = liveSummaryInput.value.trim();
      saveAuditToStorage();
    }
    const visitSummaryPoints = getEffectiveVisitSummary(currentAudit);

    // التحضير المسبق الموحّد للصور والشعار (تحويل WebP/R2 + الحماية ضد التلف)
    const preflight = await preflightExportAssets(currentAudit, branding, {
      onProgress: (done, total) => {
        const pct = total > 0 ? 6 + Math.round((done / total) * 29) : 35;
        updateExportProgressOverlay(
          total > 0 ? `جارٍ تجهيز الصور (${done}/${total})...` : 'جارٍ إعداد هيكل الصفحات...',
          pct
        );
      }
    });

    const officialLogo = preflight.logoDataUrl || ALSHIAK_LOGO_BASE64;
    const resolvedSections = applyPreflightToSections(sections, preflight.imageMap);
    const dimsMap = preflight.dimsMap;

    // بناء جدول الصفحات الصارم: الصفحة 1 ملخص + الصفحة 2 مصفوفة M2 (إن فُعّلت) + صفحة واحدة لكل قسم
    const pageDescriptors = [{ type: 'summary' }];
    if (showMatrixPage) {
      pageDescriptors.push({ type: 'matrix' });
    }
    resolvedSections.forEach((sec, secIdx) => {
      pageDescriptors.push({ type: 'section', sec, secIndex: secIdx });
    });

    const totalPages = pageDescriptors.length;
    updateExportProgressOverlay(`جارٍ تجهيز ${totalPages} صفحات للالتقاط...`, 36);
    await yieldToBrowserFrame();

    renderRoot = document.createElement('div');
    renderRoot.id = 'single-pdf-render-root';
    renderRoot.setAttribute('dir', 'rtl');
    renderRoot.style.cssText = `
      position: fixed;
      left: -12000px;
      top: 0;
      width: ${A4_PDF_WIDTH_PX}px;
      min-width: ${A4_PDF_WIDTH_PX}px;
      max-width: ${A4_PDF_WIDTH_PX}px;
      transform: none !important;
      zoom: 1 !important;
      background: #ffffff !important;
      color: #0f172a !important;
      color-scheme: light !important;
      direction: rtl;
      font-family: 'Cairo', 'Tajawal', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      z-index: -1;
      pointer-events: none;
    `;
    document.body.appendChild(renderRoot);

    for (let p = 0; p < totalPages; p++) {
      const desc = pageDescriptors[p];
      const isFirstPage = (p === 0);
      const isLastPage = (p === totalPages - 1);

      const pageEl = document.createElement('div');
      pageEl.className = 'single-pdf-page';
      pageEl.setAttribute('dir', 'rtl');
      pageEl.style.cssText = `
        width: ${A4_PDF_WIDTH_PX}px;
        height: ${A4_PDF_HEIGHT_PX}px;
        min-width: ${A4_PDF_WIDTH_PX}px;
        max-width: ${A4_PDF_WIDTH_PX}px;
        box-sizing: border-box;
        padding: 14px 22px;
        background: #ffffff !important;
        color: #0f172a !important;
        direction: rtl;
        transform: none !important;
        zoom: 1 !important;
        display: flex;
        flex-direction: column;
        justify-content: space-between;
        align-items: stretch;
        position: relative;
        overflow: hidden;
      `;
      renderRoot.appendChild(pageEl);

      const headerHtml = desc.type === 'matrix'
        ? ''
        : renderPdfPageHeaderHtml({
            isFirstPage,
            companyName,
            companySubtitle,
            branchName: cleanBranch,
            auditorName: cleanAuditor,
            auditDate: cleanDate,
            totalSections,
            officialLogo,
            secIndex: typeof desc.secIndex === 'number' ? desc.secIndex : 0,
            showReadinessScore,
            readinessResult
          });

      const complianceHtml = isLastPage
        ? renderPdfComplianceFooterHtml(footerDisclaimer, showFooterCompliance)
        : '';

      const pageFooterBarHtml = `
        <div style="width: 100%; flex-shrink: 0; border-top: 1px solid #e2e8f0; padding-top: 5px; margin-top: 4px;">
          <div style="display: flex; align-items: center; justify-content: space-between; font-size: 9px; color: #94a3b8; width: 100%;">
            <span>${wrapEnglishBidiHtml(companyName)} • تقرير تدقيق العرض المرئي والتنسيق التجاري</span>
            <span dir="ltr" style="font-variant-numeric: tabular-nums;">صفحة ${p + 1} من ${totalPages}</span>
          </div>
          ${complianceHtml}
        </div>
      `;

      const assemblePageHtml = (bodyHtml, signHtml = '') => {
        pageEl.innerHTML = `
          ${headerHtml}
          <div style="flex: 1; display: flex; flex-direction: column; justify-content: center; align-items: stretch; width: 100%; min-height: 0; gap: 6px;">
            ${bodyHtml}
            ${signHtml}
          </div>
          ${pageFooterBarHtml}
        `;
      };

      if (desc.type === 'summary') {
        const sigBlock = (isLastPage && showSignatures)
          ? renderPdfSignaturesBlockHtml({ auditorName: cleanAuditor, branchName: cleanBranch, auditDate: cleanDate, compact: true })
          : '';
        const presets = [
          { twoCol: false, fontPt: 9.8, gapPx: 4, lineHeight: 1.35 },
          { twoCol: false, fontPt: 9.1, gapPx: 2.5, lineHeight: 1.28 },
          { twoCol: true, fontPt: 9.2, gapPx: 4, lineHeight: 1.32 },
          { twoCol: true, fontPt: 8.4, gapPx: 2.5, lineHeight: 1.26 },
          { twoCol: true, fontPt: 7.7, gapPx: 2, lineHeight: 1.22 }
        ];
        for (const preset of presets) {
          assemblePageHtml(renderPdfSummaryPageContentHtml(visitSummaryPoints, preset), sigBlock);
          if (pageEl.scrollHeight <= A4_PDF_HEIGHT_PX) break;
        }
      } else if (desc.type === 'matrix') {
        const sigBlock = (isLastPage && showSignatures)
          ? renderPdfSignaturesBlockHtml({ auditorName: cleanAuditor, branchName: cleanBranch, auditDate: cleanDate, compact: true })
          : '';
        for (let level = 0; level <= 3; level++) {
          assemblePageHtml(renderPdfExecutiveMatrixPageHtml(currentAudit, resolvedSections, { compactLevel: level }), sigBlock);
          if (pageEl.scrollHeight <= A4_PDF_HEIGHT_PX) break;
        }
      } else {
        const sigIncluded = Boolean(isLastPage && showSignatures);
        const sigBlock = sigIncluded
          ? renderPdfSignaturesBlockHtml({ auditorName: cleanAuditor, branchName: cleanBranch, auditDate: cleanDate, compact: true })
          : '';

        const presets = sigIncluded
          ? [
              { imgH: 315, stackedH: 152, justFontPt: 9.6, chipFontPt: 8.5 },
              { imgH: 265, stackedH: 126, justFontPt: 9.0, chipFontPt: 8.1 },
              { imgH: 215, stackedH: 102, justFontPt: 8.4, chipFontPt: 7.7 },
              { imgH: 175, stackedH: 82, justFontPt: 7.9, chipFontPt: 7.3 },
              { imgH: 145, stackedH: 68, justFontPt: 7.4, chipFontPt: 7.0 }
            ]
          : [
              { imgH: 430, stackedH: 210, justFontPt: 9.8, chipFontPt: 8.7 },
              { imgH: 365, stackedH: 176, justFontPt: 9.3, chipFontPt: 8.3 },
              { imgH: 305, stackedH: 146, justFontPt: 8.7, chipFontPt: 7.9 },
              { imgH: 255, stackedH: 120, justFontPt: 8.1, chipFontPt: 7.5 },
              { imgH: 210, stackedH: 98, justFontPt: 7.5, chipFontPt: 7.1 }
            ];

        for (const preset of presets) {
          const cardHtml = renderPdfSectionCardHtml(desc.sec, desc.secIndex + 1, {
            hasSignatures: sigIncluded,
            dimsMap,
            overrideImgMaxH: preset.imgH,
            overrideStackedMaxH: preset.stackedH,
            justFontPtOverride: preset.justFontPt,
            chipFontPtOverride: preset.chipFontPt
          });
          assemblePageHtml(cardHtml, sigBlock);
          if (pageEl.scrollHeight <= A4_PDF_HEIGHT_PX) break;
        }
      }
    }

    const renderedPages = renderRoot.querySelectorAll('.single-pdf-page');
    const pdf = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: 'a4'
    });

    const pdfPageWidth = 297;
    const pdfPageHeight = 210;

    for (let i = 0; i < renderedPages.length; i++) {
      const pageNode = renderedPages[i];
      const pagePct = 38 + Math.round(((i + 1) / renderedPages.length) * 54);
      updateExportProgressOverlay(`جارٍ تصدير الصفحة ${i + 1} من ${renderedPages.length}...`, pagePct);
      await yieldToBrowserFrame();

      const canvas = await html2canvas(pageNode, {
        scale: 2,
        useCORS: true,
        allowTaint: false,
        backgroundColor: '#ffffff',
        width: A4_PDF_WIDTH_PX,
        height: A4_PDF_HEIGHT_PX,
        windowWidth: A4_PDF_WIDTH_PX,
        windowHeight: A4_PDF_HEIGHT_PX,
        scrollX: 0,
        scrollY: 0,
        logging: false
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.94);
      pdf.addImage(imgData, 'JPEG', 0, 0, pdfPageWidth, pdfPageHeight, undefined, 'FAST');

      if (i < renderedPages.length - 1) {
        pdf.addPage();
      }
    }

    updateExportProgressOverlay('جارٍ حفظ الملف...', 97);
    await yieldToBrowserFrame();

    const cleanCompany = (companyName || 'SAMX_VM').replace(/[\\/:*?"<>|]/g, '_').trim();
    const fileBranch = (cleanBranch || 'Store').replace(/[\\/:*?"<>|]/g, '_').trim();
    const fileDate = (cleanDate || '').replace(/[\\/:*?"<>|]/g, '_').trim();
    const fileName = `تقرير_تدقيق_${cleanCompany}_${fileBranch}_${fileDate}.pdf`;

    if (preflight.failedCount > 0) {
      showToast(`⚠️ تعذر تحميل ${preflight.failedCount} صورة أثناء التجهيز وتم استبدالها ببطاقة بديلة آمنة`, 'warning');
    }

    if (returnBlob) {
      const blob = pdf.output('blob');
      updateExportProgressOverlay('تم تجهيز ملف PDF بنجاح', 100);
      return {
        blob,
        fileName,
        failedCount: preflight.failedCount,
        pageCount: renderedPages.length
      };
    }

    pdf.save(fileName);
    updateExportProgressOverlay('تم حفظ ملف PDF بنجاح', 100);
    showToast(`✅ تم تحميل تقرير الـ PDF بنجاح: ${fileName}`, 'success');
    return {
      fileName,
      failedCount: preflight.failedCount,
      pageCount: renderedPages.length
    };
  } catch (err) {
    console.error('exportAuditToPdf error:', err);
    showToast('حدث خطأ أثناء معالجة PDF، يمكنك استخدام زر "طباعة" المباشر.', 'error');
    return null;
  } finally {
    hideExportProgressOverlay();
    if (renderRoot && renderRoot.parentNode) {
      renderRoot.parentNode.removeChild(renderRoot);
    }
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalHtml;
      if (window.lucide && typeof lucide.createIcons === 'function') {
        try { lucide.createIcons(); } catch (e) {}
      }
    }
  }
}

/**
 * محرك تصدير تقرير الدورة الشهرية الشامل المجمع (Bulk Monthly Audit Cycle PDF Engine)
 * صفحة واحدة لكل قسم بدون أي صفحات تتمة منفصلة، مع معايرة الارتفاع وخط Cairo وإطارات صور متكيفة
 */
export async function exportBulkMonthlyAuditPdf(selectedAuditIds = null) {
  let targetIds = selectedAuditIds;
  if (!Array.isArray(targetIds) || targetIds.length === 0) {
    const checkedBoxes = document.querySelectorAll('.bulk-audit-checkbox:checked');
    targetIds = Array.from(checkedBoxes).map(cb => cb.dataset.id).filter(Boolean);
  }

  if (targetIds.length === 0) {
    showToast('⚠️ يرجى تحديد تقرير تدقيق واحد على الأقل للتصدير المجمع', 'error');
    return;
  }

  const allAudits = typeof window.getArchivedAudits === 'function' ? window.getArchivedAudits() : [];
  const selectedAudits = allAudits.filter(a => targetIds.includes(a.id));

  if (selectedAudits.length === 0) {
    showToast('⚠️ لم يتم العثور على بيانات للجولات المحددة في التخزين المحلي', 'error');
    return;
  }

  selectedAudits.sort((a, b) => new Date(a.auditDate || 0) - new Date(b.auditDate || 0));

  const btn = document.getElementById('btn-export-bulk-pdf');
  const originalBtnHtml = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = `<i data-lucide="loader-2" class="w-4 h-4 animate-spin"></i><span>جارٍ تجهيز التقرير الشهري المجمع (${selectedAudits.length} جولات)...</span>`;
  }

  let renderRoot = null;

  try {
    showExportProgressOverlay(
      `تصدير التقرير الشهري المجمع (${selectedAudits.length} جولات)`,
      'جارٍ التحقق من تحميل الخطوط العربية...',
      4
    );
    await yieldToBrowserFrame();
    await ensureCairoFontsLoaded();

    const branding = getBrandingSettings();
    const companyName = branding.companyName || 'SAMX-VM';
    const companySubtitle = branding.companySubtitle || 'العرض المرئي والتنسيق التجاري';
    const footerDisclaimer = (branding.footerDisclaimer && branding.footerDisclaimer.trim()) || '';
    const showFooterCompliance = branding.showFooterCompliance !== false && footerDisclaimer.length > 0;

    let totalSections = 0;
    let totalPhotos = 0;
    let resolvedCount = 0;
    let followupCount = 0;
    let actionCount = 0;
    const branchesSet = new Set();

    selectedAudits.forEach(aud => {
      if (aud.branchName) branchesSet.add(aud.branchName);
      (aud.sections || []).forEach(sec => {
        totalSections++;
        if (sec.beforeImg || sec.imgBefore) totalPhotos++;
        if (sec.afterImg || sec.imgAfter) totalPhotos++;
        const secStatuses = getSectionStatuses(sec);
        if (secStatuses.includes('store_followup')) followupCount++;
        if (secStatuses.includes('management_action')) actionCount++;
        if (secStatuses.length === 1 && secStatuses[0] === 'resolved') resolvedCount++;
      });
    });

    const preflight = await preflightExportAssets(selectedAudits, branding, {
      onProgress: (done, total) => {
        const pct = total > 0 ? 6 + Math.round((done / total) * 32) : 38;
        updateExportProgressOverlay(
          total > 0 ? `جارٍ تجهيز الصور (${done}/${total})...` : 'جارٍ إعداد صفحات التقرير المجمع...',
          pct
        );
      }
    });
    const dimsMap = preflight.dimsMap;

    const complianceRate = totalSections > 0 ? Math.round((resolvedCount / totalSections) * 100) : 100;
    const earliestDate = selectedAudits[0].auditDate || '';
    const latestDate = selectedAudits[selectedAudits.length - 1].auditDate || '';
    const periodTitle = selectedAudits.length === 1
      ? `تقرير تدقيق • ${selectedAudits[0].branchName}`
      : `دورة تدقيق شهري متكاملة (${earliestDate} إلى ${latestDate})`;
    const escCompanyName = wrapEnglishBidiHtml(companyName);
    const escCompanySubtitle = wrapEnglishBidiHtml(companySubtitle);
    const escPeriodTitle = wrapEnglishBidiHtml(periodTitle);
    const escBranchesSummary = wrapEnglishBidiHtml(Array.from(branchesSet).slice(0, 4).join('، '));
    const safeBulkLogo = escapeHtml(safeImgSrc(preflight.logoDataUrl, ALSHIAK_LOGO_BASE64));

    renderRoot = document.createElement('div');
    renderRoot.id = 'bulk-monthly-pdf-render-root';
    renderRoot.setAttribute('dir', 'rtl');
    renderRoot.style.cssText = `
      position: fixed;
      left: -12000px;
      top: 0;
      width: ${A4_PDF_WIDTH_PX}px;
      min-width: ${A4_PDF_WIDTH_PX}px;
      max-width: ${A4_PDF_WIDTH_PX}px;
      transform: none !important;
      zoom: 1 !important;
      background: #ffffff !important;
      color: #0f172a !important;
      color-scheme: light !important;
      direction: rtl;
      font-family: 'Cairo', 'Tajawal', system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      z-index: -1;
      pointer-events: none;
    `;
    document.body.appendChild(renderRoot);

    const coverPage = document.createElement('div');
    coverPage.className = 'bulk-pdf-page';
    coverPage.style.cssText = `
      width: ${A4_PDF_WIDTH_PX}px;
      height: ${A4_PDF_HEIGHT_PX}px;
      box-sizing: border-box;
      padding: 20px 30px;
      background: #ffffff;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    `;

    coverPage.innerHTML = `
      <div>
        <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 3px solid #0f172a; padding-bottom: 14px; margin-bottom: 20px; width: 100%;">
          <div style="display: flex; align-items: center; gap: 12px; min-width: 220px; flex-shrink: 0;">
            <div style="width: 44px; height: 44px; border-radius: 12px; background: #0f172a; color: #facc15; border: 1.5px solid #eab308; display: flex; align-items: center; justify-content: center; font-weight: 900; font-size: 16px; flex-shrink: 0;">
              <span>SX</span>
            </div>
            <div style="text-align: right;">
              <h1 style="margin: 0; font-size: 18px; font-weight: 900; color: #0f172a;">${escCompanyName}</h1>
              <p style="margin: 2px 0 0 0; font-size: 10px; color: #334155; font-weight: 700;">${escCompanySubtitle}</p>
              <p style="margin: 1px 0 0 0; font-size: 8px; color: #64748b; font-weight: 500; direction: ltr; text-align: right;">Visual Merchandising &amp; Commercial Styling</p>
            </div>
          </div>
          <div style="flex: 1; display: flex; align-items: center; justify-content: center; padding: 0 16px; min-width: 0;">
            <img src="${safeBulkLogo}" alt="${escapeHtml(companyName)}" style="max-height: 50px; max-width: 220px; width: auto; height: auto; object-fit: contain; display: block;" />
          </div>
          <div style="text-align: right; font-size: 10px; background: #f8fafc; padding: 8px 13px; border-radius: 10px; border: 1.5px solid #cbd5e1; min-width: 140px; flex-shrink: 0;">
            <div style="color: #64748b; font-weight: 600;">تاريخ التصدير:</div>
            <div dir="ltr" style="font-weight: 900; color: #0f172a; font-variant-numeric: tabular-nums;">${new Date().toISOString().split('T')[0]}</div>
            <div style="color: #b45309; font-weight: bold; margin-top: 2px;">دورة معتمدة ✅</div>
          </div>
        </div>

        <div style="background: linear-gradient(135deg, #0f172a 0%, #1e293b 100%); border-radius: 16px; padding: 20px 24px; color: #ffffff; margin-bottom: 20px; border: 1px solid #334155;">
          <div style="display: flex; align-items: center; justify-content: space-between; margin-bottom: 8px;">
            <span style="background: #eab308; color: #0f172a; font-size: 10.5px; font-weight: 900; padding: 3px 10px; border-radius: 9999px;">
              دورة تدقيق ميدانية شهرية شاملة
            </span>
            <span style="color: #94a3b8; font-size: 11px;">${selectedAudits.length} جولات ميدانية متكاملة</span>
          </div>
          <h2 style="margin: 0 0 6px 0; font-size: 22px; font-weight: 900; color: #ffffff;">
            تقرير دورة العرض المرئي الشهرية (<bdi dir="ltr">Monthly VM Cycle Dossier</bdi>)
          </h2>
          <p style="margin: 0; font-size: 11.5px; color: #cbd5e1;">
            ${escPeriodTitle} • يشمل المعارض: ${escBranchesSummary}${branchesSet.size > 4 ? ' وغيرها...' : ''}
          </p>
        </div>

        <div style="display: grid; grid-template-columns: repeat(4, 1fr); gap: 12px; margin-bottom: 20px;">
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-top: 3px solid #f59e0b; border-radius: 12px; padding: 11px 14px;">
            <div style="font-size: 10px; color: #64748b; font-weight: 600;">الجولات المنفذة</div>
            <div dir="ltr" style="font-size: 21px; font-weight: 900; color: #0f172a; margin-top: 3px; font-variant-numeric: tabular-nums;">${selectedAudits.length}</div>
            <div style="font-size: 9.5px; color: #b45309; font-weight: bold; margin-top: 2px;">${branchesSet.size} معارض تجزئة</div>
          </div>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-top: 3px solid #38bdf8; border-radius: 12px; padding: 11px 14px;">
            <div style="font-size: 10px; color: #64748b; font-weight: 600;">الأقسام الموثقة</div>
            <div dir="ltr" style="font-size: 21px; font-weight: 900; color: #0f172a; margin-top: 3px; font-variant-numeric: tabular-nums;">${totalSections}</div>
            <div style="font-size: 9.5px; color: #0284c7; font-weight: bold; margin-top: 2px;">${totalPhotos} صورة قبل وبعد</div>
          </div>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-top: 3px solid #10b981; border-radius: 12px; padding: 11px 14px;">
            <div style="font-size: 10px; color: #64748b; font-weight: 600;">المعالجة الفورية</div>
            <div dir="ltr" style="font-size: 21px; font-weight: 900; color: #166534; margin-top: 3px; font-variant-numeric: tabular-nums;">${resolvedCount}</div>
            <div style="font-size: 9.5px; color: #16a34a; font-weight: bold; margin-top: 2px;">نسبة الامتثال: <bdi dir="ltr">${complianceRate}%</bdi></div>
          </div>
          <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-top: 3px solid #ef4444; border-radius: 12px; padding: 11px 14px;">
            <div style="font-size: 10px; color: #64748b; font-weight: 600;">متابعة وصيانة</div>
            <div dir="ltr" style="font-size: 21px; font-weight: 900; color: #991b1b; margin-top: 3px; font-variant-numeric: tabular-nums;">${followupCount + actionCount}</div>
            <div style="font-size: 9.5px; color: #dc2626; font-weight: bold; margin-top: 2px;">${followupCount} متابعة • ${actionCount} صيانة</div>
          </div>
        </div>

        <div style="margin-bottom: 16px;">
          <h3 style="margin: 0 0 8px 0; font-size: 12.5px; font-weight: 800; color: #0f172a;">
            📋 سجل جولات التدقيق الميداني المعتمدة بالدورة:
          </h3>
          <table style="width: 100%; border-collapse: collapse; font-size: 10.5px; text-align: right;">
            <thead>
              <tr style="background: #f1f5f9; border-bottom: 2px solid #cbd5e1; color: #334155;">
                <th style="padding: 7px 9px; font-weight: 800;">#</th>
                <th style="padding: 7px 9px; font-weight: 800;">المعرض / الفرع</th>
                <th style="padding: 7px 9px; font-weight: 800;">التاريخ</th>
                <th style="padding: 7px 9px; font-weight: 800;">أخصائي الـ <bdi dir="ltr">VM</bdi></th>
                <th style="padding: 7px 9px; font-weight: 800;">الأقسام</th>
                <th style="padding: 7px 9px; font-weight: 800;">حالة التنسيق</th>
              </tr>
            </thead>
            <tbody>
              ${selectedAudits.slice(0, 7).map((aud, i) => {
                const sCount = (aud.sections || []).length;
                const rCount = (aud.sections || []).filter(s => {
                  const st = getSectionStatuses(s);
                  return st.length === 1 && st[0] === 'resolved';
                }).length;
                const fCount = sCount - rCount;
                return `
                  <tr style="border-bottom: 1px solid #e2e8f0; background: ${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
                    <td dir="ltr" style="padding: 7px 9px; font-weight: bold; color: #64748b; font-variant-numeric: tabular-nums;">${i + 1}</td>
                    <td style="padding: 7px 9px; font-weight: 800; color: #0f172a;">${wrapEnglishBidiHtml(aud.branchName || 'معرض غير محدد')}</td>
                    <td dir="ltr" style="padding: 7px 9px; color: #475569; font-variant-numeric: tabular-nums;">${escapeHtml(aud.auditDate || '-')}</td>
                    <td style="padding: 7px 9px; color: #0284c7; font-weight: 600;">${wrapEnglishBidiHtml(aud.auditorName || '-')}</td>
                    <td style="padding: 7px 9px; font-weight: bold;">${sCount} أقسام</td>
                    <td style="padding: 7px 9px;">
                      <span style="display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 9px; font-weight: bold; background: ${fCount === 0 ? '#dcfce7' : '#fef3c7'}; color: ${fCount === 0 ? '#166534' : '#92400e'}; border: 1px solid ${fCount === 0 ? '#86efac' : '#fde68a'};">
                        ${fCount === 0 ? 'مكتمل ومعتمد ✅' : `${fCount} متابعة ⏳`}
                      </span>
                    </td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>

        <div style="background: #fef9c3; border: 1px solid #facc15; border-radius: 12px; padding: 10px 15px; font-size: 10.5px; line-height: 1.55; color: #713f12;">
          <strong style="display: block; margin-bottom: 2px; font-size: 11px; color: #854d0e;">💡 التوجيهات الميدانية العامة للدورة:</strong>
          تم إنجاز التعديلات الميدانية للجولات المسجلة أعلاه وفق معايير العلامة التجارية وقصص الألوان المعتمدة. يُلزم مدراء المعارض المعنيين بمتابعة المهام المفتوحة واستكمال النواقص خلال المدد المحددة.
        </div>
      </div>

      <div style="border-top: 1px solid #e2e8f0; padding-top: 8px; display: flex; align-items: center; justify-content: space-between; font-size: 9.5px; color: #94a3b8;">
        <span>${escCompanyName} • تقرير الدورة الشهرية الشامل</span>
        <span>صفحة 1</span>
      </div>
    `;
    renderRoot.appendChild(coverPage);

    let pageNumber = 2;

    if (selectedAudits.length > 7) {
      const remainingAudits = selectedAudits.slice(7);
      const extraChunks = paginateTextItems(remainingAudits, 10, 99999);
      extraChunks.forEach((chunk, cIdx) => {
        const tablePage = document.createElement('div');
        tablePage.className = 'bulk-pdf-page';
        tablePage.style.cssText = `
          width: ${A4_PDF_WIDTH_PX}px;
          height: ${A4_PDF_HEIGHT_PX}px;
          box-sizing: border-box;
          padding: 20px 30px;
          background: #ffffff;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
        `;
        const startRow = 7 + cIdx * 10;
        tablePage.innerHTML = `
          <div>
            <h3 style="margin: 0 0 12px 0; font-size: 15px; font-weight: 900; color: #0f172a; border-bottom: 2px solid #0f172a; padding-bottom: 8px;">
              📋 تتمة سجل جولات التدقيق الميداني بالدورة:
            </h3>
            <table style="width: 100%; border-collapse: collapse; font-size: 11px; text-align: right;">
              <thead>
                <tr style="background: #f1f5f9; border-bottom: 2px solid #cbd5e1; color: #334155;">
                  <th style="padding: 8px 10px; font-weight: 800;">#</th>
                  <th style="padding: 8px 10px; font-weight: 800;">المعرض / الفرع</th>
                  <th style="padding: 8px 10px; font-weight: 800;">التاريخ</th>
                  <th style="padding: 8px 10px; font-weight: 800;">أخصائي الـ <bdi dir="ltr">VM</bdi></th>
                  <th style="padding: 8px 10px; font-weight: 800;">الأقسام</th>
                  <th style="padding: 8px 10px; font-weight: 800;">حالة التنسيق</th>
                </tr>
              </thead>
              <tbody>
                ${chunk.map((aud, i) => {
                  const sCount = (aud.sections || []).length;
                  const rCount = (aud.sections || []).filter(s => {
                    const st = getSectionStatuses(s);
                    return st.length === 1 && st[0] === 'resolved';
                  }).length;
                  const fCount = sCount - rCount;
                  return `
                    <tr style="border-bottom: 1px solid #e2e8f0; background: ${i % 2 === 0 ? '#ffffff' : '#f8fafc'};">
                      <td dir="ltr" style="padding: 8px 10px; font-weight: bold; color: #64748b; font-variant-numeric: tabular-nums;">${startRow + i + 1}</td>
                      <td style="padding: 8px 10px; font-weight: 800; color: #0f172a;">${wrapEnglishBidiHtml(aud.branchName || 'معرض غير محدد')}</td>
                      <td dir="ltr" style="padding: 8px 10px; color: #475569; font-variant-numeric: tabular-nums;">${escapeHtml(aud.auditDate || '-')}</td>
                      <td style="padding: 8px 10px; color: #0284c7; font-weight: 600;">${wrapEnglishBidiHtml(aud.auditorName || '-')}</td>
                      <td style="padding: 8px 10px; font-weight: bold;">${sCount} أقسام</td>
                      <td style="padding: 8px 10px;">
                        <span style="display: inline-block; padding: 2px 6px; border-radius: 4px; font-size: 9.5px; font-weight: bold; background: ${fCount === 0 ? '#dcfce7' : '#fef3c7'}; color: ${fCount === 0 ? '#166534' : '#92400e'}; border: 1px solid ${fCount === 0 ? '#86efac' : '#fde68a'};">
                          ${fCount === 0 ? 'مكتمل ومعتمد ✅' : `${fCount} متابعة ⏳`}
                        </span>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
          <div style="border-top: 1px solid #e2e8f0; padding-top: 10px; display: flex; align-items: center; justify-content: space-between; font-size: 10px; color: #94a3b8;">
            <span>${escCompanyName} • تقرير الدورة الشهرية الشامل</span>
            <span>صفحة ${pageNumber++}</span>
          </div>
        `;
        renderRoot.appendChild(tablePage);
      });
    }

    for (let audIdx = 0; audIdx < selectedAudits.length; audIdx++) {
      const aud = selectedAudits[audIdx];
      const sections = applyPreflightToSections(aud.sections || [], preflight.imageMap);
      if (sections.length === 0) continue;

      const audBranch = sanitizeCorporateText(aud.branchName, 'معرض تجزئة معتمد');
      const audSpecialist = sanitizeCorporateText(aud.auditorName, 'أخصائي العرض المرئي');
      const audDate = aud.auditDate || '-';
      const escAudBranch = wrapEnglishBidiHtml(audBranch);
      const escAudSpecialist = wrapEnglishBidiHtml(audSpecialist);
      const escAudDate = escapeHtml(audDate);

      for (let sIdx = 0; sIdx < sections.length; sIdx++) {
        const sec = sections[sIdx];
        const sectionPage = document.createElement('div');
        sectionPage.className = 'bulk-pdf-page';
        sectionPage.style.cssText = `
          width: ${A4_PDF_WIDTH_PX}px;
          height: ${A4_PDF_HEIGHT_PX}px;
          box-sizing: border-box;
          padding: 14px 22px;
          background: #ffffff;
          display: flex;
          flex-direction: column;
          justify-content: space-between;
          align-items: stretch;
          position: relative;
          overflow: hidden;
        `;
        renderRoot.appendChild(sectionPage);

        const thisPageNo = pageNumber++;
        const presets = [
          { imgH: 420, stackedH: 205, justFontPt: 9.8, chipFontPt: 8.7 },
          { imgH: 355, stackedH: 170, justFontPt: 9.2, chipFontPt: 8.2 },
          { imgH: 295, stackedH: 140, justFontPt: 8.6, chipFontPt: 7.8 },
          { imgH: 245, stackedH: 115, justFontPt: 8.0, chipFontPt: 7.4 },
          { imgH: 195, stackedH: 92, justFontPt: 7.4, chipFontPt: 7.0 }
        ];

        for (const preset of presets) {
          const cardHtml = renderPdfSectionCardHtml(sec, sIdx + 1, {
            hasSignatures: false,
            dimsMap,
            overrideImgMaxH: preset.imgH,
            overrideStackedMaxH: preset.stackedH,
            justFontPtOverride: preset.justFontPt,
            chipFontPtOverride: preset.chipFontPt
          });
          sectionPage.innerHTML = `
            <div style="display: flex; align-items: center; justify-content: space-between; border-bottom: 2.5px solid #0f172a; padding-bottom: 7px; margin-bottom: 7px; width: 100%; flex-shrink: 0;">
              <div style="display: flex; align-items: center; gap: 10px;">
                <span style="background: #0f172a; color: #facc15; font-size: 10px; font-weight: 900; padding: 3px 8px; border-radius: 6px; white-space: nowrap;">
                  الجولة #${audIdx + 1}
                </span>
                <div>
                  <h2 style="margin: 0; font-size: 14.5px; font-weight: 900; color: #0f172a;">${escAudBranch}</h2>
                  <div style="font-size: 9px; color: #64748b; margin-top: 1px; font-weight: 600;">
                    التاريخ: <strong dir="ltr">${escAudDate}</strong>  |  الأخصائي: <strong>${escAudSpecialist}</strong>
                  </div>
                </div>
              </div>
              <div style="text-align: left; font-size: 9px; font-weight: 800; color: #854d0e; background: #fef08a; border: 1px solid #facc15; padding: 2.5px 9px; border-radius: 6px; white-space: nowrap;">
                القسم ${sIdx + 1} من ${sections.length}
              </div>
            </div>
            <div style="flex: 1; display: flex; flex-direction: column; justify-content: center; align-items: stretch; width: 100%; min-height: 0;">
              ${cardHtml}
            </div>
            <div style="border-top: 1px solid #e2e8f0; padding-top: 5px; margin-top: 4px; display: flex; align-items: center; justify-content: space-between; font-size: 9.5px; color: #94a3b8; width: 100%; flex-shrink: 0;">
              <span>${escAudBranch}</span>
              <span>صفحة ${thisPageNo}</span>
            </div>
          `;
          if (sectionPage.scrollHeight <= A4_PDF_HEIGHT_PX) break;
        }
      }
    }

    const finalPage = document.createElement('div');
    finalPage.className = 'bulk-pdf-page';
    finalPage.style.cssText = `
      width: ${A4_PDF_WIDTH_PX}px;
      height: ${A4_PDF_HEIGHT_PX}px;
      box-sizing: border-box;
      padding: 20px 32px;
      background: #ffffff;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
    `;

    const bulkComplianceHtml = renderPdfComplianceFooterHtml(footerDisclaimer, showFooterCompliance);

    finalPage.innerHTML = `
      <div>
        <div style="border-bottom: 3px solid #0f172a; padding-bottom: 14px; margin-bottom: 22px;">
          <h2 style="margin: 0; font-size: 20px; font-weight: 900; color: #0f172a;">
            الاعتمادات الختامية والتوصيات الشهرية (<bdi dir="ltr">Monthly Sign-off</bdi>)
          </h2>
          <p style="margin: 4px 0 0 0; font-size: 11.5px; color: #64748b;">
            خاتمة الدورة الشهرية لتقارير العرض المرئي والتنسيق التجاري
          </p>
        </div>

        <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 14px; padding: 18px; margin-bottom: 22px;">
          <h4 style="margin: 0 0 10px 0; font-size: 13px; font-weight: 800; color: #0f172a;">
            📊 خلاصة الحوكمة ومتابعة الأداء الشهري:
          </h4>
          <ul style="margin: 0; padding-right: 20px; font-size: 11.5px; color: #334155; line-height: 1.8;">
            <li>تم توثيق ما مجموعه <strong>${totalSections} قسماً</strong> ميدانياً عبر <strong>${selectedAudits.length} جولات تدقيق</strong> شملت <strong>${branchesSet.size} معارض</strong>.</li>
            <li>حققت الدورة نسبة معالجة فورية للملاحظات بلغت <strong dir="ltr">${complianceRate}%</strong> بمجموع <strong>${resolvedCount} قسماً</strong> تم تصحيحه وفق المعايير المعتمدة.</li>
            <li>يتبقى <strong>${followupCount} مهام متابعة</strong> تتطلب إشراف مدراء المعارض، و<strong>${actionCount} طلبات صيانة</strong> تحت متابعة الفريق الهندسي.</li>
            <li>يُعتمد هذا الملف كمرجع رسمي لتقييم معايير الـ <bdi dir="ltr">VM</bdi> بالمعارض للدورة المنتهية.</li>
          </ul>
        </div>

        <div style="display: grid; grid-template-columns: 1fr 1fr; gap: 20px; margin-bottom: 20px;">
          <div style="background: #ffffff; border: 1.5px solid #cbd5e1; border-radius: 12px; padding: 16px; display: flex; flex-direction: column; justify-content: space-between;">
            <div>
              <div style="font-weight: 800; font-size: 12px; color: #0f172a; margin-bottom: 2px;">العرض المرئي والتنسيق التجاري</div>
              <div dir="ltr" style="font-size: 10px; color: #64748b; margin-bottom: 10px; text-align: right;">Head of Visual Merchandising</div>
              <div style="font-size: 11px; color: #334155; margin-bottom: 8px;">الاسم: <strong>فريق إشراف الـ <bdi dir="ltr">VM</bdi> المركزي</strong></div>
            </div>
            <div style="height: 50px; border: 1.5px dashed #94a3b8; border-radius: 8px; background: #f8fafc; display: flex; align-items: flex-end; justify-content: space-between; padding: 6px 10px; font-size: 9.5px; color: #64748b;">
              <span>الاعتماد والتوقيع الرسمي</span>
              <span>................................................</span>
            </div>
          </div>

          <div style="background: #ffffff; border: 1.5px solid #cbd5e1; border-radius: 12px; padding: 16px; display: flex; flex-direction: column; justify-content: space-between;">
            <div>
              <div style="font-weight: 800; font-size: 12px; color: #0f172a; margin-bottom: 2px;">إدارة العمليات وتشغيل المعارض</div>
              <div dir="ltr" style="font-size: 10px; color: #64748b; margin-bottom: 10px; text-align: right;">Retail Operations Director</div>
              <div style="font-size: 11px; color: #334155; margin-bottom: 8px;">الاسم: <strong>إدارة تشغيل قطاع التجزئة</strong></div>
            </div>
            <div style="height: 50px; border: 1.5px dashed #94a3b8; border-radius: 8px; background: #f8fafc; display: flex; align-items: center; justify-content: center; padding: 6px 10px; font-size: 9.5px; color: #64748b; text-align: center;">
              <span>مكان الختم الرسمي لإدارة العمليات والتشغيل</span>
            </div>
          </div>
        </div>
      </div>

      <div style="width: 100%; border-top: 1px solid #e2e8f0; padding-top: 8px;">
        <div style="display: flex; align-items: center; justify-content: space-between; font-size: 10px; color: #94a3b8;">
          <span>${escCompanyName} • ختام تقرير الدورة الشهرية</span>
          <span>صفحة ${pageNumber}</span>
        </div>
        ${bulkComplianceHtml}
      </div>
    `;
    renderRoot.appendChild(finalPage);

    const pages = renderRoot.querySelectorAll('.bulk-pdf-page');
    const pdf = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: 'a4'
    });

    const pdfPageWidth = 297;
    const pdfPageHeight = 210;

    for (let i = 0; i < pages.length; i++) {
      const pageEl = pages[i];
      const pct = 40 + Math.round(((i + 1) / pages.length) * 54);
      updateExportProgressOverlay(`جارٍ تصدير الصفحة ${i + 1} من ${pages.length}...`, pct);
      await yieldToBrowserFrame();

      const canvas = await html2canvas(pageEl, {
        scale: 2,
        useCORS: true,
        allowTaint: false,
        backgroundColor: '#ffffff',
        width: A4_PDF_WIDTH_PX,
        height: A4_PDF_HEIGHT_PX,
        windowWidth: A4_PDF_WIDTH_PX,
        windowHeight: A4_PDF_HEIGHT_PX,
        scrollX: 0,
        scrollY: 0,
        logging: false
      });

      const imgData = canvas.toDataURL('image/jpeg', 0.94);
      pdf.addImage(imgData, 'JPEG', 0, 0, pdfPageWidth, pdfPageHeight, undefined, 'FAST');

      if (i < pages.length - 1) {
        pdf.addPage();
      }
    }

    updateExportProgressOverlay('جارٍ حفظ الملف...', 97);
    await yieldToBrowserFrame();

    const cleanCompany = (companyName || 'SAMX_VM').replace(/[\\/:*?"<>|]/g, '_').trim();
    const cleanPeriod = (periodTitle || 'الدورة_الشهرية').replace(/[\\/:*?"<>|]/g, '_').slice(0, 30).trim();
    const fileName = `تقرير_الدورة_الشهرية_المجمعة_${cleanCompany}_${cleanPeriod}.pdf`;

    if (preflight.failedCount > 0) {
      showToast(`⚠️ تعذر تحميل ${preflight.failedCount} صورة وتم استبدالها ببطاقة بديلة آمنة`, 'warning');
    }

    pdf.save(fileName);
    updateExportProgressOverlay('تم حفظ التقرير الشهري المجمع بنجاح', 100);
    showToast(`🎉 تم تحميل تقرير الدورة الشهرية المجمع بنجاح: ${fileName}`, 'success');
  } catch (err) {
    console.error('exportBulkMonthlyAuditPdf error:', err);
    showToast(`حدث خطأ أثناء تصدير التقرير الشهري المجمع: ${err.message}`, 'error');
  } finally {
    hideExportProgressOverlay();
    if (renderRoot && renderRoot.parentNode) {
      renderRoot.parentNode.removeChild(renderRoot);
    }
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = originalBtnHtml;
      if (window.lucide && typeof window.lucide.createIcons === 'function') {
        try { window.lucide.createIcons(); } catch (e) {}
      }
    }
  }
}

/**
 * تصدير ملفات التدقيق المحددة بصيغة JSON مجمعة
 */
export function exportBulkSelectedJson(selectedAuditIds = null) {
  let targetIds = selectedAuditIds;
  if (!Array.isArray(targetIds) || targetIds.length === 0) {
    const checkedBoxes = document.querySelectorAll('.bulk-audit-checkbox:checked');
    targetIds = Array.from(checkedBoxes).map(cb => cb.dataset.id).filter(Boolean);
  }

  if (targetIds.length === 0) {
    showToast('⚠️ يرجى تحديد تقرير تدقيق واحد على الأقل لتصدير ملفات JSON', 'error');
    return;
  }

  const allAudits = typeof window.getArchivedAudits === 'function' ? window.getArchivedAudits() : [];
  const selectedAudits = allAudits.filter(a => targetIds.includes(a.id));

  const bundle = {
    exportedAt: new Date().toISOString(),
    system: 'SAMX-VM Core',
    exportType: 'Monthly Audit Cycle JSON Bundle',
    count: selectedAudits.length,
    audits: selectedAudits
  };

  const dataStr = 'data:text/json;charset=utf-8,' + encodeURIComponent(JSON.stringify(bundle, null, 2));
  const anchor = document.createElement('a');
  anchor.setAttribute('href', dataStr);
  anchor.setAttribute('download', `حزمة_تقارير_الدورة_الشهرية_SAMX_VM_${new Date().toISOString().split('T')[0]}.json`);
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();

  showToast(`✅ تم تصدير ${selectedAudits.length} ملفات تدقيق مجمعة بصيغة JSON`, 'success');
}

if (typeof window !== 'undefined') {
  window.exportAuditToPdf = exportAuditToPdf;
  window.exportBulkMonthlyAuditPdf = exportBulkMonthlyAuditPdf;
  window.exportBulkSelectedJson = exportBulkSelectedJson;
  window.preflightExportAssets = preflightExportAssets;
  window.isStrictPptxImageDataUrl = isStrictPptxImageDataUrl;
}
