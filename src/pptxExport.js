/**
 * SAMX-VM PowerPoint Export Engine (.pptx)
 * Version: 1.7.8
 * Architecture: Client-Side Native Presentation Generator
 * Generates fully editable, executive 16:9 widescreen and A4 Landscape slides for store audit reports.
 */

import pptxgen from 'pptxgenjs';
import { currentAudit, getBrandingSettings, getSectionStatuses } from './store.js';
import { showToast, getDynamicJustifications, getEffectiveVisitSummary, cleanSummaryPointText, isNegativeOrUnappliedFinding, formatNegativeChecklistLabel } from './renderers.js';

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

/**
 * دالة توليد عرض PowerPoint بمقاس A4 أفقي موحد (A4 Landscape - 11.69 x 8.27 inches)
 * مطابق تماماً لتنسيق وأبعاد تقرير الـ PDF والطباعة الميدانية المعتمدة دون قص للنصوص
 */
export async function exportAuditToPptxA4() {
  const sections = currentAudit.sections || [];

  if (sections.length === 0) {
    showToast('⚠️ لا توجد أقسام موثقة في هذا التقرير لتصديرها إلى PowerPoint مقاس A4 أفقي!', 'error');
    return;
  }

  showToast('⏳ جارٍ إعداد وتوليد عرض PowerPoint بمقاس A4 أفقي (11.69 × 8.27 بوصة)...', 'info');

  try {
    const PptxConstructor = typeof pptxgen === 'function' ? pptxgen : (pptxgen.default || pptxgen);
    const pres = new PptxConstructor();

    const branding = getBrandingSettings();
    const companyName = branding.companyName || 'SAMX-VM';
    const companySubtitle = branding.companySubtitle || 'العرض المرئي والتنسيق التجاري';
    const logoObj = branding.logoData ? await preparePptxImage(branding.logoData) : null;

    // ضبط مقاس الشرائح إلى A4 أفقي موحد تماماً (11.69 × 8.27 بوصة)
    const SLIDE_W = 11.69;
    const SLIDE_H = 8.27;
    const CONTENT_W = 10.69;
    pres.defineLayout({ name: 'A4_LANDSCAPE', width: SLIDE_W, height: SLIDE_H });
    pres.layout = 'A4_LANDSCAPE';
    pres.title = `${companyName} A4 Audit - ${currentAudit.branchName || 'Store Audit'}`;
    pres.subject = 'Visual Merchandising Field Audit Report (A4 Landscape)';
    pres.author = currentAudit.auditorName || 'VM Specialist';
    pres.company = companyName;

    const branchName = currentAudit.branchName || 'معرض غير محدد';
    const auditorName = currentAudit.auditorName || 'أخصائي العرض المرئي';
    const auditDate = currentAudit.auditDate || new Date().toISOString().split('T')[0];
    const weekNumber = currentAudit.weekNumber || 43;

    // حساب الإحصاءات باستخدام getSectionStatuses الموحد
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

    // -------------------------------------------------------------
    // الشريحة 1: الغلاف وفهرس الأقسام بمقاس A4 أفقي (مع ترقيم الفهرس إذا زاد عن 6 أقسام)
    // -------------------------------------------------------------
    const coverSlide = pres.addSlide();
    coverSlide.background = { color: '0B132B' };

    coverSlide.addShape(pres.ShapeType.rect, {
      x: 0,
      y: 0,
      w: SLIDE_W,
      h: 0.14,
      fill: { color: 'EAB308' },
      line: { color: 'EAB308', width: 0 }
    });

    if (logoObj) {
      coverSlide.addImage({
        ...logoObj,
        x: 0.5,
        y: 0.32,
        w: 2.2,
        h: 0.68,
        sizing: { type: 'contain', w: 2.2, h: 0.68 }
      });
      coverSlide.addShape(pres.ShapeType.roundRect, {
        x: 2.9,
        y: 0.4,
        w: 8.29,
        h: 0.48,
        rectRadius: 0.08,
        fill: { color: '1C2541' },
        line: { color: 'EAB308', width: 1.2 }
      });
      coverSlide.addText(`${companyName}  •  A4 Landscape`, {
        x: 2.9,
        y: 0.4,
        w: 8.29,
        h: 0.48,
        fontSize: 12.5,
        fontFace: 'Arial',
        bold: true,
        color: 'FACC15',
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    } else {
      coverSlide.addShape(pres.ShapeType.roundRect, {
        x: 0.5,
        y: 0.4,
        w: 4.0,
        h: 0.46,
        rectRadius: 0.08,
        fill: { color: '1C2541' },
        line: { color: 'EAB308', width: 1.2 }
      });
      coverSlide.addText(companyName, {
        x: 0.5,
        y: 0.4,
        w: 4.0,
        h: 0.46,
        fontSize: 12.5,
        fontFace: 'Arial',
        bold: true,
        color: 'FACC15',
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    }

    coverSlide.addText(branchName, {
      x: 0.5,
      y: 1.05,
      w: CONTENT_W,
      h: 0.6,
      fontSize: 23,
      fontFace: 'Arial',
      bold: true,
      color: 'FFFFFF',
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    coverSlide.addText(companySubtitle, {
      x: 0.5,
      y: 1.68,
      w: CONTENT_W,
      h: 0.32,
      fontSize: 11,
      fontFace: 'Arial',
      color: '94A3B8',
      align: 'right',
      rtlMode: true
    });

    // صف بطاقات البيانات (4 أعمدة متناسقة بعرض A4 أفقي)
    const cardData = [
      { label: 'اسم المعرض / الفرع', value: branchName, col: 'F59E0B' },
      { label: 'أخصائي الـ VM', value: auditorName, col: '38BDF8' },
      { label: 'تاريخ التدقيق', value: auditDate, col: '10B981' },
      { label: 'إجمالي الأقسام / الصور', value: `${sections.length} أقسام • ${totalPhotos} صورة`, col: 'EAB308' }
    ];

    const cardW = 2.52;
    const cardGap = 0.203;
    const cardY = 2.15;
    const cardH = 0.92;

    cardData.forEach((c, i) => {
      const cx = 0.5 + i * (cardW + cardGap);
      coverSlide.addShape(pres.ShapeType.roundRect, {
        x: cx,
        y: cardY,
        w: cardW,
        h: cardH,
        rectRadius: 0.08,
        fill: { color: '1C2541' },
        line: { color: '334155', width: 1 }
      });
      coverSlide.addShape(pres.ShapeType.rect, {
        x: cx + cardW - 0.08,
        y: cardY + 0.12,
        w: 0.08,
        h: cardH - 0.24,
        fill: { color: c.col },
        line: { color: c.col, width: 0 }
      });
      coverSlide.addText(c.label, {
        x: cx + 0.1,
        y: cardY + 0.08,
        w: cardW - 0.25,
        h: 0.26,
        fontSize: 9,
        fontFace: 'Arial',
        color: '94A3B8',
        align: 'right',
        rtlMode: true
      });
      coverSlide.addText(c.value, {
        x: cx + 0.1,
        y: cardY + 0.36,
        w: cardW - 0.25,
        h: 0.45,
        fontSize: 12,
        fontFace: 'Arial',
        bold: true,
        color: 'FFFFFF',
        align: 'right',
        valign: 'middle',
        rtlMode: true
      });
    });

    // تقسيم فهرس الأقسام إذا تجاوز السعة (6 أقسام على الغلاف + 10 أقسام لكل شريحة تتمة فهرس)
    const coverSectionsChunk = sections.slice(0, 6);
    const extraIndexChunks = sections.length > 6 ? paginatePptxItems(sections.slice(6), 10, 99999) : [];

    const buildIndexParts = (itemsList, startNum) => {
      const parts = [
        {
          text: startNum === 1
            ? `📋 ملخص أقسام المعرض وحالات المعالجة (تم المعالجة: ${resolvedCount} | متابعة: ${followupCount} | تدخل إداري: ${actionCount}):\n\n`
            : `📋 تتمة فهرس أقسام المعرض وحالات المعالجة المعتمدة:\n\n`,
          options: { bold: true, color: 'FACC15', fontSize: 12 }
        }
      ];
      itemsList.forEach((s, idx) => {
        const sMeta = getUnifiedStatusMeta(s);
        const sym = sMeta.isAction ? '🚨' : (sMeta.isFollowup ? '⚠️' : '✓');
        parts.push({ text: `${startNum + idx}. ${s.title || `قسم ${startNum + idx}`}  `, options: { bold: true, color: 'FFFFFF', fontSize: 10.5 } });
        parts.push({ text: `[${sym} ${sMeta.statusText}]`, options: { bold: true, color: sMeta.statusColor, fontSize: 9.5 } });
        if (s.tags && s.tags.length > 0) {
          parts.push({ text: `  •  ${s.tags.join(' | ')}`, options: { color: '94A3B8', fontSize: 8.8 } });
        }
        parts.push({ text: '\n\n', options: { fontSize: 6 } });
      });
      return parts;
    };

    coverSlide.addShape(pres.ShapeType.roundRect, {
      x: 0.5,
      y: 3.25,
      w: CONTENT_W,
      h: 4.55,
      rectRadius: 0.1,
      fill: { color: '0F172A' },
      line: { color: '334155', width: 1.2 }
    });

    const coverIndexParts = buildIndexParts(coverSectionsChunk, 1);
    if (extraIndexChunks.length > 0) {
      coverIndexParts.push({
        text: `◀ تتمة قائمة الأقسام (${sections.length - 6} أقسام إضافية) في الشريحة التالية...`,
        options: { bold: true, color: 'F59E0B', fontSize: 9.5 }
      });
    }

    coverSlide.addText(coverIndexParts, {
      x: 0.72,
      y: 3.42,
      w: CONTENT_W - 0.44,
      h: 4.2,
      align: 'right',
      valign: 'top',
      rtlMode: true
    });

    let nextIdxStart = 7;
    extraIndexChunks.forEach((chunk) => {
      const idxSlide = pres.addSlide();
      idxSlide.background = { color: '0B132B' };
      idxSlide.addShape(pres.ShapeType.rect, {
        x: 0,
        y: 0,
        w: SLIDE_W,
        h: 0.14,
        fill: { color: 'EAB308' },
        line: { color: 'EAB308', width: 0 }
      });
      idxSlide.addShape(pres.ShapeType.roundRect, {
        x: 0.5,
        y: 0.45,
        w: CONTENT_W,
        h: 7.35,
        rectRadius: 0.1,
        fill: { color: '0F172A' },
        line: { color: '334155', width: 1.2 }
      });
      idxSlide.addText(buildIndexParts(chunk, nextIdxStart), {
        x: 0.75,
        y: 0.65,
        w: CONTENT_W - 0.5,
        h: 6.95,
        align: 'right',
        valign: 'top',
        rtlMode: true
      });
      nextIdxStart += chunk.length;
    });

    // شرائح ملخص الزيارة التنفيذي المرقم بمقاس A4 أفقي
    const visitSummaryPointsA4 = getEffectiveVisitSummary(currentAudit);
    addVisitSummaryPptxSlides(pres, {
      slideW: SLIDE_W,
      slideH: SLIDE_H,
      branchName,
      summaryPoints: visitSummaryPointsA4,
      maxPerSlide: 8
    });

    // -------------------------------------------------------------
    // الشرائح 2..N: شرائح الأقسام بمقاس A4 أفقي (11.69 × 8.27)
    // -------------------------------------------------------------
    for (let idx = 0; idx < sections.length; idx++) {
      const sec = sections[idx];
      const slide = pres.addSlide();
      slide.background = { color: 'F8FAFC' };

      // 1. هيدر القسم العلوي
      slide.addShape(pres.ShapeType.roundRect, {
        x: 0.5,
        y: 0.28,
        w: CONTENT_W,
        h: 0.85,
        rectRadius: 0.08,
        fill: { color: '0F172A' },
        line: { color: '1E293B', width: 1 }
      });

      if (logoObj) {
        slide.addImage({
          ...logoObj,
          x: 0.65,
          y: 0.35,
          w: 1.5,
          h: 0.7,
          sizing: { type: 'contain', w: 1.5, h: 0.7 }
        });
      }

      // رقم القسم الذهبي (أقصى اليمين)
      slide.addShape(pres.ShapeType.roundRect, {
        x: 10.52,
        y: 0.4,
        w: 0.52,
        h: 0.6,
        rectRadius: 0.06,
        fill: { color: 'EAB308' },
        line: { color: 'EAB308', width: 0 }
      });

      slide.addText(`#${idx + 1}`, {
        x: 10.52,
        y: 0.4,
        w: 0.52,
        h: 0.6,
        fontSize: 14,
        fontFace: 'Arial',
        bold: true,
        color: '0F172A',
        align: 'center',
        valign: 'middle'
      });

      // عنوان القسم
      slide.addText(sec.title || `قسم ${idx + 1}`, {
        x: 4.5,
        y: 0.32,
        w: 5.9,
        h: 0.44,
        fontSize: 15,
        fontFace: 'Arial',
        bold: true,
        color: 'FFFFFF',
        align: 'right',
        valign: 'middle',
        rtlMode: true
      });

      // شارة الحالة الموحدة
      const statusMeta = getUnifiedStatusMeta(sec);
      slide.addShape(pres.ShapeType.roundRect, {
        x: 2.3,
        y: 0.45,
        w: 2.05,
        h: 0.38,
        rectRadius: 0.06,
        fill: { color: statusMeta.statusBg },
        line: { color: statusMeta.statusColor, width: 1 }
      });

      slide.addText(statusMeta.statusText, {
        x: 2.3,
        y: 0.45,
        w: 2.05,
        h: 0.38,
        fontSize: 9.5,
        fontFace: 'Arial',
        bold: true,
        color: statusMeta.statusColor,
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });

      const tagsStr = sec.tags && sec.tags.length > 0 ? sec.tags.join('  •  ') : '';
      if (tagsStr) {
        slide.addText(`الوسوم: ${tagsStr}`, {
          x: 4.5,
          y: 0.76,
          w: 5.9,
          h: 0.28,
          fontSize: 9,
          fontFace: 'Arial',
          color: 'E2E8F0',
          align: 'right',
          rtlMode: true
        });
      }

      // حساب كثافة الملاحظات والمعايير لضبط ارتفاع الصور ديناميكياً ضمن مقاس A4 أفقي (8.27")
      const allDetailLines = expandPptxDetailLines(collectSectionDetailLines(sec), 165);
      const totalChars = allDetailLines.reduce((acc, l) => acc + (l.label?.length || 0) + (l.text?.length || 0), 0);
      const isDenseNotes = allDetailLines.length >= 6 || totalChars >= 420;

      const imgTopY = 1.24;
      const singleOrSideImgH = isDenseNotes ? 3.25 : 3.85;
      const stackH = isDenseNotes ? 1.54 : 1.84;
      const stackGap = 0.14;
      const notesY = isDenseNotes ? 4.62 : 5.22;
      const notesH = isDenseNotes ? 3.15 : 2.55;

      // 2. صور التوثيق وفق نمط التخطيط
      const layoutType = sec.layoutType || 'comparison';
      const beforeImgObj = await preparePptxImage(sec.beforeImg);
      const afterImgObj = await preparePptxImage(sec.afterImg);

      if (layoutType === 'dual_panorama') {
        const isStacked = (sec.panoramaOrientation === 'stacked_vertical');
        const panoTitleText = (sec.panoramaTitle && sec.panoramaTitle.trim()) ? sec.panoramaTitle.trim() : 'عرض بانورامي مزدوج (Dual Panorama View)';

        if (isStacked) {
          const stackW = CONTENT_W;
          const stackX = 0.5;
          const view1Y = imgTopY;
          const view2Y = imgTopY + stackH + stackGap;

          slide.addShape(pres.ShapeType.rect, { x: stackX, y: view1Y, w: stackW, h: stackH, fill: { color: 'E2E8F0' }, line: { color: 'CBD5E1', width: 1 } });
          if (beforeImgObj) {
            try { slide.addImage({ ...beforeImgObj, x: stackX, y: view1Y, w: stackW, h: stackH, sizing: { type: 'contain', w: stackW, h: stackH } }); } catch (e) {}
          }
          slide.addShape(pres.ShapeType.rect, { x: stackX, y: view2Y, w: stackW, h: stackH, fill: { color: 'E2E8F0' }, line: { color: 'CBD5E1', width: 1 } });
          if (afterImgObj) {
            try { slide.addImage({ ...afterImgObj, x: stackX, y: view2Y, w: stackW, h: stackH, sizing: { type: 'contain', w: stackW, h: stackH } }); } catch (e) {}
          }

          const pillW = 3.6;
          const pillH = 0.28;
          const pillX = 0.5 + (CONTENT_W - pillW) / 2;
          const pillY = view1Y + 0.08;
          slide.addShape(pres.ShapeType.roundRect, { x: pillX, y: pillY, w: pillW, h: pillH, rectRadius: 0.14, fill: { color: '0F172A' }, line: { color: 'F59E0B', width: 1 } });
          slide.addText(panoTitleText, { x: pillX, y: pillY, w: pillW, h: pillH, fontSize: 9, fontFace: 'Arial', bold: true, color: 'FDE68A', align: 'center', valign: 'middle', rtlMode: true });
        } else {
          const colW = (CONTENT_W - 0.35) / 2;
          const colH = singleOrSideImgH;
          const colY = imgTopY;
          const view1X = 0.5 + colW + 0.35;
          const view2X = 0.5;

          slide.addShape(pres.ShapeType.rect, { x: view1X, y: colY, w: colW, h: colH, fill: { color: 'E2E8F0' }, line: { color: 'CBD5E1', width: 1 } });
          if (beforeImgObj) {
            try { slide.addImage({ ...beforeImgObj, x: view1X, y: colY, w: colW, h: colH, sizing: { type: 'contain', w: colW, h: colH } }); } catch (e) {}
          }
          slide.addShape(pres.ShapeType.rect, { x: view2X, y: colY, w: colW, h: colH, fill: { color: 'E2E8F0' }, line: { color: 'CBD5E1', width: 1 } });
          if (afterImgObj) {
            try { slide.addImage({ ...afterImgObj, x: view2X, y: colY, w: colW, h: colH, sizing: { type: 'contain', w: colW, h: colH } }); } catch (e) {}
          }

          const pillW = 3.6;
          const pillH = 0.3;
          const pillX = 0.5 + (CONTENT_W - pillW) / 2;
          const pillY = colY + 0.1;
          slide.addShape(pres.ShapeType.roundRect, { x: pillX, y: pillY, w: pillW, h: pillH, rectRadius: 0.15, fill: { color: '0F172A' }, line: { color: 'F59E0B', width: 1 } });
          slide.addText(panoTitleText, { x: pillX, y: pillY, w: pillW, h: pillH, fontSize: 9, fontFace: 'Arial', bold: true, color: 'FDE68A', align: 'center', valign: 'middle', rtlMode: true });
        }
      } else if (layoutType === 'single_panorama') {
        const panoX = 0.5;
        const panoY = imgTopY;
        const panoW = CONTENT_W;
        const panoH = singleOrSideImgH;

        slide.addShape(pres.ShapeType.rect, { x: panoX, y: panoY, w: panoW, h: panoH, fill: { color: 'E2E8F0' }, line: { color: 'CBD5E1', width: 1 } });
        const activeImgObj = afterImgObj || beforeImgObj;
        if (activeImgObj) {
          try {
            slide.addImage({ ...activeImgObj, x: panoX, y: panoY, w: panoW, h: panoH, sizing: { type: 'contain', w: panoW, h: panoH } });
          } catch (e) {
            slide.addText('تعذر إدراج صورة البانوراما', { x: panoX, y: panoY + 1.2, w: panoW, h: 0.5, fontSize: 12, color: '64748B', align: 'center', rtlMode: true });
          }
        } else {
          slide.addText('لا توجد صورة مسجلة للبانوراما', { x: panoX, y: panoY + 1.2, w: panoW, h: 0.5, fontSize: 12, color: '64748B', align: 'center', rtlMode: true });
        }

        const singlePanoTitle = (sec.panoramaTitle && sec.panoramaTitle.trim()) ? sec.panoramaTitle.trim() : 'Panorama View';
        const pillW = 2.6;
        const pillH = 0.3;
        const pillX = panoX + (panoW - pillW) / 2;
        const pillY = panoY + 0.1;
        slide.addShape(pres.ShapeType.roundRect, { x: pillX, y: pillY, w: pillW, h: pillH, rectRadius: 0.15, fill: { color: '0F172A' }, line: { color: 'F59E0B', width: 1 } });
        slide.addText(singlePanoTitle, { x: pillX, y: pillY, w: pillW, h: pillH, fontSize: 9, fontFace: 'Arial', bold: true, color: 'FDE68A', align: 'center', valign: 'middle', rtlMode: true });
      } else if (layoutType === 'stacked_panorama') {
        const stackW = CONTENT_W;
        const stackX = 0.5;
        const beforeStackY = imgTopY;
        const afterStackY = imgTopY + stackH + stackGap;

        slide.addShape(pres.ShapeType.rect, { x: stackX, y: beforeStackY, w: stackW, h: stackH, fill: { color: 'E2E8F0' }, line: { color: 'CBD5E1', width: 1 } });
        if (beforeImgObj) {
          try { slide.addImage({ ...beforeImgObj, x: stackX, y: beforeStackY, w: stackW, h: stackH, sizing: { type: 'contain', w: stackW, h: stackH } }); } catch (e) {}
        }

        const pillW = 1.5;
        const pillH = 0.26;
        const pillX = stackX + (stackW - pillW) / 2;
        slide.addShape(pres.ShapeType.roundRect, { x: pillX, y: beforeStackY + 0.08, w: pillW, h: pillH, rectRadius: 0.13, fill: { color: '881337' }, line: { color: 'EF4444', width: 1 } });
        slide.addText('Before', { x: pillX, y: beforeStackY + 0.08, w: pillW, h: pillH, fontSize: 9, fontFace: 'Arial', bold: true, color: 'FFFFFF', align: 'center', valign: 'middle' });

        slide.addShape(pres.ShapeType.rect, { x: stackX, y: afterStackY, w: stackW, h: stackH, fill: { color: 'E2E8F0' }, line: { color: 'CBD5E1', width: 1 } });
        if (afterImgObj) {
          try { slide.addImage({ ...afterImgObj, x: stackX, y: afterStackY, w: stackW, h: stackH, sizing: { type: 'contain', w: stackW, h: stackH } }); } catch (e) {}
        }

        slide.addShape(pres.ShapeType.roundRect, { x: pillX, y: afterStackY + 0.08, w: pillW, h: pillH, rectRadius: 0.13, fill: { color: '064E3B' }, line: { color: '10B981', width: 1 } });
        slide.addText('After', { x: pillX, y: afterStackY + 0.08, w: pillW, h: pillH, fontSize: 9, fontFace: 'Arial', bold: true, color: 'FFFFFF', align: 'center', valign: 'middle' });
      } else {
        // النمط الافتراضي: مقارنة جانبية بمقاس A4 أفقي
        const colW = (CONTENT_W - 0.35) / 2;
        const colH = singleOrSideImgH;
        const colY = imgTopY;

        const beforeX = 0.5 + colW + 0.35;
        slide.addShape(pres.ShapeType.rect, { x: beforeX, y: colY, w: colW, h: colH, fill: { color: 'E2E8F0' }, line: { color: 'CBD5E1', width: 1 } });
        if (beforeImgObj) {
          try {
            slide.addImage({ ...beforeImgObj, x: beforeX, y: colY, w: colW, h: colH, sizing: { type: 'contain', w: colW, h: colH } });
          } catch (e) {
            slide.addText('تعذر إدراج صورة الوضع السابق', { x: beforeX, y: colY + 1.4, w: colW, h: 0.5, fontSize: 11, color: '64748B', align: 'center', rtlMode: true });
          }
        } else {
          slide.addText('لا توجد صورة سابقة مسجلة', { x: beforeX, y: colY + 1.4, w: colW, h: 0.5, fontSize: 11, color: '64748B', align: 'center', rtlMode: true });
        }

        const pillW = 1.4;
        const pillH = 0.28;
        const beforePillX = beforeX + (colW - pillW) / 2;
        const pillY = colY + 0.1;
        slide.addShape(pres.ShapeType.roundRect, { x: beforePillX, y: pillY, w: pillW, h: pillH, rectRadius: 0.14, fill: { color: '881337' }, line: { color: 'EF4444', width: 1 } });
        slide.addText('Before', { x: beforePillX, y: pillY, w: pillW, h: pillH, fontSize: 9.5, fontFace: 'Arial', bold: true, color: 'FFFFFF', align: 'center', valign: 'middle' });

        const afterX = 0.5;
        slide.addShape(pres.ShapeType.rect, { x: afterX, y: colY, w: colW, h: colH, fill: { color: 'E2E8F0' }, line: { color: 'CBD5E1', width: 1 } });
        if (afterImgObj) {
          try {
            slide.addImage({ ...afterImgObj, x: afterX, y: colY, w: colW, h: colH, sizing: { type: 'contain', w: colW, h: colH } });
          } catch (e) {
            slide.addText('تعذر إدراج صورة بعد التعديل', { x: afterX, y: colY + 1.4, w: colW, h: 0.5, fontSize: 11, color: '64748B', align: 'center', rtlMode: true });
          }
        } else {
          slide.addText('لا توجد صورة بعد التعديل مسجلة', { x: afterX, y: colY + 1.4, w: colW, h: 0.5, fontSize: 11, color: '64748B', align: 'center', rtlMode: true });
        }

        const afterPillX = afterX + (colW - pillW) / 2;
        slide.addShape(pres.ShapeType.roundRect, { x: afterPillX, y: pillY, w: pillW, h: pillH, rectRadius: 0.14, fill: { color: '064E3B' }, line: { color: '10B981', width: 1 } });
        slide.addText('After', { x: afterPillX, y: pillY, w: pillW, h: pillH, fontSize: 9.5, fontFace: 'Arial', bold: true, color: 'FFFFFF', align: 'center', valign: 'middle' });
      }

      // 3. صندوق المعايير والملاحظات أسفل الشريحة مع ترحيل الفائض لشرائح تتمة دون أي قص
      slide.addShape(pres.ShapeType.roundRect, {
        x: 0.5,
        y: notesY,
        w: CONTENT_W,
        h: notesH,
        rectRadius: 0.08,
        fill: { color: 'FFFFFF' },
        line: { color: 'CBD5E1', width: 1.2 }
      });

      const maxLinesA4 = isDenseNotes ? 9 : 6;
      const maxCharsA4 = isDenseNotes ? 540 : 410;
      let accCharsA4 = 0;
      const primaryLinesA4 = [];
      for (const ln of allDetailLines) {
        const len = (ln.label ? ln.label.length : 0) + (ln.text ? ln.text.length : 0) + 12;
        if (primaryLinesA4.length > 0 && (primaryLinesA4.length >= maxLinesA4 || accCharsA4 + len > maxCharsA4)) {
          break;
        }
        primaryLinesA4.push(ln);
        accCharsA4 += len;
      }
      const overflowLinesA4 = allDetailLines.slice(primaryLinesA4.length);

      const cardTexts = detailLinesToRichText(primaryLinesA4, isDenseNotes ? 9.0 : 9.8);
      if (overflowLinesA4.length > 0) {
        cardTexts.push({
          text: `\n◀ تتمة المعايير والملاحظات (${overflowLinesA4.length} بنود إضافية) في الشريحة التالية...`,
          options: { bold: true, color: 'B45309', fontSize: 9 }
        });
      }

      slide.addText(cardTexts, {
        x: 0.7,
        y: notesY + 0.1,
        w: CONTENT_W - 0.4,
        h: notesH - 0.2,
        align: 'right',
        valign: 'top',
        rtlMode: true
      });

      slide.addText(`${branchName}  |  القسم ${idx + 1} من ${sections.length} (A4 أفقي)`, {
        x: 0.5,
        y: 7.88,
        w: CONTENT_W,
        h: 0.25,
        fontSize: 8.5,
        fontFace: 'Arial',
        color: '94A3B8',
        align: 'center',
        rtlMode: true
      });

      if (overflowLinesA4.length > 0) {
        addSectionNotesContinuationSlides(pres, {
          slideW: SLIDE_W,
          slideH: SLIDE_H,
          sec,
          secNum: idx + 1,
          branchName,
          remainingLines: overflowLinesA4
        });
      }
    }

    // -------------------------------------------------------------
    // الشريحة الختامية: التواقيع والاعتمادات الرسمية بمقاس A4 أفقي
    // -------------------------------------------------------------
    const finalSlide = pres.addSlide();
    finalSlide.background = { color: '0B132B' };

    finalSlide.addShape(pres.ShapeType.roundRect, {
      x: 0.6,
      y: 0.55,
      w: 10.49,
      h: 0.82,
      rectRadius: 0.08,
      fill: { color: '1C2541' },
      line: { color: 'EAB308', width: 1.5 }
    });

    if (logoObj) {
      finalSlide.addImage({
        ...logoObj,
        x: 0.75,
        y: 0.61,
        w: 1.6,
        h: 0.7,
        sizing: { type: 'contain', w: 1.6, h: 0.7 }
      });
      finalSlide.addText(`${companyName} | الاعتمادات والتوصيات الميدانية الرسمية (Sign-off)`, {
        x: 2.5,
        y: 0.55,
        w: 8.4,
        h: 0.82,
        fontSize: 15,
        fontFace: 'Arial',
        bold: true,
        color: 'FACC15',
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    } else {
      finalSlide.addText(`${companyName} | الاعتمادات والتوصيات الميدانية الرسمية (Sign-off)`, {
        x: 0.6,
        y: 0.55,
        w: 10.49,
        h: 0.82,
        fontSize: 16,
        fontFace: 'Arial',
        bold: true,
        color: 'FACC15',
        align: 'center',
        valign: 'middle',
        rtlMode: true
      });
    }

    const signCards = [
      {
        title: 'اعتماد أخصائي العرض المرئي (VM Specialist)',
        desc: 'أقر بأن كافة الملاحظات والصور المرفقة تم توثيقها ميدانياً بدقة وفق معايير العلامة التجارية.',
        name: auditorName,
        sign: 'التوقيع: ....................................................'
      },
      {
        title: 'اعتماد وملاحظات إدارة المعرض (Store Manager)',
        desc: 'تم الاطلاع على نتائج التدقيق الميداني والالتزام بإنهاء مهام المتابعة المحددة ضمن التواريخ الموضحة.',
        name: branchName,
        sign: 'الختم والتوقيع: ............................................'
      }
    ];

    const signW = 5.05;
    const signH = 3.6;
    signCards.forEach((c, i) => {
      const sx = i === 0 ? 6.04 : 0.6;
      finalSlide.addShape(pres.ShapeType.roundRect, {
        x: sx,
        y: 1.7,
        w: signW,
        h: signH,
        rectRadius: 0.1,
        fill: { color: '1C2541' },
        line: { color: '334155', width: 1 }
      });

      finalSlide.addText([
        { text: `${c.title}\n\n`, options: { bold: true, color: 'FACC15', fontSize: 13 } },
        { text: `${c.desc}\n\n\n`, options: { color: '94A3B8', fontSize: 10.5 } },
        { text: `الاسم / الفرع: `, options: { bold: true, color: 'FFFFFF', fontSize: 11.5 } },
        { text: `${c.name}\n\n\n`, options: { bold: true, color: '38BDF8', fontSize: 11.5 } },
        { text: c.sign, options: { color: '64748B', fontSize: 11 } }
      ], {
        x: sx + 0.25,
        y: 1.9,
        w: signW - 0.5,
        h: signH - 0.4,
        align: 'right',
        valign: 'top',
        rtlMode: true
      });
    });

    finalSlide.addShape(pres.ShapeType.roundRect, {
      x: 0.6,
      y: 5.75,
      w: 10.49,
      h: 1.35,
      rectRadius: 0.1,
      fill: { color: '111D4A' },
      line: { color: '38BDF8', width: 0.9 }
    });

    finalSlide.addText([
      { text: `📌 توجيهات عامة لفريق المعرض: `, options: { bold: true, color: '38BDF8', fontSize: 11.5 } },
      { text: `يُرجى الحفاظ على استمرارية ترتيب المقاسات، ضبط الإضاءة دورياً، والمحافظة على قصص الألوان المعتمدة (Color Stories) على كافة جدران العرض.`, options: { color: 'E2E8F0', fontSize: 10.5 } }
    ], {
      x: 0.85,
      y: 5.75,
      w: 9.99,
      h: 1.35,
      align: 'right',
      valign: 'middle',
      rtlMode: true
    });

    // حفظ وتنزيل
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

