/**
 * SAMX-VM PowerPoint Export Engine (.pptx)
 * Version: 1.8.5
 * Architecture: Client-Side Native Presentation Generator
 * Generates fully editable A4 Landscape and 16:9 widescreen executive slides matching PDF layout,
 * wired to unified Pre-Export Asset Preflight, live progress overlay, strict JPEG/PNG payload validation,
 * hardened OpenXML/DOMParser verification, Cairo BiDi typography, tight adaptive image frames,
 * M2 Executive Matrix, 1-slide Summary, 1-slide-per-Section, and bottom-anchored compliance footer.
 */

import pptxgen from 'pptxgenjs';
import JSZip from 'jszip';
import { currentAudit, getBrandingSettings, getSectionStatuses, calculateReadinessScore, DEFAULT_BRANDING, getSectionSubOptions } from './store.js';
import { showToast, getDynamicJustifications, getEffectiveVisitSummary, cleanSummaryPointText, isNegativeOrUnappliedFinding, formatNegativeChecklistLabel, analyzeSectionSemantics, sanitizeCorporateText, sanitizeSectionTitle, fixBrokenBidiText } from './renderers.js';
import { ALSHIAK_LOGO_BASE64 } from './logo.js';
import {
  preflightExportAssets,
  prepareExportImageAsset,
  isStrictPptxImageDataUrl,
  normalizeStrictExportImageDataUrl,
  showExportProgressOverlay,
  updateExportProgressOverlay,
  hideExportProgressOverlay,
  yieldToBrowserFrame
} from './pdfExport.js';

/**
 * استخراج بيانات شارة الحالة الموحدة من مصفوفة الحالات المتعددة
 */
function getUnifiedStatusMeta(sec) {
  const statuses = getSectionStatuses(sec);
  const isFollowup = statuses.includes('store_followup');
  const isAction = statuses.includes('management_action');

  if (isFollowup && isAction) {
    return {
      statusText: 'متابعة + تدخل إداري',
      statusColor: 'F87171',
      statusBg: '7F1D1D',
      isFollowup: true,
      isAction: true
    };
  }
  if (isAction) {
    return {
      statusText: 'إجراء صيانة / تدخل إداري',
      statusColor: 'F87171',
      statusBg: '7F1D1D',
      isFollowup: false,
      isAction: true
    };
  }
  if (isFollowup) {
    return {
      statusText: 'مهمة متابعة للفرع',
      statusColor: 'F59E0B',
      statusBg: '78350F',
      isFollowup: true,
      isAction: false
    };
  }
  return {
    statusText: 'تم المعالجة والتنسيق',
    statusColor: '10B981',
    statusBg: '064E3B',
    isFollowup: false,
    isAction: false
  };
}

/**
 * تقسيم نص واحد طويل إلى أجزاء مترابطة دون قطع الكلمات (محفوظة للتوافق الخارجي فقط)
 */
export function splitLongPptxText(text, maxChars = 140) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return [];
  if (clean.length <= maxChars) return [clean];

  const chunks = [];
  let rest = clean;
  while (rest.length > maxChars) {
    let splitIdx = -1;
    const minSearch = Math.max(30, Math.floor(maxChars * 0.45));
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

export function paginatePptxItems(items, maxItems = 7, maxChars = 750) {
  if (!Array.isArray(items) || items.length === 0) return [];
  const pages = [];
  let current = [];
  let chars = 0;

  for (const item of items) {
    const len = String(item || '').length + 40;
    if (current.length > 0 && (current.length >= maxItems || (chars + len) > maxChars)) {
      pages.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += len;
  }
  if (current.length > 0) pages.push(current);
  return pages;
}

export function expandPptxDetailLines(lines) {
  return Array.isArray(lines) ? lines.slice() : [];
}

export function collectSectionDetailLines(sec) {
  const statusMeta = getUnifiedStatusMeta(sec);
  const statuses = getSectionStatuses(sec);
  const isResolvedSection = statuses.includes('resolved');
  const checklist = Array.isArray(sec?.checklist) ? sec.checklist.filter(Boolean) : [];
  const justs = getDynamicJustifications(sec);
  const lines = [];

  if (checklist.length > 0) {
    checklist.forEach((item, idx) => {
      const isNeg = isNegativeOrUnappliedFinding(item, null);
      const formattedText = isNeg
        ? `⚠️ ${formatNegativeChecklistLabel(item)}`
        : (isResolvedSection ? `✓ معيار مؤكد: ${item}` : `📋 معيار فحص: ${item}`);
      lines.push({
        kind: 'checklist',
        label: idx === 0 ? `معايير الـ VM (${checklist.length}): ` : '',
        text: formattedText
      });
    });
  }

  if (statusMeta.isFollowup || statusMeta.isAction) {
    const titlePrefix = (statusMeta.isFollowup && statusMeta.isAction)
      ? '⚠️ تكليف متابعة للفرع وطلب صيانة/إدارة: '
      : (statusMeta.isAction ? '🚨 إجراء صيانة / تدخل إداري: ' : '⚠️ تكليف متابعة للفرع: ');
    lines.push({
      kind: 'action',
      label: titlePrefix,
      text: `المسؤول: ${sec.actionAssignee || 'مدير المعرض'}  |  تاريخ الإنجاز: ${sec.actionDueDate || 'خلال أسبوع'}`,
      isAction: statusMeta.isAction
    });
  }

  if (justs.length > 0) {
    justs.forEach((j, idx) => {
      lines.push({
        kind: 'note',
        label: idx === 0 ? `الملاحظات والمبررات الميدانية (${justs.length}): ` : '',
        text: `• ${j}`
      });
    });
  } else {
    lines.push({
      kind: 'note',
      label: 'الملاحظات والمبررات الميدانية: ',
      text: 'لا توجد ملاحظات تفصيلية مدونة لهذا القسم.'
    });
  }

  return lines;
}

/**
 * اكتشاف نوع الصورة الفعلي من البصمة السحرية لبايتات Base64 لمنع تضارب الامتداد مع Content_Types في PowerPoint
 */
function detectBase64ImageMime(b64Body) {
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
 * تحويل Blob صورة عبر المتصفح (createImageBitmap ثم Image+Canvas) إلى Data URL بصيغة PNG أو JPEG متوافقة 100% مع PowerPoint
 */
async function convertBlobToCanvasDataUrl(blob, prefersPng = false) {
  if (!blob || typeof document === 'undefined') return null;

  let bitmap = null;
  let objectUrl = null;
  try {
    const outPng = prefersPng || /^image\/(?:png|svg\+xml)$/i.test(blob.type || '');
    const canvas = document.createElement('canvas');

    if (typeof createImageBitmap === 'function') {
      try {
        bitmap = await createImageBitmap(blob);
        if (bitmap && bitmap.width > 0 && bitmap.height > 0) {
          canvas.width = bitmap.width;
          canvas.height = bitmap.height;
          const ctx = canvas.getContext('2d');
          if (!ctx) return null;
          if (!outPng) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx.drawImage(bitmap, 0, 0);
          return outPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.92);
        }
      } catch (_) {
        // المتابعة إلى مسار Image كخيار احتياطي
      }
    }

    if (typeof Image === 'undefined' || typeof URL === 'undefined' || typeof URL.createObjectURL !== 'function') {
      return null;
    }

    objectUrl = URL.createObjectURL(blob);
    return await new Promise((resolve) => {
      let settled = false;
      const done = (val) => {
        if (settled) return;
        settled = true;
        resolve(val);
      };
      const img = new Image();
      const timer = setTimeout(() => done(null), 12000);
      img.onload = () => {
        clearTimeout(timer);
        try {
          canvas.width = img.naturalWidth || img.width || 800;
          canvas.height = img.naturalHeight || img.height || 600;
          const ctx = canvas.getContext('2d');
          if (!ctx) return done(null);
          if (!outPng) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx.drawImage(img, 0, 0);
          done(outPng ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.92));
        } catch (_) {
          done(null);
        }
      };
      img.onerror = () => {
        clearTimeout(timer);
        done(null);
      };
      img.src = objectUrl;
    });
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
 * تحويل رابط صورة (Data URL / Blob / URL / مسار محلي) إلى Data URL بصيغة JPEG/PNG سليمة دون تسريب WebP أو صور ملوثة CORS
 */
async function fetchImageAsBase64(url) {
  if (!url || typeof url !== 'string' || typeof document === 'undefined') {
    return null;
  }

  const prefersPng = /\.png(\?|#|$)/i.test(url) || /^data:image\/(?:png|svg\+xml)/i.test(url);

  // 1. المحاولة الأساسية عبر fetch -> Blob -> createImageBitmap/Canvas (تتجاوز تعارض crossOrigin في كاش Service Worker وتضمن تطابق البايتات)
  if (typeof fetch === 'function') {
    const fetchAttempts = url.startsWith('data:') || url.startsWith('blob:')
      ? [{}]
      : [
          { credentials: 'same-origin', cache: 'no-store' },
          { mode: 'cors', cache: 'no-store' },
          {}
        ];

    for (const opts of fetchAttempts) {
      try {
        const resp = await fetch(url, opts);
        if (!resp || !resp.ok) continue;
        const blob = await resp.blob();
        if (!blob || blob.size < 16) continue;
        const converted = await convertBlobToCanvasDataUrl(blob, prefersPng);
        if (converted && /^data:image\/(?:png|jpeg|jpg|gif);base64,/i.test(converted)) {
          return converted;
        }
      } catch (_) {
        // التجربة بالخيار التالي
      }
    }
  }

  // 2. مسار احتياطي عبر Image + Canvas
  if (typeof Image === 'undefined') return null;
  return await new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    try {
      const img = new Image();
      if (!url.startsWith('data:') && !url.startsWith('blob:')) {
        img.crossOrigin = 'anonymous';
      }
      const timer = setTimeout(() => finish(null), 12000);
      img.onload = () => {
        clearTimeout(timer);
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width || 800;
          canvas.height = img.naturalHeight || img.height || 600;
          const ctx = canvas.getContext('2d');
          if (!ctx) return finish(null);
          if (!prefersPng) {
            ctx.fillStyle = '#FFFFFF';
            ctx.fillRect(0, 0, canvas.width, canvas.height);
          }
          ctx.drawImage(img, 0, 0);
          const dataUrl = prefersPng
            ? canvas.toDataURL('image/png')
            : canvas.toDataURL('image/jpeg', 0.92);
          finish(dataUrl);
        } catch (_) {
          finish(null);
        }
      };
      img.onerror = () => {
        clearTimeout(timer);
        finish(null);
      };
      img.src = url;
    } catch (_) {
      finish(null);
    }
  });
}

/**
 * تجهيز كائن الصورة المتوافق تماماً مع مكتبة pptxgenjs ومع معايير OOXML في Microsoft PowerPoint:
 * - يسمح حصراً بـ data:image/jpeg;base64,... أو data:image/png;base64,... ببيانات Base64 سليمة ومطابقة للبصمة السحرية
 * - يرفض تماماً WebP أو SVG أو GIF أو الروابط الخام غير المحوّلة
 */
async function preparePptxImage(src, options = {}) {
  if (!src || typeof src !== 'string') return null;
  const trimmed = src.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed.includes('placehold.co')) {
    return null;
  }

  // استغلال مسار التحضير الموحّد (Pre-Export Asset Preflight)
  const asset = await prepareExportImageAsset(trimmed, {
    isLogo: Boolean(options.isLogo),
    generatePlaceholder: options.generatePlaceholder !== false
  });
  const strictData = normalizeStrictExportImageDataUrl(asset?.dataUrl);
  if (strictData && isStrictPptxImageDataUrl(strictData)) {
    return {
      data: strictData,
      naturalW: asset.width || 0,
      naturalH: asset.height || 0,
      failed: Boolean(asset.failed)
    };
  }

  // مسار احتياطي مباشر للبيانات الخام Base64 (في بيئة Node) إذا كانت JPEG أو PNG سليمة
  if (trimmed.length > 100 && /^[A-Za-z0-9+/=_\-\r\n\s]+$/.test(trimmed)) {
    const raw = trimmed.replace(/[\r\n\s]/g, '');
    const mime = detectBase64ImageMime(raw);
    if (mime === 'image/jpeg' || mime === 'image/png') {
      const candidate = `data:${mime};base64,${raw}`;
      if (isStrictPptxImageDataUrl(candidate)) {
        return { data: candidate, naturalW: 0, naturalH: 0, failed: false };
      }
    }
  }

  return null;
}

/**
 * استخراج كائن الصورة الصارم من نتيجة Preflight المسبقة مع ضمان عدم تسرب أي صيغة غير JPEG/PNG
 */
async function resolvePptxImageFromPreflight(rawSrc, preflightMap, options = {}) {
  if (!rawSrc || typeof rawSrc !== 'string') return null;
  const trimmed = rawSrc.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed.includes('placehold.co')) {
    return null;
  }

  if (preflightMap && preflightMap.has(trimmed)) {
    const entry = preflightMap.get(trimmed);
    const strictData = normalizeStrictExportImageDataUrl(entry?.dataUrl);
    if (strictData && isStrictPptxImageDataUrl(strictData)) {
      const dims = (entry.width > 0 && entry.height > 0)
        ? { width: entry.width, height: entry.height }
        : extractBase64ImageDimensions(strictData);
      return {
        data: strictData,
        naturalW: dims?.width || 0,
        naturalH: dims?.height || 0,
        failed: Boolean(entry.failed)
      };
    }
    return null;
  }

  return await preparePptxImageWithMeta(trimmed, options);
}

/**
 * بناء عرض PowerPoint بمقاس شاشات الاجتماعات (16:9 — 10" × 5.625")
 * مطابق للغة البصرية المعتمدة: خط Cairo، BiDi نظيف، ملخص في شريحة واحدة،
 * مصفوفة M2 في شريحة واحدة، وشريحة واحدة لكل قسم بدون أي شرائح تتمة أو إطارات رمادية فارغة.
 */
