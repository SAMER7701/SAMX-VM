/**
 * SAMX-VM PowerPoint Export Engine (.pptx)
 * Version: 1.7.9
 * Architecture: Client-Side Native Presentation Generator
 * Generates fully editable, executive 16:9 widescreen and A4 Landscape slides for store audit reports.
 */

import pptxgen from 'pptxgenjs';
import JSZip from 'jszip';
import { currentAudit, getBrandingSettings, getSectionStatuses, calculateReadinessScore, DEFAULT_BRANDING, getSectionSubOptions } from './store.js';
import { showToast, getDynamicJustifications, getEffectiveVisitSummary, cleanSummaryPointText, isNegativeOrUnappliedFinding, formatNegativeChecklistLabel, analyzeSectionSemantics, sanitizeCorporateText, sanitizeSectionTitle, fixBrokenBidiText } from './renderers.js';
import { ALSHIAK_LOGO_BASE64 } from './logo.js';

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
 * تقسيم نص واحد طويل إلى أجزاء مترابطة دون قطع الكلمات لمنع التجاوز داخل صناديق PowerPoint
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

/**
 * تقسيم مصفوفة بنود إلى صفحات/شرائح حسب الحد الأقصى للبنود والأحرف لمنع اقتصاص النصوص الطويلة
 */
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

export function expandPptxDetailLines(lines, maxCharsPerLine = 150) {
  if (!Array.isArray(lines) || lines.length === 0) return [];
  const expanded = [];
  for (const ln of lines) {
    const textParts = splitLongPptxText(ln.text || '', maxCharsPerLine);
    if (textParts.length <= 1) {
      expanded.push(ln);
    } else {
      textParts.forEach((part, idx) => {
        expanded.push({
          ...ln,
          label: idx === 0 ? (ln.label || '') : '',
          text: idx === 0 ? part : `↳ ${part}`
        });
      });
    }
  }
  return expanded;
}

function paginatePptxDetailLineObjects(lines, maxLines = 10, maxChars = 900, maxCharsPerLine = 180) {
  const expanded = expandPptxDetailLines(lines, maxCharsPerLine);
  const pages = [];
  let current = [];
  let chars = 0;
  for (const ln of expanded) {
    const len = (ln.label ? ln.label.length : 0) + (ln.text ? ln.text.length : 0) + 24;
    if (current.length > 0 && (current.length >= maxLines || (chars + len) > maxChars)) {
      pages.push(current);
      current = [];
      chars = 0;
    }
    current.push(ln);
    chars += len;
  }
  if (current.length > 0) pages.push(current);
  return pages;
}

/**
 * تجميع عناصر تفاصيل القسم (المعايير + التكليف + المبررات الميدانية) في قائمة أسطر مهيكلة قابلة للتقسيم
 */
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

function detailLinesToRichText(lines, baseFontSize = 9.5) {
  const parts = [];
  lines.forEach((ln, idx) => {
    const suffix = idx < lines.length - 1 ? '\n' : '';
    if (ln.kind === 'checklist') {
      if (ln.label) {
        parts.push({ text: `${ln.label}\n`, options: { bold: true, color: 'B45309', fontSize: baseFontSize } });
      }
      parts.push({ text: `${ln.text}${suffix}`, options: { color: '334155', fontSize: baseFontSize - 0.5 } });
    } else if (ln.kind === 'action') {
      parts.push({ text: ln.label, options: { bold: true, color: ln.isAction ? 'DC2626' : 'D97706', fontSize: baseFontSize } });
      parts.push({ text: `${ln.text}${suffix}`, options: { bold: true, color: '0F172A', fontSize: baseFontSize - 0.5 } });
    } else {
      if (ln.label) {
        parts.push({ text: `${ln.label}\n`, options: { bold: true, color: '0F172A', fontSize: baseFontSize } });
      }
      parts.push({ text: `${ln.text}${suffix}`, options: { color: '475569', fontSize: baseFontSize - 0.5 } });
    }
  });
  return parts;
}

/**
 * توليد شرائح ملخص الزيارة التنفيذي المرقم لمنع أي اقتصاص عند وجود بنود كثيرة أو نصوص طويلة
 */
function addVisitSummaryPptxSlides(pres, { slideW, slideH, branchName, summaryPoints, maxPerSlide = 7 }) {
  if (!Array.isArray(summaryPoints) || summaryPoints.length === 0) return;
  const maxItemChars = slideW > 11 ? 190 : 140;
  const expandedPoints = [];
  summaryPoints.forEach((pt, idx) => {
    const cleaned = cleanSummaryPointText ? cleanSummaryPointText(pt) : String(pt || '');
    const parts = splitLongPptxText(cleaned, maxItemChars);
    parts.forEach((part, partIdx) => {
      expandedPoints.push({
        numLabel: partIdx === 0 ? `${idx + 1}. ` : '↳ ',
        text: part
      });
    });
  });

  const chunks = [];
  let current = [];
  let chars = 0;
  const maxSlideChars = slideW > 11 ? 920 : 680;
  for (const item of expandedPoints) {
    const len = item.text.length + 40;
    if (current.length > 0 && (current.length >= maxPerSlide || (chars + len) > maxSlideChars)) {
      chunks.push(current);
      current = [];
      chars = 0;
    }
    current.push(item);
    chars += len;
  }
  if (current.length > 0) chunks.push(current);
  const contentW = slideW - 1.0;

  chunks.forEach((chunk, cIdx) => {
    const slide = pres.addSlide();
    slide.background = { color: 'F8FAFC' };

    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.5,
      y: 0.3,
      w: contentW,
      h: 0.75,
      rectRadius: 0.08,
      fill: { color: '0F172A' },
      line: { color: 'EAB308', width: 1 }
    });

    const pageNote = chunks.length > 1 ? ` (${cIdx + 1}/${chunks.length})` : '';
    slide.addText(`⭐ ملخص إنجازات وتعديلات الزيارة الميدانية${pageNote}`, {
      x: 0.7,
      y: 0.3,
      w: contentW - 0.4,
      h: 0.75,
      fontSize: 14,
      fontFace: 'Arial',
      bold: true,
      color: 'FACC15',
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    const cardY = 1.2;
    const cardH = slideH - 1.7;
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.5,
      y: cardY,
      w: contentW,
      h: cardH,
      rectRadius: 0.08,
      fill: { color: 'FFFFFF' },
      line: { color: 'CBD5E1', width: 1.2 }
    });

    const parts = [];
    chunk.forEach((pt, idx) => {
      parts.push({
        text: pt.numLabel,
        options: { bold: true, color: 'B45309', fontSize: 10.5 }
      });
      parts.push({
        text: `${pt.text}${idx < chunk.length - 1 ? '\n\n' : ''}`,
        options: { color: '1E293B', fontSize: 10.5 }
      });
    });

    slide.addText(parts, {
      x: 0.75,
      y: cardY + 0.18,
      w: contentW - 0.5,
      h: cardH - 0.36,
      align: 'right',
      valign: 'top',
      rtlMode: true
    });

    slide.addText(`${branchName}  |  ملخص الزيارة الميدانية (${cIdx + 1}/${chunks.length})`, {
      x: 0.5,
      y: slideH - 0.35,
      w: contentW,
      h: 0.25,
      fontSize: 8.5,
      fontFace: 'Arial',
      color: '94A3B8',
      align: 'center',
      rtlMode: true
    });
  });
}

/**
 * توليد شرائح تتمة المعايير والملاحظات الميدانية الطويلة للقسم عند تجاوز سعة صندوق الشريحة الأساسية
 */
