/**
 * SAMX-VM PowerPoint Export Engine (.pptx)
 * Version: 1.7.9
 * Architecture: Client-Side Native Presentation Generator
 * Generates fully editable, executive 16:9 widescreen and A4 Landscape slides for store audit reports.
 */

import pptxgen from 'pptxgenjs';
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
// محرك A4 أفقي المطور (A4 Landscape — مطابق تماماً لتصميم تقرير الطباعة PDF)
// =============================================================================

const PPTX_FONT_A4 = 'Cairo';
const A4_W = 11.69;
const A4_H = 8.27;
const A4_MX = 0.42;
const A4_TOP = 0.30;
const A4_CONTENT_W = A4_W - A4_MX * 2; // 10.85"
const A4_FOOTER_RESERVE_H = 0.40;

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
 * عزل المقاطع اللاتينية والأقواس والتواريخ داخل النصوص العربية بعلامات Unicode BiDi (LRI/PDI)
 * لضمان ظهور النصوص المختلطة (مثل POSM وWindow Display والتواريخ) بالاتجاه الصحيح داخل PowerPoint
 */
export function stabilizeBidiForPptx(str) {
  if (str === null || str === undefined) return '';
  let clean = fixBrokenBidiText(String(str));
  clean = clean.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\u2066\u2067\u2068\u2069]/g, '');
  if (!clean) return '';

  const hasArabic = /[\u0600-\u06FF]/.test(clean);
  if (!hasArabic) {
    return clean;
  }

  // عزل الأقواس الإنجليزية مثل (Window Display) و(POSM)
  let out = clean.replace(/\(([A-Za-z0-9][A-Za-z0-9\s&’'\-\/\.\+:]*)\)/g, '\u2066($1)\u2069');
  // عزل التواريخ بصيغة YYYY-MM-DD أو DD/MM/YYYY والنسب المئوية
  out = out.replace(/(\b\d{4}[-\/]\d{1,2}[-\/]\d{1,2}\b|\b\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}\b|\b\d+(?:\.\d+)?%)/g, (m, g1, offset, full) => {
    const prev = offset > 0 ? full[offset - 1] : '';
    if (prev === '\u2066') return m;
    return `\u2066${g1}\u2069`;
  });
  // عزل المصطلحات اللاتينية المفردة أو المركبة خارج الأقواس
  const parts = out.split(/(\u2066[^\u2069]*\u2069)/g);
  out = parts.map((part) => {
    if (part.startsWith('\u2066') && part.endsWith('\u2069')) return part;
    return part.replace(
      /(^|[\s،:\-\(\[])((?:[A-Za-z]{2,}|[A-Za-z]\d+[A-Za-z0-9]*)(?:[’'][A-Za-z]+)?(?:(?:\s+|\/|&|-)[A-Za-z0-9]+(?:[’'][A-Za-z]+)?)*)(?=[\s،:\.\)\]]|$)/g,
      '$1\u2066$2\u2069'
    );
  }).join('');

  return out;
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
    // فك أول 64KB تكفي لقراءة ترويسة PNG وJPEG وGIF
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

    // 1. PNG
    if (len >= 24 && u8(0) === 0x89 && u8(1) === 0x50 && u8(2) === 0x4e && u8(3) === 0x47) {
      const width = u32be(16);
      const height = u32be(20);
      if (width > 0 && height > 0) return { width, height };
    }

    // 2. GIF
    if (len >= 10 && u8(0) === 0x47 && u8(1) === 0x49 && u8(2) === 0x46) {
      const width = u16le(6);
      const height = u16le(8);
      if (width > 0 && height > 0) return { width, height };
    }

    // 3. JPEG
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

    // 4. WebP (RIFF....WEBP)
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

/**
 * تجهيز الصورة مع أبعادها الحقيقية لحفظ نسبة العرض إلى الارتفاع دون تمديد أو قص
 */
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

/**
 * حساب مستطيل الاحتواء المتناسب (Contain Box) داخل إطار محدد بدون أي تشويه لنسب الصورة
 */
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
  const s = String(text || '').trim();
  if (!s) return 1;
  return Math.max(1, Math.ceil(s.length / Math.max(12, charsPerLine)));
}

function measurePillWidthIn(text, fontSizePt = 8.5, extraIn = 0.34, minW = 0.85, maxW = 4.6) {
  const clean = String(text || '').replace(/[\u2066\u2069]/g, '');
  const est = clean.length * (fontSizePt * 0.0086) + extraIn;
  return Number(Math.max(minW, Math.min(maxW, est)).toFixed(3));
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

  return { strengthsList, pendingList };
}

function estimateMatrixRowHeightIn(row, isPending = false) {
  const titleLines = estimateWrappedLines(row.title, 15);
  const bodyLines = estimateWrappedLines(isPending ? row.actionNotes : row.standardsSummary, isPending ? 36 : 40);
  const metaLines = isPending ? 3 : 1;
  const maxLines = Math.max(titleLines, bodyLines, metaLines);
  return Math.max(0.36, 0.14 + maxLines * 0.165);
}

function paginateMatrixDualTablesA4(strengthsList, pendingList, maxTableBodyH = 5.95) {
  const chunks = [];
  let sIdx = 0;
  let pIdx = 0;

  while (sIdx < strengthsList.length || pIdx < pendingList.length || chunks.length === 0) {
    const sPage = [];
    const pPage = [];
    let sHeight = 0;
    let pHeight = 0;

    while (sIdx < strengthsList.length) {
      const h = estimateMatrixRowHeightIn(strengthsList[sIdx], false);
      if (sPage.length > 0 && (sHeight + h > maxTableBodyH || sPage.length >= 13)) break;
      sPage.push(strengthsList[sIdx]);
      sHeight += h;
      sIdx++;
    }

    while (pIdx < pendingList.length) {
      const h = estimateMatrixRowHeightIn(pendingList[pIdx], true);
      if (pPage.length > 0 && (pHeight + h > maxTableBodyH || pPage.length >= 12)) break;
      pPage.push(pendingList[pIdx]);
      pHeight += h;
      pIdx++;
    }

    chunks.push({ strengths: sPage, pending: pPage });
    if (sIdx >= strengthsList.length && pIdx >= pendingList.length) break;
  }

  return chunks;
}

function paginateSummaryPointsA4(summaryPoints, firstPageMaxH = 4.65, contPageMaxH = 6.20) {
  if (!Array.isArray(summaryPoints) || summaryPoints.length === 0) return [];
  const prepared = [];
  summaryPoints.forEach((rawPt, idx) => {
    const cleaned = cleanSummaryPointText ? cleanSummaryPointText(rawPt) : String(rawPt || '').trim();
    if (!cleaned) return;
    const subParts = splitLongPptxText(cleaned, 360);
    subParts.forEach((part, pIdx) => {
      const lines = estimateWrappedLines(part, 108);
      const heightIn = Math.max(0.32, lines * 0.21 + 0.14);
      prepared.push({
        num: pIdx === 0 ? String(idx + 1) : '↳',
        text: part,
        heightIn
      });
    });
  });

  if (prepared.length === 0) return [];

  const pages = [];
  let current = [];
  let accH = 0;
  let limit = firstPageMaxH;

  for (const item of prepared) {
    if (current.length > 0 && (accH + item.heightIn > limit || current.length >= (pages.length === 0 ? 11 : 14))) {
      pages.push(current);
      current = [];
      accH = 0;
      limit = contPageMaxH;
    }
    current.push(item);
    accH += item.heightIn;
  }
  if (current.length > 0) pages.push(current);
  return pages;
}

function buildSummaryPointRichRunsA4(pointText, fontSize = 10) {
  const cleaned = cleanSummaryPointText ? cleanSummaryPointText(pointText) : String(pointText || '').trim();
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
    runs.push({
      text: `${stabilizeBidiForPptx(title)}: `,
      options: { fontFace: PPTX_FONT_A4, fontSize, bold: true, color: C_A4.SLATE_950 }
    });
    body = cleaned.substring(colonIdx + 1).trim();
  }

  const segments = body.split(/\s*\|\s*/).filter(Boolean);
  segments.forEach((seg, segIdx) => {
    if (segIdx > 0) {
      runs.push({
        text: '  |  ',
        options: { fontFace: PPTX_FONT_A4, fontSize, bold: true, color: C_A4.SLATE_400 }
      });
    }
    const trimSeg = seg.trim();

    if (trimSeg.includes('تم إنجاز التطوير الميداني — ')) {
      const rest = trimSeg.replace('تم إنجاز التطوير الميداني — ', '');
      runs.push({
        text: 'تم إنجاز التطوير الميداني — ',
        options: { fontFace: PPTX_FONT_A4, fontSize: fontSize - 0.3, bold: true, color: C_A4.EMERALD_800 }
      });
      runs.push({
        text: stabilizeBidiForPptx(rest),
        options: { fontFace: PPTX_FONT_A4, fontSize, color: C_A4.SLATE_800 }
      });
    } else if (trimSeg.includes('رصد قصور يتطلب المعالجة — ') || trimSeg.includes('رصد ملحوظة تتطلب المعالجة — ')) {
      const rest = trimSeg
        .replace('رصد قصور يتطلب المعالجة — ', '')
        .replace('رصد ملحوظة تتطلب المعالجة — ', '');
      runs.push({
        text: 'رصد قصور يتطلب المعالجة — ',
        options: { fontFace: PPTX_FONT_A4, fontSize: fontSize - 0.3, bold: true, color: C_A4.ROSE_800 }
      });
      runs.push({
        text: stabilizeBidiForPptx(rest),
        options: { fontFace: PPTX_FONT_A4, fontSize, color: C_A4.SLATE_800 }
      });
    } else if (/^تكليف متابعة/.test(trimSeg)) {
      const cp = trimSeg.indexOf(':');
      if (cp > 0) {
        runs.push({
          text: `${stabilizeBidiForPptx(trimSeg.slice(0, cp).trim())}: `,
          options: { fontFace: PPTX_FONT_A4, fontSize: fontSize - 0.3, bold: true, color: C_A4.AMBER_800 }
        });
        runs.push({
          text: stabilizeBidiForPptx(trimSeg.slice(cp + 1).trim()),
          options: { fontFace: PPTX_FONT_A4, fontSize, bold: true, color: C_A4.AMBER_900 }
        });
      } else {
        runs.push({
          text: stabilizeBidiForPptx(trimSeg),
          options: { fontFace: PPTX_FONT_A4, fontSize, bold: true, color: C_A4.AMBER_800 }
        });
      }
    } else if (/^(تكليف عاجل|طلب صيانة)/.test(trimSeg)) {
      const cp = trimSeg.indexOf(':');
      if (cp > 0) {
        runs.push({
          text: `${stabilizeBidiForPptx(trimSeg.slice(0, cp).trim())}: `,
          options: { fontFace: PPTX_FONT_A4, fontSize: fontSize - 0.3, bold: true, color: C_A4.ROSE_700 }
        });
        runs.push({
          text: stabilizeBidiForPptx(trimSeg.slice(cp + 1).trim()),
          options: { fontFace: PPTX_FONT_A4, fontSize, bold: true, color: C_A4.ROSE_900 }
        });
      } else {
        runs.push({
          text: stabilizeBidiForPptx(trimSeg),
          options: { fontFace: PPTX_FONT_A4, fontSize, bold: true, color: C_A4.ROSE_700 }
        });
      }
    } else {
      runs.push({
        text: stabilizeBidiForPptx(trimSeg),
        options: { fontFace: PPTX_FONT_A4, fontSize, color: C_A4.SLATE_800 }
      });
    }
  });

  return runs;
}