export async function buildAuditPptx16x9Presentation(auditData = currentAudit, brandingInput = null, options = {}) {
  const audit = auditData || {};
  const sections = Array.isArray(audit.sections) ? audit.sections : [];
  const branding = {
    ...DEFAULT_BRANDING,
    ...(brandingInput || getBrandingSettings())
  };

  const W16 = 10.0;
  const H16 = 5.625;
  const MX = 0.34;
  const TOP = 0.18;
  const CW = W16 - MX * 2; // 9.32"
  const FOOTER_H = 0.30;

  const companyName = branding.companyName || DEFAULT_BRANDING.companyName || 'SAMX-VM';
  const companySubtitle = branding.companySubtitle || DEFAULT_BRANDING.companySubtitle || 'العرض المرئي والتنسيق التجاري';
  const footerDisclaimer = (branding.footerDisclaimer || '').trim();
  const showFooterCompliance = branding.showFooterCompliance !== false && footerDisclaimer.length > 0;

  const branchName = sanitizeCorporateText(audit.branchName, 'معرض غير محدد');
  const auditorName = sanitizeCorporateText(audit.auditorName, 'أخصائي العرض المرئي');
  const auditDate = audit.auditDate || new Date().toISOString().split('T')[0];
  const auditWeek = audit.auditWeek || (audit.weekNumber ? `الأسبوع ${audit.weekNumber}` : '');

  let showReadinessScore = true;
  if (typeof options.showReadinessScore === 'boolean') {
    showReadinessScore = options.showReadinessScore;
  } else if (typeof document !== 'undefined' && document.getElementById('toggle-readiness-score')) {
    showReadinessScore = document.getElementById('toggle-readiness-score').checked;
  } else if (typeof localStorage !== 'undefined') {
    showReadinessScore = localStorage.getItem('samx_show_readiness_score') !== 'false';
  }

  const scoreResult = calculateReadinessScore(audit);
  const scoreColors = getReadinessBadgeColors(scoreResult, sections.length > 0);
  const scoreTextDisplay = sections.length === 0 ? '—' : (scoreResult.text || `${scoreResult.percent}%`);

  const preflight = options.preflight || await preflightExportAssets(audit, branding, {
    onProgress: options.onPreflightProgress
  });

  const strictLogoData = normalizeStrictExportImageDataUrl(preflight.logoDataUrl)
    || normalizeStrictExportImageDataUrl(ALSHIAK_LOGO_BASE64);
  let logoObj = null;
  if (strictLogoData && isStrictPptxImageDataUrl(strictLogoData)) {
    const lDims = (preflight.logoWidth > 0 && preflight.logoHeight > 0)
      ? { width: preflight.logoWidth, height: preflight.logoHeight }
      : extractBase64ImageDimensions(strictLogoData);
    logoObj = {
      data: strictLogoData,
      naturalW: lDims?.width || 0,
      naturalH: lDims?.height || 0
    };
  }

  const visitSummaryPoints = getEffectiveVisitSummary(audit)
    .map(pt => stabilizeBidiForPptx(cleanSummaryPointText ? cleanSummaryPointText(pt) : pt))
    .filter(Boolean);

  let showMatrixPage = true;
  if (typeof options.showMatrixPage === 'boolean') {
    showMatrixPage = options.showMatrixPage;
  } else if (typeof localStorage !== 'undefined') {
    showMatrixPage = localStorage.getItem('samx_show_matrix_page') !== 'false';
  }

  const { strengthsList, pendingList } = buildMatrixDatasets(sections);

  const sectionPlans = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const plan = prepareSectionPlanA4(sec, i, { maxPanelH: 2.18, minPanelH: 1.18 });
    const beforeImgObj = await resolvePptxImageFromPreflight(sec.beforeImg || sec.imgBefore, preflight.imageMap);
    const afterImgObj = await resolvePptxImageFromPreflight(sec.afterImg || sec.imgAfter, preflight.imageMap);
    sectionPlans.push({ ...plan, beforeImgObj, afterImgObj });
  }

  const totalExpectedSlides = 1 + (showMatrixPage ? 1 : 0) + sectionPlans.length;
  let builtSlideNo = 0;
  const notifySlideProgress = async () => {
    builtSlideNo++;
    if (typeof options.onSlideProgress === 'function') {
      options.onSlideProgress(builtSlideNo, totalExpectedSlides);
    }
    if (builtSlideNo % 2 === 0 || builtSlideNo === 1) {
      await yieldToBrowserFrame();
    }
  };

  const lastSlideTag = sectionPlans.length > 0
    ? `sec:${sectionPlans.length - 1}`
    : (showMatrixPage ? 'matrix:0' : 'summary:0');

  const PptxConstructor = typeof pptxgen === 'function' ? pptxgen : (pptxgen.default || pptxgen);
  const pres = new PptxConstructor();
  pres.layout = 'LAYOUT_16x9';
  pres.rtlMode = true;
  pres.theme = { headFontFace: PPTX_FONT_A4, bodyFontFace: PPTX_FONT_A4 };
  pres.title = `${companyName} Audit (16:9) - ${branchName}`;
  pres.subject = 'Visual Merchandising Field Audit Report (16:9)';
  pres.author = auditorName;
  pres.company = companyName;

  const drawFooter16 = (slide) => {
    if (!showFooterCompliance || !footerDisclaimer) return;
    const lineY = H16 - 0.34;
    slide.addShape('line', {
      x: MX,
      y: lineY,
      w: CW,
      h: 0,
      line: { color: C_A4.SLATE_200, width: 0.8 }
    });
    slide.addText(buildBidiRunsA4(footerDisclaimer, { fontSize: 7.8, color: C_A4.SLATE_500 }), {
      x: MX,
      y: lineY + 0.03,
      w: CW,
      h: 0.25,
      align: 'center',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });
  };

  // 1. الشريحة الأولى (Summary): الهيدر المؤسسي + ملخص الزيارة كاملاً في شريحة واحدة
  await notifySlideProgress();
  const s1 = pres.addSlide();
  s1.background = { color: C_A4.WHITE };
  const s1IsLast = (lastSlideTag === 'summary:0');
  const s1Bottom = H16 - (s1IsLast && showFooterCompliance ? FOOTER_H + 0.08 : 0.16);

  const rightEdge = W16 - MX;
  const badgeLabel = `${companyName}  |  تدقيق أسبوعي`;
  const badgeW16 = measurePillWidthIn(badgeLabel, 8.0, 0.32, 1.40, 3.2);
  s1.addShape(pres.ShapeType.roundRect, {
    x: rightEdge - badgeW16,
    y: TOP,
    w: badgeW16,
    h: 0.22,
    rectRadius: 0.11,
    fill: { color: C_A4.SLATE_900 },
    line: { color: C_A4.SLATE_800, width: 0.7 }
  });
  s1.addText([
    ...buildBidiRunsA4(companyName, { fontSize: 8.0, bold: true, color: C_A4.AMBER_400, rtlMode: true }),
    { text: '  |  ', options: { fontFace: PPTX_FONT_A4, fontSize: 7.8, color: C_A4.SLATE_400, lang: 'ar-SA', rtlMode: true } },
    { text: 'تدقيق أسبوعي', options: { fontFace: PPTX_FONT_A4, fontSize: 7.8, bold: true, color: C_A4.SLATE_200, lang: 'ar-SA', rtlMode: true } }
  ], {
    x: rightEdge - badgeW16 + 0.03,
    y: TOP,
    w: badgeW16 - 0.06,
    h: 0.22,
    align: 'center',
    valign: 'middle',
    inset: 0,
    wrap: false,
    rtlMode: true
  });

  s1.addText(buildBidiRunsA4(branchName, { fontSize: 13.5, bold: true, color: C_A4.SLATE_950 }), {
    x: 6.45,
    y: TOP + 0.25,
    w: rightEdge - 6.45,
    h: 0.32,
    align: 'right',
    valign: 'middle',
    inset: 0,
    rtlMode: true
  });
  s1.addText(buildBidiRunsA4(companySubtitle, { fontSize: 8.8, bold: true, color: C_A4.SLATE_700 }), {
    x: 6.45,
    y: TOP + 0.58,
    w: rightEdge - 6.45,
    h: 0.20,
    align: 'right',
    valign: 'middle',
    inset: 0,
    rtlMode: true
  });

  const validLogo16 = normalizeStrictExportImageDataUrl(logoObj?.data);
  if (logoObj && validLogo16 && isStrictPptxImageDataUrl(validLogo16)) {
    const lBox = fitContainBox(3.85, TOP + 0.06, 2.30, 0.80, logoObj.naturalW, logoObj.naturalH);
    try {
      s1.addImage({ data: validLogo16, x: lBox.x, y: lBox.y, w: lBox.w, h: lBox.h });
    } catch (_) {}
  }

  const metaW = 3.25;
  const metaH = showReadinessScore ? 1.04 : 0.84;
  s1.addShape(pres.ShapeType.roundRect, {
    x: MX,
    y: TOP,
    w: metaW,
    h: metaH,
    rectRadius: 0.07,
    fill: { color: C_A4.SLATE_50 },
    line: { color: C_A4.SLATE_300, width: 0.85 }
  });
  const metaItems16 = [
    { label: 'المعرض:', val: branchName, ltr: false },
    { label: 'الأخصائي:', val: auditorName, ltr: false },
    { label: 'التاريخ:', val: auditDate, ltr: true },
    { label: 'الأقسام:', val: `${sections.length} أقسام`, pill: { bg: C_A4.AMBER_100, border: C_A4.AMBER_300, text: C_A4.AMBER_800 } }
  ];
  metaItems16.forEach((mr, rIdx) => {
    const ry = TOP + 0.05 + rIdx * 0.19;
    s1.addText(buildBidiRunsA4(mr.label, { fontSize: 7.6, bold: true, color: C_A4.SLATE_700 }), {
      x: MX + metaW - 0.96, y: ry, w: 0.86, h: 0.17, align: 'right', valign: 'middle', inset: 0, rtlMode: true
    });
    if (mr.pill) {
      const pw = measurePillWidthIn(mr.val, 7.5, 0.22, 0.72, 1.35);
      s1.addShape(pres.ShapeType.roundRect, {
        x: MX + 0.10, y: ry + 0.01, w: pw, h: 0.155, rectRadius: 0.04, fill: { color: mr.pill.bg }, line: { color: mr.pill.border, width: 0.65 }
      });
      s1.addText(buildBidiRunsA4(mr.val, { fontSize: 7.4, bold: true, color: mr.pill.text }), {
        x: MX + 0.10, y: ry + 0.01, w: pw, h: 0.155, align: 'center', valign: 'middle', inset: 0, wrap: false, rtlMode: true
      });
    } else {
      s1.addText(buildBidiRunsA4(mr.val, { fontSize: 7.8, bold: true, color: C_A4.SLATE_950, rtlMode: !mr.ltr }), {
        x: MX + 0.10, y: ry, w: metaW - 1.12, h: 0.17, align: 'left', valign: 'middle', inset: 0, rtlMode: !mr.ltr
      });
    }
  });
  if (showReadinessScore) {
    const sy = TOP + 0.82;
    s1.addText(buildBidiRunsA4('الجاهزية:', { fontSize: 7.6, bold: true, color: C_A4.SLATE_700 }), {
      x: MX + metaW - 0.96, y: sy, w: 0.86, h: 0.18, align: 'right', valign: 'middle', inset: 0, rtlMode: true
    });
    const spW = Math.min(metaW - 1.12, measurePillWidthIn(scoreTextDisplay, 7.2, 0.20, 0.65, 2.05));
    s1.addShape(pres.ShapeType.roundRect, {
      x: MX + 0.10, y: sy + 0.01, w: spW, h: 0.165, rectRadius: 0.04, fill: { color: scoreColors.bg }, line: { color: scoreColors.border, width: 0.7 }
    });
    s1.addText(buildBidiRunsA4(scoreTextDisplay, { fontSize: 7.2, bold: true, color: scoreColors.text }), {
      x: MX + 0.10, y: sy + 0.01, w: spW, h: 0.165, align: 'center', valign: 'middle', inset: 0, wrap: false, rtlMode: true
    });
  }

  const hdrLine16 = TOP + metaH + 0.06;
  s1.addShape('line', { x: MX, y: hdrLine16, w: CW, h: 0, line: { color: C_A4.SLATE_900, width: 1.4 } });

  const sumCardY = hdrLine16 + 0.07;
  const sumCardH = Math.max(1.8, s1Bottom - sumCardY);
  s1.addShape(pres.ShapeType.roundRect, {
    x: MX, y: sumCardY, w: CW, h: sumCardH, rectRadius: 0.07, fill: { color: C_A4.WHITE }, line: { color: C_A4.SLATE_300, width: 0.95 }
  });
  s1.addShape(pres.ShapeType.rect, {
    x: MX + 0.02, y: sumCardY, w: CW - 0.04, h: 0.05, fill: { color: C_A4.SLATE_900 }, line: { type: 'none' }
  });
  const sInnerR = rightEdge - 0.16;
  s1.addText([
    { text: '★  ملخص إنجازات وتعديلات الزيارة الميدانية  ', options: { fontFace: PPTX_FONT_A4, fontSize: 10.0, bold: true, color: C_A4.SLATE_900, lang: 'ar-SA', rtlMode: true } },
    { text: '\u200E(Executive Visit Summary)\u200E', options: { fontFace: PPTX_FONT_A4, fontSize: 8.0, color: C_A4.SLATE_500, lang: 'en-US', rtlMode: true } }
  ], {
    x: MX + 1.35, y: sumCardY + 0.09, w: sInnerR - (MX + 1.35), h: 0.24, align: 'right', valign: 'middle', inset: 0, rtlMode: true
  });
  const ptsW16 = measurePillWidthIn(`${visitSummaryPoints.length} نقاط`, 7.6, 0.24, 0.74, 1.25);
  s1.addShape(pres.ShapeType.roundRect, {
    x: MX + 0.16, y: sumCardY + 0.10, w: ptsW16, h: 0.21, rectRadius: 0.10, fill: { color: C_A4.EMERALD_100 }, line: { color: C_A4.EMERALD_300, width: 0.7 }
  });
  s1.addText(buildBidiRunsA4(`${visitSummaryPoints.length} نقاط`, { fontSize: 7.6, bold: true, color: C_A4.EMERALD_800 }), {
    x: MX + 0.16, y: sumCardY + 0.10, w: ptsW16, h: 0.21, align: 'center', valign: 'middle', inset: 0, wrap: false, rtlMode: true
  });
  s1.addShape('line', { x: MX + 0.14, y: sumCardY + 0.36, w: CW - 0.28, h: 0, line: { color: C_A4.SLATE_200, width: 0.7 } });

  if (visitSummaryPoints.length > 0) {
    const sbTop = sumCardY + 0.42;
    const sbAvail = (sumCardY + sumCardH - 0.08) - sbTop;
    const twoCol16 = visitSummaryPoints.length >= 6;
    const drawSumCol16 = (items, colL, colR, fPt, startNum) => {
      const bw = 0.25;
      const bh = 0.19;
      const colTextW = (colR - bw - 0.08) - colL;
      const weights = items.map(t => Math.max(1.1, measureWrappedLinesCairo(t, colTextW, fPt) * 1.12 + 0.18));
      const totW = weights.reduce((a, b) => a + b, 0);
      const gap = 0.025;
      const usableH = Math.max(0.8, sbAvail - gap * Math.max(0, items.length - 1));
      let curY = sbTop;
      items.forEach((pt, idx) => {
        const slotH = Number(((weights[idx] / totW) * usableH).toFixed(3));
        s1.addShape(pres.ShapeType.roundRect, {
          x: colR - bw, y: curY + 0.02, w: bw, h: bh, rectRadius: 0.045, fill: { color: C_A4.SLATE_900 }, line: { type: 'none' }
        });
        s1.addText(String(startNum + idx), {
          x: colR - bw, y: curY + 0.02, w: bw, h: bh, fontFace: PPTX_FONT_A4, fontSize: 7.4, bold: true, color: C_A4.AMBER_400, align: 'center', valign: 'middle', inset: 0, wrap: false, lang: 'en-US', rtlMode: false
        });
        s1.addText(buildSummaryPointRichRunsA4(pt, fPt), {
          x: colL, y: curY, w: colTextW, h: Math.max(0.22, slotH), align: 'right', valign: 'top', inset: 0, lineSpacingMultiple: 1.02, rtlMode: true
        });
        curY += slotH + gap;
      });
    };
    if (!twoCol16) {
      drawSumCol16(visitSummaryPoints, MX + 0.16, sInnerR, 8.6, 1);
    } else {
      const mid = Math.ceil(visitSummaryPoints.length / 2);
      const cx = MX + CW / 2;
      s1.addShape('line', { x: cx, y: sbTop + 0.03, w: 0, h: sbAvail - 0.06, line: { color: C_A4.SLATE_200, width: 0.7 } });
      const fTwo = visitSummaryPoints.length >= 12 ? 7.2 : 7.8;
      drawSumCol16(visitSummaryPoints.slice(0, mid), cx + 0.12, sInnerR, fTwo, 1);
      drawSumCol16(visitSummaryPoints.slice(mid), MX + 0.16, cx - 0.12, fTwo, mid + 1);
    }
  }
  if (s1IsLast) drawFooter16(s1);

  // 2. الشريحة الثانية (M2 Executive Matrix): شريحة واحدة متوازنة إن كانت مفعّلة
  if (showMatrixPage) {
    await notifySlideProgress();
    const ms = pres.addSlide();
    ms.background = { color: C_A4.WHITE };
    const mLast = (lastSlideTag === 'matrix:0');
    const mBot = H16 - (mLast && showFooterCompliance ? FOOTER_H + 0.06 : 0.16);

    const kpiPills = [
      { label: `المعلقات: ${pendingList.length}`, bg: C_A4.AMBER_50, border: C_A4.AMBER_300, text: C_A4.AMBER_900 },
      { label: `المكتمل: ${strengthsList.length}`, bg: C_A4.EMERALD_50, border: C_A4.EMERALD_300, text: C_A4.EMERALD_900 },
      { label: `إجمالي الأقسام: ${sections.length}`, bg: C_A4.SLATE_100, border: C_A4.SLATE_300, text: C_A4.SLATE_800 }
    ];
    let kx = MX;
    kpiPills.forEach(kp => {
      const kw = measurePillWidthIn(kp.label, 7.2, 0.22, 0.80, 1.38);
      ms.addShape(pres.ShapeType.roundRect, { x: kx, y: TOP + 0.05, w: kw, h: 0.22, rectRadius: 0.05, fill: { color: kp.bg }, line: { color: kp.border, width: 0.75 } });
      ms.addText(buildBidiRunsA4(kp.label, { fontSize: 7.2, bold: true, color: kp.text }), { x: kx, y: TOP + 0.05, w: kw, h: 0.22, align: 'center', valign: 'middle', inset: 0, wrap: false, rtlMode: true });
      kx += kw + 0.05;
    });

    const m2W16 = 0.40;
    const m2H16 = 0.30;
    ms.addShape(pres.ShapeType.roundRect, { x: rightEdge - m2W16, y: TOP + 0.02, w: m2W16, h: m2H16, rectRadius: 0.06, fill: { color: C_A4.SLATE_900 }, line: { color: C_A4.AMBER_500, width: 0.8 } });
    ms.addText('M2', { x: rightEdge - m2W16, y: TOP + 0.02, w: m2W16, h: m2H16, fontFace: PPTX_FONT_A4, fontSize: 8.8, bold: true, color: C_A4.AMBER_400, align: 'center', valign: 'middle', inset: 0, wrap: false, lang: 'en-US', rtlMode: false });

    const mtLeft = kx + 0.12;
    const mtW = (rightEdge - m2W16 - 0.08) - mtLeft;
    const mMeta = auditWeek ? `${branchName} | ${auditDate} | ${auditWeek}` : `${branchName} | ${auditDate}`;
    ms.addText([
      { text: 'مصفوفة التدقيق التنفيذي: نقاط القوة والبنود المعلقة  ', options: { fontFace: PPTX_FONT_A4, fontSize: 9.4, bold: true, color: C_A4.SLATE_900, lang: 'ar-SA', rtlMode: true } },
      ...buildBidiRunsA4(`[${mMeta}]`, { fontSize: 7.4, bold: true, color: C_A4.AMBER_800 })
    ], { x: mtLeft, y: TOP, w: mtW, h: 0.24, align: 'right', valign: 'middle', inset: 0, rtlMode: true });
    ms.addText([
      { text: '\u200EExecutive Action Matrix\u200E', options: { fontFace: PPTX_FONT_A4, fontSize: 7.2, color: C_A4.SLATE_500, lang: 'en-US', rtlMode: true } },
      { text: ' • مقارنة متوازنة للإنجازات الميدانية المعتمدة وبنود المتابعة والتكليف', options: { fontFace: PPTX_FONT_A4, fontSize: 7.2, color: C_A4.SLATE_500, lang: 'ar-SA', rtlMode: true } }
    ], { x: mtLeft, y: TOP + 0.22, w: mtW, h: 0.17, align: 'right', valign: 'middle', inset: 0, rtlMode: true });

    const mlY = TOP + 0.42;
    ms.addShape('line', { x: MX, y: mlY, w: CW, h: 0, line: { color: C_A4.SLATE_900, width: 1.3 } });

    const mgY = mlY + 0.07;
    const mgH = mBot - mgY;
    const cGap = 0.16;
    const cW = (CW - cGap) / 2;
    const rColX = MX + cW + cGap;
    const lColX = MX;
    const bH = 0.26;
    const mfPt = calibrateMatrixFontPt(strengthsList, pendingList, mgH - bH - 0.06, [2.42, 2.24], 7.4, 6.2);

    ms.addShape(pres.ShapeType.roundRect, { x: rColX, y: mgY, w: cW, h: mgH, rectRadius: 0.07, fill: { color: C_A4.WHITE }, line: { color: C_A4.EMERALD_300, width: 0.9 } });
    ms.addShape(pres.ShapeType.rect, { x: rColX + 0.01, y: mgY + 0.01, w: cW - 0.02, h: bH, fill: { color: C_A4.EMERALD_900 }, line: { color: C_A4.EMERALD_800, width: 0.5 } });
    ms.addText(buildBidiRunsA4('● نقاط القوة والإنجازات الميدانية', { fontSize: 8.4, bold: true, color: C_A4.WHITE }), { x: rColX + 0.84, y: mgY + 0.01, w: cW - 0.92, h: bH, align: 'right', valign: 'middle', inset: 0, rtlMode: true });
    ms.addText(buildBidiRunsA4(`${strengthsList.length} بنود`, { fontSize: 7.2, bold: true, color: C_A4.EMERALD_200 }), { x: rColX + 0.08, y: mgY + 0.03, w: 0.72, h: 0.20, align: 'center', valign: 'middle', inset: 0, wrap: false, rtlMode: true });

    if (strengthsList.length > 0) {
      const sRows16 = [[
        { text: 'الحالة', options: { fontFace: PPTX_FONT_A4, fontSize: 7.1, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'center', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
        { text: 'أبرز الإنجازات والمعايير', options: { fontFace: PPTX_FONT_A4, fontSize: 7.1, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'right', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
        { text: 'القسم', options: { fontFace: PPTX_FONT_A4, fontSize: 7.1, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'right', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
        { text: '#', options: { fontFace: PPTX_FONT_A4, fontSize: 7.1, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'center', valign: 'middle', lang: 'en-US', rtlMode: false } }
      ]];
      strengthsList.forEach((r, ri) => {
        const bg = ri % 2 === 1 ? 'F7FEFA' : C_A4.WHITE;
        sRows16.push([
          { text: buildBidiRunsA4(r.statusText, { fontSize: Math.max(6.0, mfPt - 0.3), bold: true, color: r.isDual ? C_A4.TEAL_800 : C_A4.EMERALD_800 }), options: { fill: { color: r.isDual ? C_A4.TEAL_50 : C_A4.EMERALD_50 }, align: 'center', valign: 'middle', rtlMode: true } },
          { text: buildBidiRunsA4(r.standardsSummary, { fontSize: mfPt, color: C_A4.SLATE_700 }), options: { fill: { color: bg }, align: 'right', valign: 'top', rtlMode: true } },
          { text: buildBidiRunsA4(r.title, { fontSize: mfPt, bold: true, color: C_A4.SLATE_900 }), options: { fill: { color: bg }, align: 'right', valign: 'top', rtlMode: true } },
          { text: String(r.num), options: { fontFace: PPTX_FONT_A4, fontSize: mfPt, bold: true, color: C_A4.EMERALD_800, fill: { color: bg }, align: 'center', valign: 'top', lang: 'en-US', rtlMode: false } }
        ]);
      });
      ms.addTable(sRows16, { x: rColX + 0.03, y: mgY + bH + 0.02, w: cW - 0.06, colW: [0.80, 2.48, 0.98, 0.26], border: { type: 'solid', pt: 0.45, color: C_A4.EMERALD_100 }, margin: [1.2, 2.2, 1.2, 2.2], fontFace: PPTX_FONT_A4, autoPage: false });
    }

    ms.addShape(pres.ShapeType.roundRect, { x: lColX, y: mgY, w: cW, h: mgH, rectRadius: 0.07, fill: { color: C_A4.WHITE }, line: { color: C_A4.AMBER_300, width: 0.9 } });
    ms.addShape(pres.ShapeType.rect, { x: lColX + 0.01, y: mgY + 0.01, w: cW - 0.02, h: bH, fill: { color: C_A4.AMBER_950 }, line: { color: C_A4.AMBER_900, width: 0.5 } });
    ms.addText(buildBidiRunsA4('● البنود المعلقة وجدول التكليف والمتابعة', { fontSize: 8.4, bold: true, color: C_A4.WHITE }), { x: lColX + 0.84, y: mgY + 0.01, w: cW - 0.92, h: bH, align: 'right', valign: 'middle', inset: 0, rtlMode: true });
    ms.addText(buildBidiRunsA4(`${pendingList.length} بنود`, { fontSize: 7.2, bold: true, color: C_A4.AMBER_200 }), { x: lColX + 0.08, y: mgY + 0.03, w: 0.72, h: 0.20, align: 'center', valign: 'middle', inset: 0, wrap: false, rtlMode: true });

    if (pendingList.length === 0) {
      ms.addText(buildBidiRunsA4('جاهزية ميدانية كاملة 100% — لا توجد بنود معلقة أو ملاحظات تصحيحية حرجة', { fontSize: 8.2, bold: true, color: C_A4.GREEN_700 }), { x: lColX + 0.16, y: mgY + bH + 0.18, w: cW - 0.32, h: 1.0, align: 'center', valign: 'middle', inset: 0, rtlMode: true });
    } else {
      const pRows16 = [[
        { text: 'التكليف والموعد', options: { fontFace: PPTX_FONT_A4, fontSize: 7.1, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'center', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
        { text: 'الإجراء والملاحظة المطلوبة', options: { fontFace: PPTX_FONT_A4, fontSize: 7.1, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'right', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
        { text: 'القسم', options: { fontFace: PPTX_FONT_A4, fontSize: 7.1, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'right', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
        { text: '#', options: { fontFace: PPTX_FONT_A4, fontSize: 7.1, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'center', valign: 'middle', lang: 'en-US', rtlMode: false } }
      ]];
      pendingList.forEach((r, ri) => {
        const bg = ri % 2 === 1 ? 'FFFCF5' : C_A4.WHITE;
        pRows16.push([
          { text: [
            ...buildBidiRunsA4(r.statusLabel, { fontSize: Math.max(5.8, mfPt - 0.5), bold: true, color: r.isAction ? C_A4.ROSE_700 : C_A4.AMBER_800, breakLine: true }),
            ...buildBidiRunsA4(r.assignee, { fontSize: Math.max(6.0, mfPt - 0.3), bold: true, color: C_A4.SLATE_800, breakLine: true }),
            ...buildBidiRunsA4(r.dueDate, { fontSize: Math.max(5.8, mfPt - 0.5), color: C_A4.SLATE_500 })
          ], options: { fill: { color: r.isAction ? C_A4.ROSE_50 : C_A4.AMBER_50 }, align: 'center', valign: 'middle', rtlMode: true } },
          { text: buildBidiRunsA4(r.actionNotes, { fontSize: mfPt, bold: true, color: C_A4.ROSE_800 }), options: { fill: { color: bg }, align: 'right', valign: 'top', rtlMode: true } },
          { text: buildBidiRunsA4(r.title, { fontSize: mfPt, bold: true, color: C_A4.SLATE_900 }), options: { fill: { color: bg }, align: 'right', valign: 'top', rtlMode: true } },
          { text: String(r.num), options: { fontFace: PPTX_FONT_A4, fontSize: mfPt, bold: true, color: C_A4.AMBER_800, fill: { color: bg }, align: 'center', valign: 'top', lang: 'en-US', rtlMode: false } }
        ]);
      });
      ms.addTable(pRows16, { x: lColX + 0.03, y: mgY + bH + 0.02, w: cW - 0.06, colW: [0.98, 2.30, 0.98, 0.26], border: { type: 'solid', pt: 0.45, color: C_A4.AMBER_100 }, margin: [1.2, 2.2, 1.2, 2.2], fontFace: PPTX_FONT_A4, autoPage: false });
    }
    if (mLast) drawFooter16(ms);
  }

  // 3. شرائح الأقسام الميدانية (شريحة واحدة لكل قسم — صور متكيفة الإطار + نصوص كاملة)
  for (let pIdx = 0; pIdx < sectionPlans.length; pIdx++) {
    const plan = sectionPlans[pIdx];
    const { sec, idx, beforeImgObj, afterImgObj } = plan;
    const isMainLast = (lastSlideTag === `sec:${pIdx}`);
    const cardBottomY = H16 - (isMainLast && showFooterCompliance ? FOOTER_H + 0.06 : 0.16);
    const sCardY = TOP;
    const sCardH = cardBottomY - sCardY;

    await notifySlideProgress();
    const slide = pres.addSlide();
    slide.background = { color: C_A4.WHITE };
    slide.addShape(pres.ShapeType.roundRect, { x: MX, y: sCardY, w: CW, h: sCardH, rectRadius: 0.07, fill: { color: C_A4.WHITE }, line: { color: C_A4.SLATE_300, width: 0.95 } });

    const innerPad = 0.16;
    const cleanTitle = sanitizeSectionTitle(sec.title || `القسم ${idx + 1}`, idx);
    const bW = 0.36;
    const bH = 0.28;
    slide.addShape(pres.ShapeType.roundRect, { x: rightEdge - innerPad - bW, y: sCardY + 0.08, w: bW, h: bH, rectRadius: 0.05, fill: { color: C_A4.SLATE_900 }, line: { type: 'none' } });
    slide.addText(String(idx + 1), { x: rightEdge - innerPad - bW, y: sCardY + 0.08, w: bW, h: bH, fontFace: PPTX_FONT_A4, fontSize: 9.2, bold: true, color: C_A4.AMBER_400, align: 'center', valign: 'middle', inset: 0, wrap: false, lang: 'en-US', rtlMode: false });
    slide.addText(buildBidiRunsA4(cleanTitle, { fontSize: 11.4, bold: true, color: C_A4.SLATE_900 }), { x: MX + innerPad + 0.42, y: sCardY + 0.07, w: CW - innerPad * 2 - 0.84, h: 0.30, align: 'center', valign: 'middle', inset: 0, rtlMode: true });

    const row2Y = sCardY + 0.40;
    let stCursorR = rightEdge - innerPad;
    getSectionStatusPillsA4(sec).forEach(sp => {
      const cleanSt = stabilizeBidiForPptx(sp.text);
      const pw = measurePillWidthIn(cleanSt, 7.2, 0.28, 1.05, 3.8);
      if (stCursorR - pw < MX + innerPad + 1.4) return;
      const sx = stCursorR - pw;
      slide.addShape(pres.ShapeType.roundRect, { x: sx, y: row2Y, w: pw, h: 0.21, rectRadius: 0.105, fill: { color: sp.bg }, line: { color: sp.border, width: 0.8 } });
      slide.addText(buildBidiRunsA4(cleanSt, { fontSize: 7.2, bold: true, color: sp.color }), { x: sx + 0.02, y: row2Y, w: pw - 0.04, h: 0.21, align: 'center', valign: 'middle', inset: 0, wrap: false, rtlMode: true });
      stCursorR = sx - 0.06;
    });
    let tgCursorL = MX + innerPad;
    (Array.isArray(sec.tags) ? sec.tags.filter(Boolean) : []).forEach(tg => {
      const cleanTg = stabilizeBidiForPptx(tg);
      const tw = measurePillWidthIn(cleanTg, 7.0, 0.24, 0.65, 2.2);
      if (tgCursorL + tw > stCursorR - 0.12) return;
      slide.addShape(pres.ShapeType.roundRect, { x: tgCursorL, y: row2Y + 0.01, w: tw, h: 0.19, rectRadius: 0.095, fill: { color: C_A4.WHITE }, line: { color: C_A4.SLATE_300, width: 0.7 } });
      slide.addText(buildBidiRunsA4(cleanTg, { fontSize: 7.0, bold: true, color: C_A4.SLATE_800 }), { x: tgCursorL + 0.02, y: row2Y + 0.01, w: tw - 0.04, h: 0.19, align: 'center', valign: 'middle', inset: 0, wrap: false, rtlMode: true });
      tgCursorL += tw + 0.05;
    });

    const hdY = row2Y + 0.25;
    slide.addShape('line', { x: MX + innerPad, y: hdY, w: CW - innerPad * 2, h: 0, line: { color: C_A4.SLATE_100, width: 0.8 } });

    const panelH = plan.panelH;
    const panelY = cardBottomY - panelH - 0.07;
    const stageY = hdY + 0.06;
    const stageH = Math.max(1.45, panelY - 0.06 - stageY);
    const stageX = MX + innerPad;
    const stageW = CW - innerPad * 2;

    const layoutType = sec.layoutType || 'comparison';
    const isDualStacked = (layoutType === 'dual_panorama' && sec.panoramaOrientation === 'stacked_vertical');
    const customPanoTitle = (sec.panoramaTitle && sec.panoramaTitle.trim()) ? sec.panoramaTitle.trim() : '';

    if (layoutType === 'stacked_panorama' || isDualStacked) {
      const gapY = 0.07;
      const eachH = (stageH - gapY) / 2;
      drawFittedImageWithSlotA4(slide, pres, beforeImgObj, { x: stageX, y: stageY, w: stageW, h: eachH }, isDualStacked ? 'لا توجد صورة (1)' : 'لا توجد صورة سابقة', customPanoTitle ? { text: customPanoTitle, fill: C_A4.SLATE_900, border: C_A4.AMBER_500, color: C_A4.AMBER_200, corner: 'center' } : { text: 'Before', fill: C_A4.ROSE_900, border: C_A4.ROSE_400, color: C_A4.WHITE, corner: 'top-right', width: 0.92 });
      drawFittedImageWithSlotA4(slide, pres, afterImgObj, { x: stageX, y: stageY + eachH + gapY, w: stageW, h: eachH }, isDualStacked ? 'لا توجد صورة (2)' : 'لا توجد صورة بعد التعديل', customPanoTitle ? null : { text: 'After', fill: C_A4.EMERALD_900, border: C_A4.EMERALD_500, color: C_A4.WHITE, corner: 'top-left', width: 0.92 });
    } else if (layoutType === 'single_panorama') {
      drawFittedImageWithSlotA4(slide, pres, afterImgObj || beforeImgObj, { x: stageX, y: stageY, w: stageW, h: stageH }, 'لا توجد صورة مسجلة للبانوراما', { text: customPanoTitle || 'نظرة بانورامية شاملة (Panorama View)', fill: C_A4.SLATE_900, border: C_A4.AMBER_500, color: C_A4.AMBER_200, corner: 'center' });
    } else {
      const gapX = 0.18;
      const eachW = (stageW - gapX) / 2;
      const isDualH = (layoutType === 'dual_panorama' && customPanoTitle);
      drawFittedImageWithSlotA4(slide, pres, beforeImgObj, { x: stageX + eachW + gapX, y: stageY, w: eachW, h: stageH }, isDualH ? 'لا توجد صورة (1)' : 'لا توجد صورة سابقة', isDualH ? { text: `${customPanoTitle} (1)`, fill: C_A4.SLATE_900, border: C_A4.AMBER_500, color: C_A4.AMBER_200, corner: 'top-right' } : { text: 'Before', fill: C_A4.ROSE_900, border: C_A4.ROSE_400, color: C_A4.WHITE, corner: 'top-right', width: 0.92 });
      drawFittedImageWithSlotA4(slide, pres, afterImgObj, { x: stageX, y: stageY, w: eachW, h: stageH }, isDualH ? 'لا توجد صورة (2)' : 'لا توجد صورة بعد التعديل', isDualH ? { text: `${customPanoTitle} (2)`, fill: C_A4.SLATE_900, border: C_A4.AMBER_500, color: C_A4.AMBER_200, corner: 'top-left' } : { text: 'After', fill: C_A4.EMERALD_900, border: C_A4.EMERALD_500, color: C_A4.WHITE, corner: 'top-left', width: 0.92 });
    }

    slide.addShape('line', { x: stageX, y: panelY, w: stageW, h: 0, line: { color: C_A4.SLATE_200, width: 0.8 } });
    const pGap = 0.18;
    const rpW = Number((stageW * 0.42).toFixed(3));
    const lpW = Number((stageW - rpW - pGap).toFixed(3));
    const rpX = stageX + lpW + pGap;
    const lpX = stageX;
    const cTopY = panelY + 0.04;

    let rCY = cTopY;
    if (plan.checklistCount > 0) {
      slide.addText(buildBidiRunsA4(`📋 معايير وملاحظات الـ VM (${plan.checklistCount}):`, { fontSize: 7.6, bold: true, color: C_A4.SLATE_700 }), { x: rpX, y: rCY, w: rpW, h: 0.17, align: 'right', valign: 'middle', inset: 0, rtlMode: true });
      rCY += 0.18;
      const cLimitY = (panelY + panelH) - (plan.hasActionBox ? 0.46 : 0.02);
      const availCH = Math.max(0.20, cLimitY - rCY);
      const rawCSum = plan.chipRowHeights.reduce((a, b) => a + b + 0.02, 0);
      const cScale = rawCSum > availCH ? (availCH / rawCSum) : 1;
      const cGapX = 0.06;
      const halfCW = (rpW - cGapX) / 2;
      plan.chipRows.forEach((row, rIdx) => {
        const rh = Number(Math.max(0.17, plan.chipRowHeights[rIdx] * cScale).toFixed(3));
        const drawChip16 = (it, cx, cw) => {
          const fillCol = it.kind === 'negative' ? C_A4.ROSE_50 : (it.kind === 'confirmed' ? C_A4.AMBER_50 : C_A4.SLATE_50);
          const borderCol = it.kind === 'negative' ? C_A4.ROSE_300 : (it.kind === 'confirmed' ? C_A4.AMBER_300 : C_A4.SLATE_300);
          const textCol = it.kind === 'negative' ? C_A4.ROSE_900 : (it.kind === 'confirmed' ? C_A4.AMBER_900 : C_A4.SLATE_700);
          slide.addShape(pres.ShapeType.roundRect, { x: cx, y: rCY, w: cw, h: rh, rectRadius: 0.035, fill: { color: fillCol }, line: { color: borderCol, width: 0.55 } });
          slide.addText(buildBidiRunsA4(it.text, { fontSize: Math.max(6.2, plan.chipFontPt - 0.6), bold: it.kind === 'negative', color: textCol }), { x: cx + 0.025, y: rCY, w: cw - 0.05, h: rh, align: 'right', valign: 'middle', inset: 0.01, rtlMode: true });
        };
        if (row.type === 'full') drawChip16(row.items[0], rpX, rpW);
        else {
          drawChip16(row.items[0], rpX + halfCW + cGapX, halfCW);
          if (row.items[1]) drawChip16(row.items[1], rpX, halfCW);
        }
        rCY += rh + 0.02 * cScale;
      });
    }
    if (plan.hasActionBox) {
      const isAct = plan.statuses.includes('management_action');
      const isFol = plan.statuses.includes('store_followup');
      const aH = 0.42;
      const aY = panelY + panelH - aH;
      slide.addShape(pres.ShapeType.roundRect, { x: rpX, y: aY, w: rpW, h: aH, rectRadius: 0.05, fill: { color: isAct ? C_A4.ROSE_50 : C_A4.AMBER_50 }, line: { color: isAct ? C_A4.ROSE_200 : C_A4.AMBER_200, width: 0.75 } });
      const aTitle = (isAct && isFol) ? '⚠️ متابعة للمتجر وطلب صيانة' : (isAct ? '🚨 طلب صيانة وتدخل إداري' : '⚠️ مهمة متابعة للفرع');
      slide.addText(buildBidiRunsA4(aTitle, { fontSize: 7.4, bold: true, color: isAct ? C_A4.ROSE_800 : C_A4.AMBER_900 }), { x: rpX + 0.06, y: aY + 0.02, w: rpW - 0.12, h: 0.17, align: 'right', valign: 'middle', inset: 0, rtlMode: true });
      const mhW = (rpW - 0.18) / 2;
      slide.addText(buildBidiRunsA4(`المسؤول: ${sec.actionAssignee || 'مدير المعرض'}`, { fontSize: 7.0, bold: true, color: C_A4.SLATE_800 }), { x: rpX + 0.09 + mhW, y: aY + 0.20, w: mhW, h: 0.19, align: 'right', valign: 'middle', inset: 0, rtlMode: true });
      slide.addText(buildBidiRunsA4(`التاريخ: ${sec.actionDueDate || 'خلال أسبوع'}`, { fontSize: 7.0, bold: true, color: C_A4.SLATE_800 }), { x: rpX + 0.06, y: aY + 0.20, w: mhW, h: 0.19, align: 'left', valign: 'middle', inset: 0, rtlMode: true });
    }

    slide.addText(buildBidiRunsA4('📋 تفاصيل ومبررات التعديل الميداني:', { fontSize: 8.0, bold: true, color: C_A4.SLATE_800 }), { x: lpX, y: cTopY, w: lpW, h: 0.18, align: 'right', valign: 'middle', inset: 0, rtlMode: true });
    slide.addShape('line', { x: lpX, y: cTopY + 0.19, w: lpW, h: 0, line: { color: C_A4.SLATE_200, width: 0.6 } });
    const jBoxY = cTopY + 0.21;
    const jBoxH = Math.max(0.38, (panelY + panelH) - jBoxY);
    if (plan.justs.length === 0) {
      slide.addText(buildBidiRunsA4('لا توجد ملاحظات تفصيلية مدونة لهذا القسم.', { fontSize: 7.8, italic: true, color: C_A4.SLATE_400 }), { x: lpX, y: jBoxY, w: lpW, h: jBoxH, align: 'right', valign: 'top', inset: 0, rtlMode: true });
    } else {
      const jfPt = Math.max(6.4, Number((plan.justFontPt - 0.5).toFixed(1)));
      const jRuns = [];
      plan.justs.forEach((txt, ji) => {
        jRuns.push({ text: '✔ ', options: { fontFace: PPTX_FONT_A4, fontSize: jfPt, bold: true, color: C_A4.AMBER_600, lang: 'ar-SA', rtlMode: true } });
        jRuns.push(...buildBidiRunsA4(txt, { fontSize: jfPt, color: C_A4.SLATE_800, breakLine: ji < plan.justs.length - 1 }));
      });
      slide.addText(jRuns, { x: lpX, y: jBoxY, w: lpW, h: jBoxH, align: 'right', valign: 'top', inset: 0, lineSpacingMultiple: 1.02, paraSpaceAfter: 1.4, rtlMode: true });
    }

    if (isMainLast) drawFooter16(slide);
  }

  return {
    pres,
    companyName,
    branchName,
    weekNumber: audit.weekNumber || 43,
    slideCount: pres.slides ? pres.slides.length : 0,
    failedImagesCount: preflight.failedCount || 0
  };
}

/**
 * الدالة الرئيسية لتوليد وتحميل ملف PowerPoint (شاشات الاجتماعات 16:9)
 */
export async function exportAuditToPptx() {
  const sections = currentAudit.sections || [];

  if (sections.length === 0) {
    showToast('⚠️ لا توجد أقسام موثقة في هذا التقرير لتصديرها إلى PowerPoint!', 'error');
    return;
  }

  try {
    showExportProgressOverlay(
      'تصدير عرض PowerPoint (16:9)',
      'جارٍ تجهيز الصور وفحص الأصول...',
      5
    );
    await yieldToBrowserFrame();

    const branding = getBrandingSettings();
    const preflight = await preflightExportAssets(currentAudit, branding, {
      onProgress: (done, total) => {
        const pct = total > 0 ? 6 + Math.round((done / total) * 29) : 35;
        updateExportProgressOverlay(
          total > 0 ? `جارٍ تجهيز الصور (${done}/${total})...` : 'جارٍ إعداد الشرائح...',
          pct
        );
      }
    });

    const { pres, companyName, branchName, weekNumber } = await buildAuditPptx16x9Presentation(
      currentAudit,
      branding,
      {
        preflight,
        onSlideProgress: (idx, total) => {
          const pct = 36 + Math.round((idx / Math.max(1, total)) * 46);
          updateExportProgressOverlay(`جارٍ تجهيز الشريحة ${idx} من ${total}...`, pct);
        }
      }
    );

    updateExportProgressOverlay('جارٍ فحص وحفظ حزمة PowerPoint...', 88);
    await yieldToBrowserFrame();

    const rawBytes = await pres.write({ outputType: 'uint8array' });
    const { buffer: sanitizedBytes } = await sanitizeA4PptxZipBuffer(rawBytes);

    const cleanCompany = (companyName || 'SAMX_VM').replace(/[\\/:*?"<>|]/g, '_').trim();
    const cleanBranch = branchName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'فرع';
    const fileName = `تقرير_تدقيق_${cleanCompany}_${cleanBranch}_أسبوع_${weekNumber}_16x9.pptx`;

    if (preflight.failedCount > 0) {
      showToast(`⚠️ تعذر تحميل ${preflight.failedCount} صورة وتم استبدالها ببطاقة بديلة آمنة`, 'warning');
    }

    updateExportProgressOverlay('جارٍ حفظ الملف...', 97);
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      downloadPptxUint8ArrayBrowser(sanitizedBytes, fileName);
    } else {
      await pres.writeFile({ fileName });
    }

    updateExportProgressOverlay('تم حفظ عرض PowerPoint بنجاح', 100);
    showToast(`🎉 تم تحميل عرض PowerPoint بنجاح: ${fileName}`, 'success');
  } catch (err) {
    console.error('exportAuditToPptx error:', err);
    showToast(`فشل تصدير ملف PowerPoint: ${err.message}`, 'error');
  } finally {
    hideExportProgressOverlay();
  }
}

// =============================================================================
// محرك A4 أفقي المطور (A4 Landscape — مطابق لتصميم تقرير الطباعة PDF بدقة 14 شريحة)
// =============================================================================

const PPTX_FONT_A4 = 'Cairo';
const A4_W = 11.69;
const A4_H = 8.27;
const A4_MX = 0.40;
const A4_TOP = 0.25;
const A4_CONTENT_W = A4_W - A4_MX * 2; // 10.89"
const A4_FOOTER_RESERVE_H = 0.38;

const C_A4 = {
  WHITE: 'FFFFFF',
  SLATE_50: 'F8FAFC',
  SLATE_100: 'F1F5F9',
  SLATE_200: 'E2E8F0',
  SLATE_300: 'CBD5E1',
  SLATE_400: '94A3B8',
  SLATE_500: '64748B',
  SLATE_600: '475569',
  SLATE_700: '334155',
  SLATE_800: '1E293B',
  SLATE_900: '0F172A',
  SLATE_950: '020617',
  AMBER_50: 'FFFBEB',
  AMBER_100: 'FEF3C7',
  AMBER_200: 'FDE68A',
  AMBER_300: 'FCD34D',
  AMBER_400: 'FACC15',
  AMBER_500: 'F59E0B',
  AMBER_600: 'D97706',
  AMBER_800: '92400E',
  AMBER_900: '78350F',
  AMBER_950: '451A03',
  EMERALD_50: 'ECFDF5',
  EMERALD_100: 'D1FAE5',
  EMERALD_200: 'A7F3D0',
  EMERALD_300: '6EE7B7',
  EMERALD_500: '10B981',
  EMERALD_600: '059669',
  EMERALD_800: '065F46',
  EMERALD_900: '064E3B',
  EMERALD_950: '022C22',
  TEAL_50: 'F0FDFA',
  TEAL_300: '5EEAD4',
  TEAL_800: '115E59',
  ROSE_50: 'FEF2F2',
  ROSE_200: 'FECACA',
  ROSE_300: 'FCA5A5',
  ROSE_400: 'F43F5E',
  ROSE_700: 'B91C1C',
  ROSE_800: '9F1239',
  ROSE_900: '881337',
  GREEN_50: 'F0FDF4',
  GREEN_300: '86EFAC',
  GREEN_700: '15803D',
  GREEN_800: '166534'
};

/**
 * تنقية النصوص من محارف التحكم وعلامات LRI/PDI المعطوبة التي تظهر كمربعات داخل PowerPoint
 * مع إصلاح اتجاه الأقواس والعبارات الإنجليزية عبر fixBrokenBidiText دون إدخال أي محارف U+2066..U+2069
 */
export function stabilizeBidiForPptx(str) {
  if (str === null || str === undefined) return '';
  let clean = fixBrokenBidiText(String(str));
  clean = clean
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/↳/g, ' ')
    .replace(/\(\(\s*([A-Za-z0-9][^()]*?)\s*\)\s+([^()]+?)\)/g, '($1 $2)')
    .replace(/\s{2,}/g, ' ')
    .trim();
  return clean;
}

const LTR_MIXED_TOKEN_REGEX = /(\([A-Za-z0-9][A-Za-z0-9\s&’'\-\/\.\+:]*\)|\b\d{4}[-\/]\d{1,2}[-\/]\d{1,2}\b|\b\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}\b|\b\d+(?:\.\d+)?%|(?:[A-Za-z]{2,}|[A-Za-z]\d+[A-Za-z0-9]*)(?:[’'][A-Za-z]+)?(?:(?:\s+|\/|&|-)[A-Za-z0-9]+(?:[’'][A-Za-z]+)?)*)/g;

/**
 * تقسيم النص المختلط (عربي + إنجليزي + تواريخ + نسب + أقواس) إلى مقاطع OOXML متوافقة
 * تُعلَّم فيها العربية بـ ar-SA والإنجليزية/التواريخ بـ en-US مع علامة LRM الآمنة (U+200E) عند الحاجة للأقواس والتواريخ
 * لمنع انعكاس الكلمات الإنجليزية مثل (Window Display) وColor Story وPOSM بدون أي مربعات LRI/PDI
 */
export function buildBidiRunsA4(rawStr, baseOpts = {}) {
  const clean = stabilizeBidiForPptx(rawStr);
  if (!clean) return [];

  const {
    breakLine = false,
    rtlMode: forcedRtl,
    ...styleOpts
  } = baseOpts;

  const hasArabic = /[\u0600-\u06FF]/.test(clean);
  if (!hasArabic) {
    return [{
      text: clean,
      options: {
        fontFace: PPTX_FONT_A4,
        ...styleOpts,
        lang: 'en-US',
        rtlMode: typeof forcedRtl === 'boolean' ? forcedRtl : false,
        ...(breakLine ? { breakLine: true } : {})
      }
    }];
  }

  const runs = [];
  let lastIdx = 0;
  LTR_MIXED_TOKEN_REGEX.lastIndex = 0;
  let match;

  while ((match = LTR_MIXED_TOKEN_REGEX.exec(clean)) !== null) {
    const start = match.index;
    const token = match[0];
    if (start > lastIdx) {
      const arSlice = clean.slice(lastIdx, start);
      if (arSlice) {
        runs.push({
          text: arSlice,
          options: {
            fontFace: PPTX_FONT_A4,
            ...styleOpts,
            lang: 'ar-SA',
            rtlMode: true
          }
        });
      }
    }

    const needsLrmAnchor = /[\(\)\-\/\s&%:]/.test(token);
    const wrappedToken = needsLrmAnchor ? `\u200E${token}\u200E` : token;
    runs.push({
      text: wrappedToken,
      options: {
        fontFace: PPTX_FONT_A4,
        ...styleOpts,
        lang: 'en-US',
        rtlMode: true
      }
    });
    lastIdx = start + token.length;
  }

  if (lastIdx < clean.length) {
    const tail = clean.slice(lastIdx);
    if (tail) {
      runs.push({
        text: tail,
        options: {
          fontFace: PPTX_FONT_A4,
          ...styleOpts,
          lang: 'ar-SA',
          rtlMode: true
        }
      });
    }
  }

  if (runs.length === 0) {
    runs.push({
      text: clean,
      options: {
        fontFace: PPTX_FONT_A4,
        ...styleOpts,
        lang: 'ar-SA',
        rtlMode: true
      }
    });
  }

  if (breakLine && runs.length > 0) {
    runs[runs.length - 1].options = {
      ...runs[runs.length - 1].options,
      breakLine: true
    };
  }

  return runs;
}

/**
 * تنظيف ملف .pptx الناتج من مكتبة pptxgenjs على مستوى OpenXML:
 * 1) إزالة تكرار وسم <a:pPr> داخل الفقرة الواحدة <a:p> (عيب معروف في pptxgenjs يسبب تداخل النصوص متعددة المقاطع)
 * 2) توحيد خط Theme العربي ليكون Cairo بدلاً من Times New Roman / Arial
 * 3) ضمان خلو كافة الشرائح من محارف U+2066..U+2069 و↳ وضبط endParaRPr للفقرات العربية
 */
/**
 * فحص صارم لسلامة نص XML عبر DOMParser في المتصفح وفحص بنيوي آمن في بيئة Node
 * يُرجع false فوراً عند أي خطأ parsererror أو استثناء لضمان التراجع الفوري للنسخة الأصلية
 */
export function isValidXmlText(xmlText) {
  if (!xmlText || typeof xmlText !== 'string') return false;
  const trimmed = xmlText.trim();
  if (!trimmed || !trimmed.startsWith('<')) return false;
  if (/[\x00-\x08\x0b\x0c\x0e-\x1f]/.test(trimmed)) return false;

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(trimmed, 'application/xml');
      if (!doc || !doc.documentElement) return false;
      return doc.getElementsByTagName('parsererror').length === 0;
    } catch (_) {
      return false;
    }
  }

  // فحص بنيوي صارم عند التشغيل بدون DOMParser (اختبارات Node)
  if (/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/.test(trimmed)) return false;
  const withoutDecl = trimmed.replace(/^<\?xml[\s\S]*?\?>\s*/, '');
  const rootOpen = withoutDecl.match(/^<([A-Za-z_][\w:.-]*)\b/);
  if (!rootOpen) return false;
  const rootTag = rootOpen[1];
  const isSelfClosing = new RegExp(`^<${rootTag}\\b[^>]*/>$`).test(withoutDecl);
  const hasClosingRoot = new RegExp(`</${rootTag}\\s*>$`).test(withoutDecl);
  return isSelfClosing || hasClosingRoot;
}

function escapeXmlTextSafe(val) {
  return String(val ?? '')
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
    .replace(/&(?!(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-fA-F]+);)/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function detectImageExtensionFromBytes(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return { ext: 'png', mime: 'image/png' };
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return { ext: 'jpg', mime: 'image/jpeg' };
  }
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46) {
    return { ext: 'gif', mime: 'image/gif' };
  }
  if (
    bytes[0] === 0x52 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x46 &&
    bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50
  ) {
    return { ext: 'webp', mime: 'image/webp' };
  }
  return null;
}

export async function sanitizeA4PptxZipBuffer(rawBuffer) {
  const zip = await JSZip.loadAsync(rawBuffer);
  const rolledBackFiles = [];

  const commitValidatedXml = (filePath, origXml, updatedXml) => {
    if (isValidXmlText(updatedXml)) {
      zip.file(filePath, updatedXml);
      return true;
    }
    console.warn(`sanitizeA4PptxZipBuffer: rolled back unsafe XML transform on ${filePath}`);
    rolledBackFiles.push(filePath);
    zip.file(filePath, origXml);
    return false;
  };

  // 1. تحديث خط العرض العربي في القالب theme1.xml ليتطابق مع Cairo
  const themeFile = zip.file('ppt/theme/theme1.xml');
  if (themeFile) {
    const origThemeXml = await themeFile.async('string');
    const updatedThemeXml = origThemeXml
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
      .replace(/<a:font script="Arab" typeface="(?:Times New Roman|Arial)"\s*\/>/g, '<a:font script="Arab" typeface="Cairo"/>')
      .replace(/(<a:majorFont>[\s\S]*?)<a:cs typeface=""\s*\/>/g, '$1<a:cs typeface="Cairo"/>')
      .replace(/(<a:minorFont>[\s\S]*?)<a:cs typeface=""\s*\/>/g, '$1<a:cs typeface="Cairo"/>');
    commitValidatedXml('ppt/theme/theme1.xml', origThemeXml, updatedThemeXml);
  }

  // 2. ترميز حقول <Company> وغيرها في docProps/app.xml وdocProps/core.xml لمنع كسر XML عند وجود & أو < أو >
  const appPropsFile = zip.file('docProps/app.xml');
  if (appPropsFile) {
    const origAppXml = await appPropsFile.async('string');
    const safeAppXml = origAppXml
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
      .replace(/<Company>([\s\S]*?)<\/Company>/g, (_, inner) => `<Company>${escapeXmlTextSafe(inner)}</Company>`);
    commitValidatedXml('docProps/app.xml', origAppXml, safeAppXml);
  }

  const corePropsFile = zip.file('docProps/core.xml');
  if (corePropsFile) {
    const origCoreXml = await corePropsFile.async('string');
    const safeCoreXml = origCoreXml.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '');
    commitValidatedXml('docProps/core.xml', origCoreXml, safeCoreXml);
  }

  // 3. إصلاح كل شريحة من الشرائح داخل ppt/slides/slide*.xml:
  // - إزالة محارف التحكم و U+2066..U+2069 ووسوم <a:ln></a:ln> الفارغة
  // - إزالة تكرار <a:pPr> وإلزام rtl="1" لأي فقرة تحتوي عربية + ضبط lang="ar-SA" في endParaRPr
  // - إعادة ترقيم <p:cNvPr id="..."/> بشكل فريد متسلسل داخل كل شريحة لمنع تعارض الجداول مع الأشكال (Slide 2)
  const slidePaths = Object.keys(zip.files)
    .filter(p => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
    .sort((a, b) => {
      const na = parseInt(a.match(/\d+/)?.[0] || '0', 10);
      const nb = parseInt(b.match(/\d+/)?.[0] || '0', 10);
      return na - nb;
    });

  for (const slidePath of slidePaths) {
    const origXml = await zip.file(slidePath).async('string');
    let xml = origXml
      .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\u2066-\u2069]/g, '')
      .replace(/<a:ln(?:\s[^>]*)?>\s*<\/a:ln>/g, '');

    xml = xml.replace(/<a:p(?:\s[^>]*)?>([\s\S]*?)<\/a:p>/g, (fullPara, inner) => {
      const openTagEnd = fullPara.indexOf('>') + 1;
      const openTag = fullPara.slice(0, openTagEnd);
      let firstPpr = null;
      let isRtlPara = false;

      // مطابقة كاملة لوسم <a:pPr> سواء كان مغلقاً ذاتياً أو يحتوي على وسوم فرعية ذاتية الإغلاق
      const withoutAllPpr = inner.replace(/<a:pPr\b(?:"[^"]*"|'[^']*'|[^'">])*(?:\/>|>[\s\S]*?<\/a:pPr>)/g, (pprTag) => {
        if (firstPpr === null) {
          firstPpr = pprTag;
          isRtlPara = /rtl="1"/.test(pprTag);
        }
        return '';
      });

      const paraHasArabic = /[\u0600-\u06FF]/.test(withoutAllPpr);
      if (firstPpr && paraHasArabic && !isRtlPara) {
        if (/\brtl="0"/.test(firstPpr)) {
          firstPpr = firstPpr.replace(/\brtl="0"/, 'rtl="1"');
        } else {
          firstPpr = firstPpr.replace(/^<a:pPr\b/, '<a:pPr rtl="1"');
        }
        isRtlPara = true;
      }

      const rebuiltInner = firstPpr ? `${firstPpr}${withoutAllPpr}` : withoutAllPpr;
      const finalInner = isRtlPara
        ? rebuiltInner.replace(/<a:endParaRPr\b([^>]*?)lang="en-US"/g, '<a:endParaRPr$1lang="ar-SA"')
        : rebuiltInner;

      return `${openTag}${finalInner}</a:p>`;
    });

    let nextShapeId = 1;
    xml = xml.replace(/<p:cNvPr\b([^>]*?)(\/?)>/g, (_, attrs, slash) => {
      const idStr = String(nextShapeId++);
      const fixedAttrs = /\bid="/.test(attrs)
        ? attrs.replace(/\bid="[^"]*"/, `id="${idStr}"`)
        : ` id="${idStr}"${attrs}`;
      return `<p:cNvPr${fixedAttrs}${slash}>`;
    });

    commitValidatedXml(slidePath, origXml, xml);
  }

  // 4. فحص ملفات الوسائط والتأكد من وجود إعلانات OPC Default وOverride سليمة في [Content_Types].xml
  const mediaExtsPresent = new Map();
  const mediaPaths = Object.keys(zip.files).filter(p => /^ppt\/media\/[^/]+$/i.test(p) && !zip.files[p].dir);
  for (const mp of mediaPaths) {
    const extMatch = mp.match(/\.([a-z0-9]+)$/i);
    const ext = extMatch ? extMatch[1].toLowerCase() : '';
    const bytes = await zip.file(mp).async('uint8array');
    const detected = detectImageExtensionFromBytes(bytes);
    if (ext) {
      const fallbackMime = ext === 'png'
        ? 'image/png'
        : (ext === 'gif' ? 'image/gif' : (ext === 'webp' ? 'image/webp' : 'image/jpeg'));
      mediaExtsPresent.set(ext, detected?.mime || fallbackMime);
    }
  }

  const ctFile = zip.file('[Content_Types].xml');
  if (ctFile) {
    const origCt = await ctFile.async('string');
    let updatedCt = origCt.replace(/<Override\s+[^>]*PartName="([^"]+)"[^>]*\/>\s*/g, (tag, partName) => {
      const normalized = String(partName || '').replace(/^\/+/, '');
      return normalized && zip.file(normalized) ? tag : '';
    });

    for (const [ext, mime] of mediaExtsPresent.entries()) {
      const hasDefault = new RegExp(`<Default\\s+[^>]*Extension="${ext}"`, 'i').test(updatedCt);
      if (!hasDefault) {
        updatedCt = updatedCt.replace(
          /<Types\b([^>]*)>/,
          `<Types$1><Default Extension="${ext}" ContentType="${mime}"/>`
        );
      }
    }

    commitValidatedXml('[Content_Types].xml', origCt, updatedCt);
  }

  const sanitized = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  return {
    buffer: sanitized,
    slideCount: slidePaths.length,
    rolledBackFiles
  };
}

/**
 * استخراج الأبعاد الحقيقية (width, height) لصورة Base64 من ترويسة PNG / JPEG / GIF / WebP بدون DOM
 */
export function extractBase64ImageDimensions(dataUrl) {
  if (!dataUrl || typeof dataUrl !== 'string') return null;
  const idx = dataUrl.toLowerCase().indexOf('base64,');
  if (idx === -1) return null;
  const b64 = dataUrl.slice(idx + 7).replace(/[\r\n\s]/g, '');
  if (b64.length < 24) return null;

  try {
    const sampleB64 = b64.slice(0, Math.min(b64.length, 88000));
    const aligned = sampleB64.slice(0, sampleB64.length - (sampleB64.length % 4));
    const bin = typeof atob === 'function'
      ? atob(aligned)
      : Buffer.from(aligned, 'base64').toString('binary');
    const len = bin.length;
    if (len < 16) return null;

    const u8 = (i) => bin.charCodeAt(i) & 0xff;
    const u16be = (i) => (u8(i) << 8) | u8(i + 1);
    const u16le = (i) => u8(i) | (u8(i + 1) << 8);
    const u32be = (i) => ((u8(i) << 24) | (u8(i + 1) << 16) | (u8(i + 2) << 8) | u8(i + 3)) >>> 0;

    if (len >= 24 && u8(0) === 0x89 && u8(1) === 0x50 && u8(2) === 0x4e && u8(3) === 0x47) {
      const width = u32be(16);
      const height = u32be(20);
      if (width > 0 && height > 0) return { width, height };
    }

    if (len >= 10 && u8(0) === 0x47 && u8(1) === 0x49 && u8(2) === 0x46) {
      const width = u16le(6);
      const height = u16le(8);
      if (width > 0 && height > 0) return { width, height };
    }

    if (len >= 4 && u8(0) === 0xff && u8(1) === 0xd8) {
      let pos = 2;
      while (pos + 4 < len) {
        while (pos < len && u8(pos) !== 0xff) pos++;
        while (pos < len && u8(pos) === 0xff) pos++;
        if (pos >= len) break;
        const marker = u8(pos);
        pos++;
        if (marker === 0xd8 || marker === 0xd9 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
          continue;
        }
        if (pos + 2 > len) break;
        const segLen = u16be(pos);
        if (segLen < 2) break;
        const isSof = (marker >= 0xc0 && marker <= 0xc3) ||
          (marker >= 0xc5 && marker <= 0xc7) ||
          (marker >= 0xc9 && marker <= 0xcb) ||
          (marker >= 0xcd && marker <= 0xcf);
        if (isSof && pos + 7 < len) {
          const height = u16be(pos + 3);
          const width = u16be(pos + 5);
          if (width > 0 && height > 0) return { width, height };
        }
        pos += segLen;
      }
    }

    if (len >= 30 && u8(0) === 0x52 && u8(1) === 0x49 && u8(2) === 0x46 && u8(3) === 0x46 &&
        u8(8) === 0x57 && u8(9) === 0x45 && u8(10) === 0x42 && u8(11) === 0x50) {
      const chunk = bin.slice(12, 16);
      if (chunk === 'VP8X' && len >= 30) {
        const width = 1 + (u8(24) | (u8(25) << 8) | (u8(26) << 16));
        const height = 1 + (u8(27) | (u8(28) << 8) | (u8(29) << 16));
        return { width, height };
      }
      if (chunk === 'VP8L' && len >= 25) {
        const b0 = u8(21), b1 = u8(22), b2 = u8(23), b3 = u8(24);
        const width = 1 + (b0 | ((b1 & 0x3f) << 8));
        const height = 1 + (((b1 & 0xc0) >> 6) | (b2 << 2) | ((b3 & 0x0f) << 10));
        return { width, height };
      }
      if (chunk === 'VP8 ' && len >= 30) {
        const width = u16le(26) & 0x3fff;
        const height = u16le(28) & 0x3fff;
        if (width > 0 && height > 0) return { width, height };
      }
    }
  } catch (e) {
    return null;
  }
  return null;
}

function getBrowserImageDimensions(src) {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined' || !src) return resolve(null);
    try {
      const img = new Image();
      img.onload = () => {
        const w = img.naturalWidth || img.width;
        const h = img.naturalHeight || img.height;
        resolve(w > 0 && h > 0 ? { width: w, height: h } : null);
      };
      img.onerror = () => resolve(null);
      setTimeout(() => resolve(null), 1500);
      img.src = src;
    } catch (e) {
      resolve(null);
    }
  });
}

async function preparePptxImageWithMeta(src, options = {}) {
  const baseObj = await preparePptxImage(src, options);
  if (!baseObj || !baseObj.data || !isStrictPptxImageDataUrl(baseObj.data)) return null;
  let dims = (baseObj.naturalW > 0 && baseObj.naturalH > 0)
    ? { width: baseObj.naturalW, height: baseObj.naturalH }
    : extractBase64ImageDimensions(baseObj.data);
  if (!dims && typeof Image !== 'undefined') {
    dims = await getBrowserImageDimensions(baseObj.data);
  }
  return {
    data: baseObj.data,
    naturalW: dims?.width || 0,
    naturalH: dims?.height || 0,
    failed: Boolean(baseObj.failed)
  };
}

export function fitContainBox(boxX, boxY, boxW, boxH, naturalW, naturalH) {
  if (!naturalW || !naturalH || naturalW <= 0 || naturalH <= 0) {
    return { x: boxX, y: boxY, w: boxW, h: boxH };
  }
  const boxRatio = boxW / boxH;
  const imgRatio = naturalW / naturalH;
  let fitW = boxW;
  let fitH = boxH;
  if (imgRatio > boxRatio) {
    fitW = boxW;
    fitH = boxW / imgRatio;
  } else {
    fitH = boxH;
    fitW = boxH * imgRatio;
  }
  return {
    x: Number((boxX + (boxW - fitW) / 2).toFixed(4)),
    y: Number((boxY + (boxH - fitH) / 2).toFixed(4)),
    w: Number(fitW.toFixed(4)),
    h: Number(fitH.toFixed(4))
  };
}

function getReadinessBadgeColors(scoreResult, hasSections) {
  if (!hasSections || !scoreResult || scoreResult.label === '—') {
    return { bg: C_A4.SLATE_100, border: C_A4.SLATE_300, text: C_A4.SLATE_600 };
  }
  const pct = Number(scoreResult.percent || 0);
  if (pct >= 88) {
    return { bg: C_A4.EMERALD_100, border: C_A4.EMERALD_300, text: C_A4.EMERALD_800 };
  }
  if (pct >= 75) {
    return { bg: C_A4.AMBER_100, border: C_A4.AMBER_300, text: C_A4.AMBER_800 };
  }
  return { bg: C_A4.ROSE_50, border: C_A4.ROSE_300, text: C_A4.ROSE_700 };
}

/**
 * حساب عدد الأسطر الملتفة الفعلي لخط Cairo وفق عرض المحارف بالبوصة وفواصل الأسطر الصريحة
 */
export function measureWrappedLinesCairo(text, boxWidthIn = 4.0, fontPt = 8.5) {
  const s = stabilizeBidiForPptx(text);
  if (!s) return 1;
  const usableW = Math.max(0.28, boxWidthIn - 0.06);
  const paragraphs = s.split(/\r?\n/);
  let totalLines = 0;

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      totalLines += 1;
      continue;
    }
    let paraWidthIn = 0;
    for (const ch of trimmed) {
      if (/[\u0600-\u06FF]/.test(ch)) {
        paraWidthIn += fontPt * 0.0067;
      } else if (/[A-Z]/.test(ch)) {
        paraWidthIn += fontPt * 0.0085;
      } else if (/[a-z0-9]/.test(ch)) {
        paraWidthIn += fontPt * 0.0066;
      } else if (/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/u.test(ch)) {
        paraWidthIn += fontPt * 0.0115;
      } else if (ch === ' ') {
        paraWidthIn += fontPt * 0.0040;
      } else {
        paraWidthIn += fontPt * 0.0052;
      }
    }
    const wordWrapFactor = 1.07;
    totalLines += Math.max(1, Math.ceil((paraWidthIn * wordWrapFactor) / usableW));
  }
  return Math.max(1, totalLines);
}

function estimateWrappedLines(text, boxWidthOrChars = 60, fontPt = 8.5) {
  if (boxWidthOrChars > 10) {
    const s = stabilizeBidiForPptx(text);
    if (!s) return 1;
    return Math.max(1, Math.ceil(s.length / Math.max(12, boxWidthOrChars)));
  }
  return measureWrappedLinesCairo(text, boxWidthOrChars, fontPt);
}

function calibrateMatrixFontPt(strengthsList, pendingList, availGridH, colWidthsIn = [2.94, 2.72], startPt = 8.1, minPt = 6.7) {
  const maxRows = Math.max(strengthsList.length, pendingList.length);
  if (maxRows === 0) return startPt;

  for (let pt = startPt; pt >= minPt; pt = Number((pt - 0.25).toFixed(2))) {
    const lineH = pt * 0.0175;
    const cellPadH = pt >= 7.6 ? 0.065 : 0.048;
    const headerH = 0.26;

    const sHeight = headerH + strengthsList.reduce((sum, r) => {
      const l1 = measureWrappedLinesCairo(r.title, colWidthsIn[0] * 0.38, pt);
      const l2 = measureWrappedLinesCairo(r.standardsSummary, colWidthsIn[0], pt);
      return sum + Math.max(l1, l2) * lineH + cellPadH;
    }, 0);

    const pHeight = headerH + pendingList.reduce((sum, r) => {
      const l1 = measureWrappedLinesCairo(r.title, colWidthsIn[1] * 0.40, pt);
      const l2 = measureWrappedLinesCairo(r.actionNotes, colWidthsIn[1], pt);
      return sum + Math.max(l1, l2, 2.2) * lineH + cellPadH;
    }, 0);

    if (Math.max(sHeight, pHeight) <= availGridH) {
      return pt;
    }
  }
  return minPt;
}

function measurePillWidthIn(text, fontSizePt = 8.5, extraIn = 0.36, minW = 0.88, maxW = 4.9) {
  const clean = stabilizeBidiForPptx(text);
  const emojiCount = (clean.match(/[\u{1F300}-\u{1FAFF}\u2600-\u27BF]/gu) || []).length;
  const est = clean.length * (fontSizePt * 0.0098) + emojiCount * 0.09 + extraIn;
  return Number(Math.max(minW, Math.min(maxW, est)).toFixed(3));
}

/**
 * اختصار واضح وموزون لعبارات صفوف المصفوفة التنفيذية لبقاء جميع البنود في شريحة واحدة متوازنة
 * دون حذف أي قسم أو تغيير بيانات، بينما تظل التفاصيل الكاملة في شرائح الأقسام
 */
function summarizeMatrixRowText(text, maxChars = 98) {
  const clean = stabilizeBidiForPptx(text);
  if (!clean || clean.length <= maxChars) return clean;

  const clauses = clean
    .split(/\s*(?:•|؛|\|)\s*|\.\s+/)
    .map(c => c.trim())
    .filter(Boolean);

  if (clauses.length > 1) {
    let acc = '';
    for (const cl of clauses) {
      const candidate = acc ? `${acc} • ${cl}` : cl;
      if (candidate.length <= maxChars) {
        acc = candidate;
      } else if (!acc) {
        acc = cl;
        break;
      } else {
        break;
      }
    }
    if (acc && acc.length <= maxChars) return acc;
  }

  const cut = clean.slice(0, maxChars - 1);
  const lastSpace = cut.lastIndexOf(' ');
  const safeHead = lastSpace > Math.floor(maxChars * 0.55) ? cut.slice(0, lastSpace) : cut;
  return `${safeHead.replace(/[،:\-\s•]+$/, '')}…`;
}

function buildMatrixDatasets(sections = []) {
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
          rawStandardsSummary: displaySummary,
          statusText: isDual ? 'منجز + متابعة' : 'منجز ميدانياً',
          isDual
        });
      }
    }

    if (sem.nature === 'dual' || sem.nature === 'negative') {
      pendingList.push({
        num: idx + 1,
        title: sem.cleanTitle,
        rawActionNotes: sem.fullPendingText || sem.primaryPending || 'متابعة المعايير اليومية والتشغيلية بالقسم',
        assignee: sem.assignee,
        dueDate: sem.dueDate || 'خلال أسبوع',
        statusLabel: sem.isAction ? 'طلب صيانة / إدارة' : 'متابعة المعرض',
        isAction: Boolean(sem.isAction)
      });
    }
  });

  // موازنة طول الوصف المختصر ليتسع الجدولان بالكامل في شريحة واحدة دون أي ترحيل
  const sMaxChars = strengthsList.length >= 10 ? 78 : (strengthsList.length >= 7 ? 96 : 125);
  const pMaxChars = pendingList.length >= 9 ? 86 : (pendingList.length >= 6 ? 108 : 138);

  strengthsList.forEach((row) => {
    row.standardsSummary = summarizeMatrixRowText(row.rawStandardsSummary, sMaxChars);
  });
  pendingList.forEach((row) => {
    row.actionNotes = summarizeMatrixRowText(row.rawActionNotes, pMaxChars);
  });

  return { strengthsList, pendingList };
}