function addSectionNotesContinuationSlides(pres, { slideW, slideH, sec, secNum, branchName, remainingLines }) {
  if (!Array.isArray(remainingLines) || remainingLines.length === 0) return;
  const maxLines = slideW > 11 ? 12 : 8;
  const maxChars = slideW > 11 ? 1050 : 680;
  const lineChunks = paginatePptxDetailLineObjects(remainingLines, maxLines, maxChars, slideW > 11 ? 190 : 140);

  lineChunks.forEach((chunkLines, cIdx) => {

    const slide = pres.addSlide();
    slide.background = { color: 'F8FAFC' };
    const contentW = slideW - 1.0;

    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.5,
      y: 0.3,
      w: contentW,
      h: 0.75,
      rectRadius: 0.08,
      fill: { color: '0F172A' },
      line: { color: '1E293B', width: 1 }
    });

    slide.addText(`#${secNum} ${sec.title || `القسم ${secNum}`} — تتمة المعايير والملاحظات (${cIdx + 1}/${lineChunks.length})`, {
      x: 0.7,
      y: 0.3,
      w: contentW - 0.4,
      h: 0.75,
      fontSize: 13.5,
      fontFace: 'Arial',
      bold: true,
      color: 'FACC15',
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    const boxY = 1.2;
    const boxH = slideH - 1.7;
    slide.addShape(pres.ShapeType.roundRect, {
      x: 0.5,
      y: boxY,
      w: contentW,
      h: boxH,
      rectRadius: 0.08,
      fill: { color: 'FFFFFF' },
      line: { color: 'CBD5E1', width: 1.2 }
    });

    slide.addText(detailLinesToRichText(chunkLines, slideW > 11 ? 10.5 : 10), {
      x: 0.75,
      y: boxY + 0.16,
      w: contentW - 0.5,
      h: boxH - 0.32,
      align: 'right',
      valign: 'top',
      rtlMode: true
    });

    slide.addText(`${branchName}  |  تتمة تفاصيل القسم #${secNum}`, {
      x: 0.5,
      y: slideH - 0.35,
      w: contentW,
      h: 0.25,
      fontSize: 8.5,
      fontFace: 'Arial',
      color: '94A3B8',
      align: 'center',
      rtlMode: true
    });
  });
}

/**
 * دالة مساعدة لتحويل أي رابط صورة (URL) إلى Base64 عبر Canvas
 * لضمان التضمين المحلي السليم وتفادي قيود CORS وأخطاء pptxgenjs
 */
function fetchImageAsBase64(url) {
  return new Promise((resolve) => {
    if (!url || typeof url !== 'string') return resolve(null);
    try {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          canvas.width = img.naturalWidth || img.width || 800;
          canvas.height = img.naturalHeight || img.height || 600;
          const ctx = canvas.getContext('2d');
          if (!ctx) return resolve(null);
          ctx.drawImage(img, 0, 0);
          const dataUrl = canvas.toDataURL('image/jpeg', 0.82);
          resolve(dataUrl);
        } catch (e) {
          resolve(null);
        }
      };
      img.onerror = () => resolve(null);
      setTimeout(() => resolve(null), 2500);
      img.src = url;
    } catch (e) {
      resolve(null);
    }
  });
}

/**
 * تجهيز كائن الصورة المتوافق تماماً مع معايير مكتبة pptxgenjs
 * يعالج مشكلة: ERROR: Image `data` value lacks a base64 header!
 */
async function preparePptxImage(src) {
  if (!src || typeof src !== 'string') return null;
  const trimmed = src.trim();
  if (!trimmed || trimmed === 'null' || trimmed === 'undefined' || trimmed.includes('placehold.co')) {
    return null;
  }

  // 1. إذا كانت الصورة بصيغة Data URL أو تحتوي على base64
  if (trimmed.toLowerCase().includes('base64,')) {
    let clean = trimmed;
    // إذا كانت تبدأ بـ data:image/... نتأكد من صحتها
    if (!clean.includes('image/')) {
      const parts = clean.split('base64,');
      clean = `image/jpeg;base64,${parts[1] || ''}`;
    }
    return { data: clean };
  }

  // 2. إذا كانت نص Base64 خام بدون ترويسة
  if (trimmed.length > 100 && /^[A-Za-z0-9+/=_\-\r\n\s]+$/.test(trimmed)) {
    const raw = trimmed.replace(/[\r\n\s]/g, '');
    let mime = 'image/jpeg';
    if (raw.startsWith('iVBORw0KGgo')) mime = 'image/png';
    else if (raw.startsWith('R0lGOD')) mime = 'image/gif';
    else if (raw.startsWith('UklGR')) mime = 'image/webp';
    return { data: `image/${mime.split('/')[1]};base64,${raw}` };
  }

  // 3. إذا كانت رابط (HTTP/HTTPS/Blob/Relative)
  if (trimmed.startsWith('http://') || trimmed.startsWith('https://') || trimmed.startsWith('blob:') || trimmed.startsWith('/')) {
    const base64Data = await fetchImageAsBase64(trimmed);
    if (base64Data && base64Data.toLowerCase().includes('base64,')) {
      return { data: base64Data };
    }
    // في حال كانت رابط خارجي ولم نتمكن من تحويلها لـ base64، نمررها كـ path وليس data
    if (trimmed.startsWith('http://') || trimmed.startsWith('https://')) {
      return { path: trimmed };
    }
  }

  return null;
}

/**
 * الدالة الرئيسية لتوليد وتحميل ملف PowerPoint (.pptx)
 */