/**
 * رسم عبارة الاعتماد السفلية القانونية الموحدة أسفل الشريحة الأخيرة فقط ضمن هوامش A4
 */
function drawComplianceFooterA4(slide, footerDisclaimer) {
  if (!footerDisclaimer || !footerDisclaimer.trim()) return;
  const lineY = A4_H - 0.42;
  slide.addShape('line', {
    x: A4_MX,
    y: lineY,
    w: A4_CONTENT_W,
    h: 0,
    line: { color: C_A4.SLATE_200, width: 0.9 }
  });
  slide.addText(stabilizeBidiForPptx(footerDisclaimer.trim()), {
    x: A4_MX,
    y: lineY + 0.05,
    w: A4_CONTENT_W,
    h: 0.28,
    fontFace: PPTX_FONT_A4,
    fontSize: 8.5,
    color: C_A4.SLATE_500,
    align: 'center',
    valign: 'middle',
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

function prepareSectionPlanA4(sec, idx) {
  const checklist = Array.isArray(sec?.checklist) ? sec.checklist.filter(Boolean) : [];
  const justs = getDynamicJustifications(sec);
  const statuses = getSectionStatuses(sec);
  const isResolvedSection = statuses.includes('resolved');
  const hasActionBox = statuses.includes('store_followup') || statuses.includes('management_action');

  const checklistItems = checklist.map((item) => {
    const isNeg = isNegativeOrUnappliedFinding(item, null);
    if (isNeg) {
      return {
        kind: 'negative',
        text: `● ${formatNegativeChecklistLabel(item)}`
      };
    }
    if (!isResolvedSection) {
      return {
        kind: 'inspect',
        text: `📋 معيار فحص: ${item}`
      };
    }
    return {
      kind: 'confirmed',
      text: `✓ معيار مؤكد: ${item}`
    };
  });

  // توسيع الملاحظات الطويلة دون قص أي كلمة
  const expandedJusts = [];
  justs.forEach((j) => {
    const parts = splitLongPptxText(j, 150);
    parts.forEach((part, pIdx) => {
      expandedJusts.push(pIdx === 0 ? part : `↳ ${part}`);
    });
  });

  // تقدير ارتفاع اللوحة السفلية المرنة بما يحاكي تخطيط PDF المرن
  const totalCheckLines = checklistItems.reduce((acc, it) => acc + estimateWrappedLines(it.text, 44), 0);
  const totalJustLines = expandedJusts.reduce((acc, txt) => acc + estimateWrappedLines(txt, 66), 0);

  const neededRightH = (checklistItems.length > 0 ? 0.25 + Math.min(totalCheckLines, 7) * 0.175 : 0) + (hasActionBox ? 0.62 : 0);
  const neededLeftH = 0.28 + Math.max(1, Math.min(totalJustLines, 8)) * 0.185;
  const panelH = Number(Math.max(1.48, Math.min(2.42, Math.max(neededRightH, neededLeftH) + 0.12)).toFixed(2));

  // توزيع العناصر على الشريحة الأساسية وما فاض يرحل إلى شرائح تتمة
  const maxPrimaryCheckLines = Math.max(2, Math.floor((panelH - 0.34 - (hasActionBox ? 0.62 : 0)) / 0.175));
  const primaryChecklist = [];
  let usedCheckLines = 0;
  for (const it of checklistItems) {
    const ln = estimateWrappedLines(it.text, 44);
    if (primaryChecklist.length > 0 && usedCheckLines + ln > maxPrimaryCheckLines) break;
    primaryChecklist.push(it);
    usedCheckLines += ln;
  }
  const overflowChecklist = checklistItems.slice(primaryChecklist.length);

  const maxPrimaryJustLines = Math.max(2, Math.floor((panelH - 0.34) / 0.185));
  const primaryJusts = [];
  let usedJustLines = 0;
  for (const txt of expandedJusts) {
    const ln = estimateWrappedLines(txt, 66);
    if (primaryJusts.length > 0 && usedJustLines + ln > maxPrimaryJustLines) break;
    primaryJusts.push(txt);
    usedJustLines += ln;
  }
  const overflowJusts = expandedJusts.slice(primaryJusts.length);

  // بناء قائمة شرائح التتمة إذا كان هناك فائض
  const continuationChunks = [];
  const overflowLines = [];
  if (overflowChecklist.length > 0) {
    overflowChecklist.forEach((it, cIdx) => {
      overflowLines.push({
        kind: 'checklist',
        label: cIdx === 0 ? `تتمة معايير الـ VM (${checklistItems.length}): ` : '',
        text: it.text,
        isNeg: it.kind === 'negative'
      });
    });
  }
  if (overflowJusts.length > 0) {
    overflowJusts.forEach((txt, jIdx) => {
      overflowLines.push({
        kind: 'note',
        label: jIdx === 0 ? `تتمة الملاحظات والمبررات الميدانية: ` : '',
        text: `✔ ${txt}`
      });
    });
  }

  if (overflowLines.length > 0) {
    let cur = [];
    let curLines = 0;
    for (const ln of overflowLines) {
      const hLines = (ln.label ? 1.4 : 0) + estimateWrappedLines(ln.text, 92);
      if (cur.length > 0 && (curLines + hLines > 22 || cur.length >= 16)) {
        continuationChunks.push(cur);
        cur = [];
        curLines = 0;
      }
      cur.push(ln);
      curLines += hLines;
    }
    if (cur.length > 0) continuationChunks.push(cur);
  }

  return {
    sec,
    idx,
    statuses,
    hasActionBox,
    panelH,
    checklistCount: checklistItems.length,
    primaryChecklist,
    overflowChecklistCount: overflowChecklist.length,
    primaryJusts,
    overflowJustsCount: overflowJusts.length,
    continuationChunks
  };
}

function drawFloatingImageBadgeA4(slide, pres, { x, y, text, fill, border, color = C_A4.WHITE, width }) {
  const pillW = width || measurePillWidthIn(text, 8.5, 0.32, 0.9, 3.6);
  const pillH = 0.25;
  slide.addShape(pres.ShapeType.roundRect, {
    x,
    y,
    w: pillW,
    h: pillH,
    rectRadius: 0.125,
    fill: { color: fill },
    line: { color: border, width: 1.0 }
  });
  slide.addText(stabilizeBidiForPptx(text), {
    x,
    y,
    w: pillW,
    h: pillH,
    fontFace: PPTX_FONT_A4,
    fontSize: 8.5,
    bold: true,
    color,
    align: 'center',
    valign: 'middle',
    rtlMode: /[\u0600-\u06FF]/.test(text)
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
      slide.addText(stabilizeBidiForPptx(emptyText || 'تعذر إدراج الصورة'), {
        x: innerX,
        y: innerY,
        w: innerW,
        h: innerH,
        fontFace: PPTX_FONT_A4,
        fontSize: 10,
        color: C_A4.SLATE_500,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    }
  } else {
    slide.addText(stabilizeBidiForPptx(emptyText || 'لا توجد صورة مسجلة'), {
      x: innerX,
      y: innerY,
      w: innerW,
      h: innerH,
      fontFace: PPTX_FONT_A4,
      fontSize: 10,
      color: C_A4.SLATE_400,
      align: 'center',
      valign: 'middle',
      rtlMode: true
    });
  }

  if (badgeSpec && badgeSpec.text) {
    const bw = badgeSpec.width || measurePillWidthIn(badgeSpec.text, 8.5, 0.30, 0.92, Math.min(3.8, slot.w - 0.16));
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
 * بناء كائن العرض التقديمي الكامل بمقاس A4 أفقي مطابق لتصميم PDF المعتمد (قابل لإعادة الاستخدام والاختبار)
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

  // تحضير الشعار الرسمي مع Fallback آمن لشعار الشياكة المدمج
  const primaryLogoSrc = (branding.logoData && branding.logoData !== '/assets/alshiak_logo_2x.png')
    ? branding.logoData
    : ALSHIAK_LOGO_BASE64;
  let logoObj = await preparePptxImageWithMeta(primaryLogoSrc);
  if (!logoObj && primaryLogoSrc !== ALSHIAK_LOGO_BASE64) {
    logoObj = await preparePptxImageWithMeta(ALSHIAK_LOGO_BASE64);
  }

  // تجهيز البيانات والتقسيمات المسبقة لتحديد الشريحة الأخيرة بدقة تامة ومنع أي تداخل مع عبارة الاعتماد السفلية
  const visitSummaryPoints = getEffectiveVisitSummary(audit);
  const summaryPages = paginateSummaryPointsA4(
    visitSummaryPoints,
    showFooterCompliance ? 4.35 : 4.75,
    showFooterCompliance ? 5.95 : 6.35
  );

  let showMatrixPage = true;
  if (typeof options.showMatrixPage === 'boolean') {
    showMatrixPage = options.showMatrixPage;
  } else if (typeof localStorage !== 'undefined') {
    showMatrixPage = localStorage.getItem('samx_show_matrix_page') !== 'false';
  }

  const { strengthsList, pendingList } = buildMatrixDatasets(sections);
  const matrixPages = showMatrixPage
    ? paginateMatrixDualTablesA4(strengthsList, pendingList, showFooterCompliance ? 5.55 : 5.95)
    : [];

  const sectionPlans = [];
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    const plan = prepareSectionPlanA4(sec, i);
    const beforeImgObj = await preparePptxImageWithMeta(sec.beforeImg);
    const afterImgObj = await preparePptxImageWithMeta(sec.afterImg);
    sectionPlans.push({ ...plan, beforeImgObj, afterImgObj });
  }

  // تحديد معرف الشريحة الأخيرة الفعلية
  let lastSlideTag = 'summary:0';
  if (sectionPlans.length > 0) {
    const lastSecPlan = sectionPlans[sectionPlans.length - 1];
    if (lastSecPlan.continuationChunks.length > 0) {
      lastSlideTag = `sec-cont:${sectionPlans.length - 1}:${lastSecPlan.continuationChunks.length - 1}`;
    } else {
      lastSlideTag = `sec-main:${sectionPlans.length - 1}`;
    }
  } else if (matrixPages.length > 0) {
    lastSlideTag = `matrix:${matrixPages.length - 1}`;
  } else if (summaryPages.length > 0) {
    lastSlideTag = `summary:${summaryPages.length - 1}`;
  }

  const PptxConstructor = typeof pptxgen === 'function' ? pptxgen : (pptxgen.default || pptxgen);
  const pres = new PptxConstructor();
  pres.defineLayout({ name: 'A4_LANDSCAPE', width: A4_W, height: A4_H });
  pres.layout = 'A4_LANDSCAPE';
  pres.rtlMode = true;
  pres.title = `${companyName} A4 Audit - ${branchName}`;
  pres.subject = 'Visual Merchandising Field Audit Report (A4 Landscape)';
  pres.author = auditorName;
  pres.company = companyName;

  // =========================================================================
  // 1. الشريحة الأولى: ترويسة التقرير الرسمية + بطاقة ملخص الزيارة التنفيذي
  // =========================================================================
  const s1 = pres.addSlide();
  s1.background = { color: C_A4.WHITE };
  const s1IsLast = (lastSlideTag === 'summary:0');
  const s1BottomLimit = A4_H - (s1IsLast && showFooterCompliance ? A4_FOOTER_RESERVE_H + 0.14 : 0.24);

  // الطرف الأيمن من الهيدر: شارة الشركة + اسم الفرع + العنوان الفرعي العربي والإنجليزي
  const badgeLabel = `${companyName}  |  تدقيق أسبوعي`;
  const badgeW = measurePillWidthIn(badgeLabel, 8.8, 0.36, 1.45, 3.6);
  const rightColEdge = A4_W - A4_MX; // 11.27"

  s1.addShape(pres.ShapeType.roundRect, {
    x: rightColEdge - badgeW,
    y: A4_TOP,
    w: badgeW,
    h: 0.26,
    rectRadius: 0.13,
    fill: { color: C_A4.SLATE_900 },
    line: { color: C_A4.SLATE_800, width: 0.8 }
  });
  s1.addText([
    { text: stabilizeBidiForPptx(companyName), options: { fontFace: PPTX_FONT_A4, fontSize: 8.8, bold: true, color: C_A4.AMBER_400 } },
    { text: '  |  ', options: { fontFace: PPTX_FONT_A4, fontSize: 8.5, color: C_A4.SLATE_400 } },
    { text: 'تدقيق أسبوعي', options: { fontFace: PPTX_FONT_A4, fontSize: 8.5, bold: true, color: C_A4.SLATE_200 } }
  ], {
    x: rightColEdge - badgeW + 0.08,
    y: A4_TOP,
    w: badgeW - 0.16,
    h: 0.26,
    align: 'center',
    valign: 'middle',
    rtlMode: true
  });

  s1.addText(stabilizeBidiForPptx(branchName), {
    x: 7.35,
    y: A4_TOP + 0.31,
    w: rightColEdge - 7.35,
    h: 0.38,
    fontFace: PPTX_FONT_A4,
    fontSize: 15.5,
    bold: true,
    color: C_A4.SLATE_950,
    align: 'right',
    valign: 'middle',
    rtlMode: true
  });

  s1.addText(stabilizeBidiForPptx(companySubtitle), {
    x: 7.35,
    y: A4_TOP + 0.72,
    w: rightColEdge - 7.35,
    h: 0.26,
    fontFace: PPTX_FONT_A4,
    fontSize: 10,
    bold: true,
    color: C_A4.SLATE_700,
    align: 'right',
    valign: 'middle',
    rtlMode: true
  });

  s1.addText('Visual Merchandising & Commercial Styling', {
    x: 7.35,
    y: A4_TOP + 0.99,
    w: rightColEdge - 7.35,
    h: 0.22,
    fontFace: PPTX_FONT_A4,
    fontSize: 8.5,
    color: C_A4.SLATE_500,
    align: 'right',
    valign: 'middle',
    rtlMode: false
  });

  // الوسط المطلق: الشعار الرسمي للشركة مع الحفاظ الكامل على نسبة الأبعاد
  if (logoObj) {
    const logoBox = fitContainBox(4.35, A4_TOP + 0.14, 2.85, 0.92, logoObj.naturalW, logoObj.naturalH);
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

  // الطرف الأيسر: بطاقة بيانات التقرير الرسمية مع مؤشر الجاهزية البصرية
  const metaCardX = A4_MX;
  const metaCardY = A4_TOP;
  const metaCardW = 3.72;
  const metaCardH = 1.38;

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
    { label: 'اسم المعرض:', val: branchName, pill: null },
    { label: 'أخصائي الـ VM:', val: auditorName, pill: null },
    { label: 'تاريخ التدقيق:', val: auditDate, pill: null, ltrVal: true },
    {
      label: 'إجمالي الأقسام:',
      val: `${sections.length} أقسام`,
      pill: { bg: C_A4.AMBER_100, border: C_A4.AMBER_300, text: C_A4.AMBER_800 }
    }
  ];

  metaRows.forEach((r, rIdx) => {
    const ry = metaCardY + 0.08 + rIdx * 0.24;
    s1.addText(stabilizeBidiForPptx(r.label), {
      x: metaCardX + metaCardW - 1.32,
      y: ry,
      w: 1.18,
      h: 0.21,
      fontFace: PPTX_FONT_A4,
      fontSize: 8.5,
      bold: true,
      color: C_A4.SLATE_700,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    if (r.pill) {
      const pw = measurePillWidthIn(r.val, 8.2, 0.24, 0.78, 1.4);
      s1.addShape(pres.ShapeType.roundRect, {
        x: metaCardX + 0.14,
        y: ry + 0.01,
        w: pw,
        h: 0.19,
        rectRadius: 0.05,
        fill: { color: r.pill.bg },
        line: { color: r.pill.border, width: 0.7 }
      });
      s1.addText(stabilizeBidiForPptx(r.val), {
        x: metaCardX + 0.14,
        y: ry + 0.01,
        w: pw,
        h: 0.19,
        fontFace: PPTX_FONT_A4,
        fontSize: 8.2,
        bold: true,
        color: r.pill.text,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    } else {
      s1.addText(stabilizeBidiForPptx(r.val), {
        x: metaCardX + 0.14,
        y: ry,
        w: metaCardW - 1.50,
        h: 0.21,
        fontFace: PPTX_FONT_A4,
        fontSize: 8.8,
        bold: true,
        color: C_A4.SLATE_950,
        align: 'left',
        valign: 'middle',
        rtlMode: !r.ltrVal
      });
    }
  });

  // خط فاصل ومؤشر الجاهزية البصرية أسفل بطاقة البيانات
  const scoreRowY = metaCardY + 1.07;
  s1.addShape('line', {
    x: metaCardX + 0.12,
    y: scoreRowY - 0.03,
    w: metaCardW - 0.24,
    h: 0,
    line: { color: C_A4.SLATE_200, width: 0.7 }
  });
  s1.addText('مؤشر الجاهزية:', {
    x: metaCardX + metaCardW - 1.32,
    y: scoreRowY,
    w: 1.18,
    h: 0.24,
    fontFace: PPTX_FONT_A4,
    fontSize: 8.5,
    bold: true,
    color: C_A4.SLATE_700,
    align: 'right',
    valign: 'middle',
    rtlMode: true
  });

  const scorePillW = Math.min(metaCardW - 1.48, measurePillWidthIn(scoreTextDisplay, 8.0, 0.22, 0.72, 2.22));
  s1.addShape(pres.ShapeType.roundRect, {
    x: metaCardX + 0.12,
    y: scoreRowY + 0.01,
    w: scorePillW,
    h: 0.22,
    rectRadius: 0.05,
    fill: { color: scoreColors.bg },
    line: { color: scoreColors.border, width: 0.8 }
  });
  s1.addText(stabilizeBidiForPptx(scoreTextDisplay), {
    x: metaCardX + 0.12,
    y: scoreRowY + 0.01,
    w: scorePillW,
    h: 0.22,
    fontFace: PPTX_FONT_A4,
    fontSize: 8.0,
    bold: true,
    color: scoreColors.text,
    align: 'center',
    valign: 'middle',
    rtlMode: true
  });

  // خط الهيدر الرئيسي الداكن (#0F172A)
  const headerBottomLineY = metaCardY + metaCardH + 0.12; // ~1.80"
  s1.addShape('line', {
    x: A4_MX,
    y: headerBottomLineY,
    w: A4_CONTENT_W,
    h: 0,
    line: { color: C_A4.SLATE_900, width: 1.6 }
  });

  // بطاقة الملخص التنفيذي للزيارة على الصفحة الأولى
  const renderSummaryCardOnSlide = (slide, ptsPage, cardY, cardH, pageIdx, totalPages) => {
    slide.addShape(pres.ShapeType.roundRect, {
      x: A4_MX,
      y: cardY,
      w: A4_CONTENT_W,
      h: cardH,
      rectRadius: 0.08,
      fill: { color: C_A4.WHITE },
      line: { color: C_A4.SLATE_300, width: 1.0 }
    });
    // شريط علوي كحلي داكن مطابق لـ border-t-4 border-t-slate-900
    slide.addShape(pres.ShapeType.rect, {
      x: A4_MX + 0.02,
      y: cardY,
      w: A4_CONTENT_W - 0.04,
      h: 0.065,
      fill: { color: C_A4.SLATE_900 },
      line: { color: C_A4.SLATE_900, width: 0 }
    });

    // رأس بطاقة الملخص
    const innerR = A4_MX + A4_CONTENT_W - 0.22;
    slide.addShape(pres.ShapeType.roundRect, {
      x: innerR - 0.28,
      y: cardY + 0.16,
      w: 0.28,
      h: 0.28,
      rectRadius: 0.06,
      fill: { color: C_A4.SLATE_900 },
      line: { color: C_A4.SLATE_900, width: 0 }
    });
    slide.addText('⭐', {
      x: innerR - 0.28,
      y: cardY + 0.16,
      w: 0.28,
      h: 0.28,
      fontFace: PPTX_FONT_A4,
      fontSize: 10,
      color: C_A4.AMBER_400,
      align: 'center',
      valign: 'middle'
    });

    const titleText = pageIdx === 0
      ? 'ملخص إنجازات وتعديلات الزيارة الميدانية'
      : `تتمة ملخص إنجازات وتعديلات الزيارة الميدانية (${pageIdx + 1}/${totalPages})`;

    slide.addText([
      { text: `${titleText}  `, options: { fontFace: PPTX_FONT_A4, fontSize: 11.5, bold: true, color: C_A4.SLATE_900 } },
      { text: '(Executive Visit Summary)', options: { fontFace: PPTX_FONT_A4, fontSize: 9, color: C_A4.SLATE_500 } }
    ], {
      x: A4_MX + 1.65,
      y: cardY + 0.15,
      w: innerR - 0.36 - (A4_MX + 1.65),
      h: 0.30,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    const ptsBadgeText = `${visitSummaryPoints.length} نقاط`;
    const ptsBadgeW = measurePillWidthIn(ptsBadgeText, 8.5, 0.26, 0.78, 1.35);
    slide.addShape(pres.ShapeType.roundRect, {
      x: A4_MX + 0.22,
      y: cardY + 0.17,
      w: ptsBadgeW,
      h: 0.25,
      rectRadius: 0.125,
      fill: { color: C_A4.EMERALD_100 },
      line: { color: C_A4.EMERALD_300, width: 0.8 }
    });
    slide.addText(stabilizeBidiForPptx(ptsBadgeText), {
      x: A4_MX + 0.22,
      y: cardY + 0.17,
      w: ptsBadgeW,
      h: 0.25,
      fontFace: PPTX_FONT_A4,
      fontSize: 8.5,
      bold: true,
      color: C_A4.EMERALD_800,
      align: 'center',
      valign: 'middle',
      rtlMode: true
    });

    slide.addShape('line', {
      x: A4_MX + 0.20,
      y: cardY + 0.52,
      w: A4_CONTENT_W - 0.40,
      h: 0,
      line: { color: C_A4.SLATE_200, width: 0.8 }
    });

    if (!ptsPage || ptsPage.length === 0) {
      slide.addText('لم يتم تدوين نقاط ملخص للزيارة الميدانية في هذا التقرير حتى الآن.', {
        x: A4_MX + 0.30,
        y: cardY + 0.72,
        w: A4_CONTENT_W - 0.60,
        h: cardH - 0.90,
        fontFace: PPTX_FONT_A4,
        fontSize: 10,
        color: C_A4.SLATE_500,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
      return;
    }

    let cursorY = cardY + 0.64;
    const itemCount = ptsPage.length;
    const fontPt = itemCount >= 9 ? 9.2 : (itemCount >= 6 ? 9.8 : 10.4);
    const numSize = 0.23;

    ptsPage.forEach((pt) => {
      const boxH = Math.min(pt.heightIn + 0.04, Math.max(0.32, (cardY + cardH - 0.16) - cursorY));
      if (boxH < 0.25) return;

      // رقم البند الكحلي الداكن على اليمين
      slide.addShape(pres.ShapeType.roundRect, {
        x: innerR - numSize,
        y: cursorY + 0.03,
        w: numSize,
        h: numSize,
        rectRadius: 0.05,
        fill: { color: C_A4.SLATE_900 },
        line: { color: C_A4.SLATE_900, width: 0 }
      });
      slide.addText(pt.num, {
        x: innerR - numSize,
        y: cursorY + 0.03,
        w: numSize,
        h: numSize,
        fontFace: PPTX_FONT_A4,
        fontSize: 8.5,
        bold: true,
        color: C_A4.AMBER_400,
        align: 'center',
        valign: 'middle'
      });

      slide.addText(buildSummaryPointRichRunsA4(pt.text, fontPt), {
        x: A4_MX + 0.22,
        y: cursorY,
        w: innerR - numSize - 0.12 - (A4_MX + 0.22),
        h: boxH,
        align: 'right',
        valign: 'top',
        rtlMode: true
      });

      cursorY += boxH + (itemCount <= 5 ? 0.08 : 0.04);
    });
  };

  const s1SummaryY = headerBottomLineY + 0.14;
  renderSummaryCardOnSlide(
    s1,
    summaryPages[0] || [],
    s1SummaryY,
    Math.max(2.0, s1BottomLimit - s1SummaryY),
    0,
    Math.max(1, summaryPages.length)
  );
  if (s1IsLast && showFooterCompliance) {
    drawComplianceFooterA4(s1, footerDisclaimer);
  }

  // شرائح تتمة ملخص الزيارة إن تجاوزت الصفحة الأولى
  for (let pIdx = 1; pIdx < summaryPages.length; pIdx++) {
    const scSlide = pres.addSlide();
    scSlide.background = { color: C_A4.WHITE };
    const isLast = (lastSlideTag === `summary:${pIdx}`);
    const scBottom = A4_H - (isLast && showFooterCompliance ? A4_FOOTER_RESERVE_H + 0.14 : 0.24);
    renderSummaryCardOnSlide(
      scSlide,
      summaryPages[pIdx],
      A4_TOP,
      scBottom - A4_TOP,
      pIdx,
      summaryPages.length
    );
    if (isLast && showFooterCompliance) {
      drawComplianceFooterA4(scSlide, footerDisclaimer);
    }
  }

  // =========================================================================
  // 2. الصفحة الثانية (+ تتمة المصفوفة عند الحاجة): مصفوفة التدقيق التنفيذي المزدوجة
  // =========================================================================
  matrixPages.forEach((mPage, mIdx) => {
    const ms = pres.addSlide();
    ms.background = { color: C_A4.WHITE };
    const isLast = (lastSlideTag === `matrix:${mIdx}`);
    const mBottomLimit = A4_H - (isLast && showFooterCompliance ? A4_FOOTER_RESERVE_H + 0.12 : 0.24);

    // ترويسة المصفوفة العلوية
    const hdrY = A4_TOP;
    const hdrRight = A4_W - A4_MX;

    ms.addShape(pres.ShapeType.roundRect, {
      x: hdrRight - 0.36,
      y: hdrY + 0.02,
      w: 0.36,
      h: 0.36,
      rectRadius: 0.07,
      fill: { color: C_A4.SLATE_900 },
      line: { color: C_A4.AMBER_500, width: 0.9 }
    });
    ms.addText('M2', {
      x: hdrRight - 0.36,
      y: hdrY + 0.02,
      w: 0.36,
      h: 0.36,
      fontFace: PPTX_FONT_A4,
      fontSize: 9.5,
      bold: true,
      color: C_A4.AMBER_400,
      align: 'center',
      valign: 'middle'
    });

    const mTitle = mIdx === 0
      ? 'مصفوفة التدقيق التنفيذي: نقاط القوة والبنود المعلقة'
      : `تتمة مصفوفة التدقيق التنفيذي (${mIdx + 1}/${matrixPages.length})`;
    const branchMetaTag = auditWeek
      ? `${branchName} | ${auditDate} | ${auditWeek}`
      : `${branchName} | ${auditDate}`;

    ms.addText([
      { text: `${mTitle}  `, options: { fontFace: PPTX_FONT_A4, fontSize: 11, bold: true, color: C_A4.SLATE_900 } },
      { text: `[${stabilizeBidiForPptx(branchMetaTag)}]`, options: { fontFace: PPTX_FONT_A4, fontSize: 8.5, bold: true, color: C_A4.AMBER_800 } }
    ], {
      x: 4.40,
      y: hdrY,
      w: hdrRight - 0.44 - 4.40,
      h: 0.28,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    ms.addText([
      { text: 'Executive Action Matrix', options: { fontFace: PPTX_FONT_A4, fontSize: 8.0, color: C_A4.SLATE_500 } },
      { text: ' • مقارنة متوازنة للإنجازات الميدانية المعتمدة وبنود المتابعة والتكليف', options: { fontFace: PPTX_FONT_A4, fontSize: 8.0, color: C_A4.SLATE_500 } }
    ], {
      x: 4.40,
      y: hdrY + 0.27,
      w: hdrRight - 0.44 - 4.40,
      h: 0.22,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    // 3 مؤشرات سريعة على الطرف الأيسر من الترويسة (بنفس ألوان PDF)
    const kpiPills = [
      { label: `المعلقات: ${pendingList.length}`, bg: C_A4.AMBER_50, border: C_A4.AMBER_300, text: C_A4.AMBER_900 },
      { label: `المكتمل: ${strengthsList.length}`, bg: C_A4.EMERALD_50, border: C_A4.EMERALD_300, text: C_A4.EMERALD_900 },
      { label: `إجمالي الأقسام: ${sections.length}`, bg: C_A4.SLATE_100, border: C_A4.SLATE_300, text: C_A4.SLATE_800 }
    ];
    let kpiX = A4_MX;
    kpiPills.forEach((kp) => {
      const kw = measurePillWidthIn(kp.label, 8.2, 0.24, 0.92, 1.55);
      ms.addShape(pres.ShapeType.roundRect, {
        x: kpiX,
        y: hdrY + 0.08,
        w: kw,
        h: 0.28,
        rectRadius: 0.06,
        fill: { color: kp.bg },
        line: { color: kp.border, width: 0.85 }
      });
      ms.addText(stabilizeBidiForPptx(kp.label), {
        x: kpiX,
        y: hdrY + 0.08,
        w: kw,
        h: 0.28,
        fontFace: PPTX_FONT_A4,
        fontSize: 8.2,
        bold: true,
        color: kp.text,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
      kpiX += kw + 0.08;
    });

    const mHeaderLineY = hdrY + 0.54;
    ms.addShape('line', {
      x: A4_MX,
      y: mHeaderLineY,
      w: A4_CONTENT_W,
      h: 0,
      line: { color: C_A4.SLATE_900, width: 1.5 }
    });

    // أعمدة المصفوفة المزدوجة: اليمين (الأخضر) + اليسار (البني/البرتقالي)
    const gridY = mHeaderLineY + 0.12;
    const gridMaxH = mBottomLimit - gridY;
    const colGap = 0.21;
    const colW = (A4_CONTENT_W - colGap) / 2; // 5.32"
    const rightColX = A4_MX + colW + colGap;   // 5.95"
    const leftColX = A4_MX;                    // 0.42"
    const bannerH = 0.34;

    // --- العمود الأيمن: نقاط القوة والإنجازات الميدانية (Emerald Theme) ---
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
    ms.addText('● نقاط القوة والإنجازات الميدانية', {
      x: rightColX + 0.95,
      y: gridY + 0.01,
      w: colW - 1.08,
      h: bannerH,
      fontFace: PPTX_FONT_A4,
      fontSize: 9.5,
      bold: true,
      color: C_A4.WHITE,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });
    ms.addShape(pres.ShapeType.roundRect, {
      x: rightColX + 0.10,
      y: gridY + 0.06,
      w: 0.78,
      h: 0.24,
      rectRadius: 0.05,
      fill: { color: C_A4.EMERALD_950 },
      line: { color: C_A4.EMERALD_600, width: 0.6 }
    });
    ms.addText(`${strengthsList.length} بنود`, {
      x: rightColX + 0.10,
      y: gridY + 0.06,
      w: 0.78,
      h: 0.24,
      fontFace: PPTX_FONT_A4,
      fontSize: 8.0,
      bold: true,
      color: C_A4.EMERALD_200,
      align: 'center',
      valign: 'middle',
      rtlMode: true
    });

    if (mPage.strengths.length === 0) {
      const emptyMsg = strengthsList.length === 0
        ? 'لم تُسجل بنود إنجاز ميداني مكتملة حتى الآن في هذه الجولة'
        : 'تم استعراض كافة بنود الإنجاز الميداني في الشريحة السابقة';
      ms.addText(emptyMsg, {
        x: rightColX + 0.20,
        y: gridY + bannerH + 0.20,
        w: colW - 0.40,
        h: Math.min(1.5, gridMaxH - bannerH - 0.30),
        fontFace: PPTX_FONT_A4,
        fontSize: 9.5,
        color: C_A4.SLATE_400,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    } else {
      // ملاحظة OOXML: pptxgenjs يولّد الجداول Left-to-Right دون rtl="1"، لذا نرتب الأعمدة بصرياً من اليسار لليمين
      // [الحالة (يسار), أبرز الإنجازات والمعايير, القسم, # (يمين)]
      const sRows = [
        [
          { text: 'الحالة', options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'center', valign: 'middle', rtlMode: true } },
          { text: 'أبرز الإنجازات والمعايير', options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'right', valign: 'middle', rtlMode: true } },
          { text: 'القسم', options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'right', valign: 'middle', rtlMode: true } },
          { text: '#', options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: true, color: C_A4.EMERALD_950, fill: { color: C_A4.EMERALD_100 }, align: 'center', valign: 'middle' } }
        ]
      ];
      mPage.strengths.forEach((row, rIdx) => {
        const rowBg = rIdx % 2 === 1 ? 'F7FEFA' : C_A4.WHITE;
        sRows.push([
          {
            text: stabilizeBidiForPptx(row.statusText),
            options: {
              fontFace: PPTX_FONT_A4,
              fontSize: 7.8,
              bold: true,
              color: row.isDual ? C_A4.TEAL_800 : C_A4.EMERALD_800,
              fill: { color: row.isDual ? C_A4.TEAL_50 : C_A4.EMERALD_50 },
              align: 'center',
              valign: 'middle',
              rtlMode: true
            }
          },
          {
            text: stabilizeBidiForPptx(row.standardsSummary),
            options: {
              fontFace: PPTX_FONT_A4,
              fontSize: 8.1,
              color: C_A4.SLATE_700,
              fill: { color: rowBg },
              align: 'right',
              valign: 'top',
              rtlMode: true
            }
          },
          {
            text: stabilizeBidiForPptx(row.title),
            options: {
              fontFace: PPTX_FONT_A4,
              fontSize: 8.1,
              bold: true,
              color: C_A4.SLATE_900,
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
              fontSize: 8.2,
              bold: true,
              color: C_A4.EMERALD_800,
              fill: { color: rowBg },
              align: 'center',
              valign: 'top'
            }
          }
        ]);
      });

      ms.addTable(sRows, {
        x: rightColX + 0.03,
        y: gridY + bannerH + 0.02,
        w: colW - 0.06,
        colW: [0.95, 2.86, 1.11, 0.34],
        border: { type: 'solid', pt: 0.5, color: C_A4.EMERALD_100 },
        margin: [3, 4, 3, 4],
        fontFace: PPTX_FONT_A4,
        autoPage: false
      });
    }

    // --- العمود الأيسر: البنود المعلقة وجدول التكليف والمتابعة (Amber/Dark Brown Theme) ---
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
    ms.addText('● البنود المعلقة وجدول التكليف والمتابعة', {
      x: leftColX + 0.95,
      y: gridY + 0.01,
      w: colW - 1.08,
      h: bannerH,
      fontFace: PPTX_FONT_A4,
      fontSize: 9.5,
      bold: true,
      color: C_A4.WHITE,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });
    ms.addShape(pres.ShapeType.roundRect, {
      x: leftColX + 0.10,
      y: gridY + 0.06,
      w: 0.78,
      h: 0.24,
      rectRadius: 0.05,
      fill: { color: C_A4.SLATE_950 },
      line: { color: C_A4.AMBER_500, width: 0.6 }
    });
    ms.addText(`${pendingList.length} بنود`, {
      x: leftColX + 0.10,
      y: gridY + 0.06,
      w: 0.78,
      h: 0.24,
      fontFace: PPTX_FONT_A4,
      fontSize: 8.0,
      bold: true,
      color: C_A4.AMBER_200,
      align: 'center',
      valign: 'middle',
      rtlMode: true
    });

    if (mPage.pending.length === 0) {
      const emptyMsg = pendingList.length === 0
        ? 'جاهزية ميدانية كاملة 100% — لا توجد بنود معلقة أو ملاحظات تصحيحية حرجة'
        : 'تم استعراض كافة بنود المتابعة والتكليف في الشريحة السابقة';
      ms.addText(stabilizeBidiForPptx(emptyMsg), {
        x: leftColX + 0.20,
        y: gridY + bannerH + 0.20,
        w: colW - 0.40,
        h: Math.min(1.5, gridMaxH - bannerH - 0.30),
        fontFace: PPTX_FONT_A4,
        fontSize: 9.5,
        bold: pendingList.length === 0,
        color: pendingList.length === 0 ? C_A4.GREEN_700 : C_A4.SLATE_400,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    } else {
      // [التكليف والموعد (يسار), الإجراء والملاحظة المطلوبة, القسم, # (يمين)]
      const pRows = [
        [
          { text: 'التكليف والموعد', options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'center', valign: 'middle', rtlMode: true } },
          { text: 'الإجراء والملاحظة المطلوبة', options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'right', valign: 'middle', rtlMode: true } },
          { text: 'القسم', options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'right', valign: 'middle', rtlMode: true } },
          { text: '#', options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: true, color: C_A4.AMBER_950, fill: { color: C_A4.AMBER_100 }, align: 'center', valign: 'middle' } }
        ]
      ];
      mPage.pending.forEach((row, rIdx) => {
        const rowBg = rIdx % 2 === 1 ? 'FFFCF5' : C_A4.WHITE;
        pRows.push([
          {
            text: [
              {
                text: `${stabilizeBidiForPptx(row.statusLabel)}\n`,
                options: { fontFace: PPTX_FONT_A4, fontSize: 7.5, bold: true, color: row.isAction ? C_A4.ROSE_700 : C_A4.AMBER_800 }
              },
              {
                text: `${stabilizeBidiForPptx(row.assignee)}\n`,
                options: { fontFace: PPTX_FONT_A4, fontSize: 7.8, bold: true, color: C_A4.SLATE_800 }
              },
              {
                text: stabilizeBidiForPptx(row.dueDate),
                options: { fontFace: PPTX_FONT_A4, fontSize: 7.5, color: C_A4.SLATE_500 }
              }
            ],
            options: {
              fill: { color: row.isAction ? C_A4.ROSE_50 : C_A4.AMBER_50 },
              align: 'center',
              valign: 'middle',
              rtlMode: true
            }
          },
          {
            text: stabilizeBidiForPptx(row.actionNotes),
            options: {
              fontFace: PPTX_FONT_A4,
              fontSize: 8.1,
              bold: true,
              color: C_A4.ROSE_800,
              fill: { color: rowBg },
              align: 'right',
              valign: 'top',
              rtlMode: true
            }
          },
          {
            text: stabilizeBidiForPptx(row.title),
            options: {
              fontFace: PPTX_FONT_A4,
              fontSize: 8.1,
              bold: true,
              color: C_A4.SLATE_900,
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
              fontSize: 8.2,
              bold: true,
              color: C_A4.AMBER_800,
              fill: { color: rowBg },
              align: 'center',
              valign: 'top'
            }
          }
        ]);
      });

      ms.addTable(pRows, {
        x: leftColX + 0.03,
        y: gridY + bannerH + 0.02,
        w: colW - 0.06,
        colW: [1.14, 2.67, 1.11, 0.34],
        border: { type: 'solid', pt: 0.5, color: C_A4.AMBER_100 },
        margin: [3, 4, 3, 4],
        fontFace: PPTX_FONT_A4,
        autoPage: false
      });
    }

    if (isLast && showFooterCompliance) {
      drawComplianceFooterA4(ms, footerDisclaimer);
    }
  });

  // =========================================================================
  // 3. شرائح تفاصيل الأقسام الميدانية (Slides 3..N — تصميم بطاقة PDF الأبيض النظيف)
  // =========================================================================
  for (let pIdx = 0; pIdx < sectionPlans.length; pIdx++) {
    const plan = sectionPlans[pIdx];
    const { sec, idx, beforeImgObj, afterImgObj } = plan;
    const isMainLast = (lastSlideTag === `sec-main:${pIdx}`);
    const cardBottomY = A4_H - (isMainLast && showFooterCompliance ? A4_FOOTER_RESERVE_H + 0.12 : 0.24);
    const cardY = A4_TOP;
    const cardH = cardBottomY - cardY;

    const slide = pres.addSlide();
    slide.background = { color: C_A4.WHITE };

    // البطاقة البيضاء الخارجية المحيطة بالقسم
    slide.addShape(pres.ShapeType.roundRect, {
      x: A4_MX,
      y: cardY,
      w: A4_CONTENT_W,
      h: cardH,
      rectRadius: 0.08,
      fill: { color: C_A4.WHITE },
      line: { color: C_A4.SLATE_300, width: 1.0 }
    });

    const cardRight = A4_MX + A4_CONTENT_W; // 11.27"
    const innerPad = 0.22;

    // السطر 1 من ترويسة القسم: شارة رقم القسم الكحلية/الذهبية + عنوان القسم موسطاً
    const cleanSecTitle = stabilizeBidiForPptx(sanitizeSectionTitle(sec.title || `القسم ${idx + 1}`, idx));
    const badgeSize = 0.34;
    slide.addShape(pres.ShapeType.roundRect, {
      x: cardRight - innerPad - badgeSize,
      y: cardY + 0.12,
      w: badgeSize,
      h: badgeSize,
      rectRadius: 0.06,
      fill: { color: C_A4.SLATE_900 },
      line: { color: C_A4.SLATE_900, width: 0 }
    });
    slide.addText(String(idx + 1), {
      x: cardRight - innerPad - badgeSize,
      y: cardY + 0.12,
      w: badgeSize,
      h: badgeSize,
      fontFace: PPTX_FONT_A4,
      fontSize: 10.5,
      bold: true,
      color: C_A4.AMBER_400,
      align: 'center',
      valign: 'middle'
    });

    slide.addText(cleanSecTitle, {
      x: A4_MX + innerPad + 0.40,
      y: cardY + 0.10,
      w: A4_CONTENT_W - innerPad * 2 - 0.80,
      h: 0.38,
      fontFace: PPTX_FONT_A4,
      fontSize: 13.5,
      bold: true,
      color: C_A4.SLATE_900,
      align: 'center',
      valign: 'middle',
      rtlMode: true
    });

    // السطر 2: شارات الحالة على اليمين والوسوم على اليسار
    const row2Y = cardY + 0.54;
    const statusPills = getSectionStatusPillsA4(sec);
    let stCursorR = cardRight - innerPad;
    statusPills.forEach((sp) => {
      const pw = measurePillWidthIn(sp.text, 8.2, 0.28, 1.15, 3.8);
      if (stCursorR - pw < A4_MX + innerPad + 2.0) return;
      const sx = stCursorR - pw;
      slide.addShape(pres.ShapeType.roundRect, {
        x: sx,
        y: row2Y,
        w: pw,
        h: 0.26,
        rectRadius: 0.13,
        fill: { color: sp.bg },
        line: { color: sp.border, width: 0.9 }
      });
      slide.addText(stabilizeBidiForPptx(sp.text), {
        x: sx + 0.04,
        y: row2Y,
        w: pw - 0.08,
        h: 0.26,
        fontFace: PPTX_FONT_A4,
        fontSize: 8.2,
        bold: true,
        color: sp.color,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
      stCursorR = sx - 0.08;
    });

    const tags = Array.isArray(sec.tags) ? sec.tags.filter(Boolean) : [];
    let tagCursorL = A4_MX + innerPad;
    const maxTagX = stCursorR - 0.15;
    tags.forEach((tg) => {
      const tw = measurePillWidthIn(tg, 7.8, 0.24, 0.72, 2.35);
      if (tagCursorL + tw > maxTagX) return;
      slide.addShape(pres.ShapeType.roundRect, {
        x: tagCursorL,
        y: row2Y + 0.01,
        w: tw,
        h: 0.24,
        rectRadius: 0.12,
        fill: { color: C_A4.WHITE },
        line: { color: C_A4.SLATE_300, width: 0.75 }
      });
      slide.addText(stabilizeBidiForPptx(tg), {
        x: tagCursorL + 0.04,
        y: row2Y + 0.01,
        w: tw - 0.08,
        h: 0.24,
        fontFace: PPTX_FONT_A4,
        fontSize: 7.8,
        bold: true,
        color: C_A4.SLATE_800,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
      tagCursorL += tw + 0.06;
    });

    const headerDividerY = row2Y + 0.34;
    slide.addShape('line', {
      x: A4_MX + innerPad,
      y: headerDividerY,
      w: A4_CONTENT_W - innerPad * 2,
      h: 0,
      line: { color: C_A4.SLATE_100, width: 0.9 }
    });

    // حساب منطقة اللوحة السفلية وساحة الصور بالوسط
    const panelH = plan.panelH;
    const panelY = cardBottomY - panelH - 0.12;
    const imgStageY = headerDividerY + 0.10;
    const imgStageH = Math.max(2.35, panelY - 0.10 - imgStageY);
    const imgStageX = A4_MX + innerPad;
    const imgStageW = A4_CONTENT_W - innerPad * 2; // ~10.41"

    // 2) ساحة الصور الطبيعية المتناسبة حسب layoutType
    const layoutType = sec.layoutType || 'comparison';
    const isDualStacked = (layoutType === 'dual_panorama' && sec.panoramaOrientation === 'stacked_vertical');
    const customPanoTitle = (sec.panoramaTitle && sec.panoramaTitle.trim()) ? sec.panoramaTitle.trim() : '';

    if (layoutType === 'stacked_panorama' || isDualStacked) {
      const gapY = 0.12;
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
          : { text: 'Before', fill: C_A4.ROSE_900, border: C_A4.ROSE_400, color: C_A4.WHITE, corner: 'top-right', width: 1.05 }
      );
      drawFittedImageWithSlotA4(
        slide,
        pres,
        afterImgObj,
        botSlot,
        isDualStacked ? 'لا توجد صورة للعرض السفلي' : 'لا توجد صورة بعد التعديل مسجلة',
        customPanoTitle
          ? null
          : { text: 'After', fill: C_A4.EMERALD_900, border: C_A4.EMERALD_500, color: C_A4.WHITE, corner: 'top-left', width: 1.05 }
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
      // الوضع المتجانب (Comparison أو Dual Panorama Horizontal): اليمين قبل / عرض 1، اليسار بعد / عرض 2
      const gapX = 0.28;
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
          : { text: 'Before', fill: C_A4.ROSE_900, border: C_A4.ROSE_400, color: C_A4.WHITE, corner: 'top-right', width: 1.05 }
      );
      drawFittedImageWithSlotA4(
        slide,
        pres,
        afterImgObj,
        leftSlot,
        isDualHoriz ? 'لا توجد صورة (2)' : 'لا توجد صورة بعد التعديل مسجلة',
        isDualHoriz
          ? { text: `${customPanoTitle} (2)`, fill: C_A4.SLATE_900, border: C_A4.AMBER_500, color: C_A4.AMBER_200, corner: 'top-left' }
          : { text: 'After', fill: C_A4.EMERALD_900, border: C_A4.EMERALD_500, color: C_A4.WHITE, corner: 'top-left', width: 1.05 }
      );
    }

    // 3) اللوحة السفلية المدمجة من عمودين: اليمين 42% معايير وتكليف، اليسار 58% مبررات وملاحظات
    slide.addShape('line', {
      x: imgStageX,
      y: panelY,
      w: imgStageW,
      h: 0,
      line: { color: C_A4.SLATE_200, width: 0.9 }
    });

    const panelGap = 0.28;
    const rightPanelW = Number((imgStageW * 0.42).toFixed(3));
    const leftPanelW = Number((imgStageW - rightPanelW - panelGap).toFixed(3));
    const rightPanelX = imgStageX + leftPanelW + panelGap;
    const leftPanelX = imgStageX;
    const contentTopY = panelY + 0.08;

    // --- العمود الأيمن: معايير الـ VM + صندوق التكليف إن وُجد ---
    let rightCursorY = contentTopY;
    if (plan.primaryChecklist.length > 0) {
      slide.addText(stabilizeBidiForPptx(`📋 معايير وملاحظات الـ VM (${plan.checklistCount}):`), {
        x: rightPanelX,
        y: rightCursorY,
        w: rightPanelW,
        h: 0.22,
        fontFace: PPTX_FONT_A4,
        fontSize: 8.8,
        bold: true,
        color: C_A4.SLATE_700,
        align: 'right',
        valign: 'middle',
        rtlMode: true
      });
      rightCursorY += 0.23;

      const checkRuns = [];
      plan.primaryChecklist.forEach((it, cIdx) => {
        const suffix = cIdx < plan.primaryChecklist.length - 1 ? '\n' : '';
        const color = it.kind === 'negative'
          ? C_A4.ROSE_800
          : (it.kind === 'confirmed' ? C_A4.AMBER_800 : C_A4.SLATE_700);
        checkRuns.push({
          text: `${stabilizeBidiForPptx(it.text)}${suffix}`,
          options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: it.kind === 'negative', color }
        });
      });
      if (plan.overflowChecklistCount > 0) {
        checkRuns.push({
          text: `\n◀ +${plan.overflowChecklistCount} معايير إضافية في الشريحة التالية`,
          options: { fontFace: PPTX_FONT_A4, fontSize: 7.8, bold: true, color: C_A4.AMBER_600 }
        });
      }

      const actionReserve = plan.hasActionBox ? 0.62 : 0.04;
      const checkBoxH = Math.max(0.30, (panelY + panelH - actionReserve) - rightCursorY);
      slide.addText(checkRuns, {
        x: rightPanelX,
        y: rightCursorY,
        w: rightPanelW,
        h: checkBoxH,
        align: 'right',
        valign: 'top',
        rtlMode: true
      });
    }

    if (plan.hasActionBox) {
      const isAct = plan.statuses.includes('management_action');
      const isFol = plan.statuses.includes('store_followup');
      const actionH = 0.56;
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

      slide.addText([
        { text: `${actTitle}\n`, options: { fontFace: PPTX_FONT_A4, fontSize: 8.4, bold: true, color: actColor } },
        { text: `المسؤول: ${stabilizeBidiForPptx(sec.actionAssignee || 'مدير المعرض')}   |   `, options: { fontFace: PPTX_FONT_A4, fontSize: 8.0, bold: true, color: C_A4.SLATE_800 } },
        { text: `التاريخ: ${stabilizeBidiForPptx(sec.actionDueDate || 'خلال أسبوع')}`, options: { fontFace: PPTX_FONT_A4, fontSize: 8.0, bold: true, color: C_A4.SLATE_800 } }
      ], {
        x: rightPanelX + 0.10,
        y: actionY + 0.04,
        w: rightPanelW - 0.20,
        h: actionH - 0.08,
        align: 'right',
        valign: 'middle',
        rtlMode: true
      });
    }

    // --- العمود الأيسر: تفاصيل ومبررات التعديل الميداني ---
    slide.addText('📋 تفاصيل ومبررات التعديل الميداني:', {
      x: leftPanelX,
      y: contentTopY,
      w: leftPanelW,
      h: 0.23,
      fontFace: PPTX_FONT_A4,
      fontSize: 9.2,
      bold: true,
      color: C_A4.SLATE_800,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });
    slide.addShape('line', {
      x: leftPanelX,
      y: contentTopY + 0.24,
      w: leftPanelW,
      h: 0,
      line: { color: C_A4.SLATE_200, width: 0.7 }
    });

    const justBoxY = contentTopY + 0.27;
    const justBoxH = Math.max(0.45, (panelY + panelH) - justBoxY);
    if (plan.primaryJusts.length === 0) {
      slide.addText('لا توجد ملاحظات تفصيلية مدونة لهذا القسم.', {
        x: leftPanelX,
        y: justBoxY,
        w: leftPanelW,
        h: justBoxH,
        fontFace: PPTX_FONT_A4,
        fontSize: 8.8,
        italic: true,
        color: C_A4.SLATE_400,
        align: 'right',
        valign: 'top',
        rtlMode: true
      });
    } else {
      const justRuns = [];
      plan.primaryJusts.forEach((txt, jIdx) => {
        const suffix = jIdx < plan.primaryJusts.length - 1 ? '\n' : '';
        justRuns.push({ text: '✔ ', options: { fontFace: PPTX_FONT_A4, fontSize: 8.5, bold: true, color: C_A4.AMBER_600 } });
        justRuns.push({ text: `${stabilizeBidiForPptx(txt)}${suffix}`, options: { fontFace: PPTX_FONT_A4, fontSize: 8.6, color: C_A4.SLATE_800 } });
      });
      if (plan.overflowJustsCount > 0) {
        justRuns.push({
          text: `\n◀ تتمة الملاحظات والمبررات (${plan.overflowJustsCount} بنود إضافية) في الشريحة التالية...`,
          options: { fontFace: PPTX_FONT_A4, fontSize: 8.2, bold: true, color: C_A4.AMBER_600 }
        });
      }
      slide.addText(justRuns, {
        x: leftPanelX,
        y: justBoxY,
        w: leftPanelW,
        h: justBoxH,
        align: 'right',
        valign: 'top',
        rtlMode: true
      });
    }

    if (isMainLast && showFooterCompliance) {
      drawComplianceFooterA4(slide, footerDisclaimer);
    }

    // شرائح تتمة المعايير والملاحظات للقسم فقط عند تجاوز السعة الفعلية
    plan.continuationChunks.forEach((chunkLines, cIdx) => {
      const cs = pres.addSlide();
      cs.background = { color: C_A4.WHITE };
      const isContLast = (lastSlideTag === `sec-cont:${pIdx}:${cIdx}`);
      const cBottomY = A4_H - (isContLast && showFooterCompliance ? A4_FOOTER_RESERVE_H + 0.12 : 0.24);
      const cCardH = cBottomY - A4_TOP;

      cs.addShape(pres.ShapeType.roundRect, {
        x: A4_MX,
        y: A4_TOP,
        w: A4_CONTENT_W,
        h: cCardH,
        rectRadius: 0.08,
        fill: { color: C_A4.WHITE },
        line: { color: C_A4.SLATE_300, width: 1.0 }
      });

      cs.addShape(pres.ShapeType.rect, {
        x: A4_MX + 0.02,
        y: A4_TOP,
        w: A4_CONTENT_W - 0.04,
        h: 0.065,
        fill: { color: C_A4.SLATE_900 },
        line: { color: C_A4.SLATE_900, width: 0 }
      });

      cs.addShape(pres.ShapeType.roundRect, {
        x: cardRight - innerPad - badgeSize,
        y: A4_TOP + 0.15,
        w: badgeSize,
        h: badgeSize,
        rectRadius: 0.06,
        fill: { color: C_A4.SLATE_900 },
        line: { color: C_A4.SLATE_900, width: 0 }
      });
      cs.addText(String(idx + 1), {
        x: cardRight - innerPad - badgeSize,
        y: A4_TOP + 0.15,
        w: badgeSize,
        h: badgeSize,
        fontFace: PPTX_FONT_A4,
        fontSize: 10.5,
        bold: true,
        color: C_A4.AMBER_400,
        align: 'center',
        valign: 'middle'
      });

      cs.addText(`${cleanSecTitle} — تتمة المعايير والملاحظات (${cIdx + 1}/${plan.continuationChunks.length})`, {
        x: A4_MX + innerPad + 0.40,
        y: A4_TOP + 0.13,
        w: A4_CONTENT_W - innerPad * 2 - 0.80,
        h: 0.38,
        fontFace: PPTX_FONT_A4,
        fontSize: 12.5,
        bold: true,
        color: C_A4.SLATE_900,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });

      cs.addShape('line', {
        x: A4_MX + innerPad,
        y: A4_TOP + 0.56,
        w: A4_CONTENT_W - innerPad * 2,
        h: 0,
        line: { color: C_A4.SLATE_200, width: 0.9 }
      });

      const contRuns = [];
      chunkLines.forEach((ln, lIdx) => {
        const suffix = lIdx < chunkLines.length - 1 ? '\n' : '';
        if (ln.label) {
          contRuns.push({
            text: `${ln.label}\n`,
            options: { fontFace: PPTX_FONT_A4, fontSize: 10.2, bold: true, color: ln.kind === 'checklist' ? C_A4.AMBER_800 : C_A4.SLATE_900 }
          });
        }
        contRuns.push({
          text: `${stabilizeBidiForPptx(ln.text)}${suffix}`,
          options: {
            fontFace: PPTX_FONT_A4,
            fontSize: 9.8,
            bold: Boolean(ln.isNeg),
            color: ln.isNeg ? C_A4.ROSE_800 : C_A4.SLATE_800
          }
        });
      });

      cs.addText(contRuns, {
        x: A4_MX + 0.28,
        y: A4_TOP + 0.68,
        w: A4_CONTENT_W - 0.56,
        h: cCardH - 0.84,
        align: 'right',
        valign: 'top',
        rtlMode: true
      });

      if (isContLast && showFooterCompliance) {
        drawComplianceFooterA4(cs, footerDisclaimer);
      }
    });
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
 * دالة توليد وتحميل عرض PowerPoint بمقاس A4 أفقي موحد (A4 Landscape - 11.69 × 8.27 بوصة)
 * مطابق تماماً لتصميم تقرير الطباعة والـ PDF المعتمد في SAMX-VM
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

    const cleanCompany = (companyName || 'SAMX_VM').replace(/[\\/:*?"<>|]/g, '_').trim();
    const cleanBranch = branchName.replace(/[\\/:*?"<>|]/g, '_').trim() || 'فرع';
    const fileName = `تقرير_تدقيق_${cleanCompany}_A4_${cleanBranch}_أسبوع_${weekNumber}.pptx`;

    await pres.writeFile({ fileName });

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