function buildSummaryPointRichRunsA4(pointText, fontSize = 9.0) {
  const cleaned = stabilizeBidiForPptx(cleanSummaryPointText ? cleanSummaryPointText(pointText) : String(pointText || '').trim());
  if (!cleaned) return [];

  let colonIdx = -1;
  const matchAction = cleaned.match(/:\s*(تم إنجاز التطوير الميداني|رصد قصور يتطلب المعالجة|رصد ملحوظة تتطلب المعالجة|تم إنجاز|رصد قصور|رصد ملحوظة|إعادة|تنسيق|ترتيب|ضبط|مراجعة|تطبيق|إحلال|تحرير|تطوير|نقل|توحيد|تكليف|طلب)/);
  if (matchAction && matchAction.index !== undefined) {
    colonIdx = matchAction.index;
  } else {
    colonIdx = cleaned.indexOf(':');
  }

  const runs = [];
  let body = cleaned;
  if (colonIdx > 0 && colonIdx < 95) {
    const rawTitle = cleaned.substring(0, colonIdx).trim();
    const title = sanitizeSectionTitle(rawTitle).replace(/[:\.\s]+$/, '');
    runs.push(...buildBidiRunsA4(`${title}: `, { fontSize, bold: true, color: C_A4.SLATE_950 }));
    body = cleaned.substring(colonIdx + 1).trim();
  }

  const segments = body.split(/\s*\|\s*/).filter(Boolean);
  segments.forEach((seg, segIdx) => {
    if (segIdx > 0) {
      runs.push({
        text: '  |  ',
        options: { fontFace: PPTX_FONT_A4, fontSize, bold: true, color: C_A4.SLATE_400, lang: 'ar-SA', rtlMode: true }
      });
    }
    const trimSeg = seg.trim();

    if (trimSeg.includes('تم إنجاز التطوير الميداني — ')) {
      const rest = trimSeg.replace('تم إنجاز التطوير الميداني — ', '');
      runs.push({
        text: 'تم إنجاز التطوير الميداني — ',
        options: { fontFace: PPTX_FONT_A4, fontSize: Number((fontSize - 0.3).toFixed(1)), bold: true, color: C_A4.EMERALD_800, lang: 'ar-SA', rtlMode: true }
      });
      runs.push(...buildBidiRunsA4(rest, { fontSize, color: C_A4.SLATE_800 }));
    } else if (trimSeg.includes('رصد قصور يتطلب المعالجة — ') || trimSeg.includes('رصد ملحوظة تتطلب المعالجة — ')) {
      const rest = trimSeg
        .replace('رصد قصور يتطلب المعالجة — ', '')
        .replace('رصد ملحوظة تتطلب المعالجة — ', '');
      runs.push({
        text: 'رصد قصور يتطلب المعالجة — ',
        options: { fontFace: PPTX_FONT_A4, fontSize: Number((fontSize - 0.3).toFixed(1)), bold: true, color: C_A4.ROSE_800, lang: 'ar-SA', rtlMode: true }
      });
      runs.push(...buildBidiRunsA4(rest, { fontSize, color: C_A4.SLATE_800 }));
    } else if (/^تكليف متابعة/.test(trimSeg)) {
      const cp = trimSeg.indexOf(':');
      if (cp > 0) {
        runs.push(...buildBidiRunsA4(`${trimSeg.slice(0, cp).trim()}: `, { fontSize: Number((fontSize - 0.3).toFixed(1)), bold: true, color: C_A4.AMBER_800 }));
        runs.push(...buildBidiRunsA4(trimSeg.slice(cp + 1).trim(), { fontSize, bold: true, color: C_A4.AMBER_900 }));
      } else {
        runs.push(...buildBidiRunsA4(trimSeg, { fontSize, bold: true, color: C_A4.AMBER_800 }));
      }
    } else if (/^(تكليف عاجل|طلب صيانة)/.test(trimSeg)) {
      const cp = trimSeg.indexOf(':');
      if (cp > 0) {
        runs.push(...buildBidiRunsA4(`${trimSeg.slice(0, cp).trim()}: `, { fontSize: Number((fontSize - 0.3).toFixed(1)), bold: true, color: C_A4.ROSE_700 }));
        runs.push(...buildBidiRunsA4(trimSeg.slice(cp + 1).trim(), { fontSize, bold: true, color: C_A4.ROSE_900 }));
      } else {
        runs.push(...buildBidiRunsA4(trimSeg, { fontSize, bold: true, color: C_A4.ROSE_700 }));
      }
    } else {
      runs.push(...buildBidiRunsA4(trimSeg, { fontSize, color: C_A4.SLATE_800 }));
    }
  });

  return runs;
}