export async function exportAuditToPptx() {
  const sections = currentAudit.sections || [];

  if (sections.length === 0) {
    showToast('⚠️ لا توجد أقسام موثقة في هذا التقرير لتصديرها إلى PowerPoint!', 'error');
    return;
  }

  showToast('⏳ جارٍ إعداد وتوليد عرض PowerPoint (.pptx)...', 'info');

  try {
    // إنشاء كائن العرض التقديمي بصيغة 16:9 عريضة
    const PptxConstructor = typeof pptxgen === 'function' ? pptxgen : (pptxgen.default || pptxgen);
    const pres = new PptxConstructor();
    
    const branding = getBrandingSettings();
    const companyName = branding.companyName || 'SAMX-VM';
    const companySubtitle = branding.companySubtitle || 'العرض المرئي والتنسيق التجاري';
    const footerDisclaimer = branding.footerDisclaimer || 'منظومة SAMX-VM • تقرير تدقيق رسمي مطابق للمعايير المعتمدة';
    const logoObj = branding.logoData ? await preparePptxImage(branding.logoData) : null;

    pres.layout = 'LAYOUT_16x9';
    pres.title = `${companyName} Audit - ${currentAudit.branchName || 'Store Audit'}`;
    pres.subject = 'Visual Merchandising Field Audit Report';
    pres.author = currentAudit.auditorName || 'VM Specialist';
    pres.company = companyName;

    const branchName = currentAudit.branchName || 'معرض غير محدد';
    const auditorName = currentAudit.auditorName || 'أخصائي العرض المرئي';
    const auditDate = currentAudit.auditDate || new Date().toISOString().split('T')[0];
    const weekNumber = currentAudit.weekNumber || 43;

    // حساب الإحصائيات العامة للجولة
    let totalPhotos = 0;
    let resolvedCount = 0;
    let followupCount = 0;
    let actionCount = 0;

    sections.forEach(s => {
      if (s.beforeImg) totalPhotos++;
      if (s.afterImg) totalPhotos++;
      const sMeta = getUnifiedStatusMeta(s);
      if (sMeta.isFollowup) followupCount++;
      if (sMeta.isAction) actionCount++;
      if (!sMeta.isFollowup && !sMeta.isAction) resolvedCount++;
    });

    // =========================================================================
    // 1. الشريحة الأولى: الغلاف التنفيذي والملخص العام (Cover Slide)
    // =========================================================================
    const coverSlide = pres.addSlide();
    coverSlide.background = { color: '0B132B' }; // خلفية كحلية داكنة فخمة

    // شريط علوي ذهبي جذاب
    coverSlide.addShape(pres.ShapeType.rect, {
      x: 0,
      y: 0,
      w: 10,
      h: 0.12,
      fill: { color: 'EAB308' },
      line: { color: 'EAB308', width: 0 }
    });

    // شعار وعنوان المنظومة / شعار الشركة المخصص
    if (logoObj) {
      coverSlide.addImage({
        ...logoObj,
        x: 0.6,
        y: 0.45,
        w: 2.2,
        h: 0.65,
        sizing: { type: 'contain', w: 2.2, h: 0.65 }
      });
      coverSlide.addShape(pres.ShapeType.roundRect, {
        x: 3.0,
        y: 0.5,
        w: 6.4,
        h: 0.5,
        rectRadius: 0.1,
        fill: { color: '1C2541' },
        line: { color: 'EAB308', width: 1.2 }
      });
      coverSlide.addText(companyName, {
        x: 3.0,
        y: 0.5,
        w: 6.4,
        h: 0.5,
        fontSize: 13,
        fontFace: 'Arial',
        bold: true,
        color: 'FACC15',
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    } else {
      coverSlide.addShape(pres.ShapeType.roundRect, {
        x: 0.6,
        y: 0.5,
        w: 3.4,
        h: 0.5,
        rectRadius: 0.1,
        fill: { color: '1C2541' },
        line: { color: 'EAB308', width: 1.2 }
      });
      coverSlide.addText(companyName, {
        x: 0.6,
        y: 0.5,
        w: 3.4,
        h: 0.5,
        fontSize: 13,
        fontFace: 'Arial',
        bold: true,
        color: 'FACC15',
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    }

    // العنوان الرئيسي (اسم الفرع / المعرض)
    coverSlide.addText(branchName, {
      x: 0.6,
      y: 1.25,
      w: 8.8,
      h: 0.85,
      fontSize: 26,
      fontFace: 'Arial',
      bold: true,
      color: 'FFFFFF',
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    // العنوان الفرعي لإدارة الـ VM
    coverSlide.addText(companySubtitle, {
      x: 0.6,
      y: 2.1,
      w: 8.8,
      h: 0.4,
      fontSize: 13,
      fontFace: 'Arial',
      color: '94A3B8',
      align: 'right',
    });

    // 4 بطاقات بيانات سريعة متناسقة (ONLY: Store, Specialist, Date, Total Sections)
    const cardData = [
      { label: 'المعرض / الفرع', value: branchName, icon: '🏬', col: 'F59E0B' },
      { label: 'أخصائي الـ VM', value: auditorName, icon: '👤', col: '38BDF8' },
      { label: 'تاريخ التدقيق', value: auditDate, icon: '📅', col: '10B981' },
      { label: 'إجمالي الأقسام', value: `${sections.length} أقسام`, icon: '📋', col: 'EAB308' }
    ];

    const cardWidth = 2.05;
    const cardGap = 0.2;
    const startX = 0.6;
    const cardY = 2.75;

    cardData.forEach((c, i) => {
      const cx = startX + i * (cardWidth + cardGap);

      // خلفية البطاقة
      coverSlide.addShape(pres.ShapeType.roundRect, {
        x: cx,
        y: cardY,
        w: cardWidth,
        h: 1.1,
        rectRadius: 0.12,
        fill: { color: '1C2541' },
        line: { color: '334155', width: 1 }
      });

      // شريط تمييز جانبي
      coverSlide.addShape(pres.ShapeType.rect, {
        x: cx + cardWidth - 0.08,
        y: cardY + 0.15,
        w: 0.08,
        h: 0.8,
        fill: { color: c.col },
        line: { color: c.col, width: 0 }
      });

      // نص العنوان الصغير
      coverSlide.addText(c.label, {
        x: cx + 0.1,
        y: cardY + 0.12,
        w: cardWidth - 0.25,
        h: 0.3,
        fontSize: 10,
        fontFace: 'Arial',
        color: '94A3B8',
        align: 'right',
        rtlMode: true
      });

      // القيمة البارزة
      coverSlide.addText(`${c.value}`, {
        x: cx + 0.1,
        y: cardY + 0.45,
        w: cardWidth - 0.25,
        h: 0.5,
        fontSize: 13,
        fontFace: 'Arial',
        bold: true,
        color: 'FFFFFF',
        align: 'right',
        valign: 'middle',
        rtlMode: true
      });
    });

    // شريط إحصائيات الإنجاز والمهام في الأسفل
    coverSlide.addShape(pres.ShapeType.roundRect, {
      x: 0.6,
      y: 4.15,
      w: 8.8,
      h: 0.85,
      rectRadius: 0.12,
      fill: { color: '111D4A' },
      line: { color: '38BDF8', width: 0.8 }
    });

    coverSlide.addText([
      { text: `📊 ملخص إحصاءات الجولة:   `, options: { bold: true, color: '38BDF8', fontSize: 11 } },
      { text: `إجمالي الصور: ${totalPhotos}   |   `, options: { color: 'E2E8F0', fontSize: 11 } },
      { text: `تم المعالجة: ${resolvedCount}   |   `, options: { color: '10B981', fontSize: 11, bold: true } },
      { text: `متابعة الفرع: ${followupCount}   |   `, options: { color: 'F59E0B', fontSize: 11, bold: true } },
      { text: `إجراء إداري / صيانة: ${actionCount}`, options: { color: 'F87171', fontSize: 11, bold: true } }
    ], {
      x: 0.8,
      y: 4.15,
      w: 8.4,
      h: 0.85,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    // شرائح ملخص الزيارة المرقم (إن وجدت نقاط)
    const visitSummaryPoints16x9 = getEffectiveVisitSummary(currentAudit);
    addVisitSummaryPptxSlides(pres, {
      slideW: 10,
      slideH: 5.625,
      branchName,
      summaryPoints: visitSummaryPoints16x9,
      maxPerSlide: 6
    });

    // =========================================================================
    // 2. الشرائح الميدانية: شريحة لكل قسم موثق مع صور (Before / After)
    // =========================================================================
    for (let idx = 0; idx < sections.length; idx++) {
      const sec = sections[idx];
      const slide = pres.addSlide();
      slide.background = { color: 'F8FAFC' }; // خلفية فاتحة نظيفة مريحة للعرض

      // 1) الهيدر العلوي للقسم
      slide.addShape(pres.ShapeType.roundRect, {
        x: 0.4,
        y: 0.3,
        w: 9.2,
        h: 0.85,
        rectRadius: 0.1,
        fill: { color: '0F172A' },
        line: { color: '1E293B', width: 1 }
      });

      // شارة رقم القسم الذهبية
      slide.addShape(pres.ShapeType.roundRect, {
        x: 9.0,
        y: 0.45,
        w: 0.45,
        h: 0.55,
        rectRadius: 0.08,
        fill: { color: 'EAB308' },
        line: { color: 'EAB308', width: 0 }
      });

      slide.addText(`#${idx + 1}`, {
        x: 9.0,
        y: 0.45,
        w: 0.45,
        h: 0.55,
        fontSize: 14,
        fontFace: 'Arial',
        bold: true,
        color: '0F172A',
        align: 'center',
        valign: 'middle'
      });

      // عنوان القسم
      slide.addText(sec.title || `القسم رقم ${idx + 1}`, {
        x: 2.8,
        y: 0.35,
        w: 6.0,
        h: 0.45,
        fontSize: 16,
        fontFace: 'Arial',
        bold: true,
        color: 'FFFFFF',
        align: 'right',
        valign: 'middle',
        rtlMode: true
      });

      // شارة الحالة الموحدة (Status Badge)
      const statusMeta = getUnifiedStatusMeta(sec);
      const statusText = statusMeta.statusText;
      const statusColor = statusMeta.statusColor;
      const statusBg = statusMeta.statusBg;

      slide.addShape(pres.ShapeType.roundRect, {
        x: 0.6,
        y: 0.45,
        w: 2.0,
        h: 0.35,
        rectRadius: 0.08,
        fill: { color: statusBg },
        line: { color: statusColor, width: 1 }
      });

      slide.addText(statusText, {
        x: 0.6,
        y: 0.45,
        w: 2.0,
        h: 0.35,
        fontSize: 10,
        fontFace: 'Arial',
        bold: true,
        color: statusColor,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });

      // وسوم المعالجة السريعة تحت العنوان إذا وُجدت
      const tagsList = sec.tags && sec.tags.length > 0 ? sec.tags.join('  •  ') : '';
      if (tagsList) {
        slide.addText(`الوسوم: ${tagsList}`, {
          x: 2.8,
          y: 0.8,
          w: 6.0,
          h: 0.3,
          fontSize: 9.5,
          fontFace: 'Arial',
          color: 'E2E8F0',
          align: 'right',
          rtlMode: true
        });
      }

      // 2) صور التوثيق وفق نمط التخطيط مع شارات أنيقة في أعلى وسط الصورة (Center-Top Pill Badges)
      const layoutType = sec.layoutType || 'comparison';
      const beforeImgObj = await preparePptxImage(sec.beforeImg);
      const afterImgObj = await preparePptxImage(sec.afterImg);

      if (layoutType === 'dual_panorama') {
        const isStacked = (sec.panoramaOrientation === 'stacked_vertical');
        const panoTitleText = (sec.panoramaTitle && sec.panoramaTitle.trim()) ? sec.panoramaTitle.trim() : 'عرض بانورامي مزدوج (Dual Panorama View)';

        if (isStacked) {
          // --- نمط العرض البانورامي المزدوج مكدس عمودياً (Stacked Vertical) ---
          const stackW = 9.2;
          const stackH = 1.38;
          const stackX = 0.4;
          const view1Y = 1.25;
          const view2Y = 2.72;

          slide.addShape(pres.ShapeType.rect, {
            x: stackX,
            y: view1Y,
            w: stackW,
            h: stackH,
            fill: { color: 'E2E8F0' },
            line: { color: 'CBD5E1', width: 1 }
          });

          if (beforeImgObj) {
            try {
              slide.addImage({
                ...beforeImgObj,
                x: stackX,
                y: view1Y,
                w: stackW,
                h: stackH,
                sizing: { type: 'contain', w: stackW, h: stackH }
              });
            } catch (e) {
              console.warn('Could not add View 1 stacked image:', e);
            }
          }

          slide.addShape(pres.ShapeType.rect, {
            x: stackX,
            y: view2Y,
            w: stackW,
            h: stackH,
            fill: { color: 'E2E8F0' },
            line: { color: 'CBD5E1', width: 1 }
          });

          if (afterImgObj) {
            try {
              slide.addImage({
                ...afterImgObj,
                x: stackX,
                y: view2Y,
                w: stackW,
                h: stackH,
                sizing: { type: 'contain', w: stackW, h: stackH }
              });
            } catch (e) {
              console.warn('Could not add View 2 stacked image:', e);
            }
          }

          const pillW = 3.2;
          const pillH = 0.28;
          const pillX = stackX + (stackW - pillW) / 2;
          const pillY = view1Y + 0.08;

          slide.addShape(pres.ShapeType.roundRect, {
            x: pillX,
            y: pillY,
            w: pillW,
            h: pillH,
            rectRadius: 0.14,
            fill: { color: '0F172A' },
            line: { color: 'F59E0B', width: 1 }
          });

          slide.addText(panoTitleText, {
            x: pillX,
            y: pillY,
            w: pillW,
            h: pillH,
            fontSize: 8.5,
            fontFace: 'Arial',
            bold: true,
            color: 'FDE68A',
            align: 'center',
            valign: 'middle',
            rtlMode: true
          });

        } else {
          // --- نمط العرض البانورامي المزدوج متجانب أفقياً (Dual Panorama Side-by-Side) ---
          const colWidth = 4.45;
          const colHeight = 2.85;
          const colY = 1.25;
          const view1X = 5.15; // اليمين: عرض 1
          const view2X = 0.4;  // اليسار: عرض 2

          slide.addShape(pres.ShapeType.rect, {
            x: view1X,
            y: colY,
            w: colWidth,
            h: colHeight,
            fill: { color: 'E2E8F0' },
            line: { color: 'CBD5E1', width: 1 }
          });

          if (beforeImgObj) {
            try {
              slide.addImage({
                ...beforeImgObj,
                x: view1X,
                y: colY,
                w: colWidth,
                h: colHeight,
                sizing: { type: 'contain', w: colWidth, h: colHeight }
              });
            } catch (e) {
              console.warn('Could not add View 1 image:', e);
            }
          }

          slide.addShape(pres.ShapeType.rect, {
            x: view2X,
            y: colY,
            w: colWidth,
            h: colHeight,
            fill: { color: 'E2E8F0' },
            line: { color: 'CBD5E1', width: 1 }
          });

          if (afterImgObj) {
            try {
              slide.addImage({
                ...afterImgObj,
                x: view2X,
                y: colY,
                w: colWidth,
                h: colHeight,
                sizing: { type: 'contain', w: colWidth, h: colHeight }
              });
            } catch (e) {
              console.warn('Could not add View 2 image:', e);
            }
          }

          // شارة وسط أعلى الصورتين: نص العنوان البانورامي المخصص
          const pillW = 3.2;
          const pillH = 0.28;
          const pillX = 0.4 + (9.2 - pillW) / 2;
          const pillY = colY + 0.1;

          slide.addShape(pres.ShapeType.roundRect, {
            x: pillX,
            y: pillY,
            w: pillW,
            h: pillH,
            rectRadius: 0.14,
            fill: { color: '0F172A' },
            line: { color: 'F59E0B', width: 1 }
          });

          slide.addText(panoTitleText, {
            x: pillX,
            y: pillY,
            w: pillW,
            h: pillH,
            fontSize: 8.5,
            fontFace: 'Arial',
            bold: true,
            color: 'FDE68A',
            align: 'center',
            valign: 'middle',
            rtlMode: true
          });
        }

      } else if (layoutType === 'single_panorama') {
        // --- نمط البانوراما الكاملة (Single Panorama) ---
        const panoX = 0.4;
        const panoY = 1.25;
        const panoW = 9.2;
        const panoH = 2.85;

        // إطار الصورة
        slide.addShape(pres.ShapeType.rect, {
          x: panoX,
          y: panoY,
          w: panoW,
          h: panoH,
          fill: { color: 'E2E8F0' },
          line: { color: 'CBD5E1', width: 1 }
        });

        const activeImgObj = afterImgObj || beforeImgObj;
        if (activeImgObj) {
          try {
            slide.addImage({
              ...activeImgObj,
              x: panoX,
              y: panoY,
              w: panoW,
              h: panoH,
              sizing: { type: 'contain', w: panoW, h: panoH }
            });
          } catch (e) {
            console.warn('Could not add Panorama image:', e);
            slide.addText('تعذر إدراج صورة البانوراما', {
              x: panoX,
              y: panoY + 1.2,
              w: panoW,
              h: 0.5,
              fontSize: 11,
              color: '64748B',
              align: 'center',
              rtlMode: true
            });
          }
        } else {
          slide.addText('لا توجد صورة مسجلة للبانوراما', {
            x: panoX,
            y: panoY + 1.2,
            w: panoW,
            h: 0.5,
            fontSize: 11,
            color: '64748B',
            align: 'center',
            rtlMode: true
          });
        }

        // شارة وسط أعلى الصورة: نص ديناميكي
        const singlePanoTitle = (sec.panoramaTitle && sec.panoramaTitle.trim()) ? sec.panoramaTitle.trim() : 'Panorama View';
        const pillW = 2.2;
        const pillH = 0.28;
        const pillX = panoX + (panoW - pillW) / 2;
        const pillY = panoY + 0.1;

        slide.addShape(pres.ShapeType.roundRect, {
          x: pillX,
          y: pillY,
          w: pillW,
          h: pillH,
          rectRadius: 0.14,
          fill: { color: '0F172A' },
          line: { color: 'F59E0B', width: 1 }
        });

        slide.addText(singlePanoTitle, {
          x: pillX,
          y: pillY,
          w: pillW,
          h: pillH,
          fontSize: 8.5,
          fontFace: 'Arial',
          bold: true,
          color: 'FDE68A',
          align: 'center',
          valign: 'middle',
          rtlMode: true
        });

      } else if (layoutType === 'stacked_panorama') {
        // --- نمط البانوراما المكدسة رأسياً (Stacked Panorama) ---
        const stackW = 9.2;
        const stackH = 1.38;
        const stackX = 0.4;
        const beforeStackY = 1.25;
        const afterStackY = 2.72;

        // إطار صورة Before
        slide.addShape(pres.ShapeType.rect, {
          x: stackX,
          y: beforeStackY,
          w: stackW,
          h: stackH,
          fill: { color: 'E2E8F0' },
          line: { color: 'CBD5E1', width: 1 }
        });

        if (beforeImgObj) {
          try {
            slide.addImage({
              ...beforeImgObj,
              x: stackX,
              y: beforeStackY,
              w: stackW,
              h: stackH,
              sizing: { type: 'contain', w: stackW, h: stackH }
            });
          } catch (e) {
            console.warn('Could not add Before stacked image:', e);
          }
        }

        // شارة وسط أعلى صورة Before
        const pillW = 1.35;
        const pillH = 0.24;
        const pillX = stackX + (stackW - pillW) / 2;
        slide.addShape(pres.ShapeType.roundRect, {
          x: pillX,
          y: beforeStackY + 0.08,
          w: pillW,
          h: pillH,
          rectRadius: 0.12,
          fill: { color: '881337' },
          line: { color: 'EF4444', width: 1 }
        });
        slide.addText('Before', {
          x: pillX,
          y: beforeStackY + 0.08,
          w: pillW,
          h: pillH,
          fontSize: 8.5,
          fontFace: 'Arial',
          bold: true,
          color: 'FFFFFF',
          align: 'center',
          valign: 'middle'
        });

        // إطار صورة After
        slide.addShape(pres.ShapeType.rect, {
          x: stackX,
          y: afterStackY,
          w: stackW,
          h: stackH,
          fill: { color: 'E2E8F0' },
          line: { color: 'CBD5E1', width: 1 }
        });

        if (afterImgObj) {
          try {
            slide.addImage({
              ...afterImgObj,
              x: stackX,
              y: afterStackY,
              w: stackW,
              h: stackH,
              sizing: { type: 'contain', w: stackW, h: stackH }
            });
          } catch (e) {
            console.warn('Could not add After stacked image:', e);
          }
        }

        // شارة وسط أعلى صورة After
        slide.addShape(pres.ShapeType.roundRect, {
          x: pillX,
          y: afterStackY + 0.08,
          w: pillW,
          h: pillH,
          rectRadius: 0.12,
          fill: { color: '064E3B' },
          line: { color: '10B981', width: 1 }
        });
        slide.addText('After', {
          x: pillX,
          y: afterStackY + 0.08,
          w: pillW,
          h: pillH,
          fontSize: 8.5,
          fontFace: 'Arial',
          bold: true,
          color: 'FFFFFF',
          align: 'center',
          valign: 'middle'
        });

      } else {
        // --- النمط الافتراضي: مقارنة جانبية (Comparison Side-by-Side) ---
        const colWidth = 4.45;
        const colHeight = 2.85;
        const colY = 1.25;

        // عمود اليمين: الوضع السابق (Before)
        const beforeX = 5.15;
        slide.addShape(pres.ShapeType.rect, {
          x: beforeX,
          y: colY,
          w: colWidth,
          h: colHeight,
          fill: { color: 'E2E8F0' },
          line: { color: 'CBD5E1', width: 1 }
        });

        if (beforeImgObj) {
          try {
            slide.addImage({
              ...beforeImgObj,
              x: beforeX,
              y: colY,
              w: colWidth,
              h: colHeight,
              sizing: { type: 'contain', w: colWidth, h: colHeight }
            });
          } catch (imgErr) {
            console.warn('Could not add Before image to slide:', imgErr);
            slide.addText('تعذر إدراج صورة الوضع السابق', {
              x: beforeX,
              y: colY + 1.2,
              w: colWidth,
              h: 0.5,
              fontSize: 11,
              color: '64748B',
              align: 'center',
              rtlMode: true
            });
          }
        } else {
          slide.addText('لا توجد صورة سابقة مسجلة', {
            x: beforeX,
            y: colY + 1.2,
            w: colWidth,
            h: 0.5,
            fontSize: 11,
            color: '64748B',
            align: 'center',
            rtlMode: true
          });
        }

        // شارة وسط أعلى صورة Before
        const pillW = 1.4;
        const pillH = 0.26;
        const beforePillX = beforeX + (colWidth - pillW) / 2;
        const pillY = colY + 0.1;

        slide.addShape(pres.ShapeType.roundRect, {
          x: beforePillX,
          y: pillY,
          w: pillW,
          h: pillH,
          rectRadius: 0.13,
          fill: { color: '881337' },
          line: { color: 'EF4444', width: 1 }
        });
        slide.addText('Before', {
          x: beforePillX,
          y: pillY,
          w: pillW,
          h: pillH,
          fontSize: 9,
          fontFace: 'Arial',
          bold: true,
          color: 'FFFFFF',
          align: 'center',
          valign: 'middle'
        });

        // عمود اليسار: بعد التنفيذ والتعديل (After)
        const afterX = 0.4;
        slide.addShape(pres.ShapeType.rect, {
          x: afterX,
          y: colY,
          w: colWidth,
          h: colHeight,
          fill: { color: 'E2E8F0' },
          line: { color: 'CBD5E1', width: 1 }
        });

        if (afterImgObj) {
          try {
            slide.addImage({
              ...afterImgObj,
              x: afterX,
              y: colY,
              w: colWidth,
              h: colHeight,
              sizing: { type: 'contain', w: colWidth, h: colHeight }
            });
          } catch (imgErr) {
            console.warn('Could not add After image to slide:', imgErr);
            slide.addText('تعذر إدراج صورة بعد التعديل', {
              x: afterX,
              y: colY + 1.2,
              w: colWidth,
              h: 0.5,
              fontSize: 11,
              color: '64748B',
              align: 'center',
              rtlMode: true
            });
          }
        } else {
          slide.addText('لا توجد صورة بعد التعديل مسجلة', {
            x: afterX,
            y: colY + 1.2,
            w: colWidth,
            h: 0.5,
            fontSize: 11,
            color: '64748B',
            align: 'center',
            rtlMode: true
          });
        }

        // شارة وسط أعلى صورة After
        const afterPillX = afterX + (colWidth - pillW) / 2;
        slide.addShape(pres.ShapeType.roundRect, {
          x: afterPillX,
          y: pillY,
          w: pillW,
          h: pillH,
          rectRadius: 0.13,
          fill: { color: '064E3B' },
          line: { color: '10B981', width: 1 }
        });
        slide.addText('After', {
          x: afterPillX,
          y: pillY,
          w: pillW,
          h: pillH,
          fontSize: 9,
          fontFace: 'Arial',
          bold: true,
          color: 'FFFFFF',
          align: 'center',
          valign: 'middle'
        });
      }

      // 3) صندوق تفاصيل المعايير والملاحظات في أسفل الشريحة مع ترحيل الفائض لشرائح تتمة
      const infoBoxY = 4.22;
      const infoBoxH = 1.1;

      slide.addShape(pres.ShapeType.roundRect, {
        x: 0.4,
        y: infoBoxY,
        w: 9.2,
        h: infoBoxH,
        rectRadius: 0.08,
        fill: { color: 'FFFFFF' },
        line: { color: 'CBD5E1', width: 1 }
      });

      const allDetailLines = expandPptxDetailLines(collectSectionDetailLines(sec), 115);
      const maxFitChars16x9 = 210;
      const maxFitLines16x9 = 4;
      let accChars = 0;
      const primaryLines = [];
      for (const ln of allDetailLines) {
        const len = (ln.label ? ln.label.length : 0) + (ln.text ? ln.text.length : 0) + 12;
        if (primaryLines.length > 0 && (primaryLines.length >= maxFitLines16x9 || accChars + len > maxFitChars16x9)) {
          break;
        }
        primaryLines.push(ln);
        accChars += len;
      }
      const overflowLines = allDetailLines.slice(primaryLines.length);

      const textParts = detailLinesToRichText(primaryLines, 9.0);
      if (overflowLines.length > 0) {
        textParts.push({
          text: `\n◀ تتمة المعايير والملاحظات (${overflowLines.length} بنود إضافية) في الشريحة التالية...`,
          options: { bold: true, color: 'B45309', fontSize: 8.5 }
        });
      }

      slide.addText(textParts, {
        x: 0.55,
        y: infoBoxY + 0.06,
        w: 8.9,
        h: infoBoxH - 0.12,
        align: 'right',
        valign: 'top',
        rtlMode: true
      });

      // تذييل الصفحة برقم القسم واسم الفرع
      slide.addText(`${branchName}  |  القسم ${idx + 1} من ${sections.length}`, {
        x: 0.4,
        y: 5.36,
        w: 9.2,
        h: 0.22,
        fontSize: 8.5,
        fontFace: 'Arial',
        color: '94A3B8',
        align: 'center',
        rtlMode: true
      });

      if (overflowLines.length > 0) {
        addSectionNotesContinuationSlides(pres, {
          slideW: 10,
          slideH: 5.625,
          sec,
          secNum: idx + 1,
          branchName,
          remainingLines: overflowLines
        });
      }
    }

    // =========================================================================
    // 3. الشريحة الختامية: التواقيع والاعتمادات الرسمية (Sign-off & Approvals)
    // =========================================================================
    const finalSlide = pres.addSlide();
    finalSlide.background = { color: '0B132B' }; // عودة لنمط الهوية الاحترافي الداكن

    // ترويسة الشريحة
    finalSlide.addShape(pres.ShapeType.roundRect, {
      x: 0.6,
      y: 0.5,
      w: 8.8,
      h: 0.8,
      rectRadius: 0.1,
      fill: { color: '1C2541' },
      line: { color: 'EAB308', width: 1 }
    });

    finalSlide.addText('الاعتمادات والتوصيات الميدانية الرسمية | Official Sign-off', {
      x: 0.6,
      y: 0.5,
      w: 8.8,
      h: 0.8,
      fontSize: 16,
      fontFace: 'Arial',
      bold: true,
      color: 'FACC15',
      align: 'center',
      valign: 'middle',
      rtlMode: true
    });

    // 2 صندوق توقيع واعتماد كبيرين
    const signBoxW = 4.25;
    const signBoxH = 2.4;
    const signY = 1.6;

    // صندوق أخصائي الـ VM (اليمين)
    const vmSignX = 5.15;
    finalSlide.addShape(pres.ShapeType.roundRect, {
      x: vmSignX,
      y: signY,
      w: signBoxW,
      h: signBoxH,
      rectRadius: 0.12,
      fill: { color: '1C2541' },
      line: { color: '334155', width: 1 }
    });

    finalSlide.addText([
      { text: `إعداد واعتماد أخصائي العرض المرئي (VM Specialist)\n`, options: { bold: true, color: 'FACC15', fontSize: 12 } },
      { text: `أقر بأن كافة الملاحظات والصور المرفقة تم توثيقها ميدانياً بدقة وفق معايير العلامة التجارية.\n\n`, options: { color: '94A3B8', fontSize: 10 } },
      { text: `اسم الأخصائي: `, options: { bold: true, color: 'FFFFFF', fontSize: 11 } },
      { text: `${auditorName}\n\n`, options: { bold: true, color: '38BDF8', fontSize: 11 } },
      { text: `التوقيع: ....................................................`, options: { color: '64748B', fontSize: 11 } }
    ], {
      x: vmSignX + 0.25,
      y: signY + 0.2,
      w: signBoxW - 0.5,
      h: signBoxH - 0.4,
      align: 'right',
      valign: 'top',
      rtlMode: true
    });

    // صندوق مدير المعرض (اليسار)
    const storeSignX = 0.6;
    finalSlide.addShape(pres.ShapeType.roundRect, {
      x: storeSignX,
      y: signY,
      w: signBoxW,
      h: signBoxH,
      rectRadius: 0.12,
      fill: { color: '1C2541' },
      line: { color: '334155', width: 1 }
    });

    finalSlide.addText([
      { text: `ملاحظات واعتماد إدارة المعرض (Store Manager)\n`, options: { bold: true, color: 'FACC15', fontSize: 12 } },
      { text: `تم الاطلاع على نتائج التدقيق الميداني والالتزام بإنهاء مهام المتابعة المحددة ضمن التواريخ الموضحة.\n\n`, options: { color: '94A3B8', fontSize: 10 } },
      { text: `الفرع: `, options: { bold: true, color: 'FFFFFF', fontSize: 11 } },
      { text: `${branchName}\n\n`, options: { bold: true, color: '38BDF8', fontSize: 11 } },
      { text: `الختم والتوقيع: ............................................`, options: { color: '64748B', fontSize: 11 } }
    ], {
      x: storeSignX + 0.25,
      y: signY + 0.2,
      w: signBoxW - 0.5,
      h: signBoxH - 0.4,
      align: 'right',
      valign: 'top',
      rtlMode: true
    });

    // صندوق الملاحظات والتوصيات الإدارية في الأسفل
    finalSlide.addShape(pres.ShapeType.roundRect, {
      x: 0.6,
      y: 4.25,
      w: 8.8,
      h: 0.85,
      rectRadius: 0.1,
      fill: { color: '111D4A' },
      line: { color: '38BDF8', width: 0.8 }
    });

    finalSlide.addText([
      { text: `📌 توجيهات عامة لفريق المعرض: `, options: { bold: true, color: '38BDF8', fontSize: 11 } },
      { text: `يُرجى الحفاظ على استمرارية ترتيب المقاسات، ضبط الإضاءة دورياً، والمحافظة على قصص الألوان المعتمدة (Color Stories) على كافة جدران العرض.`, options: { color: 'E2E8F0', fontSize: 10 } }
    ], {
      x: 0.8,
      y: 4.25,
      w: 8.4,
      h: 0.85,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    // =========================================================================
    // 4. حفظ وتنزيل الملف بصيغة .pptx
    // =========================================================================
    const cleanBranch = branchName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'فرع';
    const fileName = `تقرير_تدقيق_VM_${cleanBranch}_أسبوع_${weekNumber}_16x9.pptx`;

    await pres.writeFile({ fileName });

    showToast(`🎉 تم تحميل عرض PowerPoint بنجاح: ${fileName}`, 'success');
  } catch (err) {
    console.error('exportAuditToPptx error:', err);
    showToast(`فشل تصدير ملف PowerPoint: ${err.message}`, 'error');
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
export async function sanitizeA4PptxZipBuffer(rawBuffer) {
  const zip = await JSZip.loadAsync(rawBuffer);

  // 1. تحديث خط العرض العربي في القالب theme1.xml ليتطابق مع Cairo
  const themeFile = zip.file('ppt/theme/theme1.xml');
  if (themeFile) {
    let themeXml = await themeFile.async('string');
    themeXml = themeXml
      .replace(/<a:font script="Arab" typeface="(?:Times New Roman|Arial)"\s*\/>/g, '<a:font script="Arab" typeface="Cairo"/>')
      .replace(/(<a:majorFont>[\s\S]*?)<a:cs typeface=""\s*\/>/g, '$1<a:cs typeface="Cairo"/>')
      .replace(/(<a:minorFont>[\s\S]*?)<a:cs typeface=""\s*\/>/g, '$1<a:cs typeface="Cairo"/>');
    zip.file('ppt/theme/theme1.xml', themeXml);
  }

  // 2. إصلاح كل شريحة من الشرائح داخل ppt/slides/slide*.xml
  const slidePaths = Object.keys(zip.files)
    .filter(p => /^ppt\/slides\/slide\d+\.xml$/i.test(p))
    .sort((a, b) => {
      const na = parseInt(a.match(/\d+/)?.[0] || '0', 10);
      const nb = parseInt(b.match(/\d+/)?.[0] || '0', 10);
      return na - nb;
    });

  for (const slidePath of slidePaths) {
    let xml = await zip.file(slidePath).async('string');
    xml = xml.replace(/[\u2066-\u2069]/g, '');

    xml = xml.replace(/<a:p>([\s\S]*?)<\/a:p>/g, (fullPara, inner) => {
      let seenPpr = false;
      let isRtlPara = false;
      const cleanedInner = inner.replace(/<a:pPr\b[\s\S]*?(?:\/>|<\/a:pPr>)/g, (pprTag) => {
        if (!seenPpr) {
          seenPpr = true;
          isRtlPara = /rtl="1"/.test(pprTag);
          return pprTag;
        }
        return '';
      });

      const finalInner = isRtlPara
        ? cleanedInner.replace(/<a:endParaRPr\b([^>]*?)lang="en-US"/g, '<a:endParaRPr$1lang="ar-SA"')
        : cleanedInner;

      return `<a:p>${finalInner}</a:p>`;
    });

    zip.file(slidePath, xml);
  }

  const sanitized = await zip.generateAsync({
    type: 'uint8array',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 }
  });

  return {
    buffer: sanitized,
    slideCount: slidePaths.length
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

async function preparePptxImageWithMeta(src) {
  const baseObj = await preparePptxImage(src);
  if (!baseObj) return null;
  let dims = baseObj.data ? extractBase64ImageDimensions(baseObj.data) : null;
  if (!dims && typeof Image !== 'undefined') {
    dims = await getBrowserImageDimensions(baseObj.data || baseObj.path || src);
  }
  return {
    ...baseObj,
    naturalW: dims?.width || 0,
    naturalH: dims?.height || 0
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

function estimateWrappedLines(text, charsPerLine = 60) {
  const s = stabilizeBidiForPptx(text);
  if (!s) return 1;
  return Math.max(1, Math.ceil(s.length / Math.max(12, charsPerLine)));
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
function prepareSectionPlanA4(sec, idx) {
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

  // تقسيم بنود المعايير إلى صفوف ثنائية الشارات (Chips) مطابقة لتصميم PDF
  const chipRows = [];
  let pendingPair = [];
  checklistItems.forEach((it) => {
    if (it.text.length > 44) {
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
  const justCharsPerLine = isUltraDense ? 84 : (isDense ? 78 : 74);
  const justLineH = isUltraDense ? 0.145 : (isDense ? 0.155 : 0.165);

  const chipRowHeights = chipRows.map((row) => {
    if (row.type === 'full') {
      const lines = estimateWrappedLines(row.items[0].text, 56);
      return Math.max(0.23, lines * 0.145 + 0.07);
    }
    const maxLines = Math.max(...row.items.map(it => estimateWrappedLines(it.text, 26)));
    return Math.max(0.23, maxLines * 0.145 + 0.07);
  });

  const rightChecklistH = checklistItems.length > 0
    ? 0.24 + chipRowHeights.reduce((a, b) => a + b + 0.035, 0)
    : 0;
  const actionBoxH = hasActionBox ? 0.54 : 0;
  const neededRightH = rightChecklistH + (hasActionBox ? (checklistItems.length > 0 ? 0.05 : 0.04) + actionBoxH : 0);

  const estJustLines = justs.length === 0
    ? 1
    : justs.reduce((sum, txt) => sum + estimateWrappedLines(`✔ ${txt}`, justCharsPerLine), 0);
  const neededLeftH = 0.28 + estJustLines * justLineH + Math.max(0, justs.length - 1) * 0.03;

  const isStacked = (sec?.layoutType === 'stacked_panorama') ||
    (sec?.layoutType === 'dual_panorama' && sec?.panoramaOrientation === 'stacked_vertical');
  const maxAllowedPanelH = isStacked ? 2.75 : 3.25;
  const minPanelH = 1.48;
  const rawPanelH = Math.max(minPanelH, Math.max(neededRightH, neededLeftH) + 0.10);
  const panelH = Number(Math.min(maxAllowedPanelH, rawPanelH).toFixed(3));

  // معايرة إضافية دقيقة عند تجاوز الملاحظات الكثيفة جدا للحد الأقصى لضمان عدم القص داخل الشريحة الواحدة
  let finalJustFontPt = justFontPt;
  let finalChipFontPt = chipFontPt;
  if (rawPanelH > maxAllowedPanelH) {
    const ratio = (maxAllowedPanelH - 0.30) / Math.max(0.5, neededLeftH - 0.28);
    finalJustFontPt = Number(Math.max(7.1, justFontPt * Math.sqrt(Math.min(1, ratio))).toFixed(1));
    finalChipFontPt = Number(Math.max(6.9, chipFontPt * 0.94).toFixed(1));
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
  const pillW = width || measurePillWidthIn(clean, 8.5, 0.34, 0.94, 3.8);
  const pillH = 0.24;
  slide.addShape(pres.ShapeType.roundRect, {
    x,
    y,
    w: pillW,
    h: pillH,
    rectRadius: 0.12,
    fill: { color: fill },
    line: { color: border, width: 1.0 }
  });
  slide.addText(buildBidiRunsA4(clean, {
    fontSize: 8.5,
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
  slide.addShape(pres.ShapeType.roundRect, {
    x: slot.x,
    y: slot.y,
    w: slot.w,
    h: slot.h,
    rectRadius: 0.08,
    fill: { color: C_A4.SLATE_50 },
    line: { color: C_A4.SLATE_200, width: 0.85 }
  });

  const pad = 0.04;
  const innerX = slot.x + pad;
  const innerY = slot.y + pad;
  const innerW = Math.max(0.2, slot.w - pad * 2);
  const innerH = Math.max(0.2, slot.h - pad * 2);
  let fittedBox = { x: innerX, y: innerY, w: innerW, h: innerH };

  if (imgObj) {
    fittedBox = fitContainBox(innerX, innerY, innerW, innerH, imgObj.naturalW, imgObj.naturalH);
    try {
      const addPayload = imgObj.data
        ? { data: imgObj.data }
        : { path: imgObj.path };
      slide.addImage({
        ...addPayload,
        x: fittedBox.x,
        y: fittedBox.y,
        w: fittedBox.w,
        h: fittedBox.h
      });
    } catch (err) {
      slide.addText(buildBidiRunsA4(emptyText || 'تعذر إدراج الصورة', {
        fontSize: 10,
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
  } else {
    slide.addText(buildBidiRunsA4(emptyText || 'لا توجد صورة مسجلة', {
      fontSize: 10,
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

  if (badgeSpec && badgeSpec.text) {
    const bw = badgeSpec.width || measurePillWidthIn(badgeSpec.text, 8.5, 0.34, 0.94, Math.min(3.8, slot.w - 0.16));
    const anchor = imgObj ? fittedBox : slot;
    let bx = anchor.x + (anchor.w - bw) / 2;
    if (badgeSpec.corner === 'top-right') {
      bx = Math.max(anchor.x + 0.08, anchor.x + anchor.w - bw - 0.10);
    } else if (badgeSpec.corner === 'top-left') {
      bx = Math.min(anchor.x + anchor.w - bw - 0.08, anchor.x + 0.10);
    }
    const by = anchor.y + 0.10;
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

  const primaryLogoSrc = (branding.logoData && branding.logoData !== '/assets/alshiak_logo_2x.png')
    ? branding.logoData
    : ALSHIAK_LOGO_BASE64;
  let logoObj = await preparePptxImageWithMeta(primaryLogoSrc);
  if (!logoObj && primaryLogoSrc !== ALSHIAK_LOGO_BASE64) {
    logoObj = await preparePptxImageWithMeta(ALSHIAK_LOGO_BASE64);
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
    const beforeImgObj = await preparePptxImageWithMeta(sec.beforeImg);
    const afterImgObj = await preparePptxImageWithMeta(sec.afterImg);
    sectionPlans.push({ ...plan, beforeImgObj, afterImgObj });
  }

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
  if (logoObj) {
    const logoBox = fitContainBox(4.32, A4_TOP + 0.14, 2.92, 0.94, logoObj.naturalW, logoObj.naturalH);
    try {
      const addLogo = logoObj.data ? { data: logoObj.data } : { path: logoObj.path };
      s1.addImage({
        ...addLogo,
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
    line: { color: C_A4.SLATE_900, width: 0 }
  });

  const innerR = A4_MX + A4_CONTENT_W - 0.20;
  s1.addShape(pres.ShapeType.roundRect, {
    x: innerR - 0.26,
    y: cardY + 0.14,
    w: 0.26,
    h: 0.26,
    rectRadius: 0.06,
    fill: { color: C_A4.SLATE_900 },
    line: { color: C_A4.SLATE_900, width: 0 }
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

    // فحص ملاءمة العمود الواحد المدمج كملف PDF، مع التحول الذكي لعمودين (1..6 يمين، 7..12 يسار) عند الكثافة
    const singleColEstH = visitSummaryPoints.reduce((acc, pt) => {
      const lines = estimateWrappedLines(pt, 108);
      return acc + Math.max(0.30, lines * 0.165 + 0.085);
    }, 0);

    const useTwoColumns = visitSummaryPoints.length >= 8 && singleColEstH > bodyAvailH - 0.08;

    const renderSummaryColumn = (items, colLeftX, colRightX, availH, fontPt, charsPerLine, startNum) => {
      const badgeW = 0.28;
      const badgeH = 0.22;
      const weights = items.map(pt => Math.max(1.3, estimateWrappedLines(pt, charsPerLine) * 1.15 + 0.25));
      const totalW = weights.reduce((a, b) => a + b, 0);
      const rowGap = items.length <= 6 ? 0.055 : 0.032;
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
          line: { color: C_A4.SLATE_900, width: 0 }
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
          w: (colRightX - badgeW - 0.10) - colLeftX,
          h: Math.max(0.26, slotH),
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
      const fontPt = visitSummaryPoints.length >= 9 ? 8.6 : (visitSummaryPoints.length >= 6 ? 9.2 : 9.8);
      renderSummaryColumn(visitSummaryPoints, A4_MX + 0.20, innerR, bodyAvailH, fontPt, 108, 1);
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

      const maxColCount = Math.max(rightItems.length, leftItems.length);
      const maxColChars = Math.max(...visitSummaryPoints.map(p => p.length));
      const twoColFont = (maxColCount >= 7 || maxColChars > 195) ? 7.9 : 8.4;

      renderSummaryColumn(rightItems, centerX + 0.16, innerR, bodyAvailH, twoColFont, 52, 1);
      renderSummaryColumn(leftItems, A4_MX + 0.20, centerX - 0.16, bodyAvailH, twoColFont, 52, midIdx + 1);
    }
  }

  if (s1IsLast && showFooterCompliance) {
    drawComplianceFooterA4(s1, footerDisclaimer);
  }

  // =========================================================================
  // 2. الشريحة الثانية (Slide 2 فقط): مصفوفة التدقيق التنفيذي المزدوجة
  // =========================================================================
  if (showMatrixPage) {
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

    const matrixFontPt = Math.max(strengthsList.length, pendingList.length) >= 10 ? 7.5 : 7.9;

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
      line: { color: C_A4.SLATE_900, width: 0 }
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
    slideCount: pres.slides ? pres.slides.length : 0
  };
}

/**
 * دالة مساعدة لتنزيل مصفوفة بايتات العرض في المتصفح كملف .pptx
 */
function downloadPptxUint8ArrayBrowser(bytes, fileName) {
  const blob = new Blob([bytes], {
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
    window.URL.revokeObjectURL(url);
    if (link.parentNode) link.parentNode.removeChild(link);
  }, 150);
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

  showToast('⏳ جارٍ إعداد وتوليد عرض PowerPoint بمقاس A4 أفقي (11.69 × 8.27 بوصة)...', 'info');

  try {
    const { pres, companyName, branchName, weekNumber } = await buildAuditPptxA4Presentation(
      currentAudit,
      getBrandingSettings()
    );

    const rawBytes = await pres.write({ outputType: 'uint8array' });
    const { buffer: sanitizedBytes } = await sanitizeA4PptxZipBuffer(rawBytes);

    const cleanCompany = (companyName || 'SAMX_VM').replace(/[\\/:*?"<>|]/g, '_').trim();
    const cleanBranch = branchName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'فرع';
    const fileName = `تقرير_تدقيق_${cleanCompany}_A4_${cleanBranch}_أسبوع_${weekNumber}.pptx`;

    if (typeof window !== 'undefined' && typeof document !== 'undefined') {
      downloadPptxUint8ArrayBrowser(sanitizedBytes, fileName);
    } else {
      await pres.writeFile({ fileName });
    }

    showToast(`🎉 تم تحميل عرض PowerPoint مقاس A4 أفقي بنجاح: ${fileName}`, 'success');
  } catch (err) {
    console.error('exportAuditToPptxA4 error:', err);
    showToast(`فشل تصدير ملف PowerPoint مقاس A4 أفقي: ${err.message}`, 'error');
  }
}

// تصدير الدوال إلى النطاق العام للمتصفح
if (typeof window !== 'undefined') {
  window.exportAuditToPptx = exportAuditToPptx;
  window.exportPptxReport = exportAuditToPptx;
  window.exportAuditToPptxA4 = exportAuditToPptxA4;
}