/**
 * رسم عبارة الاعتماد السفلية القانونية الموحدة أسفل آخر شريحة تحتوي على محتوى فقط ضمن هوامش A4
 */
function drawComplianceFooterA4(slide, footerDisclaimer) {
  if (!footerDisclaimer || !footerDisclaimer.trim()) return;
  const lineY = A4_H - 0.40;
  slide.addShape('line', {
    x: A4_MX,
    y: lineY,
    w: A4_CONTENT_W,
    h: 0,
    line: { color: C_A4.SLATE_200, width: 0.9 }
  });
  slide.addText(buildBidiRunsA4(footerDisclaimer.trim(), {
    fontSize: 8.5,
    color: C_A4.SLATE_500
  }), {
    x: A4_MX,
    y: lineY + 0.04,
    w: A4_CONTENT_W,
    h: 0.28,
    align: 'center',
    valign: 'middle',
    inset: 0,
    rtlMode: true
  });
}

function getSectionStatusPillsA4(sec) {
  const statuses = getSectionStatuses(sec);
  return statuses.map((st) => {
    const rawSubs = getSectionSubOptions(sec, st);
    const subOptions = (st === 'resolved')
      ? rawSubs.filter(s => s && s !== 'معالجة كاملة 100%' && s !== 'معالجة كاملة' && !s.includes('100%'))
      : rawSubs;
    const hasSub = subOptions.length > 0;
    if (st === 'resolved') {
      return {
        text: hasSub ? `تم المعالجة ميدانياً: ${subOptions.join('، ')} ✅` : 'تم المعالجة ميدانياً ✅',
        bg: C_A4.GREEN_50,
        border: C_A4.GREEN_300,
        color: C_A4.GREEN_700
      };
    }
    if (st === 'store_followup') {
      return {
        text: hasSub ? `متابعة الفرع: ${subOptions.join('، ')} ⏳` : 'متابعة الفرع ⏳',
        bg: C_A4.AMBER_50,
        border: C_A4.AMBER_300,
        color: C_A4.AMBER_800
      };
    }
    return {
      text: hasSub ? `تتطلب صيانة/إدارة: ${subOptions.join('، ')} ⚠️` : 'طلب صيانة / إدارة ⚠️',
      bg: C_A4.ROSE_50,
      border: C_A4.ROSE_300,
      color: C_A4.ROSE_700
    };
  });
}

/**
 * تخطيط شريحة القسم الواحد (1 Slide Per Section — بدون أي شرائح تتمة أو قص للنصوص)
 * يتبع تدرج الكثافة المطابق للـ PDF (normal / dense / ultraDense) بتضييق بسيط في إطار الصور عند الكثافة
 */
function prepareSectionPlanA4(sec, idx, opts = {}) {
  const checklist = Array.isArray(sec?.checklist) ? sec.checklist.filter(Boolean) : [];
  const justs = getDynamicJustifications(sec).map(stabilizeBidiForPptx).filter(Boolean);
  const statuses = getSectionStatuses(sec);
  const isResolvedSection = statuses.includes('resolved');
  const hasActionBox = statuses.includes('store_followup') || statuses.includes('management_action');

  const checklistItems = checklist.map((rawItem) => {
    const item = stabilizeBidiForPptx(rawItem);
    const isNeg = isNegativeOrUnappliedFinding(item, null);
    if (isNeg) {
      return {
        kind: 'negative',
        text: `• ${formatNegativeChecklistLabel(item)}`
      };
    }
    if (!isResolvedSection) {
      return {
        kind: 'inspect',
        text: `معيار فحص: ${item}`
      };
    }
    return {
      kind: 'confirmed',
      text: `✓ معيار مؤكد: ${item}`
    };
  });

  const chipRows = [];
  let pendingPair = [];
  checklistItems.forEach((it) => {
    if (it.text.length > 42) {
      if (pendingPair.length > 0) {
        chipRows.push({ type: 'pair', items: pendingPair });
        pendingPair = [];
      }
      chipRows.push({ type: 'full', items: [it] });
    } else {
      pendingPair.push(it);
      if (pendingPair.length === 2) {
        chipRows.push({ type: 'pair', items: pendingPair });
        pendingPair = [];
      }
    }
  });
  if (pendingPair.length > 0) {
    chipRows.push({ type: 'pair', items: pendingPair });
  }

  const totalJustChars = justs.reduce((s, j) => s + j.length, 0);
  const totalCheckChars = checklistItems.reduce((s, c) => s + c.text.length, 0);
  const isUltraDense = justs.length >= 9 || checklistItems.length >= 8 || (totalJustChars + totalCheckChars) >= 620;
  const isDense = !isUltraDense && (justs.length >= 5 || checklistItems.length >= 5 || (totalJustChars + totalCheckChars) >= 340);

  const chipFontPt = isUltraDense ? 7.3 : (isDense ? 7.6 : 8.0);
  const justFontPt = isUltraDense ? 7.8 : (isDense ? 8.2 : 8.6);
  const justBoxWidthIn = opts.justBoxWidthIn || 5.92;
  const chipFullWidthIn = opts.chipFullWidthIn || 4.25;
  const justLineH = justFontPt * 0.0195;

  const chipRowHeights = chipRows.map((row) => {
    if (row.type === 'full') {
      const lines = measureWrappedLinesCairo(row.items[0].text, chipFullWidthIn, chipFontPt);
      return Math.max(0.22, lines * 0.145 + 0.065);
    }
    const maxLines = Math.max(...row.items.map(it => measureWrappedLinesCairo(it.text, chipFullWidthIn / 2 - 0.05, chipFontPt)));
    return Math.max(0.22, maxLines * 0.145 + 0.065);
  });

  const rightChecklistH = checklistItems.length > 0
    ? 0.24 + chipRowHeights.reduce((a, b) => a + b + 0.032, 0)
    : 0;
  const actionBoxH = hasActionBox ? 0.52 : 0;
  const neededRightH = rightChecklistH + (hasActionBox ? (checklistItems.length > 0 ? 0.05 : 0.04) + actionBoxH : 0);

  const estJustLines = justs.length === 0
    ? 1
    : justs.reduce((sum, txt) => sum + measureWrappedLinesCairo(`✔ ${txt}`, justBoxWidthIn, justFontPt), 0);
  const neededLeftH = 0.26 + estJustLines * justLineH + Math.max(0, justs.length - 1) * 0.03;

  const isStacked = (sec?.layoutType === 'stacked_panorama') ||
    (sec?.layoutType === 'dual_panorama' && sec?.panoramaOrientation === 'stacked_vertical');
  const defaultMaxPanelH = isStacked ? 2.75 : 3.25;
  const maxAllowedPanelH = typeof opts.maxPanelH === 'number' ? Math.min(defaultMaxPanelH, opts.maxPanelH) : defaultMaxPanelH;
  const minPanelH = typeof opts.minPanelH === 'number' ? opts.minPanelH : 1.48;
  const rawPanelH = Math.max(minPanelH, Math.max(neededRightH, neededLeftH) + 0.10);
  const panelH = Number(Math.min(maxAllowedPanelH, rawPanelH).toFixed(3));

  let finalJustFontPt = justFontPt;
  let finalChipFontPt = chipFontPt;
  if (rawPanelH > maxAllowedPanelH) {
    const ratio = (maxAllowedPanelH - 0.28) / Math.max(0.5, neededLeftH - 0.26);
    finalJustFontPt = Number(Math.max(6.8, justFontPt * Math.sqrt(Math.min(1, ratio))).toFixed(1));
    finalChipFontPt = Number(Math.max(6.7, chipFontPt * 0.92).toFixed(1));
  }

  return {
    sec,
    idx,
    statuses,
    hasActionBox,
    isDense,
    isUltraDense,
    panelH,
    checklistCount: checklistItems.length,
    chipRows,
    chipRowHeights,
    chipFontPt: finalChipFontPt,
    justs,
    justFontPt: finalJustFontPt
  };
}

function drawFloatingImageBadgeA4(slide, pres, { x, y, text, fill, border, color = C_A4.WHITE, width }) {
  const clean = stabilizeBidiForPptx(text);
  const isArabic = /[\u0600-\u06FF]/.test(clean);
  const pillW = width || measurePillWidthIn(clean, 8.2, 0.30, 0.88, 3.6);
  const pillH = 0.23;
  slide.addShape(pres.ShapeType.roundRect, {
    x,
    y,
    w: pillW,
    h: pillH,
    rectRadius: 0.115,
    fill: { color: fill },
    line: { color: border, width: 1.0 }
  });
  slide.addText(buildBidiRunsA4(clean, {
    fontSize: 8.2,
    bold: true,
    color,
    rtlMode: isArabic
  }), {
    x,
    y,
    w: pillW,
    h: pillH,
    align: 'center',
    valign: 'middle',
    inset: 0,
    wrap: false,
    rtlMode: isArabic
  });
}

function drawFittedImageWithSlotA4(slide, pres, imgObj, slot, emptyText, badgeSpec = null) {
  const pad = 0.03;
  const innerX = slot.x + pad;
  const innerY = slot.y + pad;
  const innerW = Math.max(0.2, slot.w - pad * 2);
  const innerH = Math.max(0.2, slot.h - pad * 2);

  const strictImgData = normalizeStrictExportImageDataUrl(imgObj?.data);
  const canRenderStrictImage = Boolean(imgObj && strictImgData && isStrictPptxImageDataUrl(strictImgData));

  if (canRenderStrictImage) {
    const hasDims = imgObj.naturalW > 0 && imgObj.naturalH > 0;
    const fittedBox = hasDims
      ? fitContainBox(innerX, innerY, innerW, innerH, imgObj.naturalW, imgObj.naturalH)
      : { x: innerX, y: innerY, w: innerW, h: innerH };

    // الإطار يلتصق تماماً بأبعاد الصورة المتكيفة دون فراغات رمادية زائدة حول الصور الطولية أو البانورامية
    slide.addShape(pres.ShapeType.roundRect, {
      x: Number((fittedBox.x - pad).toFixed(4)),
      y: Number((fittedBox.y - pad).toFixed(4)),
      w: Number((fittedBox.w + pad * 2).toFixed(4)),
      h: Number((fittedBox.h + pad * 2).toFixed(4)),
      rectRadius: 0.07,
      fill: { color: C_A4.WHITE },
      line: { color: C_A4.SLATE_200, width: 0.85 }
    });

    try {
      slide.addImage({
        data: strictImgData,
        x: fittedBox.x,
        y: fittedBox.y,
        w: fittedBox.w,
        h: fittedBox.h
      });
    } catch (err) {
      slide.addText(buildBidiRunsA4(emptyText || 'تعذر إدراج الصورة', {
        fontSize: 9.5,
        color: C_A4.SLATE_500
      }), {
        x: innerX,
        y: innerY,
        w: innerW,
        h: innerH,
        align: 'center',
        valign: 'middle',
        inset: 0.04,
        rtlMode: true
      });
    }

    if (badgeSpec && badgeSpec.text) {
      const maxBadgeW = Math.max(0.68, fittedBox.w - 0.14);
      const bw = Math.min(maxBadgeW, badgeSpec.width || measurePillWidthIn(badgeSpec.text, 8.2, 0.30, 0.84, 3.6));
      let bx = fittedBox.x + (fittedBox.w - bw) / 2;
      if (badgeSpec.corner === 'top-right') {
        bx = Math.max(fittedBox.x + 0.06, fittedBox.x + fittedBox.w - bw - 0.08);
      } else if (badgeSpec.corner === 'top-left') {
        bx = Math.min(fittedBox.x + fittedBox.w - bw - 0.06, fittedBox.x + 0.08);
      }
      const by = fittedBox.y + 0.08;
      drawFloatingImageBadgeA4(slide, pres, {
        x: bx,
        y: by,
        text: badgeSpec.text,
        fill: badgeSpec.fill,
        border: badgeSpec.border,
        color: badgeSpec.color || C_A4.WHITE,
        width: bw
      });
    }
  } else {
    slide.addShape(pres.ShapeType.roundRect, {
      x: slot.x,
      y: slot.y,
      w: slot.w,
      h: slot.h,
      rectRadius: 0.07,
      fill: { color: C_A4.SLATE_50 },
      line: { color: C_A4.SLATE_300, width: 0.85, dashType: 'dash' }
    });
    slide.addText(buildBidiRunsA4(emptyText || 'لا توجد صورة مسجلة', {
      fontSize: 9.5,
      color: C_A4.SLATE_400
    }), {
      x: innerX,
      y: innerY,
      w: innerW,
      h: innerH,
      align: 'center',
      valign: 'middle',
      inset: 0.04,
      rtlMode: true
    });
  }
}

/**
 * بناء كائن العرض التقديمي الكامل بمقاس A4 أفقي (14 شريحة قياسية لتقرير 12 قسماً)
 */
export async function buildAuditPptxA4Presentation(auditData = currentAudit, brandingInput = null, options = {}) {
  const audit = auditData || {};
  const sections = Array.isArray(audit.sections) ? audit.sections : [];
  const branding = {
    ...DEFAULT_BRANDING,
    ...(brandingInput || getBrandingSettings())
  };

  const companyName = branding.companyName || DEFAULT_BRANDING.companyName || 'SAMX-VM';
  const companySubtitle = branding.companySubtitle || DEFAULT_BRANDING.companySubtitle || 'العرض المرئي والتنسيق التجاري';
  const footerDisclaimer = (branding.footerDisclaimer || '').trim();
  const showFooterCompliance = branding.showFooterCompliance !== false && footerDisclaimer.length > 0;

  const branchName = sanitizeCorporateText(audit.branchName, 'معرض غير محدد');
  const auditorName = sanitizeCorporateText(audit.auditorName, 'أخصائي العرض المرئي');
  const auditDate = audit.auditDate || new Date().toISOString().split('T')[0];
  const auditWeek = audit.auditWeek || (audit.weekNumber ? `الأسبوع ${audit.weekNumber}` : '');
  const scoreResult = calculateReadinessScore(audit);
  const scoreColors = getReadinessBadgeColors(scoreResult, sections.length > 0);
  const scoreTextDisplay = sections.length === 0 ? '—' : (scoreResult.text || `${scoreResult.percent}%`);

  const preflight = options.preflight || await preflightExportAssets(audit, branding, {
    onProgress: options.onPreflightProgress
  });

  const strictLogoDataA4 = normalizeStrictExportImageDataUrl(preflight.logoDataUrl)
    || normalizeStrictExportImageDataUrl(ALSHIAK_LOGO_BASE64);
  let logoObj = null;
  if (strictLogoDataA4 && isStrictPptxImageDataUrl(strictLogoDataA4)) {
    const lDims = (preflight.logoWidth > 0 && preflight.logoHeight > 0)
      ? { width: preflight.logoWidth, height: preflight.logoHeight }
      : extractBase64ImageDimensions(strictLogoDataA4);
    logoObj = {
      data: strictLogoDataA4,
      naturalW: lDims?.width || 0,
      naturalH: lDims?.height || 0
    };
  }

  const visitSummaryPoints = getEffectiveVisitSummary(audit)
    .map(pt => stabilizeBidiForPptx(cleanSummaryPointText ? cleanSummaryPointText(pt) : pt))
    .filter(Boolean);

  let showMatrixPage = true;
  if (typeof options.showMatrixPage === 'boolean') {
    showMatrixPage = options.showMatrixPage;
  } else if (typeof localStorage !== 'undefined') {
    showMatrixPage = localStorage.getItem('samx_show_matrix_page') !== 'false';
  }

  const { strengthsList, pendingList } = buildMatrixDatasets(sections);

  const sectionPlans = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const plan = prepareSectionPlanA4(sec, i);
    const beforeImgObj = await resolvePptxImageFromPreflight(sec.beforeImg || sec.imgBefore, preflight.imageMap);
    const afterImgObj = await resolvePptxImageFromPreflight(sec.afterImg || sec.imgAfter, preflight.imageMap);
    sectionPlans.push({ ...plan, beforeImgObj, afterImgObj });
  }

  const totalExpectedSlides = 1 + (showMatrixPage ? 1 : 0) + sectionPlans.length;
  let builtSlideNo = 0;
  const notifySlideProgressA4 = async () => {
    builtSlideNo++;
    if (typeof options.onSlideProgress === 'function') {
      options.onSlideProgress(builtSlideNo, totalExpectedSlides);
    }
    if (builtSlideNo % 2 === 0 || builtSlideNo === 1) {
      await yieldToBrowserFrame();
    }
  };

  const lastSlideTag = sectionPlans.length > 0
    ? `sec:${sectionPlans.length - 1}`
    : (showMatrixPage ? 'matrix:0' : 'summary:0');

  const PptxConstructor = typeof pptxgen === 'function' ? pptxgen : (pptxgen.default || pptxgen);
  const pres = new PptxConstructor();
  pres.defineLayout({ name: 'A4_LANDSCAPE', width: A4_W, height: A4_H });
  pres.layout = 'A4_LANDSCAPE';
  pres.rtlMode = true;
  pres.theme = { headFontFace: PPTX_FONT_A4, bodyFontFace: PPTX_FONT_A4 };
  pres.title = `${companyName} A4 Audit - ${branchName}`;
  pres.subject = 'Visual Merchandising Field Audit Report (A4 Landscape)';
  pres.author = auditorName;
  pres.company = companyName;

  // =========================================================================
  // 1. الشريحة الأولى (Slide 1 فقط): ترويسة التقرير + ملخص الزيارة التنفيذي كاملاً
  // =========================================================================
  await notifySlideProgressA4();
  const s1 = pres.addSlide();
  s1.background = { color: C_A4.WHITE };
  const s1IsLast = (lastSlideTag === 'summary:0');
  const s1BottomLimit = A4_H - (s1IsLast && showFooterCompliance ? A4_FOOTER_RESERVE_H + 0.12 : 0.22);

  // الطرف الأيمن: شارة الشركة + اسم الفرع + العنوان الفرعي
  const rightColEdge = A4_W - A4_MX; // 11.29"
  const badgeLabel = `${companyName}  |  تدقيق أسبوعي`;
  const badgeW = measurePillWidthIn(badgeLabel, 8.6, 0.36, 1.55, 3.6);

  s1.addShape(pres.ShapeType.roundRect, {
    x: rightColEdge - badgeW,
    y: A4_TOP,
    w: badgeW,
    h: 0.25,
    rectRadius: 0.125,
    fill: { color: C_A4.SLATE_900 },
    line: { color: C_A4.SLATE_800, width: 0.8 }
  });
  s1.addText([
    ...buildBidiRunsA4(companyName, { fontSize: 8.6, bold: true, color: C_A4.AMBER_400, rtlMode: true }),
    { text: '  |  ', options: { fontFace: PPTX_FONT_A4, fontSize: 8.4, color: C_A4.SLATE_400, lang: 'ar-SA', rtlMode: true } },
    { text: 'تدقيق أسبوعي', options: { fontFace: PPTX_FONT_A4, fontSize: 8.4, bold: true, color: C_A4.SLATE_200, lang: 'ar-SA', rtlMode: true } }
  ], {
    x: rightColEdge - badgeW + 0.04,
    y: A4_TOP,
    w: badgeW - 0.08,
    h: 0.25,
    align: 'center',
    valign: 'middle',
    inset: 0,
    wrap: false,
    rtlMode: true
  });

  s1.addText(buildBidiRunsA4(branchName, { fontSize: 15.0, bold: true, color: C_A4.SLATE_950 }), {
    x: 7.42,
    y: A4_TOP + 0.29,
    w: rightColEdge - 7.42,
    h: 0.36,
    align: 'right',
    valign: 'middle',
    inset: 0,
    rtlMode: true
  });

  s1.addText(buildBidiRunsA4(companySubtitle, { fontSize: 9.8, bold: true, color: C_A4.SLATE_700 }), {
    x: 7.42,
    y: A4_TOP + 0.67,
    w: rightColEdge - 7.42,
    h: 0.24,
    align: 'right',
    valign: 'middle',
    inset: 0,
    rtlMode: true
  });

  s1.addText('Visual Merchandising & Commercial Styling', {
    x: 7.42,
    y: A4_TOP + 0.92,
    w: rightColEdge - 7.42,
    h: 0.21,
    fontFace: PPTX_FONT_A4,
    fontSize: 8.3,
    color: C_A4.SLATE_500,
    align: 'right',
    valign: 'middle',
    inset: 0,
    lang: 'en-US',
    rtlMode: false
  });

  // الوسط: الشعار الرسمي للشركة مع الحفاظ الكامل على نسبة الأبعاد
  const validLogoA4 = normalizeStrictExportImageDataUrl(logoObj?.data);
  if (logoObj && validLogoA4 && isStrictPptxImageDataUrl(validLogoA4)) {
    const logoBox = fitContainBox(4.32, A4_TOP + 0.14, 2.92, 0.94, logoObj.naturalW, logoObj.naturalH);
    try {
      s1.addImage({
        data: validLogoA4,
        x: logoBox.x,
        y: logoBox.y,
        w: logoBox.w,
        h: logoBox.h
      });
    } catch (e) {}
  }

  // الطرف الأيسر: بطاقة بيانات التقرير الرسمية مع مؤشر الجاهزية
  const metaCardX = A4_MX;
  const metaCardY = A4_TOP;
  const metaCardW = 3.74;
  const metaCardH = 1.30;

  s1.addShape(pres.ShapeType.roundRect, {
    x: metaCardX,
    y: metaCardY,
    w: metaCardW,
    h: metaCardH,
    rectRadius: 0.08,
    fill: { color: C_A4.SLATE_50 },
    line: { color: C_A4.SLATE_300, width: 0.9 }
  });

  const metaRows = [
    { label: 'اسم المعرض:', val: branchName, pill: null, ltrVal: false },
    { label: 'أخصائي الـ VM:', val: auditorName, pill: null, ltrVal: false },
    { label: 'تاريخ التدقيق:', val: auditDate, pill: null, ltrVal: true },
    {
      label: 'إجمالي الأقسام:',
      val: `${sections.length} أقسام`,
      pill: { bg: C_A4.AMBER_100, border: C_A4.AMBER_300, text: C_A4.AMBER_800 },
      ltrVal: false
    }
  ];

  metaRows.forEach((r, rIdx) => {
    const ry = metaCardY + 0.06 + rIdx * 0.225;
    s1.addText(buildBidiRunsA4(r.label, { fontSize: 8.3, bold: true, color: C_A4.SLATE_700 }), {
      x: metaCardX + metaCardW - 1.32,
      y: ry,
      w: 1.18,
      h: 0.20,
      align: 'right',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });

    if (r.pill) {
      const pw = measurePillWidthIn(r.val, 8.0, 0.26, 0.80, 1.45);
      s1.addShape(pres.ShapeType.roundRect, {
        x: metaCardX + 0.14,
        y: ry + 0.01,
        w: pw,
        h: 0.185,
        rectRadius: 0.05,
        fill: { color: r.pill.bg },
        line: { color: r.pill.border, width: 0.7 }
      });
      s1.addText(buildBidiRunsA4(r.val, { fontSize: 8.0, bold: true, color: r.pill.text }), {
        x: metaCardX + 0.14,
        y: ry + 0.01,
        w: pw,
        h: 0.185,
        align: 'center',
        valign: 'middle',
        inset: 0,
        wrap: false,
        rtlMode: true
      });
    } else {
      s1.addText(buildBidiRunsA4(r.val, {
        fontSize: 8.6,
        bold: true,
        color: C_A4.SLATE_950,
        rtlMode: !r.ltrVal
      }), {
        x: metaCardX + 0.14,
        y: ry,
        w: metaCardW - 1.50,
        h: 0.20,
        align: 'left',
        valign: 'middle',
        inset: 0,
        rtlMode: !r.ltrVal
      });
    }
  });

  let showReadinessScoreA4 = true;
  if (typeof options.showReadinessScore === 'boolean') {
    showReadinessScoreA4 = options.showReadinessScore;
  } else if (typeof document !== 'undefined' && document.getElementById('toggle-readiness-score')) {
    showReadinessScoreA4 = document.getElementById('toggle-readiness-score').checked;
  } else if (typeof localStorage !== 'undefined') {
    showReadinessScoreA4 = localStorage.getItem('samx_show_readiness_score') !== 'false';
  }

  if (showReadinessScoreA4) {
    const scoreRowY = metaCardY + 1.00;
    s1.addShape('line', {
      x: metaCardX + 0.12,
      y: scoreRowY - 0.03,
      w: metaCardW - 0.24,
      h: 0,
      line: { color: C_A4.SLATE_200, width: 0.7 }
    });
    s1.addText(buildBidiRunsA4('مؤشر الجاهزية:', { fontSize: 8.3, bold: true, color: C_A4.SLATE_700 }), {
      x: metaCardX + metaCardW - 1.32,
      y: scoreRowY,
      w: 1.18,
      h: 0.23,
      align: 'right',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });

    const scorePillW = Math.min(metaCardW - 1.48, measurePillWidthIn(scoreTextDisplay, 7.9, 0.24, 0.76, 2.26));
    s1.addShape(pres.ShapeType.roundRect, {
      x: metaCardX + 0.12,
      y: scoreRowY + 0.01,
      w: scorePillW,
      h: 0.21,
      rectRadius: 0.05,
      fill: { color: scoreColors.bg },
      line: { color: scoreColors.border, width: 0.8 }
    });
    s1.addText(buildBidiRunsA4(scoreTextDisplay, { fontSize: 7.9, bold: true, color: scoreColors.text }), {
      x: metaCardX + 0.12,
      y: scoreRowY + 0.01,
      w: scorePillW,
      h: 0.21,
      align: 'center',
      valign: 'middle',
      inset: 0,
      wrap: false,
      rtlMode: true
    });
  }

  const headerBottomLineY = metaCardY + metaCardH + 0.10; // ~1.65"
  s1.addShape('line', {
    x: A4_MX,
    y: headerBottomLineY,
    w: A4_CONTENT_W,
    h: 0,
    line: { color: C_A4.SLATE_900, width: 1.6 }
  });

  // بطاقة الملخص التنفيذي للزيارة (جميع النقاط 1..N في الشريحة الأولى فقط)
  const cardY = headerBottomLineY + 0.11;
  const cardH = Math.max(2.0, s1BottomLimit - cardY);

  s1.addShape(pres.ShapeType.roundRect, {
    x: A4_MX,
    y: cardY,
    w: A4_CONTENT_W,
    h: cardH,
    rectRadius: 0.08,
    fill: { color: C_A4.WHITE },
    line: { color: C_A4.SLATE_300, width: 1.0 }
  });
  s1.addShape(pres.ShapeType.rect, {
    x: A4_MX + 0.02,
    y: cardY,
    w: A4_CONTENT_W - 0.04,
    h: 0.06,
    fill: { color: C_A4.SLATE_900 },
    line: { type: 'none' }
  });

  const innerR = A4_MX + A4_CONTENT_W - 0.20;
  s1.addShape(pres.ShapeType.roundRect, {
    x: innerR - 0.26,
    y: cardY + 0.14,
    w: 0.26,
    h: 0.26,
    rectRadius: 0.06,
    fill: { color: C_A4.SLATE_900 },
    line: { type: 'none' }
  });
  s1.addText('★', {
    x: innerR - 0.26,
    y: cardY + 0.14,
    w: 0.26,
    h: 0.26,
    fontFace: PPTX_FONT_A4,
    fontSize: 10.5,
    bold: true,
    color: C_A4.AMBER_400,
    align: 'center',
    valign: 'middle',
    inset: 0,
    lang: 'en-US',
    rtlMode: false
  });

  s1.addText([
    { text: 'ملخص إنجازات وتعديلات الزيارة الميدانية  ', options: { fontFace: PPTX_FONT_A4, fontSize: 11.2, bold: true, color: C_A4.SLATE_900, lang: 'ar-SA', rtlMode: true } },
    { text: '\u200E(Executive Visit Summary)\u200E', options: { fontFace: PPTX_FONT_A4, fontSize: 8.8, color: C_A4.SLATE_500, lang: 'en-US', rtlMode: true } }
  ], {
    x: A4_MX + 1.65,
    y: cardY + 0.13,
    w: innerR - 0.34 - (A4_MX + 1.65),
    h: 0.28,
    align: 'right',
    valign: 'middle',
    inset: 0,
    rtlMode: true
  });

  const ptsBadgeText = `${visitSummaryPoints.length} نقاط`;
  const ptsBadgeW = measurePillWidthIn(ptsBadgeText, 8.3, 0.28, 0.82, 1.40);
  s1.addShape(pres.ShapeType.roundRect, {
    x: A4_MX + 0.20,
    y: cardY + 0.15,
    w: ptsBadgeW,
    h: 0.24,
    rectRadius: 0.12,
    fill: { color: C_A4.EMERALD_100 },
    line: { color: C_A4.EMERALD_300, width: 0.8 }
  });
  s1.addText(buildBidiRunsA4(ptsBadgeText, { fontSize: 8.3, bold: true, color: C_A4.EMERALD_800 }), {
    x: A4_MX + 0.20,
    y: cardY + 0.15,
    w: ptsBadgeW,
    h: 0.24,
    align: 'center',
    valign: 'middle',
    inset: 0,
    wrap: false,
    rtlMode: true
  });

  s1.addShape('line', {
    x: A4_MX + 0.18,
    y: cardY + 0.48,
    w: A4_CONTENT_W - 0.36,
    h: 0,
    line: { color: C_A4.SLATE_200, width: 0.8 }
  });

  if (visitSummaryPoints.length === 0) {
    s1.addText(buildBidiRunsA4('لم يتم تدوين نقاط ملخص للزيارة الميدانية في هذا التقرير حتى الآن.', {
      fontSize: 10,
      color: C_A4.SLATE_500
    }), {
      x: A4_MX + 0.30,
      y: cardY + 0.68,
      w: A4_CONTENT_W - 0.60,
      h: cardH - 0.86,
      align: 'center',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });
  } else {
    const bodyTopY = cardY + 0.56;
    const bodyAvailH = (cardY + cardH - 0.12) - bodyTopY;

    const singleColTextW = (innerR - 0.28 - 0.10) - (A4_MX + 0.20);
    const singleColFontGuess = visitSummaryPoints.length >= 9 ? 8.6 : (visitSummaryPoints.length >= 6 ? 9.2 : 9.8);
    const singleColEstH = visitSummaryPoints.reduce((acc, pt) => {
      const lines = measureWrappedLinesCairo(pt, singleColTextW, singleColFontGuess);
      return acc + Math.max(0.28, lines * (singleColFontGuess * 0.019) + 0.07);
    }, 0);

    const useTwoColumns = visitSummaryPoints.length >= 8 && singleColEstH > bodyAvailH - 0.08;

    const renderSummaryColumn = (items, colLeftX, colRightX, availH, fontPt, startNum) => {
      const badgeW = 0.28;
      const badgeH = 0.22;
      const colTextW = (colRightX - badgeW - 0.10) - colLeftX;
      const weights = items.map(pt => Math.max(1.25, measureWrappedLinesCairo(pt, colTextW, fontPt) * 1.15 + 0.22));
      const totalW = weights.reduce((a, b) => a + b, 0);
      const rowGap = items.length <= 6 ? 0.05 : 0.028;
      const usableH = Math.max(1.0, availH - rowGap * Math.max(0, items.length - 1));
      let curY = bodyTopY;

      items.forEach((pt, idx) => {
        const slotH = Number(((weights[idx] / totalW) * usableH).toFixed(3));
        const numStr = String(startNum + idx);

        s1.addShape(pres.ShapeType.roundRect, {
          x: colRightX - badgeW,
          y: curY + 0.025,
          w: badgeW,
          h: badgeH,
          rectRadius: 0.05,
          fill: { color: C_A4.SLATE_900 },
          line: { type: 'none' }
        });
        s1.addText(numStr, {
          x: colRightX - badgeW,
          y: curY + 0.025,
          w: badgeW,
          h: badgeH,
          fontFace: PPTX_FONT_A4,
          fontSize: 8.2,
          bold: true,
          color: C_A4.AMBER_400,
          align: 'center',
          valign: 'middle',
          inset: 0,
          wrap: false,
          lang: 'en-US',
          rtlMode: false
        });

        s1.addText(buildSummaryPointRichRunsA4(pt, fontPt), {
          x: colLeftX,
          y: curY,
          w: colTextW,
          h: Math.max(0.25, slotH),
          align: 'right',
          valign: 'top',
          inset: 0,
          lineSpacingMultiple: 1.04,
          rtlMode: true
        });

        curY += slotH + rowGap;
      });
    };

    if (!useTwoColumns) {
      let fontPt = singleColFontGuess;
      const estSingle = (f) => visitSummaryPoints.reduce((acc, pt) => acc + Math.max(0.26, measureWrappedLinesCairo(pt, singleColTextW, f) * (f * 0.019) + 0.065), 0);
      while (estSingle(fontPt) > bodyAvailH - 0.06 && fontPt > 7.4) {
        fontPt = Number((fontPt - 0.3).toFixed(1));
      }
      renderSummaryColumn(visitSummaryPoints, A4_MX + 0.20, innerR, bodyAvailH, fontPt, 1);
    } else {
      const midIdx = Math.ceil(visitSummaryPoints.length / 2);
      const rightItems = visitSummaryPoints.slice(0, midIdx);
      const leftItems = visitSummaryPoints.slice(midIdx);
      const centerX = A4_MX + A4_CONTENT_W / 2;

      s1.addShape('line', {
        x: centerX,
        y: bodyTopY + 0.04,
        w: 0,
        h: bodyAvailH - 0.08,
        line: { color: C_A4.SLATE_200, width: 0.75 }
      });

      const halfTextW = (innerR - 0.38) - (centerX + 0.16);
      let twoColFont = 8.4;
      const estColH = (arr, f) => arr.reduce((acc, pt) => acc + Math.max(0.25, measureWrappedLinesCairo(pt, halfTextW, f) * (f * 0.019) + 0.055), 0);
      while (Math.max(estColH(rightItems, twoColFont), estColH(leftItems, twoColFont)) > bodyAvailH - 0.06 && twoColFont > 7.0) {
        twoColFont = Number((twoColFont - 0.25).toFixed(2));
      }

      renderSummaryColumn(rightItems, centerX + 0.16, innerR, bodyAvailH, twoColFont, 1);
      renderSummaryColumn(leftItems, A4_MX + 0.20, centerX - 0.16, bodyAvailH, twoColFont, midIdx + 1);
    }
  }

  if (s1IsLast && showFooterCompliance) {
    drawComplianceFooterA4(s1, footerDisclaimer);
  }

  // =========================================================================
  // 2. الشريحة الثانية (Slide 2 فقط): مصفوفة التدقيق التنفيذي المزدوجة
  // =========================================================================
  if (showMatrixPage) {
    await notifySlideProgressA4();
    const ms = pres.addSlide();
    ms.background = { color: C_A4.WHITE };
    const isLast = (lastSlideTag === 'matrix:0');
    const mBottomLimit = A4_H - (isLast && showFooterCompliance ? A4_FOOTER_RESERVE_H + 0.10 : 0.22);

    const hdrY = A4_TOP;
    const hdrRight = A4_W - A4_MX; // 11.29"

    // 3 مؤشرات KPI على الطرف الأيسر أولاً لحساب المساحة الدقيقة للعنوان ومنع أي تداخل
    const kpiPills = [
      { label: `المعلقات: ${pendingList.length}`, bg: C_A4.AMBER_50, border: C_A4.AMBER_300, text: C_A4.AMBER_900 },
      { label: `المكتمل: ${strengthsList.length}`, bg: C_A4.EMERALD_50, border: C_A4.EMERALD_300, text: C_A4.EMERALD_900 },
      { label: `إجمالي الأقسام: ${sections.length}`, bg: C_A4.SLATE_100, border: C_A4.SLATE_300, text: C_A4.SLATE_800 }
    ];
    let kpiX = A4_MX;
    kpiPills.forEach((kp) => {
      const kw = measurePillWidthIn(kp.label, 8.0, 0.26, 0.92, 1.52);
      ms.addShape(pres.ShapeType.roundRect, {
        x: kpiX,
        y: hdrY + 0.08,
        w: kw,
        h: 0.26,
        rectRadius: 0.06,
        fill: { color: kp.bg },
        line: { color: kp.border, width: 0.85 }
      });
      ms.addText(buildBidiRunsA4(kp.label, { fontSize: 8.0, bold: true, color: kp.text }), {
        x: kpiX,
        y: hdrY + 0.08,
        w: kw,
        h: 0.26,
        align: 'center',
        valign: 'middle',
        inset: 0,
        wrap: false,
        rtlMode: true
      });
      kpiX += kw + 0.07;
    });

    // شارة M2 واسعة بدون التفاف وبهامش داخلي 0
    const m2W = 0.44;
    const m2H = 0.36;
    ms.addShape(pres.ShapeType.roundRect, {
      x: hdrRight - m2W,
      y: hdrY + 0.03,
      w: m2W,
      h: m2H,
      rectRadius: 0.07,
      fill: { color: C_A4.SLATE_900 },
      line: { color: C_A4.AMBER_500, width: 0.9 }
    });
    ms.addText('M2', {
      x: hdrRight - m2W,
      y: hdrY + 0.03,
      w: m2W,
      h: m2H,
      fontFace: PPTX_FONT_A4,
      fontSize: 9.8,
      bold: true,
      color: C_A4.AMBER_400,
      align: 'center',
      valign: 'middle',
      inset: 0,
      wrap: false,
      lang: 'en-US',
      rtlMode: false
    });

    const titleLeftX = kpiX + 0.18;
    const titleW = (hdrRight - m2W - 0.10) - titleLeftX;
    const branchMetaTag = auditWeek
      ? `${branchName} | ${auditDate} | ${auditWeek}`
      : `${branchName} | ${auditDate}`;

    ms.addText([
      { text: 'مصفوفة التدقيق التنفيذي: نقاط القوة والبنود المعلقة  ', options: { fontFace: PPTX_FONT_A4, fontSize: 10.6, bold: true, color: C_A4.SLATE_900, lang: 'ar-SA', rtlMode: true } },
      ...buildBidiRunsA4(`[${branchMetaTag}]`, { fontSize: 8.2, bold: true, color: C_A4.AMBER_800 })
    ], {
      x: titleLeftX,
      y: hdrY,
      w: titleW,
      h: 0.27,
      align: 'right',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });

    ms.addText([
      { text: '\u200EExecutive Action Matrix\u200E', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, color: C_A4.SLATE_500, lang: 'en-US', rtlMode: true } },
      { text: ' • مقارنة متوازنة للإنجازات الميدانية المعتمدة وبنود المتابعة والتكليف', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, color: C_A4.SLATE_500, lang: 'ar-SA', rtlMode: true } }
    ], {
      x: titleLeftX,
      y: hdrY + 0.26,
      w: titleW,
      h: 0.21,
      align: 'right',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });

    const mHeaderLineY = hdrY + 0.50;
    ms.addShape('line', {
      x: A4_MX,
      y: mHeaderLineY,
      w: A4_CONTENT_W,
      h: 0,
      line: { color: C_A4.SLATE_900, width: 1.5 }
    });

    const gridY = mHeaderLineY + 0.10;
    const gridMaxH = mBottomLimit - gridY;
    const colGap = 0.21;
    const colW = (A4_CONTENT_W - colGap) / 2; // 5.34"
    const rightColX = A4_MX + colW + colGap;   // 5.95"
    const leftColX = A4_MX;                    // 0.40"
    const bannerH = 0.32;
    const matrixFontPt = calibrateMatrixFontPt(strengthsList, pendingList, gridMaxH - bannerH - 0.08, [2.94, 2.72], 8.1, 6.7);

    // --- العمود الأيمن: نقاط القوة والإنجازات الميدانية ---
    ms.addShape(pres.ShapeType.roundRect, {
      x: rightColX,
      y: gridY,
      w: colW,
      h: gridMaxH,
      rectRadius: 0.08,
      fill: { color: C_A4.WHITE },
      line: { color: C_A4.EMERALD_300, width: 1.0 }
    });
    ms.addShape(pres.ShapeType.rect, {
      x: rightColX + 0.01,
      y: gridY + 0.01,
      w: colW - 0.02,
      h: bannerH,
      fill: { color: C_A4.EMERALD_900 },
      line: { color: C_A4.EMERALD_800, width: 0.6 }
    });
    ms.addText(buildBidiRunsA4('● نقاط القوة والإنجازات الميدانية', { fontSize: 9.3, bold: true, color: C_A4.WHITE }), {
      x: rightColX + 0.98,
      y: gridY + 0.01,
      w: colW - 1.10,
      h: bannerH,
      align: 'right',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });
    ms.addShape(pres.ShapeType.roundRect, {
      x: rightColX + 0.10,
      y: gridY + 0.05,
      w: 0.80,
      h: 0.22,
      rectRadius: 0.05,
      fill: { color: C_A4.EMERALD_950 },
      line: { color: C_A4.EMERALD_600, width: 0.6 }
    });
    ms.addText(buildBidiRunsA4(`${strengthsList.length} بنود`, { fontSize: 7.9, bold: true, color: C_A4.EMERALD_200 }), {
      x: rightColX + 0.10,
      y: gridY + 0.05,
      w: 0.80,
      h: 0.22,
      align: 'center',
      valign: 'middle',
      inset: 0,
      wrap: false,
      rtlMode: true
    });

    if (strengthsList.length === 0) {
      ms.addText(buildBidiRunsA4('لم تُسجل بنود إنجاز ميداني مكتملة حتى الآن في هذه الجولة', { fontSize: 9.2, color: C_A4.SLATE_400 }), {
        x: rightColX + 0.20,
        y: gridY + bannerH + 0.20,
        w: colW - 0.40,
        h: Math.min(1.5, gridMaxH - bannerH - 0.30),
        align: 'center',
        valign: 'middle',
        inset: 0,
        rtlMode: true
      });
    } else {
      const sRows = [
        [
          { text: 'الحالة', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'center', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
          { text: 'أبرز الإنجازات والمعايير', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'right', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
          { text: 'القسم', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'right', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
          { text: '#', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'center', valign: 'middle', lang: 'en-US', rtlMode: false } }
        ]
      ];
      strengthsList.forEach((row, rIdx) => {
        const rowBg = rIdx % 2 === 1 ? 'F7FEFA' : C_A4.WHITE;
        sRows.push([
          {
            text: buildBidiRunsA4(row.statusText, {
              fontSize: matrixFontPt - 0.2,
              bold: true,
              color: row.isDual ? C_A4.TEAL_800 : C_A4.EMERALD_800
            }),
            options: {
              fill: { color: row.isDual ? C_A4.TEAL_50 : C_A4.EMERALD_50 },
              align: 'center',
              valign: 'middle',
              rtlMode: true
            }
          },
          {
            text: buildBidiRunsA4(row.standardsSummary, {
              fontSize: matrixFontPt,
              color: C_A4.SLATE_700
            }),
            options: {
              fill: { color: rowBg },
              align: 'right',
              valign: 'top',
              rtlMode: true
            }
          },
          {
            text: buildBidiRunsA4(row.title, {
              fontSize: matrixFontPt,
              bold: true,
              color: C_A4.SLATE_900
            }),
            options: {
              fill: { color: rowBg },
              align: 'right',
              valign: 'top',
              rtlMode: true
            }
          },
          {
            text: String(row.num),
            options: {
              fontFace: PPTX_FONT_A4,
              fontSize: matrixFontPt,
              bold: true,
              color: C_A4.EMERALD_800,
              fill: { color: rowBg },
              align: 'center',
              valign: 'top',
              lang: 'en-US',
              rtlMode: false
            }
          }
        ]);
      });

      ms.addTable(sRows, {
        x: rightColX + 0.03,
        y: gridY + bannerH + 0.02,
        w: colW - 0.06,
        colW: [0.92, 2.94, 1.12, 0.30],
        border: { type: 'solid', pt: 0.5, color: C_A4.EMERALD_100 },
        margin: [2, 3, 2, 3],
        fontFace: PPTX_FONT_A4,
        autoPage: false
      });
    }

    // --- العمود الأيسر: البنود المعلقة وجدول التكليف والمتابعة ---
    ms.addShape(pres.ShapeType.roundRect, {
      x: leftColX,
      y: gridY,
      w: colW,
      h: gridMaxH,
      rectRadius: 0.08,
      fill: { color: C_A4.WHITE },
      line: { color: C_A4.AMBER_300, width: 1.0 }
    });
    ms.addShape(pres.ShapeType.rect, {
      x: leftColX + 0.01,
      y: gridY + 0.01,
      w: colW - 0.02,
      h: bannerH,
      fill: { color: C_A4.AMBER_950 },
      line: { color: C_A4.AMBER_900, width: 0.6 }
    });
    ms.addText(buildBidiRunsA4('● البنود المعلقة وجدول التكليف والمتابعة', { fontSize: 9.3, bold: true, color: C_A4.WHITE }), {
      x: leftColX + 0.98,
      y: gridY + 0.01,
      w: colW - 1.10,
      h: bannerH,
      align: 'right',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });
    ms.addShape(pres.ShapeType.roundRect, {
      x: leftColX + 0.10,
      y: gridY + 0.05,
      w: 0.80,
      h: 0.22,
      rectRadius: 0.05,
      fill: { color: C_A4.SLATE_950 },
      line: { color: C_A4.AMBER_500, width: 0.6 }
    });
    ms.addText(buildBidiRunsA4(`${pendingList.length} بنود`, { fontSize: 7.9, bold: true, color: C_A4.AMBER_200 }), {
      x: leftColX + 0.10,
      y: gridY + 0.05,
      w: 0.80,
      h: 0.22,
      align: 'center',
      valign: 'middle',
      inset: 0,
      wrap: false,
      rtlMode: true
    });

    if (pendingList.length === 0) {
      ms.addText(buildBidiRunsA4('جاهزية ميدانية كاملة 100% — لا توجد بنود معلقة أو ملاحظات تصحيحية حرجة', {
        fontSize: 9.2,
        bold: true,
        color: C_A4.GREEN_700
      }), {
        x: leftColX + 0.20,
        y: gridY + bannerH + 0.20,
        w: colW - 0.40,
        h: Math.min(1.5, gridMaxH - bannerH - 0.30),
        align: 'center',
        valign: 'middle',
        inset: 0,
        rtlMode: true
      });
    } else {
      const pRows = [
        [
          { text: 'التكليف والموعد', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'center', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
          { text: 'الإجراء والملاحظة المطلوبة', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'right', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
          { text: 'القسم', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'right', valign: 'middle', lang: 'ar-SA', rtlMode: true } },
          { text: '#', options: { fontFace: PPTX_FONT_A4, fontSize: 7.9, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'center', valign: 'middle', lang: 'en-US', rtlMode: false } }
        ]
      ];
      pendingList.forEach((row, rIdx) => {
        const rowBg = rIdx % 2 === 1 ? 'FFFCF5' : C_A4.WHITE;
        pRows.push([
          {
            text: [
              ...buildBidiRunsA4(row.statusLabel, {
                fontSize: 7.3,
                bold: true,
                color: row.isAction ? C_A4.ROSE_700 : C_A4.AMBER_800,
                breakLine: true
              }),
              ...buildBidiRunsA4(row.assignee, {
                fontSize: 7.6,
                bold: true,
                color: C_A4.SLATE_800,
                breakLine: true
              }),
              ...buildBidiRunsA4(row.dueDate, {
                fontSize: 7.3,
                color: C_A4.SLATE_500
              })
            ],
            options: {
              fill: { color: row.isAction ? C_A4.ROSE_50 : C_A4.AMBER_50 },
              align: 'center',
              valign: 'middle',
              rtlMode: true
            }
          },
          {
            text: buildBidiRunsA4(row.actionNotes, {
              fontSize: matrixFontPt,
              bold: true,
              color: C_A4.ROSE_800
            }),
            options: {
              fill: { color: rowBg },
              align: 'right',
              valign: 'top',
              rtlMode: true
            }
          },
          {
            text: buildBidiRunsA4(row.title, {
              fontSize: matrixFontPt,
              bold: true,
              color: C_A4.SLATE_900
            }),
            options: {
              fill: { color: rowBg },
              align: 'right',
              valign: 'top',
              rtlMode: true
            }
          },
          {
            text: String(row.num),
            options: {
              fontFace: PPTX_FONT_A4,
              fontSize: matrixFontPt,
              bold: true,
              color: C_A4.AMBER_800,
              fill: { color: rowBg },
              align: 'center',
              valign: 'top',
              lang: 'en-US',
              rtlMode: false
            }
          }
        ]);
      });

      ms.addTable(pRows, {
        x: leftColX + 0.03,
        y: gridY + bannerH + 0.02,
        w: colW - 0.06,
        colW: [1.14, 2.72, 1.12, 0.30],
        border: { type: 'solid', pt: 0.5, color: C_A4.AMBER_100 },
        margin: [2, 3, 2, 3],
        fontFace: PPTX_FONT_A4,
        autoPage: false
      });
    }

    if (isLast && showFooterCompliance) {
      drawComplianceFooterA4(ms, footerDisclaimer);
    }
  }

  // =========================================================================
  // 3. شرائح الأقسام الميدانية (شريحة واحدة لكل قسم — Slides 3..14)
  // =========================================================================
  for (let pIdx = 0; pIdx < sectionPlans.length; pIdx++) {
    const plan = sectionPlans[pIdx];
    const { sec, idx, beforeImgObj, afterImgObj } = plan;
    const isMainLast = (lastSlideTag === `sec:${pIdx}`);
    const cardBottomY = A4_H - (isMainLast && showFooterCompliance ? A4_FOOTER_RESERVE_H + 0.10 : 0.22);
    const sCardY = A4_TOP;
    const sCardH = cardBottomY - sCardY;

    await notifySlideProgressA4();
    const slide = pres.addSlide();
    slide.background = { color: C_A4.WHITE };

    // البطاقة البيضاء الخارجية
    slide.addShape(pres.ShapeType.roundRect, {
      x: A4_MX,
      y: sCardY,
      w: A4_CONTENT_W,
      h: sCardH,
      rectRadius: 0.08,
      fill: { color: C_A4.WHITE },
      line: { color: C_A4.SLATE_300, width: 1.0 }
    });

    const cardRight = A4_MX + A4_CONTENT_W; // 11.29"
    const innerPad = 0.20;

    // السطر 1: شارة رقم القسم الكحلية/الذهبية (عرض 0.40" وinset=0 لمنع التفاف 10/11/12) + عنوان القسم
    const cleanSecTitle = sanitizeSectionTitle(sec.title || `القسم ${idx + 1}`, idx);
    const badgeW = 0.40;
    const badgeH = 0.33;
    slide.addShape(pres.ShapeType.roundRect, {
      x: cardRight - innerPad - badgeW,
      y: sCardY + 0.10,
      w: badgeW,
      h: badgeH,
      rectRadius: 0.06,
      fill: { color: C_A4.SLATE_900 },
      line: { type: 'none' }
    });
    slide.addText(String(idx + 1), {
      x: cardRight - innerPad - badgeW,
      y: sCardY + 0.10,
      w: badgeW,
      h: badgeH,
      fontFace: PPTX_FONT_A4,
      fontSize: 10.5,
      bold: true,
      color: C_A4.AMBER_400,
      align: 'center',
      valign: 'middle',
      inset: 0,
      wrap: false,
      lang: 'en-US',
      rtlMode: false
    });

    slide.addText(buildBidiRunsA4(cleanSecTitle, { fontSize: 13.0, bold: true, color: C_A4.SLATE_900 }), {
      x: A4_MX + innerPad + 0.46,
      y: sCardY + 0.09,
      w: A4_CONTENT_W - innerPad * 2 - 0.92,
      h: 0.35,
      align: 'center',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });

    // السطر 2: شارات الحالة على اليمين والوسوم على اليسار مع ضمان عدم التداخل نهائياً
    const row2Y = sCardY + 0.49;
    const statusPills = getSectionStatusPillsA4(sec);
    let stCursorR = cardRight - innerPad;
    statusPills.forEach((sp) => {
      const cleanStatus = stabilizeBidiForPptx(sp.text);
      const pw = measurePillWidthIn(cleanStatus, 8.0, 0.34, 1.18, 4.4);
      if (stCursorR - pw < A4_MX + innerPad + 1.6) return;
      const sx = stCursorR - pw;
      slide.addShape(pres.ShapeType.roundRect, {
        x: sx,
        y: row2Y,
        w: pw,
        h: 0.25,
        rectRadius: 0.125,
        fill: { color: sp.bg },
        line: { color: sp.border, width: 0.9 }
      });
      slide.addText(buildBidiRunsA4(cleanStatus, { fontSize: 8.0, bold: true, color: sp.color }), {
        x: sx + 0.02,
        y: row2Y,
        w: pw - 0.04,
        h: 0.25,
        align: 'center',
        valign: 'middle',
        inset: 0,
        wrap: false,
        rtlMode: true
      });
      stCursorR = sx - 0.08;
    });

    const tags = Array.isArray(sec.tags) ? sec.tags.filter(Boolean) : [];
    let tagCursorL = A4_MX + innerPad;
    const maxTagX = stCursorR - 0.16;
    tags.forEach((tg) => {
      const cleanTg = stabilizeBidiForPptx(tg);
      const tw = measurePillWidthIn(cleanTg, 7.6, 0.28, 0.72, 2.55);
      if (tagCursorL + tw > maxTagX) return;
      slide.addShape(pres.ShapeType.roundRect, {
        x: tagCursorL,
        y: row2Y + 0.01,
        w: tw,
        h: 0.23,
        rectRadius: 0.115,
        fill: { color: C_A4.WHITE },
        line: { color: C_A4.SLATE_300, width: 0.75 }
      });
      slide.addText(buildBidiRunsA4(cleanTg, { fontSize: 7.6, bold: true, color: C_A4.SLATE_800 }), {
        x: tagCursorL + 0.02,
        y: row2Y + 0.01,
        w: tw - 0.04,
        h: 0.23,
        align: 'center',
        valign: 'middle',
        inset: 0,
        wrap: false,
        rtlMode: true
      });
      tagCursorL += tw + 0.06;
    });

    const headerDividerY = row2Y + 0.31;
    slide.addShape('line', {
      x: A4_MX + innerPad,
      y: headerDividerY,
      w: A4_CONTENT_W - innerPad * 2,
      h: 0,
      line: { color: C_A4.SLATE_100, width: 0.9 }
    });

    // حساب منطقة اللوحة السفلية وساحة الصور المتكيفة مع الكثافة
    const panelH = plan.panelH;
    const panelY = cardBottomY - panelH - 0.10;
    const imgStageY = headerDividerY + 0.08;
    const imgStageH = Math.max(2.15, panelY - 0.09 - imgStageY);
    const imgStageX = A4_MX + innerPad;
    const imgStageW = A4_CONTENT_W - innerPad * 2; // ~10.49"

    // ساحة الصور الطبيعية مع الحفاظ الكامل على نسبة الأبعاد والترتيب والـ badges
    const layoutType = sec.layoutType || 'comparison';
    const isDualStacked = (layoutType === 'dual_panorama' && sec.panoramaOrientation === 'stacked_vertical');
    const customPanoTitle = (sec.panoramaTitle && sec.panoramaTitle.trim()) ? sec.panoramaTitle.trim() : '';

    if (layoutType === 'stacked_panorama' || isDualStacked) {
      const gapY = 0.10;
      const eachH = (imgStageH - gapY) / 2;
      const topSlot = { x: imgStageX, y: imgStageY, w: imgStageW, h: eachH };
      const botSlot = { x: imgStageX, y: imgStageY + eachH + gapY, w: imgStageW, h: eachH };

      drawFittedImageWithSlotA4(
        slide,
        pres,
        beforeImgObj,
        topSlot,
        isDualStacked ? 'لا توجد صورة للعرض العلوي' : 'لا توجد صورة سابقة مسجلة',
        customPanoTitle
          ? { text: customPanoTitle, fill: C_A4.SLATE_900, border: C_A4.AMBER_500, color: C_A4.AMBER_200, corner: 'center' }
          : { text: 'Before', fill: C_A4.ROSE_900, border: C_A4.ROSE_400, color: C_A4.WHITE, corner: 'top-right', width: 1.02 }
      );
      drawFittedImageWithSlotA4(
        slide,
        pres,
        afterImgObj,
        botSlot,
        isDualStacked ? 'لا توجد صورة للعرض السفلي' : 'لا توجد صورة بعد التعديل مسجلة',
        customPanoTitle
          ? null
          : { text: 'After', fill: C_A4.EMERALD_900, border: C_A4.EMERALD_500, color: C_A4.WHITE, corner: 'top-left', width: 1.02 }
      );
    } else if (layoutType === 'single_panorama') {
      const activePano = afterImgObj || beforeImgObj;
      drawFittedImageWithSlotA4(
        slide,
        pres,
        activePano,
        { x: imgStageX, y: imgStageY, w: imgStageW, h: imgStageH },
        'لا توجد صورة مسجلة للبانوراما',
        {
          text: customPanoTitle || 'نظرة بانورامية شاملة (Panorama View)',
          fill: C_A4.SLATE_900,
          border: C_A4.AMBER_500,
          color: C_A4.AMBER_200,
          corner: 'center'
        }
      );
    } else {
      const gapX = 0.24;
      const eachW = (imgStageW - gapX) / 2;
      const rightSlot = { x: imgStageX + eachW + gapX, y: imgStageY, w: eachW, h: imgStageH };
      const leftSlot = { x: imgStageX, y: imgStageY, w: eachW, h: imgStageH };

      const isDualHoriz = (layoutType === 'dual_panorama' && customPanoTitle);
      drawFittedImageWithSlotA4(
        slide,
        pres,
        beforeImgObj,
        rightSlot,
        isDualHoriz ? 'لا توجد صورة (1)' : 'لا توجد صورة سابقة مسجلة',
        isDualHoriz
          ? { text: `${customPanoTitle} (1)`, fill: C_A4.SLATE_900, border: C_A4.AMBER_500, color: C_A4.AMBER_200, corner: 'top-right' }
          : { text: 'Before', fill: C_A4.ROSE_900, border: C_A4.ROSE_400, color: C_A4.WHITE, corner: 'top-right', width: 1.02 }
      );
      drawFittedImageWithSlotA4(
        slide,
        pres,
        afterImgObj,
        leftSlot,
        isDualHoriz ? 'لا توجد صورة (2)' : 'لا توجد صورة بعد التعديل مسجلة',
        isDualHoriz
          ? { text: `${customPanoTitle} (2)`, fill: C_A4.SLATE_900, border: C_A4.AMBER_500, color: C_A4.AMBER_200, corner: 'top-left' }
          : { text: 'After', fill: C_A4.EMERALD_900, border: C_A4.EMERALD_500, color: C_A4.WHITE, corner: 'top-left', width: 1.02 }
      );
    }

    // اللوحة السفلية المدمجة: اليمين 42% (معايير على شكل شارات ثنائية + صندوق التكليف) | اليسار 58% (مبررات وملاحظات)
    slide.addShape('line', {
      x: imgStageX,
      y: panelY,
      w: imgStageW,
      h: 0,
      line: { color: C_A4.SLATE_200, width: 0.9 }
    });

    const panelGap = 0.24;
    const rightPanelW = Number((imgStageW * 0.42).toFixed(3));
    const leftPanelW = Number((imgStageW - rightPanelW - panelGap).toFixed(3));
    const rightPanelX = imgStageX + leftPanelW + panelGap;
    const leftPanelX = imgStageX;
    const contentTopY = panelY + 0.06;

    // --- العمود الأيمن: شارات المعايير (2 في الصف كملف PDF) + صندوق التكليف ---
    let rightCursorY = contentTopY;
    if (plan.checklistCount > 0) {
      slide.addText(buildBidiRunsA4(`📋 معايير وملاحظات الـ VM (${plan.checklistCount}):`, {
        fontSize: 8.5,
        bold: true,
        color: C_A4.SLATE_700
      }), {
        x: rightPanelX,
        y: rightCursorY,
        w: rightPanelW,
        h: 0.20,
        align: 'right',
        valign: 'middle',
        inset: 0,
        rtlMode: true
      });
      rightCursorY += 0.22;

      const chipLimitY = (panelY + panelH) - (plan.hasActionBox ? 0.58 : 0.02);
      const availChipH = Math.max(0.25, chipLimitY - rightCursorY);
      const rawChipSum = plan.chipRowHeights.reduce((a, b) => a + b + 0.03, 0);
      const chipScale = rawChipSum > availChipH ? (availChipH / rawChipSum) : 1;
      const chipGapX = 0.08;
      const halfChipW = (rightPanelW - chipGapX) / 2;

      plan.chipRows.forEach((row, rIdx) => {
        const rowH = Number(Math.max(0.20, plan.chipRowHeights[rIdx] * chipScale).toFixed(3));
        const rowY = rightCursorY;

        const drawChipBox = (it, cx, cw) => {
          const fillCol = it.kind === 'negative' ? C_A4.ROSE_50 : (it.kind === 'confirmed' ? C_A4.AMBER_50 : C_A4.SLATE_50);
          const borderCol = it.kind === 'negative' ? C_A4.ROSE_300 : (it.kind === 'confirmed' ? C_A4.AMBER_300 : C_A4.SLATE_300);
          const textCol = it.kind === 'negative' ? C_A4.ROSE_900 : (it.kind === 'confirmed' ? C_A4.AMBER_900 : C_A4.SLATE_700);
          slide.addShape(pres.ShapeType.roundRect, {
            x: cx,
            y: rowY,
            w: cw,
            h: rowH,
            rectRadius: 0.04,
            fill: { color: fillCol },
            line: { color: borderCol, width: 0.65 }
          });
          slide.addText(buildBidiRunsA4(it.text, {
            fontSize: plan.chipFontPt,
            bold: it.kind === 'negative',
            color: textCol
          }), {
            x: cx + 0.03,
            y: rowY,
            w: cw - 0.06,
            h: rowH,
            align: 'right',
            valign: 'middle',
            inset: 0.015,
            rtlMode: true
          });
        };

        if (row.type === 'full') {
          drawChipBox(row.items[0], rightPanelX, rightPanelW);
        } else {
          // RTL: البند الأول على اليمين، والبند الثاني على اليسار
          drawChipBox(row.items[0], rightPanelX + halfChipW + chipGapX, halfChipW);
          if (row.items[1]) {
            drawChipBox(row.items[1], rightPanelX, halfChipW);
          }
        }
        rightCursorY += rowH + 0.03 * chipScale;
      });
    }

    if (plan.hasActionBox) {
      const isAct = plan.statuses.includes('management_action');
      const isFol = plan.statuses.includes('store_followup');
      const actionH = 0.52;
      const actionY = panelY + panelH - actionH;
      const actBg = isAct ? C_A4.ROSE_50 : C_A4.AMBER_50;
      const actBorder = isAct ? C_A4.ROSE_200 : C_A4.AMBER_200;
      const actColor = isAct ? C_A4.ROSE_800 : C_A4.AMBER_900;
      const actTitle = (isAct && isFol)
        ? '⚠️ متابعة موجهة للمتجر وطلب صيانة'
        : (isAct ? '🚨 طلب صيانة وتدخل إداري' : '⚠️ مهمة متابعة للفرع');

      slide.addShape(pres.ShapeType.roundRect, {
        x: rightPanelX,
        y: actionY,
        w: rightPanelW,
        h: actionH,
        rectRadius: 0.06,
        fill: { color: actBg },
        line: { color: actBorder, width: 0.85 }
      });

      slide.addText(buildBidiRunsA4(actTitle, { fontSize: 8.2, bold: true, color: actColor }), {
        x: rightPanelX + 0.08,
        y: actionY + 0.04,
        w: rightPanelW - 0.16,
        h: 0.20,
        align: 'right',
        valign: 'middle',
        inset: 0,
        rtlMode: true
      });

      const metaHalfW = (rightPanelW - 0.24) / 2;
      const assigneeStr = sec.actionAssignee || 'مدير المعرض';
      const dueStr = sec.actionDueDate || 'خلال أسبوع';

      slide.addText(buildBidiRunsA4(`المسؤول: ${assigneeStr}`, { fontSize: 7.8, bold: true, color: C_A4.SLATE_800 }), {
        x: rightPanelX + 0.12 + metaHalfW,
        y: actionY + 0.25,
        w: metaHalfW,
        h: 0.22,
        align: 'right',
        valign: 'middle',
        inset: 0,
        rtlMode: true
      });
      slide.addText(buildBidiRunsA4(`التاريخ: ${dueStr}`, { fontSize: 7.8, bold: true, color: C_A4.SLATE_800 }), {
        x: rightPanelX + 0.08,
        y: actionY + 0.25,
        w: metaHalfW,
        h: 0.22,
        align: 'left',
        valign: 'middle',
        inset: 0,
        rtlMode: true
      });
    }

    // --- العمود الأيسر: تفاصيل ومبررات التعديل الميداني (جميعها على الشريحة نفسها دون تداخل) ---
    slide.addText(buildBidiRunsA4('📋 تفاصيل ومبررات التعديل الميداني:', {
      fontSize: 9.0,
      bold: true,
      color: C_A4.SLATE_800
    }), {
      x: leftPanelX,
      y: contentTopY,
      w: leftPanelW,
      h: 0.21,
      align: 'right',
      valign: 'middle',
      inset: 0,
      rtlMode: true
    });
    slide.addShape('line', {
      x: leftPanelX,
      y: contentTopY + 0.22,
      w: leftPanelW,
      h: 0,
      line: { color: C_A4.SLATE_200, width: 0.7 }
    });

    const justBoxY = contentTopY + 0.25;
    const justBoxH = Math.max(0.45, (panelY + panelH) - justBoxY);

    if (plan.justs.length === 0) {
      slide.addText(buildBidiRunsA4('لا توجد ملاحظات تفصيلية مدونة لهذا القسم.', {
        fontSize: 8.6,
        italic: true,
        color: C_A4.SLATE_400
      }), {
        x: leftPanelX,
        y: justBoxY,
        w: leftPanelW,
        h: justBoxH,
        align: 'right',
        valign: 'top',
        inset: 0,
        rtlMode: true
      });
    } else {
      const justRuns = [];
      plan.justs.forEach((txt, jIdx) => {
        const isLastLine = jIdx === plan.justs.length - 1;
        justRuns.push({
          text: '✔ ',
          options: { fontFace: PPTX_FONT_A4, fontSize: plan.justFontPt, bold: true, color: C_A4.AMBER_600, lang: 'ar-SA', rtlMode: true }
        });
        justRuns.push(...buildBidiRunsA4(txt, {
          fontSize: plan.justFontPt,
          color: C_A4.SLATE_800,
          breakLine: !isLastLine
        }));
      });

      slide.addText(justRuns, {
        x: leftPanelX,
        y: justBoxY,
        w: leftPanelW,
        h: justBoxH,
        align: 'right',
        valign: 'top',
        inset: 0,
        lineSpacingMultiple: 1.05,
        paraSpaceAfter: 2.2,
        rtlMode: true
      });
    }

    if (isMainLast && showFooterCompliance) {
      drawComplianceFooterA4(slide, footerDisclaimer);
    }
  }

  return {
    pres,
    companyName,
    branchName,
    weekNumber: audit.weekNumber || 43,
    slideCount: pres.slides ? pres.slides.length : 0,
    failedImagesCount: preflight.failedCount || 0
  };
}

/**
 * دالة مساعدة لتنزيل مصفوفة بايتات العرض في المتصفح كملف .pptx
 */
function downloadPptxUint8ArrayBrowser(bytes, fileName) {
  const safeBytes = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const blob = new Blob([safeBytes], {
    type: 'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  });
  const url = window.URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.setAttribute('style', 'display:none;');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  setTimeout(() => {
    try { window.URL.revokeObjectURL(url); } catch (e) {}
    if (link.parentNode) link.parentNode.removeChild(link);
  }, 5000);
}

/**
 * دالة توليد وتحميل عرض PowerPoint بمقاس A4 أفقي موحد (14 شريحة لتقرير 12 قسماً)
 */
export async function exportAuditToPptxA4() {
  const sections = currentAudit.sections || [];

  if (sections.length === 0) {
    showToast('⚠️ لا توجد أقسام موثقة في هذا التقرير لتصديرها إلى PowerPoint مقاس A4 أفقي!', 'error');
    return;
  }

  try {
    showExportProgressOverlay(
      'تصدير عرض PowerPoint (A4 أفقي)',
      'جارٍ تجهيز الصور وفحص الأصول...',
      5
    );
    await yieldToBrowserFrame();

    const branding = getBrandingSettings();
    const preflight = await preflightExportAssets(currentAudit, branding, {
      onProgress: (done, total) => {
        const pct = total > 0 ? 6 + Math.round((done / total) * 29) : 35;
        updateExportProgressOverlay(
          total > 0 ? `جارٍ تجهيز الصور (${done}/${total})...` : 'جارٍ إعداد الشرائح...',
          pct
        );
      }
    });

    const { pres, companyName, branchName, weekNumber } = await buildAuditPptxA4Presentation(
      currentAudit,
      branding,
      {
        preflight,
        onSlideProgress: (idx, total) => {
          const pct = 36 + Math.round((idx / Math.max(1, total)) * 46);
          updateExportProgressOverlay(`جارٍ تجهيز الشريحة ${idx} من ${total}...`, pct);
        }
      }
    );

    updateExportProgressOverlay('جارٍ فحص وحفظ حزمة PowerPoint...', 88);
    await yieldToBrowserFrame();

    const rawBytes = await pres.write({ outputType: 'uint8array' });
    const { buffer: sanitizedBytes } = await sanitizeA4PptxZipBuffer(rawBytes);

    const cleanCompany = (companyName || 'SAMX_VM').replace(/[\\/:*?"<>|]/g, '_').trim();
    const cleanBranch = branchName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'فرع';
    const fileName = `تقرير_تدقيق_${cleanCompany}_A4_${cleanBranch}_أسبوع_${weekNumber}.pptx`;

    if (preflight.failedCount > 0) {
      showToast(`⚠️ تعذر تحميل ${preflight.failedCount} صورة وتم استبدالها ببطاقة بديلة آمنة`, 'warning');
    }

    updateExportProgressOverlay('جارٍ حفظ الملف...', 97);
    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      downloadPptxUint8ArrayBrowser(sanitizedBytes, fileName);
    } else {
      await pres.writeFile({ fileName });
    }

    updateExportProgressOverlay('تم حفظ عرض PowerPoint بنجاح', 100);
    showToast(`🎉 تم تحميل عرض PowerPoint مقاس A4 أفقي بنجاح: ${fileName}`, 'success');
  } catch (err) {
    console.error('exportAuditToPptxA4 error:', err);
    showToast(`فشل تصدير ملف PowerPoint مقاس A4 أفقي: ${err.message}`, 'error');
  } finally {
    hideExportProgressOverlay();
  }
}

// تصدير الدوال إلى النطاق العام للمتصفح
if (typeof window !== 'undefined') {
  window.exportAuditToPptx = exportAuditToPptx;
  window.exportPptxReport = exportAuditToPptx;
  window.exportAuditToPptxA4 = exportAuditToPptxA4;
  window.buildAuditPptxA4Presentation = buildAuditPptxA4Presentation;
  window.sanitizeA4PptxZipBuffer = sanitizeA4PptxZipBuffer;
}


