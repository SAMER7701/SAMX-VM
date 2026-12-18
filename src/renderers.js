/**
 * SAMX-VM UI Renderers Layer
 * Version: 1.8.4
 * Architecture: Decoupled UI Rendering Routines + Smart Semantic Engine + Operational Intelligence
 */

import {
  currentAudit,
  metadataCache,
  modalState,
  STATUS_MAP,
  VM_CATEGORY_CHECKLISTS,
  calculateReadinessScore,
  computeBranchProgressDelta,
  extractOpenActions,
  getPendingSyncAudits,
  getBranches,
  getSpecialists,
  getStoreSections,
  getSectionStandards,
  getQuickTags,
  getQuickAssignees,
  getStatusSubOptions,
  getBrandingSettings,
  saveAuditToStorage,
  getArchivedAudits,
  getArchivedAuditById,
  deleteArchivedAudit,
  getSectionStatuses,
  getSectionSubOptions,
  STORAGE_KEY_USERS_REGISTRY
} from './store.js';

import { getActiveAuthSession, isOfflineDraftMode, getLocalOfflineDraftProfile } from './auth.js';
import { autocorrectVmText } from './smartAuditor.js';

/**
 * تعقيم النصوص من محارف HTML الخطرة لمنع أي حقن نصوص برمجية (XSS)
 */
export function escapeHtml(val) {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * التحقق من أمان روابط الصور (منع javascript: و data:image/svg+xml وأي بروتوكولات خطرة)
 */
export function safeImgSrc(url, fallback = '') {
  if (!url || typeof url !== 'string') return fallback;
  const trimmed = url.trim();
  if (!trimmed) return fallback;

  if (trimmed.startsWith('/')) {
    if (trimmed.startsWith('//') || trimmed.includes('..') || /\.svg(\?|$)/i.test(trimmed)) {
      return fallback;
    }
    return trimmed;
  }

  if (/^https?:\/\//i.test(trimmed)) {
    if (/\.svg(\?|$)/i.test(trimmed)) return fallback;
    return trimmed;
  }

  if (/^data:image\/(png|jpeg|jpg|webp|gif);base64,[a-z0-9+/=\s]+$/i.test(trimmed)) {
    return trimmed;
  }

  if (/^blob:/i.test(trimmed)) {
    return trimmed;
  }

  return fallback;
}

/**
 * ترميز المعاملات النصية الممررة داخل معالجات onclick بأمان تام
 */
export function encodeJsArg(val) {
  const s = String(val ?? '');
  let out = '';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (ch === '\\') out += '\\\\';
    else if (ch === "'") out += '\\u0027';
    else if (ch === '"') out += '\\u0022';
    else if (ch === '\n') out += '\\n';
    else if (ch === '\r') out += '\\r';
    else if (ch === '\u2028') out += '\\u2028';
    else if (ch === '\u2029') out += '\\u2029';
    else if (ch === '<') out += '\\u003c';
    else if (ch === '>') out += '\\u003e';
    else if (ch === '&') out += '\\u0026';
    else out += ch;
  }
  return out;
}

/**
 * دالة تعقيم وتطهير النصوص المؤسسية لمنع ظهور أي رموز أو نصوص طفيلية مثل sam أو undefined
 */
export function sanitizeCorporateText(val, fallback = '') {
  if (!val || typeof val !== 'string') return fallback;
  const clean = val.trim();
  if (!clean || /^(sam|samx|undefined|null|test|demo|nan)$/i.test(clean)) {
    return fallback;
  }
  return clean;
}

/**
 * دالة مساعدة لتفكيك الملاحظات والمبررات الميدانية إلى قائمة نقاط رأسية متسلسلة ونقية
 */
export function parseJustificationNotes(notes) {
  if (!notes || !notes.trim()) {
    return [];
  }

  const raw = notes.trim();

  // 1. تقسيم وفق الأسطر المتعددة
  if (raw.includes('\n')) {
    const lines = raw.split('\n')
      .map(line => line.replace(/^[\s•\-\*✓▪\d\.\)\-–—\s]+/, '').trim())
      .filter(line => line.length > 0);
    if (lines.length > 0) return lines;
  }

  // 2. تقسيم وفق علامات التعداد النقطي الشائعة (• أو - أو *)
  if (/[•\*]|\s[-–—]\s/.test(raw)) {
    const parts = raw.split(/[•\*]|\s[-–—]\s/)
      .map(p => p.replace(/^[\s•\-\*✓▪\d\.\)\-–—\s]+/, '').trim())
      .filter(p => p.length > 0);
    if (parts.length > 0) return parts;
  }

  // 3. تقسيم وفق الجمل المنتهية بنقطة
  if (raw.includes('. ') || raw.includes('.\n')) {
    const sentences = raw.split(/\.\s+|\.\n+/)
      .map(s => s.replace(/^[\s•\-\*✓▪\d\.\)\-–—\s]+/, '').trim())
      .filter(s => s.length > 0);
    if (sentences.length > 1) return sentences;
  }

  // 4. تقسيم وفق الفواصل إذا كان النص مركباً وطويلاً
  if (raw.includes('، ') && raw.length > 75) {
    const clauses = raw.split(/،\s+/)
      .map(c => c.replace(/^[\s•\-\*✓▪\d\.\)\-–—\s]+/, '').trim())
      .filter(c => c.length > 0);
    if (clauses.length > 1) return clauses;
  }

  return [raw];
}

export function formatNegativeChecklistLabel(item) {
  const clean = String(item || '').trim();
  if (!clean) return '';
  if (/^(?:عدم|لم\s+يتم|سوء|نقص|عطل|تلف|غياب|فوضى|قصور|تأخير|إهمال|غير|لا\s+يوجد|ملاحظة)/i.test(clean)) {
    return clean;
  }
  return `عدم التزام بـ: ${clean}`;
}

/**
 * دالة ذكية لتوليد تفاصيل ومبررات التعديل الميداني مخصصة وديناميكية لكل قسم
 * وفق المعايير المحددة (Checklist) ونوع القسم (Category/Title) وحالة الإجراء (Status)
 */
export function getDynamicJustifications(sec) {
  const rawNotes = (sec && sec.notes) ? sec.notes.trim() : '';
  const isGenericBoilerplate = !rawNotes ||
    rawNotes.includes('تم التنفيذ والتعديل الميداني وفق المعايير المعتمدة بدليل العرض والتنسيق التجاري') ||
    rawNotes.includes('التأكد من سلامة وتناسق واجهات العرض وتركيز الإضاءة وزوايا التوجيه');

  if (rawNotes && !isGenericBoilerplate) {
    const userLines = parseJustificationNotes(rawNotes);
    if (userLines && userLines.length > 0) {
      return userLines;
    }
  }

  const result = [];
  const rawActionNotes = (sec && (sec.actionNotes || sec.actionRequired)) ? String(sec.actionNotes || sec.actionRequired).trim() : '';
  if (rawActionNotes) {
    parseJustificationNotes(rawActionNotes).forEach(line => {
      if (line) result.push(line);
    });
  }

  const checklist = Array.isArray(sec?.checklist) ? sec.checklist : [];
  checklist.forEach(item => {
    const cleanItem = String(item || '').trim();
    if (!cleanItem) return;
    if (isNegativeOrUnappliedFinding(cleanItem, null)) {
      result.push(formatNegativeChecklistLabel(cleanItem));
    } else {
      result.push(cleanItem);
    }
  });

  const tags = Array.isArray(sec?.tags) ? sec.tags.map(t => String(t || '').trim()).filter(Boolean) : [];
  if (result.length === 0 && tags.length > 0) {
    result.push(tags.join('، '));
  }

  const statuses = getSectionStatuses(sec);
  const resolvedSubs = statuses.includes('resolved')
    ? getSectionSubOptions(sec, 'resolved').filter(s => s && s !== 'معالجة كاملة 100%' && s !== 'معالجة كاملة' && !s.includes('100%'))
    : [];
  if (resolvedSubs.length > 0) {
    result.push(`تفاصيل المعالجة: ${resolvedSubs.join('، ')}`);
  }

  if (statuses.includes('store_followup')) {
    const fSubs = getSectionSubOptions(sec, 'store_followup').filter(Boolean);
    if (fSubs.length > 0) {
      result.push(`متابعة الفرع: ${fSubs.join('، ')}`);
    } else {
      result.push(`تكليف إدارة المعرض (${sec.actionAssignee || 'مدير المعرض'}) بالمتابعة في الموعد المحدد (${sec.actionDueDate || 'خلال أسبوع'}).`);
    }
  }

  if (statuses.includes('management_action')) {
    const mSubs = getSectionSubOptions(sec, 'management_action').filter(Boolean);
    if (mSubs.length > 0) {
      result.push(`طلب صيانة / إدارة: ${mSubs.join('، ')}`);
    } else {
      result.push(`رفع طلب الصيانة والتدخل الإداري (${sec.actionAssignee || 'فريق الصيانة والتشغيل'}) لمعالجة الملاحظة.`);
    }
  }

  return Array.from(new Set(result));
}

/**
 * تنظيف وإصلاح شوائب الاتجاه ثنائي اللغة (BiDi) والأقواس المكسورة والأحرف التائهة وتصحيح ترتيب العبارات الإنجليزية المعكوسة
 */
export function fixBrokenBidiText(str) {
  if (!str || typeof str !== 'string') return '';
  let out = str
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '')
    .replace(/↳/g, ' ');

  // 1. إزالة بقايا البادئات التائهة المكسورة فقط دون تغيير معاني المستخدم
  out = out.replace(/(^|\s)[لافي]\s+(?=رصد\s+(?:قصور|ملحوظة)|تم\s+إنجاز)/g, '$1');
  out = out.replace(/(^|\s)\/\s*(?=تم\s+إنجاز|رصد\s+)/g, '$1');

  // 2. إصلاح الأقواس الفارغة أو المعكوسة حول المصطلحات الإنجليزية (مثل ()POSM أو :)Perfumes & Sunglasses)
  out = out.replace(/\(\)\s*([A-Za-z][A-Za-z0-9\s&’'\-\/\.]*[A-Za-z0-9])/g, '($1)');
  out = out.replace(/([A-Za-z][A-Za-z0-9\s&’'\-\/\.]*[A-Za-z0-9])\s*\(\)/g, '($1)');
  out = out.replace(/[:;]\s*\)\s*([A-Za-z][A-Za-z0-9\s&’'\-\/\.]*[A-Za-z0-9])/g, ' ($1)');
  out = out.replace(/\(\s*:\s*/g, '(');
  out = out.replace(/:\s*\)/g, '');
  out = out.replace(/(^|[\u0600-\u06FF\s])\)\s*([A-Za-z][A-Za-z0-9\s&’'\-\/\.]*[A-Za-z0-9])(?!\))/g, '$1($2)');
  out = out.replace(/\(\s*([A-Za-z][A-Za-z0-9\s&’'\-\/\.]*[A-Za-z0-9])\s*\(/g, '($1)');

  // 3. تطبيع وتصحيح ترتيب الكلمات الإنجليزية المعكوسة في مسميات الأقسام المختلطة دون ترجمة قسرية
  const reversedEnglishFixes = [
    { pattern: /\(\s*\b(?:AREA\s+CASHIER|CASHIER\s+AREA|AREA\s+CASH|CASH\s+AREA)\b\s*\)|\b(?:AREA\s+CASHIER|CASHIER\s+AREA|AREA\s+CASH|CASH\s+AREA)\b/gi, replacement: '(Cash Area)' },
    { pattern: /\(\s*\b(?:SECTION\s+MEN['’]?S|MEN['’]?S\s+SECTION)\b\s*\)|\b(?:SECTION\s+MEN['’]?S|MEN['’]?S\s+SECTION)\b/gi, replacement: '(Men’s Section)' },
    { pattern: /\(\s*\b(?:SECTION\s+WOMEN['’]?S|WOMEN['’]?S\s+SECTION)\b\s*\)|\b(?:SECTION\s+WOMEN['’]?S|WOMEN['’]?S\s+SECTION)\b/gi, replacement: '(Women’s Section)' },
    { pattern: /\(\s*\b(?:SECTION\s+KIDS?|KIDS?\s+SECTION)\b\s*\)|\b(?:SECTION\s+KIDS?|KIDS?\s+SECTION)\b/gi, replacement: '(Kids Section)' },
    { pattern: /\(\s*\b(?:ENTRANCE\s+BRANCH|BRANCH\s+ENTRANCE)\b\s*\)|\b(?:ENTRANCE\s+BRANCH|BRANCH\s+ENTRANCE)\b/gi, replacement: '(Branch Entrance)' },
    { pattern: /\(\s*\b(?:ROOM\s+STOCK|STOCK\s+ROOM)\b\s*\)|\b(?:ROOM\s+STOCK|STOCK\s+ROOM)\b/gi, replacement: '(Stock Room)' },
    { pattern: /\(\s*\b(?:ROOMS?\s+FITTING|FITTING\s+ROOMS?)\b\s*\)|\b(?:ROOMS?\s+FITTING|FITTING\s+ROOMS?)\b/gi, replacement: '(Fitting Rooms)' },
    { pattern: /\(\s*\b(?:DISPLAY\s+FACADE|FACADE\s+DISPLAY)\b\s*\)|\b(?:DISPLAY\s+FACADE|FACADE\s+DISPLAY)\b/gi, replacement: '(Facade Display)' },
    { pattern: /\(\s*\b(?:DISPLAY\s+WINDOW|WINDOW\s+DISPLAY)\b\s*\)|\b(?:DISPLAY\s+WINDOW|WINDOW\s+DISPLAY)\b/gi, replacement: '(Window Display)' },
    { pattern: /\(\s*\b(?:SUNGLASSES\s*&\s*PERFUMES|PERFUMES\s*&\s*SUNGLASSES)\b\s*\)|\b(?:SUNGLASSES\s*&\s*PERFUMES|PERFUMES\s*&\s*SUNGLASSES)\b/gi, replacement: '(Perfumes & Sunglasses)' }
  ];
  reversedEnglishFixes.forEach(({ pattern, replacement }) => {
    out = out.replace(pattern, (match) => {
      if (/cashier\s+area/i.test(match)) return '(Cashier Area)';
      return replacement;
    });
  });

  // إزالة الأقواس المضاعفة والفراغات الداخلية وضمان مسافة فاصلة قبل وبعد القوس الإنجليزي وسط العربية
  out = out.replace(/\(\s*([^()]+?)\s*\)/g, '($1)');
  out = out.replace(/\(\(\s*([^()]+?)\s*\)\)/g, '($1)');
  out = out.replace(/([\u0600-\u06FF])(\([A-Za-z])/g, '$1 $2');
  out = out.replace(/([A-Za-z0-9]\))([\u0600-\u06FF])/g, '$1 $2');

  return out.replace(/\s{2,}/g, ' ').trim();
}

/**
 * عزل المقاطع الإنجليزية الكاملة والأقواس والتواريخ والنسب داخل عنصر واحد <bdi dir="ltr"> للعرض الآمن داخل سياق RTL
 * مع تعقيم HTML بالكامل لمنع XSS دون إفساد وسم العزل ثنائي الاتجاه ودون إدخال محارف LRI/PDI
 */
export function wrapEnglishBidiHtml(str) {
  if (!str || typeof str !== 'string') return '';
  const cleaned = fixBrokenBidiText(str).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]/g, '');

  // 1. وضع علامات عزل مؤقتة (Sentinels) على المقاطع اللاتينية والأقواس والتواريخ والنسب قبل تعقيم HTML
  let marked = cleaned.replace(/\(([A-Za-z0-9][A-Za-z0-9\s&’'\-\/\.\+:]*)\)/g, '\x01($1)\x02');

  const parts = marked.split(/(\x01[^\x02]*\x02)/g);
  marked = parts.map(part => {
    if (part.startsWith('\x01') && part.endsWith('\x02')) return part;
    return part.replace(
      /(^|[\s،:\(\[\-—؛])(\d{4}[-\/]\d{1,2}[-\/]\d{1,2}|\d{1,2}[-\/]\d{1,2}[-\/]\d{2,4}|\d+(?:\.\d+)?%|(?:[A-Za-z]{2,}|[A-Za-z]\d+[A-Za-z0-9]*|[A-Za-z](?:-[A-Za-z0-9]+)+)(?:[’'][A-Za-z]+)?(?:(?:\s+|\/|&|-)[A-Za-z0-9]+(?:[’'][A-Za-z]+)?)*)(?=[\s،:\.\)\]\-؛!؟]|$)/g,
      '$1\x01$2\x02'
    );
  }).join('');

  // 2. تعقيم النص بالكامل ثم تحويل علامات العزل إلى <bdi dir="ltr">
  return escapeHtml(marked)
    .replace(/\x01/g, '<bdi dir="ltr">')
    .replace(/\x02/g, '</bdi>');
}

/**
 * فحص ما إذا كان النص أو القسم يمثل رصداً سلبياً أو معياراً غير مكتمل/معلقاً
 */
export function isNegativeOrUnappliedFinding(text, section = null) {
  if (section) {
    const statuses = getSectionStatuses(section);
    const hasOnlyResolved = statuses.includes('resolved') && statuses.length === 1;
    // إذا كانت حالة القسم تتضمن متابعة للمتجر أو طلب صيانة/إدارة دون أن يكون مكتملاً 100%
    if (!hasOnlyResolved && (statuses.includes('store_followup') || statuses.includes('management_action'))) {
      return true;
    }
  }

  if (!text || typeof text !== 'string') return false;
  const str = text.toLowerCase();

  const negativeKeyPatterns = [
    /لم\s+يتم/i,
    /عدم\s+/i,
    /سوء\s+/i,
    /سواء\s+/i,
    /نقص(?:\s|$)/i,
    /عطل|عطال/i,
    /تلف/i,
    /تالف/i,
    /غياب/i,
    /لا\s+يوجد/i,
    /قصور/i,
    /تأخير/i,
    /فوضى/i,
    /إهمال/i,
    /غير\s+مطابق/i,
    /غير\s+مطبق/i,
    /غير\s+جاهز/i,
    /غير\s+مكتمل/i,
    /معالجة\s+جزئية/i,
    /متابعة\s+طلب/i,
    /العمل\s+على\s+إزالة/i,
    /تعديل\s+التسعير/i,
    /بحاجة\s+(?:إلى\s+)?(?:صيانة|تعديل|إصلاح|تغيير|استكمال)/i,
    /بانتظار/i,
    /ملاحظة\s+حرجة/i,
    /(?:مع\s+(?:بقاء|وجود)\s+(?:نقص|عطل|تلف|قصور|ملاحظة))/i,
    /(?:^|\s)(?:يحتاج|تحتاج|يتطلب|تتطلب)\s+(?:إلى\s+)?(?:صيانة|تعديل|إصلاح|تغيير|استكمال|ترتيب|معالجة)/i,
    /(?:^|\s)(?:مكسور|مفقود|معطل)(?:\s|$)/i
  ];

  return negativeKeyPatterns.some(pattern => pattern.test(str));
}

const ACHIEVEMENT_VERB_REGEX = /(تم[ت]?\s+(?:إنجاز|انجاز|تنفيذ|تطبيق|ترتيب|تنظيم|تنسيق|ضبط|توحيد|تحديث|تبديل|تجهيز|المعالجة)|إحلال|تطوير|تنسيق|إعادة\s+(?:تخطيط|ترتيب|تنسيق|توزيع|توجيه)|نقل|تهيئة|تحرير(?:\s+مسارات)?|ترتيب|تنظيم|ضبط|توحيد|تحسين|إبراز|تثبيت|توزيع|فرز|معالجة\s+تامة|تجهيز|تبديل|تنظيف|تلميع|كوي|كي|استبدال)/i;
const PENDING_DIRECTIVE_REGEX = /(متابعة\s+طلب|العمل\s+على\s+إزالة|تعديل\s+التسعير|تكليف|مطلوب|يرجى|يجب|توفير|رفع\s+طلب|صيانة|إصلاح|استكمال\s+النواقص|تغيير\s+الإضاءة|بانتظار|مع\s+بقاء|مع\s+وجود)/i;

/**
 * المحلل الدلالي الموحد للأقسام (Smart Semantic Engine)
 * يفصل القسم إلى:
 * 1) executedAchievements: الإنجازات والتطويرات الميدانية المنفذة فعلياً
 * 2) pendingDirectives: التكليفات المعلقة والقصور التشغيلي والمعايير غير المطبقة
 * مع منع تسمية أي بند سلبي بعبارة "معيار مؤكد" أو "تم إنجاز" (Antonym Blocker).
 */
export function analyzeSectionSemantics(section, idx = 0) {
  const cleanTitle = fixBrokenBidiText(sanitizeSectionTitle(section?.title || section?.name || '', idx));
  const statuses = getSectionStatuses(section);
  const isFollowup = statuses.includes('store_followup');
  const isAction = statuses.includes('management_action');
  const isOnlyResolved = statuses.includes('resolved') && statuses.length === 1;

  const rawNotes = (section?.notes || section?.note || section?.justification || '').trim();
  const correctedNotes = fixBrokenBidiText(
    typeof autocorrectVmText === 'function' ? autocorrectVmText(rawNotes) : rawNotes
  );
  const rawActionNotes = (section?.actionNotes || section?.actionRequired || '').trim();
  const correctedActionNotes = fixBrokenBidiText(
    typeof autocorrectVmText === 'function' ? autocorrectVmText(rawActionNotes) : rawActionNotes
  );

  const checklist = Array.isArray(section?.checklist) ? section.checklist : [];
  const tags = Array.isArray(section?.tags) ? section.tags : [];

  const executedAchievements = [];
  const pendingDirectives = [];

  const stripLegacyPrefixes = (clause) => {
    return fixBrokenBidiText(
      clause
        .replace(/^[\s•\-\*✓▪✔⚠️🚨\d\.\)\-–—]+/, '')
        .replace(/^(معيار\s+مؤكد|ملاحظة\s+غير\s+مطابقة|عدم\s+التزام\s+بـ)\s*[:\-\s]*/i, '')
        .replace(/^تم\s+إنجاز\s+التطوير\s+الميداني\s*—\s*/i, '')
        .replace(/^رصد\s+(?:ملحوظة|قصور)\s+تتطلب\s+المعالجة\s*—\s*/i, '')
        .trim()
    );
  };

  // تفكيك الملاحظات إلى عبارات مستقلة للفرز الدلالي الدقيق
  const splitNoteClauses = (txt) => {
    if (!txt) return [];
    const lines = txt.split(/\n+|\||؛/).map(l => l.trim()).filter(Boolean);
    const clauses = [];
    lines.forEach(line => {
      // تقسيم الجمل المفصولة بنقطة ومسافة أو بفاصلة عند تداخل إنجاز وتكليف أو استدراك سلبي
      const subParts = line
        .split(/\.\s+(?=[\u0600-\u06FFA-Za-z])/)
        .flatMap(p => {
          const cleanP = p.trim();
          const splitPattern = /،\s*(?=(?:مع\s+بقاء|مع\s+وجود|مع\s+ضرورة|مع\s+ملاحظة|إلا\s+أن|غير\s+أن|لكن|ولكن|متابعة\s+طلب|العمل\s+على|تعديل\s+التسعير|يرجى|مطلوب|لم\s+يتم|عدم\s+|سوء\s+|سواء\s+|نقص(?:\s|$)|عطل|عطال|تلف|تالف|غياب|قصور|لا\s+يوجد|بحاجة|بانتظار))/i;
          if (cleanP.includes('،') && splitPattern.test(cleanP)) {
            return cleanP.split(splitPattern);
          }
          return [cleanP];
        })
        .map(stripLegacyPrefixes)
        .filter(c => c.length > 2);
      clauses.push(...subParts);
    });
    return clauses;
  };

  const noteClauses = splitNoteClauses(correctedNotes);
  const isGenericBoilerplate = !correctedNotes ||
    correctedNotes.includes('تم التنفيذ والتعديل الميداني وفق المعايير المعتمدة بدليل العرض والتنسيق التجاري') ||
    correctedNotes.includes('التأكد من سلامة وتناسق واجهات العرض وتركيز الإضاءة وزوايا التوجيه');

  let hasPositiveNoteClause = false;
  if (!isGenericBoilerplate) {
    noteClauses.forEach(clause => {
      if (!clause || /معالجة\s+كاملة|100%/.test(clause)) return;
      const isNeg = isNegativeOrUnappliedFinding(clause, null);
      const isPendingDir = PENDING_DIRECTIVE_REGEX.test(clause);
      const hasAchVerb = ACHIEVEMENT_VERB_REGEX.test(clause);

      if (isNeg || (isPendingDir && !hasAchVerb)) {
        pendingDirectives.push(clause);
      } else if (isPendingDir && hasAchVerb) {
        if (/^(متابعة|العمل\s+على|تعديل\s+التسعير|مطلوب|يرجى|تكليف|مع\s+بقاء|مع\s+وجود)/.test(clause)) {
          pendingDirectives.push(clause);
        } else {
          hasPositiveNoteClause = true;
          executedAchievements.push(clause);
        }
      } else if (hasAchVerb || isOnlyResolved) {
        hasPositiveNoteClause = true;
        executedAchievements.push(clause);
      } else {
        pendingDirectives.push(clause);
      }
    });
  }

  // معالجة actionNotes / actionRequired إن وُجدت
  if (correctedActionNotes) {
    splitNoteClauses(correctedActionNotes).forEach(clause => {
      if (clause && !pendingDirectives.includes(clause)) {
        pendingDirectives.unshift(clause);
      }
    });
  }

  // فحص بنود الـ Checklist مع التمييز بين وصف المعيار ودليل التنفيذ الفعلي (Antonym Blocker)
  const hasPhotos = Boolean(section?.beforeImg || section?.afterImg);
  const resolvedSubsRaw = getSectionSubOptions(section, 'resolved');
  const rawResolvedSubs = resolvedSubsRaw.filter(
    s => s && s !== 'معالجة كاملة 100%' && s !== 'معالجة كاملة' && !s.includes('100%')
  );
  const canConfirmNonNegativeChecklist =
    (statuses.includes('resolved') && pendingDirectives.length === 0 && (isOnlyResolved || hasPositiveNoteClause || hasPhotos || rawResolvedSubs.length > 0));

  checklist.forEach(rawItem => {
    const item = stripLegacyPrefixes(typeof autocorrectVmText === 'function' ? autocorrectVmText(rawItem) : rawItem);
    if (!item || /معالجة\s+كاملة|100%/.test(item)) return;
    if (isNegativeOrUnappliedFinding(item, null)) {
      pendingDirectives.push(formatNegativeChecklistLabel(item));
    } else if (
      executedAchievements.length === 0 &&
      (canConfirmNonNegativeChecklist || /^(?:تم|تمت|أُنجز)\s+/i.test(item))
    ) {
      executedAchievements.push(item);
    }
  });

  // استخدام الخيارات الفرعية لحالتي المتابعة والصيانة
  const followupSubs = getSectionSubOptions(section, 'store_followup').map(fixBrokenBidiText).filter(Boolean);
  const mgmtSubs = getSectionSubOptions(section, 'management_action').map(fixBrokenBidiText).filter(Boolean);

  if (isFollowup) {
    followupSubs.forEach(sub => {
      if (!pendingDirectives.some(d => d.includes(sub))) {
        pendingDirectives.push(sub);
      }
    });
  }
  if (isAction) {
    mgmtSubs.forEach(sub => {
      if (!pendingDirectives.some(d => d.includes(sub))) {
        pendingDirectives.push(sub);
      }
    });
  }

  if (statuses.includes('resolved') && rawResolvedSubs.length > 0 && executedAchievements.length === 0) {
    rawResolvedSubs.forEach(sub => {
      const cleanSub = fixBrokenBidiText(sub);
      if (cleanSub && !isNegativeOrUnappliedFinding(cleanSub, null) && !executedAchievements.includes(cleanSub)) {
        executedAchievements.push(cleanSub);
      }
    });
  }

  // استكمال احتياطي من الوسوم الموثقة فقط إذا كانت الحالة تتضمن المنجز ولا توجد بنود قصور سلبية
  const positiveTags = tags.map(t => fixBrokenBidiText(String(t || ''))).filter(t => t && !isNegativeOrUnappliedFinding(t, null));
  if (executedAchievements.length === 0 && pendingDirectives.length === 0 && statuses.includes('resolved') && positiveTags.length > 0) {
    executedAchievements.push(positiveTags.slice(0, 3).join('، '));
  }

  if ((isFollowup || isAction) && pendingDirectives.length === 0) {
    pendingDirectives.push(
      isAction ? 'طلب صيانة ومعالجة تشغيلية فورية بالقسم' : 'متابعة المعايير اليومية والتشغيلية بالقسم'
    );
  }

  // إزالة التكرار المعياري والتطابق الجزئي ومنع التناقض بين الإنجازات والبنود المعلقة
  const normalizePhraseForDedup = (s) => s
    .replace(/^(?:عدم\s+التزام\s+بـ|ملاحظة\s+غير\s+مطابقة|رصد\s+قصور\s+(?:يتطلب|تتطلب)\s+المعالجة\s*—|تمت\s+معالجة\s+وإنهاء\s+ملاحظة)\s*[:\-\s]*/i, '')
    .replace(/[•\.\،,:\-\s]+/g, ' ')
    .trim()
    .toLowerCase();

  const dedup = (arr) => {
    const result = [];
    const resultNorms = [];
    arr.forEach(raw => {
      const cleaned = raw.replace(/[.\s]+$/, '').trim();
      if (!cleaned) return;
      const norm = normalizePhraseForDedup(cleaned);
      if (!norm) return;

      const isPrefixedDuplicate = /^(?:عدم\s+التزام\s+بـ|ملاحظة\s+غير\s+مطابقة)\s*:/i.test(cleaned);
      let shouldSkip = false;
      for (let i = 0; i < resultNorms.length; i++) {
        const existingNorm = resultNorms[i];
        if (existingNorm === norm || existingNorm.includes(norm)) {
          shouldSkip = true;
          break;
        }
        if (norm.includes(existingNorm)) {
          if (isPrefixedDuplicate) {
            shouldSkip = true;
            break;
          }
          result[i] = cleaned;
          resultNorms[i] = norm;
          shouldSkip = true;
          break;
        }
      }
      if (!shouldSkip) {
        result.push(cleaned);
        resultNorms.push(norm);
      }
    });
    return result;
  };

  const finalPending = dedup(pendingDirectives);
  const pendingNormSet = finalPending.map(normalizePhraseForDedup);
  const finalAchievements = dedup(executedAchievements).filter(ach => {
    if (isNegativeOrUnappliedFinding(ach, null)) return false;
    const normAch = normalizePhraseForDedup(ach);
    return !pendingNormSet.some(pn => pn && (pn === normAch || pn.includes(normAch) || normAch.includes(pn)));
  });

  let nature = 'achievement';
  if (finalAchievements.length > 0 && (finalPending.length > 0 || isFollowup || isAction)) {
    nature = 'dual';
  } else if (finalPending.length > 0 || isFollowup || isAction) {
    nature = 'negative';
  }

  const primaryAchievement = finalAchievements.length > 0
    ? finalAchievements.slice(0, 2).join('، ')
    : (nature === 'achievement' && positiveTags.length > 0 ? positiveTags.slice(0, 3).join('، ') : '');

  const primaryPending = finalPending.length > 0
    ? finalPending.slice(0, 2).join(' • ')
    : '';

  const fullAchievementsText = finalAchievements.length > 0
    ? finalAchievements.join(' • ')
    : (nature === 'achievement' && positiveTags.length > 0 ? positiveTags.join(' • ') : '');

  const fullPendingText = finalPending.length > 0
    ? finalPending.join(' • ')
    : '';

  const assignee = (section?.actionAssignee && section.actionAssignee.trim())
    ? section.actionAssignee.trim()
    : (isAction ? 'إدارة الصيانة / الإدارة العليا' : 'إدارة المعرض');
  const dueDate = (section?.actionDueDate && section.actionDueDate.trim())
    ? section.actionDueDate.trim()
    : ((isFollowup || isAction) ? 'خلال أسبوع' : '');

  return {
    nature,
    cleanTitle,
    executedAchievements: finalAchievements,
    pendingDirectives: finalPending,
    primaryAchievement,
    primaryPending,
    fullAchievementsText,
    fullPendingText,
    resolvedSubs: rawResolvedSubs,
    followupSubs,
    mgmtSubs,
    tags,
    assignee,
    dueDate,
    isOnlyResolved,
    isFollowup,
    isAction
  };
}

/**
 * صياغة إنجاز أو رصد الـ VM الميداني بمرشح النوايا الذكي (Context-Aware Intent Filter)
 * - يفرز نية التطوير الميداني المنفذ: "تم إنجاز التطوير الميداني — [الإجراء الميداني]"
 * - يفرز نية القصور والبنود غير المطبقة: "رصد قصور يتطلب المعالجة — [توصيف القصور]"
 */
export function formatArabicVmAction(actionSnippet, section = null) {
  if (!actionSnippet || typeof actionSnippet !== 'string') {
    return '';
  }

  // 1. تطبيق التدقيق اللغوي التلقائي وتصحيح الأخطاء الشائعة
  let text = (typeof autocorrectVmText === 'function')
    ? autocorrectVmText(actionSnippet)
    : actionSnippet;
  text = fixBrokenBidiText(text);

  text = text
    .replace(/^[\[\(\s]+|[\]\)\s]+$/g, '')
    .replace(/^إنجاز التعديل الميداني الفوري\s*[:\-\s]*/g, '')
    .replace(/^التعديل الميداني الفوري\s*[:\-\s]*/g, '')
    .replace(/\s*واعتماد التنسيق النهائي للموقع(\s*بصورة معتمدة)?\s*\.?/g, '')
    .replace(/\s*واعتماد التنسيق\s*\.?$/g, '')
    .replace(/[:\.\s]+$/g, '')
    .trim();

  if (!text) {
    return '';
  }

  // 2. مرشح النوايا الذكي (Context-Aware Intent Filter)
  const hasNegativeFinding = isNegativeOrUnappliedFinding(text, null);
  const isSectionUnresolved = section && isNegativeOrUnappliedFinding(null, section);

  // أ. مسار رصد القصور الذي يتطلب المعالجة (Negative / Unapplied Finding Intent)
  if (hasNegativeFinding || (isSectionUnresolved && (/^(عدم|لم|سوء|سواء|نقص|عطل|عطال|تلف|تالف|غياب|غير|قصور|ملاحظة)/.test(text)))) {
    text = text.replace(/^تم[ت]?\s+(إنجاز\s+التطوير\s+الميداني\s*—\s*|إنجاز|انجاز|تنفيذ|تطبيق)\s+/, '');
    text = text.replace(/^تم[ت]?\s+/, '');
    text = text.replace(/^رصد\s+(?:ملحوظة|قصور)\s+تتطلب\s+(?:المعالجة|المتابعة)\s*—\s*/, '');
    text = text.replace(/^رصد\s+قصور\s+يتطلب\s+المعالجة\s*—\s*/, '');
    text = text.replace(/^(?:ملاحظة\s+غير\s+مطابقة|عدم\s+التزام\s+بـ)\s*[:\-\s]*/, '');

    if (/^لم\s+يتم\s+تطبيق\s+/.test(text)) {
      return 'رصد قصور يتطلب المعالجة — عدم تطبيق ' + text.replace(/^لم\s+يتم\s+تطبيق\s+/, '');
    }
    if (/^لم\s+يتم\s+/.test(text)) {
      return 'رصد قصور يتطلب المعالجة — عدم ' + text.replace(/^لم\s+يتم\s+/, '');
    }
    if (/^(عدم|سوء|نقص|غياب)\s+/.test(text)) {
      return 'رصد قصور يتطلب المعالجة — ' + text;
    }
    if (/^(عطل|عطال)\s+/.test(text)) {
      return 'رصد قصور يتطلب المعالجة — عطل في ' + text.replace(/^(عطل|عطال)\s+(في\s+)?/, '');
    }
    if (/^تلف\s+/.test(text) || /^تالف/.test(text)) {
      return 'رصد قصور يتطلب المعالجة — تلفيات في ' + text.replace(/^(تلفيات|تلف|تالف)\s+(في\s+)?/, '');
    }
    if (/^غير\s+/.test(text)) {
      return 'رصد قصور يتطلب المعالجة — حالة ' + text;
    }
    if (/^قصور\s+/.test(text)) {
      return 'رصد قصور يتطلب المعالجة — قصور في ' + text.replace(/^قصور\s+(في\s+)?/, '');
    }

    return 'رصد قصور يتطلب المعالجة — ' + text;
  }

  // ب. مسار إنجاز التطوير الميداني (Major Executed Improvement Intent)
  text = text.replace(/^تم[ت]?\s+(إنجاز\s+التطوير\s+الميداني\s*—\s*|إنجاز|انجاز|تنفيذ)\s+/, '');
  text = text.replace(/^تم[ت]?\s+/, '');
  text = text.replace(/^رصد\s+(?:ملحوظة|قصور)\s+(?:تتطلب|يتطلب)\s+(?:المعالجة|المتابعة)\s*—\s*/, '');

  if (/^سلامة\s+ونظافة\s+المانيكان/.test(text)) {
    return 'تم إنجاز التطوير الميداني — ضبط ونظافة المانيكانات والتأكد من استقامة الوقفة والتثبيت';
  }
  if (/^نظافة\s+وضبط\s+المانيكان/.test(text)) {
    return 'تم إنجاز التطوير الميداني — ضبط ونظافة المانيكانات وضبط زوايا التثبيت';
  }
  if (/^(إحلال|تحرير|تطوير|نقل|توحيد|إعادة|تنسيق|ترتيب|ضبط|مراجعة|تطبيق|معالجة|تعديل|تحسين|إبراز|تجديد|توزيع)\s+و/.test(text)) {
    return 'تم إنجاز التطوير الميداني — ' + text;
  }
  if (/^إحلال\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — إحلال وتنسيق ' + text.replace(/^إحلال\s+/, '');
  }
  if (/^تحرير\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — تحرير مسارات الحركة وانسيابية ' + text.replace(/^تحرير\s+(مسارات\s+|مسار\s+)?/, '');
  }
  if (/^تطوير\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — تطوير وتحديث ' + text.replace(/^تطوير\s+/, '');
  }
  if (/^نقل\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — نقل وإعادة تهيئة ' + text.replace(/^نقل\s+/, '');
  }
  if (/^توحيد\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — توحيد فئات وعرض ' + text.replace(/^توحيد\s+/, '');
  }
  if (/^إعادة\s+تنسيق\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — إعادة تنسيق وترتيب ' + text.replace(/^إعادة\s+تنسيق\s+/, '');
  }
  if (/^إعادة\s+ترتيب\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — إعادة ترتيب وتنسيق ' + text.replace(/^إعادة\s+ترتيب\s+/, '');
  }
  if (/^إعادة\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — ' + text;
  }
  if (/^تنسيق\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — إعادة تنسيق وترتيب ' + text.replace(/^تنسيق\s+/, '');
  }
  if (/^ترتيب\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — ترتيب وتنسيق ' + text.replace(/^ترتيب\s+/, '');
  }
  if (/^ضبط\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — ضبط وتحسين ' + text.replace(/^ضبط\s+/, '');
  }
  if (/^مراجعة\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — مراجعة وضبط ' + text.replace(/^مراجعة\s+/, '');
  }
  if (/^تطبيق\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — تطبيق ' + text.replace(/^تطبيق\s+/, '');
  }
  if (/^معالجة\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — معالجة وضبط ' + text.replace(/^معالجة\s+/, '');
  }
  if (/^تعديل\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — تعديل وتنسيق ' + text.replace(/^تعديل\s+/, '');
  }
  if (/^تحسين\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — تحسين وتطوير ' + text.replace(/^تحسين\s+/, '');
  }
  if (/^إبراز\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — إبراز وتنسيق ' + text.replace(/^إبراز\s+/, '');
  }
  if (/^تجديد\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — تجديد وترتيب ' + text.replace(/^تجديد\s+/, '');
  }
  if (/^توزيع\s+/.test(text)) {
    return 'تم إنجاز التطوير الميداني — توزيع وتنظيم ' + text.replace(/^توزيع\s+/, '');
  }

  if (isSectionUnresolved) {
    return 'رصد قصور يتطلب المعالجة — ' + text;
  }

  return 'تم إنجاز التطوير الميداني — ' + text;
}

/**
 * دالة تطهير وتوحيد عناوين الأقسام وإزالة الشوائب المعكوسة الناتجة عن اتجاهات RTL
 * وتحويل المصطلحات الإنجليزية الشائعة لصيغ عربية أنيقة مع وضع الاسم الإنجليزي بين قوسين
 */
export function sanitizeSectionTitle(rawTitle, idx = 0) {
  if (!rawTitle || typeof rawTitle !== 'string') {
    return `القسم ${idx + 1}`;
  }

  let title = fixBrokenBidiText(rawTitle.trim());

  // 1. إزالة المقاطع المكسورة والبادئات المشوهة المعكوسة من نصوص RTL
  title = title
    .replace(/^(لقن\s*مت|مت|لقسم|تم\s*نقل|تم)\s*[:\-\s]*/i, '')
    .replace(/^[:\.\-\s]+|[:\.\-\s]+$/g, '')
    .trim();

  // 2. إزالة الأقواس المربعة والبادئات المتكررة
  title = title.replace(/^\[\s*([^\]]+?)\s*\]$/, '$1').trim();
  title = title.replace(/^(قسم\s+)+/i, 'قسم ').trim();
  title = title.replace(/^(SECTION\s+)+/i, 'SECTION ').trim();

  // 3. تطبيع العناوين الإنجليزية الشائعة وتحويلها لصيغة عربية أنيقة مع وضع الاسم الإنجليزي بين قوسين
  const englishSectionMap = [
    { pattern: /^(branch\s+entrance|entrance|main\s+entrance)$/i, arabic: 'مدخل المعرض (Branch Entrance)' },
    { pattern: /^(section\s+men[’']?s|men[’']?s\s+section|men[’']?s|men)$/i, arabic: 'قسم الملابس الرجالية (Men’s Section)' },
    { pattern: /^(section\s+women[’']?s|women[’']?s\s+section|women[’']?s|women)$/i, arabic: 'قسم الملابس النسائية (Women’s Section)' },
    { pattern: /^(section\s+kids?|kids?\s+section|kids?|children)$/i, arabic: 'قسم الأطفال (Kids Section)' },
    { pattern: /^(footwear|shoes\s+section|shoes)$/i, arabic: 'قسم الأحذية (Footwear)' },
    { pattern: /^(perfumes?|fragrances?|perfumes?\s*&\s*sunglasses)$/i, arabic: 'قسم العطور والنظارات (Perfumes & Sunglasses)' },
    { pattern: /^(accessories|accessory)$/i, arabic: 'قسم الإكسسوارات (Accessories)' },
    { pattern: /^(headgear|ghutra|shemagh)$/i, arabic: 'قسم الأشمغة والغتر (Shemagh & Ghutra)' },
    { pattern: /^(cashier\s+area|cashier|pos)$/i, arabic: 'منطقة المحاسبة والكاشير (Cashier Area)' },
    { pattern: /^(window\s+display|display\s+window|facade)$/i, arabic: 'واجهة المعرض الرئيسية (Facade Display)' },
    { pattern: /^(fitting\s+rooms?|fitting\s+room)$/i, arabic: 'غرف القياس (Fitting Rooms)' },
    { pattern: /^(warehouse|stock\s*room|backstore)$/i, arabic: 'المستودع والمخزن (Stock Room)' },
  ];

  for (const item of englishSectionMap) {
    if (item.pattern.test(title)) {
      return item.arabic;
    }
  }

  // 4. إذا كان الاسم يحتوي على "SECTION Foo"
  if (/^SECTION\s+/i.test(title)) {
    const term = title.replace(/^SECTION\s+/i, '').trim();
    for (const item of englishSectionMap) {
      if (item.pattern.test(term)) {
        return item.arabic;
      }
    }
    return `قسم ${term} (${term})`;
  }

  // 5. إذا كان الاسم نقيًا وإنجليزيًا بالكامل (أحرف لاتينية فقط)
  if (/^[a-zA-Z0-9\s’'\-&]+$/.test(title) && title.length > 2) {
    return `قسم ${title} (${title})`;
  }

  // 6. تنظيف أي أقواس مكسورة أو زيادات
  title = fixBrokenBidiText(title.replace(/[:\.\s]+$/, '').trim());

  return title || `القسم ${idx + 1}`;
}

/**
 * دالة مساعدة لتنقية نصوص نقاط الملخص من أي عبارات نمطية وأقواس أو فواصل زائدة
 */
export function cleanSummaryPointText(line) {
  if (!line || typeof line !== 'string') return '';
  let str = (typeof autocorrectVmText === 'function') ? autocorrectVmText(line) : line;
  str = fixBrokenBidiText(str);
  str = str.replace(/^[\s•\-\*✓▪\d\.\)\-–—\s]+/, '').trim();

  // تنظيف البادئات المعكوسة أو المكسورة
  str = str.replace(/^(لقن\s*مت|مت|لقسم)\s*:\s*/i, '');
  str = str.replace(/^:+[\s\-]*/, '');

  // 1. تنظيف وإزالة عبارة "(معالجة كاملة 100%)" و "(معالجة كاملة)" وكافة لواحقها من الملخص
  str = str.replace(/\s*\(\s*معالجة كاملة(\s*100%?)?\s*\)/g, '');
  str = str.replace(/\s*معالجة كاملة\s*\(?100%?\)?/g, '');
  str = str.replace(/\(\s*([^\)]*?)\s*\(\s*([^)]*?)\s*\)\s*([^\)]*?)\)/g, '($1 $2 $3)');
  str = str.replace(/\(\s*([^()]*?)\s*\(\s*(\d+%?)\s*\)\s*([^()]*?)\)/g, '($1 $2 $3)');

  // 2. إزالة العبارات التكرارية والنمطية مثل "إنجاز التعديل الميداني الفوري" و"استكمال متطلبات"
  str = str.replace(/إنجاز التعديل الميداني الفوري\s*[:\-\s]*/g, '');
  str = str.replace(/التعديل الميداني الفوري\s*[:\-\s]*/g, '');
  str = str.replace(/\s*واعتماد التنسيق النهائي للموقع(\s*بصورة معتمدة)?\s*\.?/g, '');
  str = str.replace(/\s*واعتماد التنسيق\s*\.?$/g, '');
  str = str.replace(/استكمال\s+متطلبات\s*/g, '');

  // 3. إزالة الأقواس المربعة حول اسم القسم في البداية وتنظيف النقطتين والرموز
  str = str.replace(/^\[\s*([^\]:]+?)\s*[:\s]*\]\s*[:\s]*/, '$1: ');
  str = str.replace(/^\[\s*([^\]]+?)\s*\]\s*[:\s]*/, '$1: ');
  str = str.replace(/^([^:]+?)\s*[:\.]+\s*:\s*/, '$1: ');
  str = str.replace(/:\s*\./g, ':');

  // 4. إزالة تكرار النقطتين أو النقاط أو الفواصل الزائدة مع الحفاظ على فاصل الأنبوب |
  str = str.replace(/:\s*:\s*/g, ': ');
  str = str.replace(/\.{2,}/g, '.');
  str = str.replace(/\s*\|\s*/g, ' | ');
  str = str.replace(/\s+/g, ' ');

  // 5. ضبط النقطة الختامية
  str = str.replace(/\s*\.\s*$/, '').trim();
  if (str) {
    str = str + '.';
  }

  return str;
}

/**
 * دالة لتنسيق نقطة الملخص كعنصر HTML يبرز اسم القسم والتكليفات الموجهة للفرع/الصيانة
 * مع دعم التنسيق ثنائي الطبيعة (Inline Pipe |) وعزل الاتجاه ثنائي اللغة (<bdi>)
 */
export function formatSummaryPointHtml(point) {
  const cleaned = cleanSummaryPointText(point);

  let colonIdx = -1;
  const matchAction = cleaned.match(/:\s*(تم إنجاز التطوير الميداني|رصد قصور يتطلب المعالجة|رصد ملحوظة تتطلب المعالجة|تم إنجاز|رصد قصور|رصد ملحوظة|إعادة|تنسيق|ترتيب|ضبط|مراجعة|تطبيق|إحلال|تحرير|تطوير|نقل|توحيد|تكليف|طلب)/);
  if (matchAction && matchAction.index !== undefined) {
    colonIdx = matchAction.index;
  } else {
    colonIdx = cleaned.indexOf(':');
  }
  
  let titleHtml = '';
  let body = cleaned;

  if (colonIdx > 0 && colonIdx < 90) {
    let rawTitle = cleaned.substring(0, colonIdx).trim();
    let title = sanitizeSectionTitle(rawTitle);
    title = title.replace(/[:\.\s]+$/, '');
    titleHtml = `<bdi class="font-black text-slate-950">${wrapEnglishBidiHtml(title)}:</bdi>&lrm; `;
    body = cleaned.substring(colonIdx + 1).trim();
  }

  // تقسيم الأجزاء المفصولة بـ | لعرض كل جزء بنظافة وتنسيق كبسولة مستقل
  const segments = body.split(/\s*\|\s*/).filter(Boolean);
  const formattedSegments = segments.map((seg, segIdx) => {
    let part = wrapEnglishBidiHtml(seg);

    // 1. شارة إنجاز التطوير الميداني (Emerald Pill)
    if (part.includes('تم إنجاز التطوير الميداني — ')) {
      part = part.replace(
        'تم إنجاز التطوير الميداني — ',
        '<span class="inline-flex items-center gap-1 text-emerald-800 bg-emerald-50 border border-emerald-200/90 px-1.5 py-0.5 rounded text-[0.86em] font-bold ml-1 align-baseline"><span class="inline-block w-1.5 h-1.5 rounded-full bg-emerald-600 shrink-0"></span><span>تم إنجاز التطوير الميداني</span></span> '
      );
    }

    // 2. شارة رصد القصور الذي يتطلب المعالجة (Rose Pill)
    if (part.includes('رصد قصور يتطلب المعالجة — ')) {
      part = part.replace(
        'رصد قصور يتطلب المعالجة — ',
        '<span class="inline-flex items-center gap-1 text-rose-800 bg-rose-50 border border-rose-200/90 px-1.5 py-0.5 rounded text-[0.86em] font-bold ml-1 align-baseline"><span class="inline-block w-1.5 h-1.5 rounded-full bg-rose-600 shrink-0"></span><span>رصد قصور يتطلب المعالجة</span></span> '
      );
    }
    if (part.includes('رصد ملحوظة تتطلب المعالجة — ')) {
      part = part.replace(
        'رصد ملحوظة تتطلب المعالجة — ',
        '<span class="inline-flex items-center gap-1 text-rose-800 bg-rose-50 border border-rose-200/90 px-1.5 py-0.5 rounded text-[0.86em] font-bold ml-1 align-baseline"><span class="inline-block w-1.5 h-1.5 rounded-full bg-rose-600 shrink-0"></span><span>رصد قصور يتطلب المعالجة</span></span> '
      );
    }

    // 3. شارة تكليف المتابعة / التكليف العاجل / طلب الصيانة بعد فاصل |
    if (/^تكليف متابعة/.test(seg.trim())) {
      const colonPos = part.indexOf(':');
      if (colonPos > 0) {
        const pillLabel = part.substring(0, colonPos).trim();
        const pillBody = part.substring(colonPos + 1).trim();
        part = `<span class="inline-flex items-center gap-1 text-amber-900 bg-amber-50 border border-amber-300/90 px-1.5 py-0.5 rounded text-[0.86em] font-bold ml-1 align-baseline"><span class="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"></span><span>${pillLabel}</span></span> <span class="text-amber-950 font-semibold">${pillBody}</span>`;
      } else {
        part = `<span class="inline-flex items-center gap-1 text-amber-900 bg-amber-50 border border-amber-300/90 px-1.5 py-0.5 rounded text-[0.86em] font-bold align-baseline"><span class="inline-block w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0"></span><span>${part}</span></span>`;
      }
    } else if (/^(تكليف عاجل|طلب صيانة)/.test(seg.trim())) {
      const colonPos = part.indexOf(':');
      if (colonPos > 0) {
        const pillLabel = part.substring(0, colonPos).trim();
        const pillBody = part.substring(colonPos + 1).trim();
        part = `<span class="inline-flex items-center gap-1 text-rose-900 bg-rose-50 border border-rose-300/90 px-1.5 py-0.5 rounded text-[0.86em] font-bold ml-1 align-baseline"><span class="inline-block w-1.5 h-1.5 rounded-full bg-rose-600 shrink-0"></span><span>${pillLabel}</span></span> <span class="text-rose-950 font-semibold">${pillBody}</span>`;
      } else {
        part = `<span class="inline-flex items-center gap-1 text-rose-900 bg-rose-50 border border-rose-300/90 px-1.5 py-0.5 rounded text-[0.86em] font-bold align-baseline"><span class="inline-block w-1.5 h-1.5 rounded-full bg-rose-600 shrink-0"></span><span>${part}</span></span>`;
      }
    }

    // توافق خلفي مع الصيغة القديمة داخل نفس المقطع إن وجدت
    part = part.replace(/—\s*\[(تكليف متابعة[^\]]+)\]/g, (match, content) => {
      return `<span class="inline-flex items-center gap-1 text-amber-900 bg-amber-50 border border-amber-300/80 px-1.5 py-0.5 rounded text-[0.86em] font-bold mx-1 align-baseline">${content}</span>`;
    });
    part = part.replace(/—\s*\[(طلب صيانة[^\]]+)\]/g, (match, content) => {
      return `<span class="inline-flex items-center gap-1 text-rose-900 bg-rose-50 border border-rose-300/80 px-1.5 py-0.5 rounded text-[0.86em] font-bold mx-1 align-baseline">${content}</span>`;
    });

    return part;
  });

  const joinedBody = formattedSegments.join(' <span class="mx-1.5 text-slate-400 font-black select-none">|</span> ');
  return `${titleHtml}<span class="font-medium text-slate-800">${joinedBody}</span>`;
}

/**
 * دالة ذكية لتجميع ملخص إنجازات وتعديلات الزيارة الميدانية تلقائياً من أقسام الجولة الموثقة
 * تعتمد على المحلل الدلالي analyzeSectionSemantics لفصل الأقسام ثنائية الطبيعة (Dual-Nature)
 * ومنع خلط الإنجازات المنفذة مع التكليفات المعلقة أو القصورات التشغيلية.
 */
export function aggregateVisitAchievements(audit = null) {
  const activeAudit = audit || currentAudit;
  const sections = (activeAudit && Array.isArray(activeAudit.sections)) ? activeAudit.sections : [];

  if (sections.length === 0) {
    return [];
  }

  const points = [];
  const seenGenericDirectives = new Set();
  const genericDirectivePatterns = [
    'استكمال الجاهزية والنواقص',
    'المحافظة على الشكل العام',
    'الالتزام بالمعايير اليومية',
    'متابعة المعايير والتوجيهات',
    'متابعة الصيانة والتوريد'
  ];

  sections.forEach((sec, idx) => {
    const sem = analyzeSectionSemantics(sec, idx);
    const dueClause = sem.dueDate ? ` (الموعد: ${sem.dueDate})` : '';

    if (sem.nature === 'achievement') {
      // قاعدة أ: قسم إنجاز صرف بناءً على البيانات الموثقة فقط
      let achBody = sem.primaryAchievement ? formatArabicVmAction(sem.primaryAchievement, null) : '';
      if (!achBody && sem.resolvedSubs.length > 0 && sem.isOnlyResolved) {
        achBody = `تم التوثيق الميداني (${sem.resolvedSubs.join('، ')})`;
      } else if (achBody && sem.resolvedSubs.length > 0 && sem.isOnlyResolved) {
        achBody += ` (${sem.resolvedSubs.join('، ')})`;
      }
      if (!achBody) return;
      points.push(cleanSummaryPointText(`${sem.cleanTitle}: ${achBody}.`));
      return;
    }

    if (sem.nature === 'dual') {
      // قاعدة ب: قسم ثنائي الطبيعة (Dual-Nature: إنجاز منفذ + تكليف متابعة)
      const achBody = sem.primaryAchievement ? formatArabicVmAction(sem.primaryAchievement, null) : '';

      let rawDirective = sem.primaryPending || 'متابعة المعايير اليومية والتشغيلية';
      const isGeneric = genericDirectivePatterns.some(p => rawDirective.includes(p));
      if (isGeneric) {
        if (seenGenericDirectives.has(rawDirective)) {
          rawDirective = sem.isAction ? 'معالجة فورية للصيانة والتشغيل' : 'متابعة تنفيذ التوجيهات التشغيلية';
        } else {
          seenGenericDirectives.add(rawDirective);
        }
      }

      const directiveLabel = sem.isAction ? 'طلب صيانة/إدارة' : 'تكليف متابعة';
      const fullDual = achBody
        ? `${sem.cleanTitle}: ${achBody}. | ${directiveLabel} لـ (${sem.assignee}): ${rawDirective}${dueClause}.`
        : `${sem.cleanTitle}: ${directiveLabel} لـ (${sem.assignee}): ${rawDirective}${dueClause}.`;
      points.push(cleanSummaryPointText(fullDual));
      return;
    }

    // قاعدة ج: قسم قصور سلبي صرف (Pure Negative Finding)
    const rawNeg = sem.pendingDirectives[0] || sem.primaryPending || 'قصور في تطبيق المعايير التشغيلية';
    let negBody = formatArabicVmAction(rawNeg, sec);
    if (!negBody.startsWith('رصد قصور يتطلب المعالجة')) {
      negBody = `رصد قصور يتطلب المعالجة — ${negBody.replace(/^تم إنجاز التطوير الميداني\s*—\s*/, '')}`;
    }

    const remainingPendings = sem.pendingDirectives.slice(1).filter(p => p && p !== rawNeg);
    let actionDirective = remainingPendings.length > 0
      ? remainingPendings.join('، ')
      : (sem.isAction ? 'معالجة وإصلاح العطل فوراً' : 'معالجة الملاحظة وتصحيح الوضع');

    const isGenericNeg = genericDirectivePatterns.some(p => actionDirective.includes(p));
    if (isGenericNeg && seenGenericDirectives.has(actionDirective)) {
      actionDirective = 'تصحيح الملاحظة فوراً';
    } else if (isGenericNeg) {
      seenGenericDirectives.add(actionDirective);
    }

    const negLabel = sem.isAction ? 'طلب صيانة/إدارة' : 'تكليف عاجل';
    const fullNeg = `${sem.cleanTitle}: ${negBody}. | ${negLabel} لـ (${sem.assignee}): ${actionDirective}${dueClause}.`;
    points.push(cleanSummaryPointText(fullNeg));
  });

  return Array.from(new Set(points));
}

/**
 * دالة دقيقة لتفكيك سطور ملخص الزيارة الميدانية مع الحفاظ التام على ما كتبه المستخدم وتطهير أي لواحق مكررة
 */
export function parseVisitSummaryPoints(text) {
  if (!text || typeof text !== 'string' || !text.trim()) return [];
  return text.split('\n')
    .map(line => cleanSummaryPointText(line))
    .filter(line => line.length > 0);
}

/**
 * الحصول على قائمة نقاط ملخص الزيارة الفعلية (سواء كانت معدلة يدوياً من الأخصائي أو مجمعة تلقائياً)
 */
export function getEffectiveVisitSummary(audit = null) {
  const activeAudit = audit || currentAudit;
  const custom = (activeAudit && typeof activeAudit.visitSummary === 'string') ? activeAudit.visitSummary.trim() : '';
  
  if (custom) {
    const parsed = parseVisitSummaryPoints(custom);
    if (parsed.length > 0) return parsed;
  }
  
  return aggregateVisitAchievements(activeAudit);
}

// توليد شارات الحالة الملونة الموحدة مع الخيارات الفرعية الذكية
export function getStatusBadgeHtml(secOrStatus, isPrint = false) {
  // إذا تم تمرير كائن قسم sec
  if (secOrStatus && typeof secOrStatus === 'object') {
    const sec = secOrStatus;
    const statuses = getSectionStatuses(sec);
    return statuses.map(st => renderSingleStatusBadge(st, sec, isPrint)).join(' ');
  }

  // إذا تم تمرير مفتاح حالة مفرد string
  return renderSingleStatusBadge(secOrStatus || 'resolved', null, isPrint);
}

function renderSingleStatusBadge(statusKey, sec = null, isPrint = false) {
  const cfg = STATUS_MAP[statusKey] || STATUS_MAP.resolved;
  const rawSubOptions = sec ? getSectionSubOptions(sec, statusKey) : [];
  
  // تصفية المعالجة الكاملة الافتراضية 100% ليبقى فقط تم المعالجة ميدانياً
  const subOptions = (statusKey === 'resolved')
    ? rawSubOptions.filter(s => s !== 'معالجة كاملة 100%' && s !== 'معالجة كاملة' && !s.includes('100%'))
    : rawSubOptions;
  const hasSub = subOptions.length > 0;

  // صياغة النص المدمج مع الخيارات الفرعية الذكية
  let displayText = '';
  if (statusKey === 'resolved') {
    displayText = hasSub ? `تم المعالجة ميدانياً: ${subOptions.join('، ')}` : (isPrint ? 'تم المعالجة ميدانياً ✅' : 'تم المعالجة ميدانياً ✅');
  } else if (statusKey === 'store_followup') {
    displayText = hasSub ? `متابعة الفرع: ${subOptions.join('، ')}` : (isPrint ? 'متابعة الفرع ⏳' : 'متابعة الفرع ⏳');
  } else if (statusKey === 'management_action') {
    displayText = hasSub ? `تتطلب صيانة/إدارة: ${subOptions.join('، ')}` : (isPrint ? 'طلب صيانة / إدارة ⚠️' : 'طلب صيانة / إدارة ⚠️');
  } else {
    displayText = isPrint ? cfg.label : cfg.shortLabel;
  }

  const css = isPrint ? cfg.printBadgeClass : cfg.badgeClass;
  return `<span class="${css} text-[10px] md:text-[11px] px-3 py-1 rounded-full inline-flex items-center gap-1.5 shrink-0 shadow-sm font-bold select-none" dir="rtl">
    <span>${wrapEnglishBidiHtml(displayText)}</span>
  </span>`;
}

// عرض الإشعارات السريعة (Toasts)
export function showToast(message, type = 'info') {
  const container = document.getElementById('toast-container');
  if (!container) return;
  const toast = document.createElement('div');
  
  let borderCol = 'border-gold-500/40 text-gold-300 bg-corp-900/95';
  let icon = 'info';
  if (type === 'success') {
    borderCol = 'border-emerald-500/50 text-emerald-200 bg-emerald-950/90 shadow-emerald-900/40';
    icon = 'sparkles';
  } else if (type === 'error') {
    borderCol = 'border-rose-500/50 text-rose-200 bg-rose-950/90 shadow-rose-900/40';
    icon = 'alert-circle';
  }

  toast.className = `border ${borderCol} px-4 py-2 rounded-full text-xs font-bold shadow-2xl flex items-center gap-2 pointer-events-auto backdrop-blur-md transition-all duration-300 transform animate-in slide-in-from-top-2`;
  toast.innerHTML = `
    <i data-lucide="${icon}" class="w-4 h-4 shrink-0 text-emerald-400"></i>
    <span class="tracking-wide">${escapeHtml(message)}</span>
  `;

  container.appendChild(toast);
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch(e){}
  }

  setTimeout(() => {
    toast.style.opacity = '0';
    toast.style.transform = 'translateY(-8px) scale(0.95)';
    setTimeout(() => {
      if (typeof toast.remove === 'function') {
        toast.remove();
      } else if (toast.parentNode) {
        toast.parentNode.removeChild(toast);
      }
    }, 300);
  }, 2200);
}

// إشعار تأكيد فوري ومباشر داخل النافذة المنبثقة
export function showModalInlineFeedback(text, type = 'success') {
  let feedback = document.getElementById('management-inline-feedback');
  if (!feedback) {
    feedback = document.getElementById('modal-inline-feedback');
  }
  if (!feedback) {
    const modalBody = document.querySelector('#management-modal .overflow-y-auto') || document.querySelector('#management-modal');
    if (modalBody) {
      feedback = document.createElement('div');
      feedback.id = 'management-inline-feedback';
      modalBody.insertBefore(feedback, modalBody.firstChild);
    }
  }
  if (!feedback) return;

  let bgClass = 'bg-emerald-950/90 border-emerald-500/60 text-emerald-200';
  let iconName = 'check-circle-2';
  if (type === 'error') {
    bgClass = 'bg-rose-950/90 border-rose-500/60 text-rose-200';
    iconName = 'alert-triangle';
  } else if (type === 'loading') {
    bgClass = 'bg-amber-950/90 border-amber-500/60 text-amber-200';
    iconName = 'loader-2';
  } else if (type === 'info') {
    bgClass = 'bg-sky-950/90 border-sky-500/60 text-sky-200';
    iconName = 'info';
  }

  feedback.className = `p-2.5 my-2 border ${bgClass} text-xs font-bold rounded-xl text-center shadow-lg transition-all duration-300 flex items-center justify-center gap-2`;
  feedback.innerHTML = `
    <i data-lucide="${iconName}" class="w-4 h-4 shrink-0 ${type === 'loading' ? 'animate-spin' : ''}"></i>
    <span>${escapeHtml(text)}</span>
  `;
  feedback.style.display = 'flex';
  feedback.style.opacity = '1';
  feedback.classList.remove('hidden');

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch(e){}
  }

  if (window._feedbackTimeout) clearTimeout(window._feedbackTimeout);
  if (type !== 'loading') {
    window._feedbackTimeout = setTimeout(() => {
      if (feedback) {
        feedback.style.opacity = '0';
        setTimeout(() => { 
          if (feedback) {
            feedback.style.display = 'none';
            feedback.classList.add('hidden');
          }
        }, 300);
      }
    }, 2800);
  }
}

// تحديث مؤشرات الأداء السريعة (KPIs)
export function updateKPIs() {
  const secCount = currentAudit.sections ? currentAudit.sections.length : 0;
  let photoCount = 0;
  let tagCount = 0;

  if (currentAudit.sections) {
    currentAudit.sections.forEach(s => {
      if (s.beforeImg) photoCount++;
      if (s.afterImg) photoCount++;
      tagCount += (s.tags || []).length;
    });
  }

  const kpiSec = document.getElementById('kpi-sections-count');
  if (kpiSec) kpiSec.innerText = secCount;

  const kpiPhoto = document.getElementById('kpi-photos-count');
  if (kpiPhoto) kpiPhoto.innerText = photoCount;

  const kpiTag = document.getElementById('kpi-tags-count');
  if (kpiTag) kpiTag.innerText = tagCount;

  const badgeTotal = document.getElementById('badge-total-items');
  if (badgeTotal) badgeTotal.innerText = `${secCount} أقسام`;

  const statusEl = document.getElementById('kpi-status-text');
  if (statusEl) {
    if (secCount === 0) {
      statusEl.innerText = 'بانتظار البدء';
      statusEl.className = 'text-xs font-bold text-slate-400 mt-1 inline-block';
    } else if (secCount < 3) {
      statusEl.innerText = 'توثيق مبدئي';
      statusEl.className = 'text-xs font-bold text-amber-400 mt-1 inline-block';
    } else {
      statusEl.innerText = 'جاهز للاعتماد';
      statusEl.className = 'text-xs font-bold text-emerald-400 mt-1 inline-block';
    }
  }
}

// مزامنة عروض تفاصيل المعرض في الهيدر والتقرير المطبوع وشريط سياق الجوال
export function syncQuickDisplays() {
  const branchDisplay = sanitizeCorporateText(currentAudit.branchName, 'اسم المعرض');
  const auditorDisplay = sanitizeCorporateText(currentAudit.auditorName, 'أخصائي العرض المرئي');

  const quickStore = document.getElementById('quick-store-name');
  if (quickStore) quickStore.innerText = branchDisplay;

  const quickDate = document.getElementById('quick-audit-date');
  if (quickDate) quickDate.innerText = currentAudit.auditDate || new Date().toISOString().split('T')[0];

  const quickWeek = document.getElementById('quick-audit-week');
  if (quickWeek) quickWeek.style.display = 'none';

  // تحديث شريط سياق الجولة النشطة المخصص للهواتف الذكية
  const mobileContextBranch = document.getElementById('mobile-context-branch');
  if (mobileContextBranch) mobileContextBranch.innerText = branchDisplay;

  const mobileContextWeek = document.getElementById('mobile-context-week');
  if (mobileContextWeek) mobileContextWeek.remove();

  const printStore = document.getElementById('print-header-store');
  if (printStore) printStore.innerText = branchDisplay;

  const printBranch = document.getElementById('print-header-branch');
  if (printBranch) printBranch.innerText = branchDisplay;

  const printDate = document.getElementById('print-header-date');
  if (printDate) printDate.innerText = currentAudit.auditDate || new Date().toISOString().split('T')[0];

  const printAuditor = document.getElementById('print-header-auditor');
  if (printAuditor) printAuditor.innerText = auditorDisplay;

  const printSign = document.getElementById('print-sign-auditor');
  if (printSign) printSign.innerText = auditorDisplay;

  const printSignBranch = document.getElementById('print-sign-branch');
  if (printSignBranch) printSignBranch.innerText = branchDisplay;

  const printCount = document.getElementById('print-header-count');
  if (printCount) printCount.innerText = (currentAudit.sections ? currentAudit.sections.length : 0) + ' أقسام';

  const score = calculateReadinessScore(currentAudit);
  const sectionsCount = currentAudit.sections ? currentAudit.sections.length : 0;

  // تحديث كبسولة الجاهزية المدمجة في الشريط العلوي للجوال
  const mobileReadinessPill = document.getElementById('mobile-readiness-pill');
  if (mobileReadinessPill) {
    if (sectionsCount === 0) {
      mobileReadinessPill.innerText = '—';
      mobileReadinessPill.className = 'shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border border-corp-700 bg-corp-950 text-slate-400 tabular-nums cursor-pointer';
    } else {
      let pillColors = 'bg-rose-500/15 text-rose-400 border-rose-500/40';
      if (score.percent >= 88) {
        pillColors = 'bg-emerald-500/15 text-emerald-400 border-emerald-500/40';
      } else if (score.percent >= 75) {
        pillColors = 'bg-amber-500/15 text-amber-400 border-amber-500/40';
      }
      mobileReadinessPill.innerText = `${score.percent}%`;
      mobileReadinessPill.className = `shrink-0 inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-black border tabular-nums cursor-pointer ${pillColors}`;
    }
  }

  const printScore = document.getElementById('print-header-readiness-score');
  if (printScore) {
    if (sectionsCount === 0) {
      printScore.innerText = '—';
      printScore.className = 'font-black text-[10px] px-1.5 py-0.5 rounded border bg-slate-100 text-slate-600 border-slate-300';
    } else {
      printScore.innerText = score.text;
      printScore.className = `font-black text-[10px] px-1.5 py-0.5 rounded border ${score.badgeClass}`;
    }
  }

  syncBrandingUI();
  updateKPIs();
  renderDesktopSectionsIndex();
}

/**
 * تثبيت عبارة الاعتماد القانونية أسفل آخر صفحة تحتوي على محتوى فعلي لمنع توليد صفحة إضافية فارغة عند الطباعة
 */
export function relocatePrintFooterDisclaimer() {
  if (typeof document === 'undefined') return;
  const wrapper = document.getElementById('print-footer-disclaimer-wrapper');
  const footerTextEl = document.getElementById('print-footer-disclaimer');
  if (!wrapper || !footerTextEl) return;

  const branding = getBrandingSettings();
  const showCompliance = branding.showFooterCompliance !== false;
  const disclaimerText = (branding.footerDisclaimer || '').trim();

  if (!showCompliance || !disclaimerText) {
    footerTextEl.innerText = '';
    wrapper.classList.add('hidden', 'is-hidden-print');
    wrapper.style.display = 'none';
    return;
  }

  footerTextEl.innerText = disclaimerText;
  wrapper.classList.remove('hidden', 'is-hidden-print');
  wrapper.style.display = 'block';
  wrapper.className = 'print-compliance-footer mt-2 pt-1.5 border-t border-slate-200 text-center text-[9.5px] text-slate-500 shrink-0 w-full';

  const sigFooter = document.getElementById('print-signatures-footer');
  const sigVisible = sigFooter &&
    !sigFooter.classList.contains('hidden') &&
    !sigFooter.classList.contains('is-hidden-print') &&
    sigFooter.style.display !== 'none';

  const sectionsContainer = document.getElementById('print-sections-container');
  const sectionCards = sectionsContainer
    ? Array.from(sectionsContainer.querySelectorAll('.print-page-section'))
    : [];
  const lastSectionCard = sectionCards.length > 0 ? sectionCards[sectionCards.length - 1] : null;

  const matrixPage = document.getElementById('print-page-2-matrix');
  const matrixVisible = matrixPage &&
    !matrixPage.classList.contains('hidden') &&
    !matrixPage.classList.contains('is-hidden-print') &&
    matrixPage.style.display !== 'none';

  const page1 = document.getElementById('print-page-1-container');
  const sheetWrapper = document.getElementById('print-sheet-wrapper');

  let targetHost = null;
  if (sigVisible) {
    targetHost = sigFooter;
  } else if (lastSectionCard) {
    targetHost = lastSectionCard;
  } else if (matrixVisible) {
    targetHost = document.getElementById('matrix-auto-fit-box') || matrixPage;
  } else if (page1) {
    targetHost = page1;
  } else if (sheetWrapper) {
    targetHost = sheetWrapper;
  }

  if (targetHost && wrapper.parentElement !== targetHost) {
    targetHost.appendChild(wrapper);
  }
}

// مزامنة الهوية البصرية وشعار الشركة مع عناصر التقرير
export function syncBrandingUI() {
  const branding = getBrandingSettings();

  // 1. شارة اسم الشركة في رأس تقرير الطباعة والمعاينة
  const badgeCompanyName = document.getElementById('print-badge-company-name');
  if (badgeCompanyName) {
    badgeCompanyName.innerText = branding.companyName || 'SAMX-VM';
  }

  // 2. العنوان الفرعي للتنسيق التجاري
  const headerSubtitle = document.getElementById('print-header-subtitle');
  if (headerSubtitle) {
    headerSubtitle.innerText = branding.companySubtitle || 'العرض المرئي والتنسيق التجاري';
  }

  // 3. الشعار الرسمي الموسط في الترويسة (أو شارة SAMX-VM المحايدة إذا كان الشعار فارغاً)
  const logoContainer = document.getElementById('print-header-logo-container');
  const safeLogoUrl = safeImgSrc(branding.logoData, '');
  if (logoContainer) {
    if (safeLogoUrl) {
      logoContainer.innerHTML = `
        <img id="print-header-logo-img" src="${escapeHtml(safeLogoUrl)}" alt="${escapeHtml(branding.companyName || 'SAMX-VM')}" class="max-h-12 max-w-[210px] w-auto h-auto object-contain drop-shadow-sm" />
      `;
    } else {
      const badgeTitle = branding.companyName || 'SAMX-VM';
      logoContainer.innerHTML = `
        <div id="print-header-logo-fallback" class="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-900 text-amber-400 border border-slate-800 shadow-xs">
          <span class="w-7 h-7 rounded-lg bg-amber-500 text-slate-950 font-black text-xs inline-flex items-center justify-center tracking-tighter">SX</span>
          <span class="font-black text-sm tracking-wider text-white">${escapeHtml(badgeTitle)}</span>
        </div>
      `;
    }
  }

  // 4. مزامنة شعار وهوية القائمة الجانبية للكمبيوتر والتابلت (#desktop-sidebar)
  const sidebarTitle = document.getElementById('sidebar-brand-title');
  if (sidebarTitle) sidebarTitle.innerText = branding.companyName || 'SAMX-VM';
  const sidebarSub = document.getElementById('sidebar-brand-subtitle');
  if (sidebarSub) sidebarSub.innerText = branding.companySubtitle || 'العرض المرئي والتنسيق التجاري';
  const sidebarLogo = document.getElementById('sidebar-brand-logo');
  if (sidebarLogo) {
    if (safeLogoUrl) {
      sidebarLogo.innerHTML = `<img src="${escapeHtml(safeLogoUrl)}" alt="${escapeHtml(branding.companyName || 'SAMX-VM')}" class="w-full h-full object-contain rounded-lg bg-white p-0.5" />`;
    } else {
      sidebarLogo.innerHTML = `<span class="font-black tracking-tighter">SX</span><span class="absolute -top-1 -left-1 bg-slate-950 border border-gold-500/60 text-gold-400 text-[7px] font-black px-1 py-0.5 rounded shadow leading-none">VM</span>`;
    }
  }

  // 4b. مزامنة الهوية الديناميكية White-Label في بوابة الدخول المقسّمة (#samx-splash)
  const splashBrandLogo = document.getElementById('splash-brand-logo');
  const splashBrandTitle = document.getElementById('splash-brand-title');
  const splashBrandSubtitle = document.getElementById('splash-brand-subtitle');
  if (splashBrandTitle) {
    const customName = (branding.companyName || '').trim();
    if (customName && customName.toUpperCase() !== 'SAMX-VM') {
      splashBrandTitle.textContent = customName;
    } else {
      splashBrandTitle.innerHTML = 'SAMX<span>•VM</span>';
    }
  }
  if (splashBrandSubtitle) {
    splashBrandSubtitle.textContent = branding.companySubtitle || 'نظام التدقيق وضبط الهوية البصرية';
  }
  if (splashBrandLogo) {
    if (safeLogoUrl) {
      splashBrandLogo.innerHTML = `
        <div class="inline-flex items-center justify-center bg-white/95 px-4 py-2.5 rounded-2xl border border-amber-500/35 shadow-lg">
          <img src="${escapeHtml(safeLogoUrl)}" alt="${escapeHtml(branding.companyName || 'SAMX-VM')}" class="max-h-12 max-w-[190px] w-auto object-contain" />
        </div>
      `;
    } else {
      const displayBadge = (branding.companyName || '').trim();
      if (displayBadge && displayBadge.toUpperCase() !== 'SAMX-VM') {
        splashBrandLogo.innerHTML = `
          <div class="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-2xl bg-slate-950/90 border border-amber-500/35 shadow-lg">
            <span class="w-10 h-10 rounded-xl bg-gradient-to-br from-gold-400 via-amber-500 to-amber-700 text-slate-950 font-black text-base inline-flex items-center justify-center tracking-tighter">SX</span>
            <span class="font-black text-base tracking-wide text-white">${escapeHtml(displayBadge)}</span>
          </div>
        `;
      } else {
        splashBrandLogo.innerHTML = `
          <div class="inline-flex items-center gap-2.5 px-3.5 py-2 rounded-2xl bg-slate-950/90 border border-amber-500/35 shadow-lg">
            <span class="w-10 h-10 rounded-xl bg-gradient-to-br from-gold-400 via-amber-500 to-amber-700 text-slate-950 font-black text-base inline-flex items-center justify-center tracking-tighter">SX</span>
            <span class="font-black text-lg tracking-wider text-white" dir="ltr">SAMX<span class="text-amber-400">•VM</span></span>
          </div>
        `;
      }
    }
  }

  // 5. التذييل والملاحظات القانونية الرسمية مع التحكم بخيار الإظهار/الإخفاء وتثبيته أسفل آخر صفحة محتوى
  const showCompliance = branding.showFooterCompliance !== false;
  const toggleComplianceInput = document.getElementById('toggle-print-compliance');
  if (toggleComplianceInput) {
    toggleComplianceInput.checked = showCompliance;
  }
  relocatePrintFooterDisclaimer();

  // 6. رسم ملخص إنجازات وتعديلات الزيارة الميدانية
  renderVisitSummary();

  // 7. تحديث نافذة المعاينة الحية وتبويب الهوية بالإعدادات
  updateBrandingLivePreview();
  updateSettingsBrandingLivePreview();
}

/**
 * توليد شارة مؤشر التطور التاريخي بين الزيارات (Branch Progress Delta)
 */
export function renderProgressDeltaBadgeHtml(deltaInfo, compact = false) {
  if (!deltaInfo || typeof deltaInfo.delta !== 'number') return '';
  if (deltaInfo.direction === 'up') {
    const label = compact ? `▲ +${deltaInfo.delta}%` : `▲ +${deltaInfo.delta}% عن الزيارة السابقة`;
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] sm:text-[11px] font-black bg-emerald-500/15 border border-emerald-500/35 text-emerald-300 tabular-nums whitespace-nowrap" title="الزيارة السابقة (${escapeHtml(deltaInfo.previousDate || '')}): ${deltaInfo.previousScore}%">${label}</span>`;
  }
  if (deltaInfo.direction === 'down') {
    const label = compact ? `▼ ${deltaInfo.delta}%` : `▼ ${deltaInfo.delta}% عن الزيارة السابقة`;
    return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] sm:text-[11px] font-black bg-rose-500/15 border border-rose-500/35 text-rose-300 tabular-nums whitespace-nowrap" title="الزيارة السابقة (${escapeHtml(deltaInfo.previousDate || '')}): ${deltaInfo.previousScore}%">${label}</span>`;
  }
  const sameLabel = compact ? '= 0%' : '= 0% مطابق للزيارة السابقة';
  return `<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] sm:text-[11px] font-bold bg-corp-850 border border-corp-700 text-slate-300 tabular-nums whitespace-nowrap" title="الزيارة السابقة (${escapeHtml(deltaInfo.previousDate || '')}): ${deltaInfo.previousScore}%">${sameLabel}</span>`;
}

/**
 * مزامنة شريط سياق المعاينة ومؤشر التطوّر التاريخي في #view-preview
 */
export function syncPreviewContextBar() {
  const branchEl = document.getElementById('preview-context-branch');
  const dateEl = document.getElementById('preview-context-date');
  const scoreEl = document.getElementById('preview-context-score');
  const deltaEl = document.getElementById('preview-branch-progress-delta');

  if (branchEl) branchEl.textContent = currentAudit.branchName || 'معرض غير محدد';
  if (dateEl) dateEl.textContent = currentAudit.auditDate || '--';

  const sectionsCount = Array.isArray(currentAudit.sections) ? currentAudit.sections.length : 0;
  const readiness = sectionsCount > 0 ? calculateReadinessScore(currentAudit) : null;
  if (scoreEl) {
    if (readiness && Number.isFinite(Number(readiness.percent))) {
      const pct = Math.round(Number(readiness.percent));
      scoreEl.textContent = `الجاهزية ${pct}%`;
      scoreEl.className = `inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-black border tabular-nums ${
        pct >= 85
          ? 'bg-emerald-500/15 border-emerald-500/35 text-emerald-300'
          : pct >= 60
          ? 'bg-amber-500/15 border-amber-500/35 text-amber-300'
          : 'bg-rose-500/15 border-rose-500/35 text-rose-300'
      }`;
    } else {
      scoreEl.textContent = 'جاهزية —';
      scoreEl.className = 'inline-flex items-center gap-1 px-2 py-0.5 rounded-lg text-[11px] font-black bg-corp-950 border border-corp-700 text-slate-400 tabular-nums';
    }
  }

  if (deltaEl) {
    const deltaInfo = computeBranchProgressDelta(currentAudit, getArchivedAudits());
    if (deltaInfo) {
      deltaEl.classList.remove('hidden');
      deltaEl.innerHTML = renderProgressDeltaBadgeHtml(deltaInfo, false);
    } else {
      deltaEl.classList.add('hidden');
      deltaEl.innerHTML = '';
    }
  }
}

/**
 * تحديث صندوق المعاينة الحية الفورية للهوية البصرية داخل التبويب 1 في #view-settings
 */
export function updateSettingsBrandingLivePreview(logoOverride = undefined) {
  const saved = getBrandingSettings();
  const nameInput = document.getElementById('settings-branding-company-name');
  const subInput = document.getElementById('settings-branding-subtitle');
  const discInput = document.getElementById('settings-branding-disclaimer');
  const showCompCb = document.getElementById('settings-branding-show-compliance');

  const companyName = (nameInput ? nameInput.value : saved.companyName || 'SAMX-VM').trim() || 'SAMX-VM';
  const companySubtitle = (subInput ? subInput.value : saved.companySubtitle || 'العرض المرئي والتنسيق التجاري').trim() || 'العرض المرئي والتنسيق التجاري';
  const disclaimer = (discInput ? discInput.value : saved.footerDisclaimer || '').trim() || 'تقرير تدقيق معتمد';
  const showCompliance = showCompCb ? showCompCb.checked : (saved.showFooterCompliance !== false);

  let effectiveLogo = saved.logoData || '';
  if (logoOverride !== undefined) {
    effectiveLogo = logoOverride || '';
  } else if (typeof window !== 'undefined' && window.__samxSettingsTempLogo !== undefined) {
    effectiveLogo = window.__samxSettingsTempLogo || '';
  }
  const safeLogo = safeImgSrc(effectiveLogo, '');

  const pName = document.getElementById('settings-live-preview-name');
  const pSub = document.getElementById('settings-live-preview-sub');
  const pLogo = document.getElementById('settings-live-preview-logo');
  const pDisc = document.getElementById('settings-live-preview-disclaimer');
  const pFooter = document.getElementById('settings-live-preview-footer');
  const currentLogoBox = document.getElementById('settings-branding-logo-current');
  const removeBtn = document.getElementById('settings-branding-remove-logo-btn');

  if (pName) pName.textContent = companyName;
  if (pSub) pSub.textContent = companySubtitle;
  if (pDisc) pDisc.textContent = disclaimer;
  if (pFooter) pFooter.classList.toggle('hidden', !showCompliance);

  if (pLogo) {
    if (safeLogo) {
      pLogo.innerHTML = `<img src="${escapeHtml(safeLogo)}" alt="${escapeHtml(companyName)}" class="max-h-9 max-w-[120px] w-auto object-contain" />`;
    } else {
      pLogo.innerHTML = `
        <div class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-slate-900 text-amber-400 border border-slate-800">
          <span class="w-5 h-5 rounded bg-amber-500 text-slate-950 font-black text-[9px] inline-flex items-center justify-center">SX</span>
          <span class="font-black text-[10px] text-white">${escapeHtml(companyName)}</span>
        </div>
      `;
    }
  }

  if (currentLogoBox) {
    if (safeLogo) {
      currentLogoBox.innerHTML = `
        <div class="flex items-center gap-2.5">
          <div class="w-12 h-12 rounded-xl bg-white p-1 border border-slate-300 flex items-center justify-center shrink-0">
            <img src="${escapeHtml(safeLogo)}" alt="شعار" class="max-h-full max-w-full object-contain" />
          </div>
          <div class="min-w-0">
            <span class="block text-xs font-bold text-emerald-300">تم تحميل الشعار المخصص</span>
            <span class="block text-[10px] text-slate-400">اضغط "حفظ واعتماد الهوية البصرية" لتثبيته</span>
          </div>
        </div>
      `;
      if (removeBtn) removeBtn.classList.remove('hidden');
    } else {
      currentLogoBox.innerHTML = `
        <div class="flex items-center gap-2.5 text-slate-400">
          <span class="w-10 h-10 rounded-xl bg-corp-950 border border-corp-700 flex items-center justify-center text-xs font-black text-gold-400 shrink-0">SX</span>
          <span class="text-xs">تُستخدم شارة SAMX-VM المحايدة حالياً (لا يوجد شعار مرفوع)</span>
        </div>
      `;
      if (removeBtn) removeBtn.classList.add('hidden');
    }
  }
}

/**
 * رسم ملخص إنجازات وتعديلات الزيارة الميدانية في واجهة التقرير المطبوع والمعاينة
 * مع مقياس متكيف ديناميكياً يضمن احتواء جميع النقاط في الصفحة الأولى دون أي انقسام
 */
export function renderVisitSummary() {
  const container = document.getElementById('print-visit-summary-list');
  const wrapper = document.getElementById('print-visit-summary-wrapper');
  const page1 = document.getElementById('print-page-1-container');
  const liveInput = document.getElementById('report-visit-summary-input');
  const liveCount = document.getElementById('visit-summary-live-count');
  if (!container) return;

  const points = getEffectiveVisitSummary(currentAudit);
  if (!points || points.length === 0) {
    if (wrapper) wrapper.classList.add('hidden');
    if (page1) page1.classList.add('no-summary');
    return;
  }

  if (wrapper) wrapper.classList.remove('hidden');
  if (page1) page1.classList.remove('no-summary');

  // مزامنة حقل الإدخال المباشر إذا لم يكن المستخدم يكتب فيه حالياً
  if (liveInput && document.activeElement !== liveInput) {
    liveInput.value = (currentAudit.visitSummary && currentAudit.visitSummary.trim())
      ? currentAudit.visitSummary.trim()
      : points.join('\n');
  }

  if (liveCount) {
    liveCount.innerText = `${points.length} نقاط`;
  }

  // حساب المقياس الديناميكي لحجم الخط والمسافات مع دعم التحول لعمودين عند الكثافة العالية
  const count = points.length;
  const totalChars = points.reduce((sum, pt) => sum + String(pt || '').length, 0);
  const useTwoCol = count >= 13 || (count >= 10 && totalChars >= 1220);

  let fontSize = '12px';
  let lineHeight = '1.45';
  let rowGap = '4mm';
  let badgeSize = 'min-w-[18px] h-4 px-1 text-[9.5px]';

  if (useTwoCol) {
    fontSize = count >= 15 ? '8.8px' : '9.3px';
    lineHeight = '1.22';
    rowGap = '1.4mm';
    badgeSize = 'min-w-[18px] h-4 px-1 text-[8px]';
    container.classList.add('summary-two-col');
    container.style.display = 'grid';
    container.style.gridTemplateColumns = '1fr 1fr';
    container.style.columnGap = '14px';
    container.style.rowGap = rowGap;
  } else {
    container.classList.remove('summary-two-col');
    container.style.display = 'flex';
    container.style.flexDirection = 'column';
    container.style.gridTemplateColumns = '';
    container.style.columnGap = '';
    container.style.rowGap = '';

    if (count <= 5) {
      fontSize = '12px';
      lineHeight = '1.45';
      rowGap = '4mm';
      badgeSize = 'min-w-[18px] h-4 px-1 text-[10px]';
    } else if (count <= 10) {
      fontSize = '10.8px';
      lineHeight = '1.32';
      rowGap = '2.2mm';
      badgeSize = 'min-w-[18px] h-4 px-1 text-[9px]';
    } else {
      // 11 إلى 12 نقطة مدمجة في عمود واحد كمرجع PDF
      fontSize = '9.6px';
      lineHeight = '1.24';
      rowGap = '1.6mm';
      badgeSize = 'min-w-[18px] h-4 px-1 text-[8.5px]';
    }
    container.style.gap = rowGap;
  }

  container.innerHTML = points.map((pt, idx) => `
    <div class="print-break-inside-avoid flex items-start gap-2 py-0.5" style="page-break-inside: avoid; break-inside: avoid; font-size: ${fontSize}; line-height: ${lineHeight};">
      <span class="${badgeSize} rounded-full bg-slate-900 text-amber-400 inline-flex items-center justify-center font-black shrink-0 shadow-xs mt-0.5 whitespace-nowrap tabular-nums" dir="ltr">
        ${idx + 1}
      </span>
      <div class="flex-1 text-right min-w-0" dir="rtl">${formatSummaryPointHtml(pt)}</div>
    </div>
  `).join('');
}

// تحديث صندوق المعاينة الحية للهوية البصرية في نافذة الإعدادات
export function updateBrandingLivePreview(tempOverrides = null) {
  const branding = tempOverrides || getBrandingSettings();
  
  const previewLogo = document.getElementById('branding-preview-logo');
  const previewName = document.getElementById('branding-preview-name');
  const previewSub = document.getElementById('branding-preview-sub');
  const previewDisc = document.getElementById('branding-preview-disclaimer');

  if (previewName) {
    previewName.innerText = branding.companyName || 'SAMX-VM';
  }

  if (previewSub) {
    previewSub.innerText = branding.companySubtitle || 'العرض المرئي والتنسيق التجاري';
  }

  if (previewDisc) {
    previewDisc.innerText = branding.footerDisclaimer || 'تقرير تدقيق معتمد صادر من منصة العرض المرئي';
  }

  if (previewLogo) {
    const safePreviewUrl = safeImgSrc(branding.logoData, '');
    if (safePreviewUrl) {
      previewLogo.innerHTML = `<img src="${escapeHtml(safePreviewUrl)}" alt="شعار الشركة" class="max-h-12 max-w-[130px] w-auto h-auto object-contain rounded" />`;
    } else {
      previewLogo.innerHTML = `
        <div class="w-10 h-10 rounded-lg bg-slate-900 text-amber-400 border border-amber-500/40 flex items-center justify-center font-black text-sm">
          <span>SX</span>
        </div>
      `;
    }
  }
}

// تعبئة وتحديث القوائم المنسدلة في الشاشة الرئيسية
export function populateBranchSelect() {
  const branchSelect = document.getElementById('select-branch');
  if (!branchSelect) return;

  const activeUser = getActiveAuthSession();
  let branches = getBranches();

  // إذا كان المستخدم أخصائياً ولديه فروع محددة لا تشمل كافة الفروع (*)
  if (activeUser && activeUser.role === 'specialist' && Array.isArray(activeUser.assignedBranches) && !activeUser.assignedBranches.includes('*')) {
    const allowed = activeUser.assignedBranches;
    branches = branches.filter(b => {
      const name = typeof b === 'string' ? b : (b.name || '');
      return allowed.includes(name);
    });
  }

  if (branches.length === 0) {
    if (currentAudit.branchName) {
      branchSelect.innerHTML = `<option value="${escapeHtml(currentAudit.branchName)}" selected>${escapeHtml(currentAudit.branchName)}</option>`;
    } else {
      branchSelect.innerHTML = '<option value="">-- لا توجد فروع متاحة --</option>';
    }
    return;
  }

  const branchNames = branches.map(b => typeof b === 'string' ? b : (b.name || ''));

  if (!currentAudit.branchName && branchNames.length > 0) {
    currentAudit.branchName = branchNames[0];
  } else if (currentAudit.branchName && !branchNames.includes(currentAudit.branchName)) {
    // If not a restricted specialist, keep current audit branch as option
    if (!activeUser || activeUser.role === 'admin' || (activeUser.assignedBranches && activeUser.assignedBranches.includes('*'))) {
      branchNames.unshift(currentAudit.branchName);
    } else {
      currentAudit.branchName = branchNames[0];
    }
  }

  let html = '';
  branches.forEach(b => {
    const name = typeof b === 'string' ? b : (b.name || '');
    const id = typeof b === 'object' && b.id ? b.id : '';
    const selected = (name === currentAudit.branchName) ? 'selected' : '';
    html += `<option value="${escapeHtml(name)}" data-id="${escapeHtml(id)}" ${selected}>${escapeHtml(name)}</option>`;
  });

  branchSelect.innerHTML = html;
  if (currentAudit.branchName) {
    branchSelect.value = currentAudit.branchName;
  }
}

export function populateSpecialistSelect() {
  const specialistSelect = document.getElementById('select-specialist');
  if (!specialistSelect) return;

  const activeUser = getActiveAuthSession();
  if (activeUser && activeUser.role === 'specialist') {
    const spName = activeUser.displayName || activeUser.username;
    currentAudit.auditorName = spName;
    specialistSelect.innerHTML = `<option value="${escapeHtml(spName)}" selected>${escapeHtml(spName)}</option>`;
    specialistSelect.value = spName;
    specialistSelect.disabled = true;
    return;
  }

  const specialists = getSpecialists();
  const existingNames = specialists.map(s => typeof s === 'string' ? s : (s.name || ''));

  // Ensure currentAudit.auditorName is always represented in options
  const fullList = [...specialists];
  if (currentAudit.auditorName && !existingNames.includes(currentAudit.auditorName)) {
    fullList.unshift({ id: 'active_specialist', name: currentAudit.auditorName });
  } else if (!currentAudit.auditorName && existingNames.length > 0) {
    currentAudit.auditorName = existingNames[0];
  }

  if (fullList.length === 0) {
    if (currentAudit.auditorName) {
      specialistSelect.innerHTML = `<option value="${escapeHtml(currentAudit.auditorName)}" selected>${escapeHtml(currentAudit.auditorName)}</option>`;
    } else {
      specialistSelect.innerHTML = '<option value="">-- أضف أخصائياً من زر (⚙️ إدارة الأخصائيين) --</option>';
    }
    return;
  }

  let html = '';
  fullList.forEach(s => {
    const name = typeof s === 'string' ? s : (s.name || '');
    const id = typeof s === 'object' && s.id ? s.id : '';
    const selected = (name === currentAudit.auditorName) ? 'selected' : '';
    html += `<option value="${escapeHtml(name)}" data-id="${escapeHtml(id)}" ${selected}>${escapeHtml(name)}</option>`;
  });

  specialistSelect.innerHTML = html;
  if (currentAudit.auditorName) {
    specialistSelect.value = currentAudit.auditorName;
  }
}

export function refreshMainSelects() {
  populateBranchSelect();
  populateSpecialistSelect();
  syncQuickDisplays();
  saveAuditToStorage();
}

export function refreshBranchesUI() {
  refreshMainSelects();
  renderModalList();
  renderInlineDrawerList();
}

export function refreshSpecialistsUI() {
  refreshMainSelects();
  renderModalList();
  renderInlineDrawerList();
}

// رسم عناصر القائمة في النافذة المنبثقة مع العزل التام بين التبويبين
export function renderModalList(targetTab = null) {
  try {
    const branches = getBranches() || [];
    const specialists = getSpecialists() || [];

    const badgeBranches = document.getElementById('badge-branches-count');
    const badgeSpecialists = document.getElementById('badge-specialists-count');
    const counterBranches = document.getElementById('counter-branches-list');
    const counterSpecialists = document.getElementById('counter-specialists-list');
    const legacyCounter = document.getElementById('management-list-counter');

    if (badgeBranches) badgeBranches.innerText = branches.length;
    if (badgeSpecialists) badgeSpecialists.innerText = specialists.length;
    if (counterBranches) counterBranches.innerText = branches.length;
    if (counterSpecialists) counterSpecialists.innerText = specialists.length;

    const activeTab = targetTab || modalState.currentModalTab || 'branches';
    if (legacyCounter) {
      legacyCounter.innerText = (activeTab === 'branches') ? branches.length : specialists.length;
    }

    // 1. رسم قائمة الفروع المخصصة
    const branchesContainer = document.getElementById('list-mgmt-branches');
    if (branchesContainer) {
      if (branches.length === 0) {
        branchesContainer.innerHTML = `
          <div class="p-6 text-center text-xs text-slate-500 space-y-1">
            <i data-lucide="map-pin-off" class="w-6 h-6 mx-auto text-slate-600 mb-1"></i>
            <p>لا توجد فروع مسجلة حتى الآن.</p>
            <p class="text-[10px] text-slate-600">أضف فرعك الأول من الحقل أعلاه ليتم حفظه في D1 محلياً وسحابياً.</p>
          </div>
        `;
      } else {
        branchesContainer.innerHTML = branches.map((item, index) => {
          const name = typeof item === 'string' ? item : (item && item.name ? item.name : '');
          const id = typeof item === 'object' && item && (item.id || item.id === 0) ? item.id : (name || index);
          const isCurrent = currentAudit.branchName && String(currentAudit.branchName).trim().toLowerCase() === String(name).trim().toLowerCase();

          return `
            <div class="px-3 py-2.5 flex items-center justify-between gap-2 hover:bg-corp-850/60 transition group">
              <div class="flex items-center gap-2 min-w-0">
                <div class="w-7 h-7 rounded-lg bg-gold-500/10 text-gold-400 flex items-center justify-center shrink-0">
                  <i data-lucide="store" class="w-3.5 h-3.5"></i>
                </div>
                <div class="min-w-0 flex items-center gap-1.5 flex-wrap">
                  <span class="text-xs text-slate-100 truncate ${isCurrent ? 'font-bold text-gold-400' : 'font-medium'}">${escapeHtml(name)}</span>
                  ${id ? `<span class="text-[9px] font-mono text-slate-500 bg-corp-900 px-1 py-0.2 rounded border border-corp-800" title="معرف D1">${escapeHtml(id)}</span>` : ''}
                </div>
                ${isCurrent ? `<span class="bg-gold-500/20 text-gold-400 border border-gold-500/30 text-[10px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-gold-400"></span>المعرض المحدد</span>` : ''}
              </div>
              <button type="button" onclick="deleteEntity('branches', '${encodeJsArg(id)}')" class="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition active:scale-90 cursor-pointer" title="حذف الفرع">
                <i data-lucide="trash-2" class="w-4 h-4"></i>
              </button>
            </div>
          `;
        }).join('');
      }
    }

    // 2. رسم قائمة الأخصائيين المخصصة
    const specialistsContainer = document.getElementById('list-mgmt-specialists');
    if (specialistsContainer) {
      if (specialists.length === 0) {
        specialistsContainer.innerHTML = `
          <div class="p-6 text-center text-xs text-slate-500 space-y-1">
            <i data-lucide="user-x" class="w-6 h-6 mx-auto text-slate-600 mb-1"></i>
            <p>لا يوجد أخصائيو عرض مسجلون حتى الآن.</p>
            <p class="text-[10px] text-slate-600">أضف اسم الأخصائي من الحقل أعلاه لبدء توثيق الزيارات.</p>
          </div>
        `;
      } else {
        specialistsContainer.innerHTML = specialists.map((item, index) => {
          const name = typeof item === 'string' ? item : (item && item.name ? item.name : '');
          const id = typeof item === 'object' && item && (item.id || item.id === 0) ? item.id : (name || index);
          const isCurrent = currentAudit.auditorName && String(currentAudit.auditorName).trim().toLowerCase() === String(name).trim().toLowerCase();

          return `
            <div class="px-3 py-2.5 flex items-center justify-between gap-2 hover:bg-corp-850/60 transition group">
              <div class="flex items-center gap-2 min-w-0">
                <div class="w-7 h-7 rounded-lg bg-emerald-500/10 text-emerald-400 flex items-center justify-center shrink-0">
                  <i data-lucide="user-check" class="w-3.5 h-3.5"></i>
                </div>
                <div class="min-w-0 flex items-center gap-1.5 flex-wrap">
                  <span class="text-xs text-slate-100 truncate ${isCurrent ? 'font-bold text-emerald-400' : 'font-medium'}">${escapeHtml(name)}</span>
                  ${id ? `<span class="text-[9px] font-mono text-slate-500 bg-corp-900 px-1 py-0.2 rounded border border-corp-800" title="معرف D1">${escapeHtml(id)}</span>` : ''}
                </div>
                ${isCurrent ? `<span class="bg-emerald-500/20 text-emerald-400 border border-emerald-500/30 text-[10px] font-bold px-2 py-0.5 rounded-full flex items-center gap-1"><span class="w-1.5 h-1.5 rounded-full bg-emerald-400"></span>المسؤول النشط</span>` : ''}
              </div>
              <button type="button" onclick="deleteEntity('specialists', '${encodeJsArg(id)}')" class="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition active:scale-90 cursor-pointer" title="حذف الأخصائي">
                <i data-lucide="trash-2" class="w-4 h-4"></i>
              </button>
            </div>
          `;
        }).join('');
      }
    }

    // 3. رسم الحاوية القديمة كـ Fallback للتوافق التام
    const legacyContainer = document.getElementById('management-items-list');
    if (legacyContainer) {
      const items = (activeTab === 'branches') ? branches : specialists;
      if (items.length === 0) {
        legacyContainer.innerHTML = `<div class="p-4 text-center text-xs text-slate-500">لا توجد عناصر مسجلة حالياً</div>`;
      } else {
        legacyContainer.innerHTML = items.map((item, index) => {
          const name = typeof item === 'string' ? item : (item && item.name ? item.name : '');
          const id = typeof item === 'object' && item && item.id ? item.id : '';
          const activeName = (activeTab === 'branches') ? currentAudit.branchName : currentAudit.auditorName;
          const isCurrent = activeName && String(activeName).trim().toLowerCase() === String(name).trim().toLowerCase();

          const iconName = (activeTab === 'branches') ? 'map-pin' : 'user';
          const iconColor = (activeTab === 'branches') ? 'text-gold-400' : 'text-emerald-400';
          const activeBadgeText = (activeTab === 'branches') ? 'المحدد حالياً' : 'المسؤول النشط';
          const activeBadgeClass = (activeTab === 'branches') 
            ? 'bg-gold-500/20 text-gold-400 border-gold-500/30' 
            : 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30';

          return `
            <div class="px-3 py-2.5 flex items-center justify-between gap-2 hover:bg-corp-850/50 transition">
              <div class="flex items-center gap-2 min-w-0">
                <i data-lucide="${iconName}" class="w-3.5 h-3.5 ${iconColor} shrink-0"></i>
                <div class="min-w-0 flex items-center gap-1.5 flex-wrap">
                  <span class="text-xs text-slate-200 truncate ${isCurrent ? 'font-bold text-gold-300' : ''}">${escapeHtml(name)}</span>
                  ${id ? `<span class="text-[9px] font-mono text-slate-500 bg-corp-900 px-1 py-0.2 rounded border border-corp-800">${escapeHtml(id)}</span>` : ''}
                </div>
                ${isCurrent ? `<span class="${activeBadgeClass} text-[10px] font-bold px-1.5 py-0.5 rounded border">${activeBadgeText}</span>` : ''}
              </div>
              <button type="button" onclick="deleteEntity('${encodeJsArg(activeTab)}', '${encodeJsArg(id || index)}')" class="p-1.5 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition" title="حذف">
                <i data-lucide="trash-2" class="w-4 h-4"></i>
              </button>
            </div>
          `;
        }).join('');
      }
    }

    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch(e){}
    }
  } catch (err) {
    console.error('Error rendering modal list:', err);
  }
}

// رسم عناصر القائمة في الدرج المدمج السريع
export function renderInlineDrawerList() {
  try {
    const container = document.getElementById('drawer-items-list');
    const counter = document.getElementById('drawer-list-counter');
    const badgeBranches = document.getElementById('drawer-badge-branches');
    const badgeSpecialists = document.getElementById('drawer-badge-specialists');

    const branches = getBranches() || [];
    const specialists = getSpecialists() || [];

    if (badgeBranches) badgeBranches.innerText = branches.length;
    if (badgeSpecialists) badgeSpecialists.innerText = specialists.length;

    const items = (modalState.currentDrawerTab === 'branches') ? branches : specialists;
    if (counter) counter.innerText = items.length;
    if (!container) return;

    if (items.length === 0) {
      container.innerHTML = `<div class="p-3 text-center text-xs text-slate-500">لا توجد عناصر مسجلة حالياً</div>`;
      return;
    }

    container.innerHTML = items.map((item, index) => {
      const name = typeof item === 'string' ? item : (item && item.name ? item.name : '');
      const id = typeof item === 'object' && item && (item.id || item.id === 0) ? item.id : (name || index);
      const activeName = (modalState.currentDrawerTab === 'branches') ? currentAudit.branchName : currentAudit.auditorName;
      const isCurrent = activeName && String(activeName).trim().toLowerCase() === String(name).trim().toLowerCase();

      const iconName = (modalState.currentDrawerTab === 'branches') ? 'store' : 'user';
      const iconColor = (modalState.currentDrawerTab === 'branches') ? 'text-gold-400' : 'text-emerald-400';
      const activeBadgeText = (modalState.currentDrawerTab === 'branches') ? 'المحدد حالياً' : 'المسؤول النشط';
      const activeBadgeClass = (modalState.currentDrawerTab === 'branches') 
        ? 'bg-gold-500/20 text-gold-400 border-gold-500/30' 
        : 'bg-emerald-500/20 text-emerald-400 border-emerald-500/30';

      return `
        <div class="px-3 py-2 flex items-center justify-between gap-2 hover:bg-corp-850/60 transition">
          <div class="flex items-center gap-2 min-w-0">
            <i data-lucide="${iconName}" class="w-3.5 h-3.5 ${iconColor} shrink-0"></i>
            <div class="min-w-0 flex items-center gap-1.5 flex-wrap">
              <span class="text-xs text-slate-200 truncate ${isCurrent ? 'font-bold text-gold-300' : ''}">${escapeHtml(name)}</span>
              ${id ? `<span class="text-[9px] font-mono text-slate-500 bg-corp-950 px-1 py-0.2 rounded border border-corp-800">${escapeHtml(id)}</span>` : ''}
            </div>
            ${isCurrent ? `<span class="${activeBadgeClass} text-[10px] font-bold px-1.5 py-0.2 rounded border">${activeBadgeText}</span>` : ''}
          </div>
          <button type="button" onclick="deleteInlineEntity('${encodeJsArg(modalState.currentDrawerTab)}', '${encodeJsArg(id || index)}')" class="p-1 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition cursor-pointer" title="حذف">
            <i data-lucide="trash-2" class="w-4 h-4"></i>
          </button>
        </div>
      `;
    }).join('');

    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch(e){}
    }
  } catch (err) {
    console.error('renderInlineDrawerList error:', err);
  }
}

// ملء قائمة تحديد قسم المعرض ديناميكياً
export function populateSectionTypeSelect(selectedVal = null) {
  const select = document.getElementById('modal-section-type');
  if (!select) return;

  const sections = getStoreSections();
  const currentVal = selectedVal || select.value || (sections.length > 0 ? sections[0] : '');

  let html = '';
  sections.forEach(sec => {
    const isSelected = (sec === currentVal);
    html += `<option value="${escapeHtml(sec)}" ${isSelected ? 'selected' : ''}>${escapeHtml(sec)}</option>`;
  });
  html += `<option value="__custom_section__" ${currentVal === '__custom_section__' ? 'selected' : ''}>+ تصنيف أو زاوية مخصصة...</option>`;

  select.innerHTML = html;
  if (currentVal && (sections.includes(currentVal) || currentVal === '__custom_section__')) {
    select.value = currentVal;
  }
}

// عرض معايير الـ VM التفاعلية حسب القسم مع إمكانية التعديل والحذف المباشر
export function renderCategoryChecklist(categoryName) {
  const container = document.getElementById('category-checklist-container');
  if (!container) return;

  const effectiveCategory = (categoryName === '__custom_section__') ? 'default' : categoryName;
  const standards = getSectionStandards(effectiveCategory);
  const counterEl = document.getElementById('disclosure-checklist-counter');

  if (!standards || standards.length === 0) {
    if (counterEl) counterEl.innerText = 'المعايير 0/0';
    container.innerHTML = `
      <div class="col-span-full py-4 text-center text-xs text-slate-400 bg-corp-900/40 rounded-xl border border-dashed border-corp-800">
        <span>لا توجد معايير مسجلة لهذا القسم حالياً.</span>
        <button type="button" onclick="openInlineAddStandard()" class="text-gold-400 font-bold underline mr-1 hover:text-gold-300">
          انقر هنا لإضافة أول معيار +
        </button>
      </div>
    `;
    return;
  }

  const checkedCount = standards.filter(std => modalState.activeModalChecklist.includes(std)).length;
  if (counterEl) counterEl.innerText = `المعايير ${checkedCount}/${standards.length}`;

  container.innerHTML = standards.map((std, idx) => {
    const isChecked = modalState.activeModalChecklist.includes(std);
    const jsStd = encodeJsArg(std);
    const jsCat = encodeJsArg(effectiveCategory);

    return `
      <div class="group relative rounded-xl text-[11px] font-semibold border transition flex items-center justify-between gap-1.5 p-1.5 ${
        isChecked
          ? 'bg-gold-500/15 border-gold-400 text-gold-300 ring-1 ring-gold-500 shadow-sm'
          : 'bg-corp-900 border-corp-800 text-slate-300 hover:border-corp-700'
      }">
        <button type="button" onclick="toggleChecklistItem('${jsStd}')" class="flex-1 text-right flex items-start gap-2 min-w-0 py-0.5">
          <span class="w-4 h-4 rounded-md flex items-center justify-center shrink-0 mt-0.5 border ${
            isChecked
              ? 'bg-gold-500 text-slate-950 border-gold-400 font-black text-xs'
              : 'border-corp-700 bg-corp-950 text-transparent'
          }">✓</span>
          <span class="leading-snug break-words">${escapeHtml(std)}</span>
        </button>
        <div class="flex items-center gap-0.5 shrink-0 pr-1">
          <button type="button" onclick="openEditStandardModal('${jsCat}', '${jsStd}')" class="p-1 text-slate-400 hover:text-gold-400 hover:bg-gold-500/10 rounded-lg transition" title="تعديل نص المعيار">
            <i data-lucide="pencil" class="w-3 h-3"></i>
          </button>
          <button type="button" onclick="confirmDeleteStandard('${jsCat}', '${jsStd}')" class="p-1 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition" title="حذف المعيار">
            <i data-lucide="trash-2" class="w-3 h-3"></i>
          </button>
        </div>
      </div>
    `;
  }).join('');

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch(e){}
  }
}

// رسم عناصر نافذة إدارة وتخصيص أقسام المعرض ومعايير الـ VM
export function renderSectionManager() {
  const sectionsListContainer = document.getElementById('sec-mgr-sections-list');
  const standardsListContainer = document.getElementById('sec-mgr-standards-list');
  const activeSectionTitle = document.getElementById('sec-mgr-active-section-title');
  const sectionsCountBadge = document.getElementById('sec-mgr-sections-count');
  const standardsCountBadge = document.getElementById('sec-mgr-standards-count');

  const sections = getStoreSections();
  if (sectionsCountBadge) sectionsCountBadge.innerText = sections.length;

  if (!modalState.selectedManagerSection || !sections.includes(modalState.selectedManagerSection)) {
    modalState.selectedManagerSection = sections.length > 0 ? sections[0] : '';
  }

  const currentSection = modalState.selectedManagerSection;
  if (activeSectionTitle) {
    activeSectionTitle.innerText = currentSection || 'اختر قسماً';
  }

  // 1. رسم قائمة الأقسام
  if (sectionsListContainer) {
    if (sections.length === 0) {
      sectionsListContainer.innerHTML = '<div class="p-4 text-center text-xs text-slate-500">لا توجد أقسام مسجلة</div>';
    } else {
      sectionsListContainer.innerHTML = sections.map(sec => {
        const isSelected = (sec === currentSection);
        const standards = getSectionStandards(sec);
        const jsSec = encodeJsArg(sec);

        return `
          <div class="px-3 py-2.5 rounded-xl border flex items-center justify-between gap-2 transition cursor-pointer ${
            isSelected 
              ? 'bg-gold-500/15 border-gold-500/60 text-gold-300 font-bold shadow-sm'
              : 'bg-corp-950/80 border-corp-800 text-slate-200 hover:border-corp-700'
          }" onclick="selectManagerSection('${jsSec}')">
            <div class="min-w-0 flex-1 flex items-center gap-2">
              <i data-lucide="layout-grid" class="w-3.5 h-3.5 ${isSelected ? 'text-gold-400' : 'text-slate-500'} shrink-0"></i>
              <span class="text-xs truncate">${escapeHtml(sec)}</span>
              <span class="text-[10px] font-bold px-1.5 py-0.2 rounded-full ${isSelected ? 'bg-gold-500/20 text-gold-300' : 'bg-corp-850 text-slate-400'}">${standards.length}</span>
            </div>
            <div class="flex items-center gap-1 shrink-0" onclick="event.stopPropagation();">
              <button type="button" onclick="promptRenameSection('${jsSec}')" class="p-1 text-slate-400 hover:text-gold-400 hover:bg-gold-500/10 rounded-lg transition" title="تعديل اسم القسم">
                <i data-lucide="edit-3" class="w-3.5 h-3.5"></i>
              </button>
              <button type="button" onclick="confirmDeleteStoreSection('${jsSec}')" class="p-1 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition" title="حذف القسم">
                <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
              </button>
            </div>
          </div>
        `;
      }).join('');
    }
  }

  // 2. رسم معايير القسم المختار
  if (standardsListContainer) {
    if (!currentSection) {
      standardsListContainer.innerHTML = '<div class="p-6 text-center text-xs text-slate-500">اختر قسماً من القائمة لعرض معاييره</div>';
      if (standardsCountBadge) standardsCountBadge.innerText = '0';
    } else {
      const standards = getSectionStandards(currentSection);
      if (standardsCountBadge) standardsCountBadge.innerText = standards.length;

      if (standards.length === 0) {
        standardsListContainer.innerHTML = `
          <div class="p-6 text-center text-xs text-slate-400 border border-dashed border-corp-800 rounded-xl bg-corp-950/40">
            <span>لا توجد معايير مسجلة لقسم "${escapeHtml(currentSection)}". اكتب معياراً في الحقل أعلاه وأضفه.</span>
          </div>
        `;
      } else {
        standardsListContainer.innerHTML = standards.map((std, idx) => {
          const jsStd = encodeJsArg(std);
          const jsSec = encodeJsArg(currentSection);
          return `
            <div class="px-3 py-2 bg-corp-950/90 border border-corp-800 rounded-xl flex items-center justify-between gap-2 hover:border-corp-700 transition">
              <div class="flex items-start gap-2 min-w-0 flex-1">
                <span class="w-4 h-4 rounded bg-corp-850 text-gold-400 text-[10px] font-bold flex items-center justify-center shrink-0 mt-0.5">#${idx + 1}</span>
                <span class="text-xs text-slate-200 leading-snug break-words">${escapeHtml(std)}</span>
              </div>
              <div class="flex items-center gap-1 shrink-0">
                <button type="button" onclick="openEditStandardModal('${jsSec}', '${jsStd}')" class="p-1 text-slate-400 hover:text-gold-400 hover:bg-gold-500/10 rounded-lg transition" title="تعديل المعيار">
                  <i data-lucide="pencil" class="w-3.5 h-3.5"></i>
                </button>
                <button type="button" onclick="confirmDeleteStandard('${jsSec}', '${jsStd}')" class="p-1 text-slate-400 hover:text-rose-400 hover:bg-rose-500/10 rounded-lg transition" title="حذف المعيار">
                  <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                </button>
              </div>
            </div>
          `;
        }).join('');
      }
    }
  }

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch(e){}
  }
}

// ==================== رندرة وسوم المعالجة السريعة (Quick Processing Tags) ====================
export function renderQuickTagsList() {
  const container = document.getElementById('modal-tags-list');
  if (!container) return;

  const tags = getQuickTags();
  container.innerHTML = '';

  tags.forEach(tag => {
    const isSelected = modalState.activeModalTags && (
      modalState.activeModalTags.includes(tag) || 
      modalState.activeModalTags.some(t => t.trim().toLowerCase() === tag.trim().toLowerCase())
    );

    const chip = document.createElement('div');
    chip.className = `group inline-flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-lg border transition select-none cursor-pointer ${
      isSelected
        ? 'bg-gold-500 text-slate-950 font-bold border-gold-400 shadow-sm'
        : 'bg-corp-950 border-corp-700 text-slate-300 hover:border-gold-500/50 hover:text-slate-100'
    }`;

    // زر نص الوسم للتحديد السريع
    const labelSpan = document.createElement('span');
    labelSpan.innerText = tag;
    labelSpan.className = 'py-0.5';
    labelSpan.onclick = () => {
      if (typeof window.toggleModalTag === 'function') {
        window.toggleModalTag(chip, tag);
      }
    };
    chip.appendChild(labelSpan);

    // زر الحذف المصغر
    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.title = `حذف وسم "${tag}"`;
    delBtn.className = `w-4 h-4 rounded-full flex items-center justify-center text-[11px] font-black opacity-60 hover:opacity-100 hover:bg-rose-500 hover:text-white transition ${
      isSelected ? 'text-slate-900' : 'text-slate-400'
    }`;
    delBtn.innerHTML = '×';
    delBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.confirmDeleteQuickTag === 'function') {
        window.confirmDeleteQuickTag(tag, e);
      }
    };
    chip.appendChild(delBtn);

    container.appendChild(chip);
  });

  // زر "+ وسم جديد"
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'text-xs px-2.5 py-1 rounded-lg border border-dashed border-gold-500/50 text-gold-400 hover:text-gold-300 hover:bg-gold-500/10 transition inline-flex items-center gap-1 font-bold';
  addBtn.innerHTML = '<span class="text-sm font-black leading-none">+</span><span>وسم جديد</span>';
  addBtn.onclick = () => {
    if (typeof window.toggleInlineAddTag === 'function') {
      window.toggleInlineAddTag(true);
    }
  };
  container.appendChild(addBtn);

  const tagsCounterEl = document.getElementById('disclosure-tags-counter');
  if (tagsCounterEl) {
    const activeCount = Array.isArray(modalState.activeModalTags) ? modalState.activeModalTags.length : 0;
    tagsCounterEl.innerText = `الوسوم ${activeCount}`;
  }

  if (window.lucide && typeof lucide.createIcons === 'function') {
    try { lucide.createIcons(); } catch(e){}
  }
}

// ==================== رندرة خيارات المسؤول عن التنفيذ (Quick Assignees) ====================
export function renderQuickAssigneesList() {
  const container = document.getElementById('quick-assignees-container');
  if (!container) return;

  const assignees = getQuickAssignees();
  const inputEl = document.getElementById('modal-action-assignee');
  const currentValue = inputEl ? inputEl.value.trim() : '';

  container.innerHTML = '';

  assignees.forEach(role => {
    const isSelected = (currentValue === role);
    const item = document.createElement('div');
    item.className = `group inline-flex items-center gap-1 text-[10px] px-2 py-0.5 rounded border transition cursor-pointer select-none ${
      isSelected 
        ? 'bg-gold-500 text-slate-950 font-bold border-gold-400 shadow-sm'
        : 'bg-corp-850 hover:bg-corp-800 text-slate-300 border-corp-700 hover:border-gold-500/40'
    }`;

    const labelSpan = document.createElement('span');
    labelSpan.innerText = role;
    labelSpan.onclick = () => {
      if (typeof window.setQuickAssignee === 'function') {
        window.setQuickAssignee(role);
      }
    };
    item.appendChild(labelSpan);

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.title = `حذف "${role}" من الخيارات السريعة`;
    delBtn.className = `w-3.5 h-3.5 rounded flex items-center justify-center text-[10px] font-bold opacity-60 hover:opacity-100 hover:bg-rose-500 hover:text-white transition ${
      isSelected ? 'text-slate-900' : 'text-slate-400'
    }`;
    delBtn.innerHTML = '×';
    delBtn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (typeof window.confirmDeleteQuickAssignee === 'function') {
        window.confirmDeleteQuickAssignee(role, e);
      }
    };
    item.appendChild(delBtn);

    container.appendChild(item);
  });

  // زر "+ جهة"
  const addBtn = document.createElement('button');
  addBtn.type = 'button';
  addBtn.className = 'text-[10px] px-2 py-0.5 rounded border border-dashed border-gold-500/40 text-gold-400 hover:text-gold-300 hover:bg-gold-500/10 font-bold flex items-center gap-0.5 transition';
  addBtn.innerHTML = '<span>+ جهة تكليف</span>';
  addBtn.onclick = () => {
    if (typeof window.toggleInlineAddAssignee === 'function') {
      window.toggleInlineAddAssignee(true);
    }
  };
  container.appendChild(addBtn);
}

// استخراج تنسيق التحجيم والمحاذاة للصور
export function getImageTransformStyle(cfg) {
  if (!cfg) return '';
  const scale = (typeof cfg.scale === 'number' ? cfg.scale : 100) / 100;
  const align = cfg.align || 'center';
  const pos = (align === 'top') ? 'top center' : (align === 'bottom' ? 'bottom center' : 'center center');
  return `transform: scale(${scale}); transform-origin: ${pos}; object-position: ${pos};`;
}

// تحديث شريط الفلترة السريع بحالات الأقسام وعداداته العربية الحية دون تعديل بيانات الجولة
export function renderAuditStatusFilterBar(sectionsList = null) {
  const bar = document.getElementById('audit-status-filter-bar');
  if (!bar) return;

  const sections = Array.isArray(sectionsList) ? sectionsList : (currentAudit.sections || []);
  let resolvedCount = 0;
  let followupCount = 0;
  let actionCount = 0;

  sections.forEach(sec => {
    const statuses = getSectionStatuses(sec);
    if (statuses.includes('resolved')) resolvedCount++;
    if (statuses.includes('store_followup')) followupCount++;
    if (statuses.includes('management_action')) actionCount++;
  });

  const countAllEl = document.getElementById('filter-count-all');
  const countResEl = document.getElementById('filter-count-resolved');
  const countFolEl = document.getElementById('filter-count-followup');
  const countActEl = document.getElementById('filter-count-action');

  if (countAllEl) countAllEl.innerText = `(${sections.length})`;
  if (countResEl) countResEl.innerText = `(${resolvedCount})`;
  if (countFolEl) countFolEl.innerText = `(${followupCount})`;
  if (countActEl) countActEl.innerText = `(${actionCount})`;

  const activeFilter = modalState.auditStatusFilter || 'all';
  bar.querySelectorAll('.samx-filter-pill').forEach(btn => {
    const isMatch = btn.getAttribute('data-filter') === activeFilter;
    btn.classList.toggle('is-active', isMatch);
    btn.setAttribute('aria-selected', isMatch ? 'true' : 'false');
  });
}

// رسم فهرس الأقسام الثابت لشاشات سطح المكتب (>= 1280px) مع ملخص الجاهزية والمتابعات المفتوحة
export function renderDesktopSectionsIndex() {
  const indexEl = document.getElementById('desktop-sections-index');
  if (!indexEl) return;

  const sections = currentAudit.sections || [];
  const score = calculateReadinessScore(currentAudit);
  let followupCount = 0;
  let actionCount = 0;

  sections.forEach(sec => {
    const statuses = getSectionStatuses(sec);
    if (statuses.includes('store_followup')) followupCount++;
    if (statuses.includes('management_action')) actionCount++;
  });

  const pendingTotal = followupCount + actionCount;
  let scoreToneClass = 'text-slate-400';
  let scoreBarClass = 'bg-slate-600';
  if (sections.length > 0) {
    if (score.percent >= 88) {
      scoreToneClass = 'text-emerald-400';
      scoreBarClass = 'bg-emerald-500';
    } else if (score.percent >= 75) {
      scoreToneClass = 'text-amber-400';
      scoreBarClass = 'bg-amber-500';
    } else {
      scoreToneClass = 'text-rose-400';
      scoreBarClass = 'bg-rose-500';
    }
  }

  const listHtml = sections.length === 0
    ? `<div class="text-center py-6 px-3 rounded-xl bg-corp-950/60 border border-dashed border-corp-800 text-[11px] text-slate-400 leading-relaxed">لا توجد أقسام موثقة بعد في هذه الجولة.</div>`
    : sections.map((sec, idx) => {
        const statuses = getSectionStatuses(sec);
        const hasAction = statuses.includes('management_action');
        const hasFollowup = statuses.includes('store_followup');
        const dotColor = hasAction
          ? 'bg-rose-400'
          : (hasFollowup ? 'bg-amber-400' : 'bg-emerald-400');
        const dotTitle = hasAction
          ? 'صيانة / تدخل إداري'
          : (hasFollowup ? 'متابعة للفرع' : 'منجز');
        const secIdArg = encodeJsArg(sec.id);
        const secTitle = escapeHtml(sec.title || `القسم ${idx + 1}`);
        return `
          <button type="button" onclick="scrollToAuditSection('${secIdArg}')" class="w-full flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-corp-950/60 hover:bg-corp-850 border border-corp-800/80 hover:border-gold-500/40 text-right transition cursor-pointer group" title="${secTitle}">
            <div class="flex items-center gap-2 min-w-0">
              <span class="w-2 h-2 rounded-full ${dotColor} shrink-0" title="${dotTitle}"></span>
              <span class="text-[10px] font-mono font-bold text-slate-400 shrink-0 tabular-nums">#${idx + 1}</span>
              <span class="text-xs font-bold text-slate-200 group-hover:text-white truncate">${secTitle}</span>
            </div>
            <span class="text-[10px] text-slate-500 group-hover:text-gold-400 shrink-0">↙</span>
          </button>
        `;
      }).join('');

  indexEl.innerHTML = `
    <div class="flex items-center justify-between pb-2.5 border-b border-corp-800">
      <div class="flex items-center gap-2">
        <i data-lucide="list-tree" class="w-4 h-4 text-gold-500"></i>
        <h3 class="text-xs font-black text-white">فهرس أقسام الجولة</h3>
      </div>
      <span class="px-2 py-0.5 rounded-full bg-corp-950 border border-corp-800 text-[10px] font-black text-gold-400 tabular-nums">${sections.length}</span>
    </div>

    <!-- ملخص جاهزية المعرض الحي -->
    <div class="p-3 rounded-xl bg-corp-950/80 border border-corp-800 space-y-2">
      <div class="flex items-center justify-between text-[11px]">
        <span class="text-slate-400 font-bold">جاهزية المعرض الحية</span>
        <span class="font-black text-sm tabular-nums ${scoreToneClass}">${sections.length > 0 ? `${score.percent}%` : '—'}</span>
      </div>
      <div class="w-full h-1.5 rounded-full bg-corp-800 overflow-hidden">
        <div class="h-full rounded-full transition-all duration-300 ${scoreBarClass}" style="width: ${sections.length > 0 ? score.percent : 0}%;"></div>
      </div>
      <div class="flex items-center justify-between gap-2 pt-0.5">
        <span class="text-[10px] text-slate-400 truncate">${sections.length > 0 ? escapeHtml(score.label) : 'بانتظار توثيق الأقسام'}</span>
        <button type="button" onclick="openSmartAuditorModal()" class="text-[10px] font-bold text-gold-400 hover:underline shrink-0 cursor-pointer">المدقق الذكي</button>
      </div>
    </div>

    <!-- ملخص بنود المتابعة المفتوحة -->
    <div class="grid grid-cols-2 gap-2 text-center">
      <button type="button" onclick="setAuditStatusFilter('store_followup')" class="p-2 rounded-xl bg-amber-950/30 border border-amber-500/25 hover:border-amber-400/60 transition cursor-pointer">
        <span class="block text-[10px] text-amber-300 font-bold">متابعة فرع</span>
        <span class="text-sm font-black text-amber-400 tabular-nums">${followupCount}</span>
      </button>
      <button type="button" onclick="setAuditStatusFilter('management_action')" class="p-2 rounded-xl bg-rose-950/30 border border-rose-500/25 hover:border-rose-400/60 transition cursor-pointer">
        <span class="block text-[10px] text-rose-300 font-bold">صيانة / تدخل</span>
        <span class="text-sm font-black text-rose-400 tabular-nums">${actionCount}</span>
      </button>
    </div>

    ${pendingTotal > 0 ? `
      <div class="text-[10.5px] font-bold text-amber-300 bg-corp-950/70 border border-corp-800 rounded-lg px-2.5 py-1.5 flex items-center justify-between">
        <span>إجمالي البنود المفتوحة</span>
        <span class="tabular-nums text-amber-400 font-black">${pendingTotal}</span>
      </div>
    ` : ''}

    <!-- قائمة التنقل السريع بين الأقسام -->
    <div class="flex-1 overflow-y-auto space-y-1.5 pe-0.5 max-h-[46vh]">
      ${listHtml}
    </div>
  `;
}

// عرض بطاقات الأقسام في شاشة الجولة الميدانية
export function renderAuditCards(customSections = null) {
  const container = document.getElementById('audit-cards-container');
  const emptyState = document.getElementById('audit-empty-state');
  if (!container) return;
  container.innerHTML = '';

  const sections = Array.isArray(customSections) ? customSections : (currentAudit.sections || []);
  renderAuditStatusFilterBar(sections);
  renderDesktopSectionsIndex();

  if (sections.length === 0) {
    if (emptyState) emptyState.classList.remove('hidden');
    updateKPIs();
    return;
  }

  if (emptyState) emptyState.classList.add('hidden');

  const activeFilter = modalState.auditStatusFilter || 'all';
  const filteredEntries = sections
    .map((sec, origIdx) => ({ sec, origIdx }))
    .filter(({ sec }) => {
      if (activeFilter === 'all') return true;
      return getSectionStatuses(sec).includes(activeFilter);
    });

  if (filteredEntries.length === 0) {
    container.innerHTML = `
      <div class="text-center py-12 px-6 bg-corp-900/60 rounded-2xl border border-dashed border-corp-800 space-y-3">
        <p class="text-sm font-bold text-white">لا توجد أقسام مطابقة لهذا الفلتر حالياً</p>
        <p class="text-xs text-slate-400">يمكنك عرض كافة أقسام الجولة بالضغط على الزر أدناه.</p>
        <button type="button" onclick="setAuditStatusFilter('all')" class="bg-gold-500 hover:bg-gold-400 text-slate-950 font-black text-xs px-4 py-2 rounded-xl shadow transition active:scale-95 cursor-pointer">
          عرض الكل (${sections.length})
        </button>
      </div>
    `;
    updateKPIs();
    return;
  }

  filteredEntries.forEach(({ sec, origIdx: idx }) => {
    const card = document.createElement('div');
    card.id = `audit-card-${sec.id}`;
    card.className = "bg-corp-900 border border-corp-800 rounded-2xl p-4 md:p-5 shadow-md hover:border-corp-700 transition";
    
    const tagsHtml = (sec.tags || []).map(t => `
      <span class="bg-corp-900 border border-corp-700/80 text-gold-400 text-[11px] px-2.5 py-1 rounded-full font-medium inline-flex items-center gap-1 shadow-xs">
        <i data-lucide="tag" class="w-3 h-3 text-gold-500"></i>
        <span>${wrapEnglishBidiHtml(String(t || ''))}</span>
      </span>
    `).join('');

    const statusBadgeHtml = getStatusBadgeHtml(sec);
    const safeBefore = safeImgSrc(sec.beforeImg, '');
    const safeAfter = safeImgSrc(sec.afterImg, '');
    const hasBoth = safeBefore && safeAfter && !safeBefore.includes('placehold.co') && !safeAfter.includes('placehold.co');
    const isSlider = hasBoth && modalState.cardViewModes[sec.id] === 'slider';
    const beforeStyle = getImageTransformStyle(sec.beforeConfig);
    const afterStyle = getImageTransformStyle(sec.afterConfig);
    const panoStyle = getImageTransformStyle(sec.afterConfig || sec.beforeConfig);
    const jsSecId = encodeJsArg(sec.id);
    const jsTitle = encodeJsArg(sec.title);
    const escBefore = escapeHtml(safeBefore);
    const escAfter = escapeHtml(safeAfter);
    const jsBefore = encodeJsArg(safeBefore);
    const jsAfter = encodeJsArg(safeAfter);
    const jsPano = encodeJsArg(safeAfter || safeBefore);

    card.innerHTML = `
      <!-- 1. ترويسة بطاقة القسم: توسيط الرقم والاسم في منتصف السطر مع حفظ توازن الأزرار -->
      <div class="flex items-center justify-between pb-2.5 mb-2.5 border-b border-corp-800">
        <div class="hidden sm:flex w-24"></div>
        <div class="flex items-center justify-center gap-2.5 mx-auto text-center">
          <span class="min-w-[28px] h-7 px-1.5 rounded-lg bg-corp-800 text-gold-400 font-black text-xs flex items-center justify-center border border-corp-700 shadow-sm whitespace-nowrap tabular-nums" dir="ltr">#${idx + 1}</span>
          <h3 class="font-black text-sm md:text-base text-white tracking-tight text-center">${wrapEnglishBidiHtml(sec.title || `القسم ${idx + 1}`)}</h3>
        </div>
        <div class="flex items-center gap-1.5 shrink-0">
          <button onclick="moveSection(${idx}, -1)" ${idx === 0 ? 'disabled class="opacity-30 p-1.5"' : 'class="text-slate-400 hover:text-white p-1.5 hover:bg-corp-800 rounded-lg"'} title="نقل لأعلى">
            <i data-lucide="arrow-up" class="w-4 h-4"></i>
          </button>
          <button onclick="moveSection(${idx}, 1)" ${idx === currentAudit.sections.length - 1 ? 'disabled class="opacity-30 p-1.5"' : 'class="text-slate-400 hover:text-white p-1.5 hover:bg-corp-800 rounded-lg"'} title="نقل لأسفل">
            <i data-lucide="arrow-down" class="w-4 h-4"></i>
          </button>
          <button onclick="editSectionEntry('${jsSecId}')" class="text-slate-300 hover:text-gold-400 p-1.5 hover:bg-corp-800 rounded-lg" title="تعديل">
            <i data-lucide="edit-3" class="w-4 h-4"></i>
          </button>
          <button onclick="deleteSectionEntry('${jsSecId}')" class="text-rose-400 hover:text-rose-300 p-1.5 hover:bg-rose-950/40 rounded-lg" title="حذف">
            <i data-lucide="trash-2" class="w-4 h-4"></i>
          </button>
        </div>
      </div>

      <!-- 2. شريط الإجراءات والوسوم السريعة المستقل (Dedicated Action Bar) أسفل العنوان وقبل الصور -->
      <div class="w-full bg-corp-950/80 border border-corp-800 rounded-xl px-3 py-2 mb-3 flex items-center justify-center flex-wrap gap-2 shadow-inner">
        ${statusBadgeHtml}
        ${tagsHtml}
      </div>

      <!-- شريط التحكم بنمط العرض والتأشير -->
      <div class="flex flex-wrap items-center justify-between gap-2 mb-2.5">
        ${hasBoth ? `
          <button type="button" onclick="toggleCardViewMode('${jsSecId}')" class="text-[11px] px-2.5 py-1 rounded-lg border flex items-center gap-1.5 font-bold transition ${isSlider ? 'bg-gold-500 text-slate-950 border-gold-400 shadow' : 'bg-corp-950 text-slate-400 border-corp-800 hover:text-white'}">
            <i data-lucide="${isSlider ? 'layout-grid' : 'columns'}" class="w-3.5 h-3.5"></i>
            <span>${isSlider ? 'عرض جنباً إلى جنب' : 'مقارنة منزلقة تفاعلية ↔'}</span>
          </button>
        ` : '<div></div>'}
        
        <button type="button" onclick="openAnnotatorForSection('${jsSecId}')" class="text-[11px] px-2.5 py-1 rounded-lg border border-rose-500/40 bg-rose-950/40 hover:bg-rose-900/60 text-rose-300 flex items-center gap-1.5 font-bold transition active:scale-95">
          <i data-lucide="pen-tool" class="w-3.5 h-3.5 text-rose-400"></i>
          <span>أشر على صورة قبل</span>
        </button>
      </div>

      <!-- عرض الصور: وفق نمط التخطيط (بانوراما عريضة / بانوراما مكدسة / مقارنة جانبية) -->
      ${isSlider ? `
        <div class="relative w-full aspect-video rounded-xl overflow-hidden select-none bg-corp-950 border border-corp-800 mb-3 shadow-inner" id="slider-box-${escapeHtml(sec.id)}">
          <img src="${escAfter}" class="absolute inset-0 w-full h-full object-cover pointer-events-none">
          <div class="absolute top-2 left-1/2 -translate-x-1/2 z-10 pointer-events-none flex items-center justify-center px-3 py-0.5 rounded-full bg-[#064e3b]/90 text-emerald-200 border border-emerald-500/50 shadow text-[10px] font-bold select-none" dir="ltr">
            <span>After</span>
          </div>

          <img id="slider-before-img-${escapeHtml(sec.id)}" src="${escBefore}" class="absolute inset-0 w-full h-full object-cover pointer-events-none z-10" style="clip-path: polygon(0 0, 50% 0, 50% 100%, 0 100%);">
          <div class="absolute top-2 right-4 z-20 pointer-events-none flex items-center justify-center px-3 py-0.5 rounded-full bg-[#881337]/90 text-rose-200 border border-rose-500/50 shadow text-[10px] font-bold select-none" dir="ltr">
            <span>Before</span>
          </div>

          <div id="slider-handle-${escapeHtml(sec.id)}" class="absolute top-0 bottom-0 pointer-events-none z-20 flex items-center justify-center -translate-x-1/2" style="left: 50%;">
            <div class="w-0.5 h-full bg-gold-400 shadow-xl"></div>
            <div class="absolute w-8 h-8 bg-gold-500 text-slate-950 rounded-full shadow-2xl flex items-center justify-center border-2 border-slate-900 font-black text-xs">
              ↔
            </div>
          </div>

          <input type="range" min="0" max="100" value="50" oninput="updateSliderPosition('${jsSecId}', this.value)" class="absolute inset-0 w-full h-full opacity-0 cursor-ew-resize z-30" style="margin: 0; padding: 0;">
        </div>
      ` : (sec.layoutType === 'dual_panorama' ? `
        <!-- عرض بانوراما مزدوجة مرنة (خيارات: متجانبتان أفقياً أو فوق بعضهما عمودياً) -->
        <div class="mb-3.5">
          <div class="flex justify-center w-full mb-1.5">
            <div class="inline-flex items-center justify-center px-4 py-1 rounded-full bg-slate-900 text-amber-300 border border-amber-500 shadow-md text-xs font-black tracking-wide select-none" dir="rtl">
              <span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse mr-1"></span>
              <span>${sec.panoramaTitle ? escapeHtml(sec.panoramaTitle) : 'عرض بانورامي مزدوج (Dual Panorama View)'}</span>
            </div>
          </div>
          ${sec.panoramaOrientation === 'stacked_vertical' ? `
            <div class="space-y-3">
              <div class="relative rounded-2xl overflow-hidden border border-amber-500/40 bg-corp-950 aspect-[21/9] sm:aspect-[16/7] w-full group cursor-pointer shadow-md" onclick="openLightbox('${jsBefore}', '${jsTitle} - Panorama 1')">
                <img src="${escBefore || 'https://placehold.co/1200x500/0f172a/94a3b8?text=Panorama+1'}" style="${beforeStyle}" class="w-full h-full object-cover transition duration-300">
                <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
                  <i data-lucide="zoom-in" class="w-4 h-4"></i>
                  <span>تكبير بانوراما 1</span>
                </div>
              </div>
              <div class="relative rounded-2xl overflow-hidden border border-amber-500/40 bg-corp-950 aspect-[21/9] sm:aspect-[16/7] w-full group cursor-pointer shadow-md" onclick="openLightbox('${jsAfter}', '${jsTitle} - Panorama 2')">
                <img src="${escAfter || 'https://placehold.co/1200x500/0f172a/94a3b8?text=Panorama+2'}" style="${afterStyle}" class="w-full h-full object-cover transition duration-300">
                <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
                  <i data-lucide="zoom-in" class="w-4 h-4"></i>
                  <span>تكبير بانوراما 2</span>
                </div>
              </div>
            </div>
          ` : `
            <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div class="relative rounded-2xl overflow-hidden border border-amber-500/40 bg-corp-950 aspect-[16/9] w-full group cursor-pointer shadow-md" onclick="openLightbox('${jsBefore}', '${jsTitle} - Panorama 1')">
                <img src="${escBefore || 'https://placehold.co/1200x675/0f172a/94a3b8?text=Panorama+1'}" style="${beforeStyle}" class="w-full h-full object-cover transition duration-300">
                <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
                  <i data-lucide="zoom-in" class="w-4 h-4"></i>
                  <span>تكبير بانوراما 1</span>
                </div>
              </div>
              <div class="relative rounded-2xl overflow-hidden border border-amber-500/40 bg-corp-950 aspect-[16/9] w-full group cursor-pointer shadow-md" onclick="openLightbox('${jsAfter}', '${jsTitle} - Panorama 2')">
                <img src="${escAfter || 'https://placehold.co/1200x675/0f172a/94a3b8?text=Panorama+2'}" style="${afterStyle}" class="w-full h-full object-cover transition duration-300">
                <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
                  <i data-lucide="zoom-in" class="w-4 h-4"></i>
                  <span>تكبير بانوراما 2</span>
                </div>
              </div>
            </div>
          `}
        </div>
      ` : (sec.layoutType === 'single_panorama' ? `
        <!-- عرض بانوراما عريضة موحدة مع شارة مخصصة موسطة فوق الصورة تماماً -->
        <div class="mb-3.5">
          <div class="flex justify-center w-full mb-1.5">
            <div class="inline-flex items-center justify-center px-4 py-1 rounded-full bg-slate-900 text-amber-300 border border-amber-500 shadow-md text-xs font-black tracking-wide select-none" dir="rtl">
              <span class="w-2 h-2 rounded-full bg-amber-400 animate-pulse mr-1"></span>
              <span>${sec.panoramaTitle ? escapeHtml(sec.panoramaTitle) : 'نظرة بانورامية شاملة (Panorama View)'}</span>
            </div>
          </div>
          <div class="relative rounded-2xl overflow-hidden border border-amber-500/40 bg-corp-950 aspect-[21/9] sm:aspect-[16/7] w-full group cursor-pointer shadow-md" onclick="openLightbox('${jsPano}', '${jsTitle} - Panorama')">
            <img src="${escAfter || escBefore || 'https://placehold.co/1200x500/0f172a/94a3b8?text=No+Panorama+Image'}" style="${panoStyle}" class="w-full h-full object-cover transition duration-300">
            <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
              <i data-lucide="zoom-in" class="w-4 h-4"></i>
              <span>تكبير البانوراما</span>
            </div>
          </div>
        </div>
      ` : (sec.layoutType === 'stacked_panorama' ? `
        <!-- عرض بانوراما رأسية مكدسة مع شارات مخصصة فوق كل صورة -->
        <div class="space-y-3 mb-3.5">
          ${sec.panoramaTitle ? `
            <div class="flex justify-center w-full mb-1">
              <div class="inline-flex items-center justify-center px-4 py-1 rounded-full bg-slate-900 text-amber-300 border border-amber-500 shadow-md text-xs font-black tracking-wide select-none" dir="rtl">
                <span>${escapeHtml(sec.panoramaTitle)}</span>
              </div>
            </div>
          ` : ''}
          <div>
            <div class="flex justify-center w-full mb-1.5">
              <div class="inline-flex items-center justify-center px-3.5 py-0.5 rounded-full bg-[#881337]/90 text-rose-100 border border-rose-400/60 backdrop-blur-md shadow-sm text-[10px] font-bold tracking-wide select-none" dir="ltr">
                <span>Before</span>
              </div>
            </div>
            <div class="relative rounded-2xl overflow-hidden border border-rose-500/40 bg-corp-950 aspect-[21/9] sm:aspect-[16/7] w-full group cursor-pointer shadow-md" onclick="openLightbox('${jsBefore}', '${jsTitle} - Before')">
              <img src="${escBefore || 'https://placehold.co/1200x500/0f172a/94a3b8?text=No+Image'}" style="${beforeStyle}" class="w-full h-full object-cover transition duration-300">
              <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
                <i data-lucide="zoom-in" class="w-4 h-4"></i>
                <span>تكبير الصورة</span>
              </div>
            </div>
          </div>
          <div>
            <div class="flex justify-center w-full mb-1.5">
              <div class="inline-flex items-center justify-center px-3.5 py-0.5 rounded-full bg-[#064e3b]/90 text-emerald-100 border border-emerald-400/60 backdrop-blur-md shadow-sm text-[10px] font-bold tracking-wide select-none" dir="ltr">
                <span>After</span>
              </div>
            </div>
            <div class="relative rounded-2xl overflow-hidden border border-emerald-500/40 bg-corp-950 aspect-[21/9] sm:aspect-[16/7] w-full group cursor-pointer shadow-md" onclick="openLightbox('${jsAfter}', '${jsTitle} - After')">
              <img src="${escAfter || 'https://placehold.co/1200x500/0f172a/94a3b8?text=No+Image'}" style="${afterStyle}" class="w-full h-full object-cover transition duration-300">
              <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
                <i data-lucide="zoom-in" class="w-4 h-4"></i>
                <span>تكبير الصورة</span>
              </div>
            </div>
          </div>
        </div>
      ` : `
        <!-- مقارنة جانبية افتراضية مع شارات خارجية والتقاط مباشر للصور الناقصة -->
        <div class="grid grid-cols-2 gap-3.5 mb-3.5">
          <!-- اليمين: قبل التعديل -->
          <div class="flex flex-col">
            <div class="flex justify-center w-full mb-1.5">
              <div class="inline-flex items-center justify-center px-3.5 py-0.5 rounded-full bg-[#881337]/90 text-rose-100 border border-rose-400/60 backdrop-blur-md shadow-sm text-[10px] font-bold tracking-wide select-none" dir="ltr">
                <span>Before</span>
              </div>
            </div>
            ${safeBefore && !safeBefore.includes('placehold.co') ? `
              <div class="relative rounded-2xl overflow-hidden border border-rose-500/40 bg-corp-950 aspect-[16/10] sm:aspect-[4/3] group cursor-pointer shadow-md" onclick="openLightbox('${jsBefore}', '${jsTitle} - Before')">
                <img src="${escBefore}" style="${beforeStyle}" class="w-full h-full object-cover transition duration-300">
                <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
                  <i data-lucide="zoom-in" class="w-4 h-4"></i>
                  <span>تكبير الصورة</span>
                </div>
              </div>
            ` : `
              <label class="samx-quick-capture-box relative rounded-2xl aspect-[16/10] sm:aspect-[4/3] flex flex-col items-center justify-center gap-1.5 p-3 cursor-pointer text-center select-none shadow-sm" title="التقاط أو اختيار صورة قبل التعديل مباشرة">
                <input type="file" accept="image/*" capture="environment" class="sr-only" onchange="quickCaptureSectionImage('${jsSecId}', 'before', event)">
                <span class="w-10 h-10 rounded-xl bg-rose-500/15 text-rose-400 border border-rose-500/30 flex items-center justify-center text-base">📷</span>
                <span class="text-xs font-black text-white">📷 التقاط قبل</span>
                <span class="text-[10px] text-slate-400 hidden sm:inline">التقاط مباشر من الكاميرا أو المعرض</span>
              </label>
            `}
          </div>

          <!-- اليسار: بعد التنفيذ والتعديل -->
          <div class="flex flex-col">
            <div class="flex justify-center w-full mb-1.5">
              <div class="inline-flex items-center justify-center px-3.5 py-0.5 rounded-full bg-[#064e3b]/90 text-emerald-100 border border-emerald-400/60 backdrop-blur-md shadow-sm text-[10px] font-bold tracking-wide select-none" dir="ltr">
                <span>After</span>
              </div>
            </div>
            ${safeAfter && !safeAfter.includes('placehold.co') ? `
              <div class="relative rounded-2xl overflow-hidden border border-emerald-500/40 bg-corp-950 aspect-[16/10] sm:aspect-[4/3] group cursor-pointer shadow-md" onclick="openLightbox('${jsAfter}', '${jsTitle} - After')">
                <img src="${escAfter}" style="${afterStyle}" class="w-full h-full object-cover transition duration-300">
                <div class="absolute inset-0 bg-black/40 opacity-0 group-hover:opacity-100 transition flex items-center justify-center text-white text-xs font-semibold gap-1">
                  <i data-lucide="zoom-in" class="w-4 h-4"></i>
                  <span>تكبير الصورة</span>
                </div>
              </div>
            ` : `
              <label class="samx-quick-capture-box relative rounded-2xl aspect-[16/10] sm:aspect-[4/3] flex flex-col items-center justify-center gap-1.5 p-3 cursor-pointer text-center select-none shadow-sm" title="التقاط أو اختيار صورة بعد التعديل مباشرة">
                <input type="file" accept="image/*" capture="environment" class="sr-only" onchange="quickCaptureSectionImage('${jsSecId}', 'after', event)">
                <span class="w-10 h-10 rounded-xl bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 flex items-center justify-center text-base">📷</span>
                <span class="text-xs font-black text-white">📷 التقاط بعد</span>
                <span class="text-[10px] text-slate-400 hidden sm:inline">التقاط مباشر من الكاميرا أو المعرض</span>
              </label>
            `}
          </div>
        </div>
      `)))}

      <!-- بنود معايير وملاحظات الـ VM للقسم -->
      ${sec.checklist && sec.checklist.length > 0 ? `
        <div class="mb-3 bg-corp-950/70 p-2.5 rounded-xl border border-corp-800">
          <span class="text-[11px] font-bold text-gold-400 block mb-1.5 flex items-center gap-1.5">
            <i data-lucide="check-check" class="w-3.5 h-3.5 text-gold-500"></i>
            <span>معايير وملاحظات الـ VM بالقسم (${sec.checklist.length}):</span>
          </span>
          <div class="flex flex-wrap gap-1.5">
            ${sec.checklist.map(c => {
              const isNeg = isNegativeOrUnappliedFinding(c, null);
              const isResolvedCard = getSectionStatuses(sec).includes('resolved');
              if (isNeg) {
                return `
                  <span class="bg-rose-500/10 text-rose-300 border border-rose-500/30 text-[10px] px-2 py-0.5 rounded-md flex items-center gap-1 font-medium">
                    <span class="inline-block w-1.5 h-1.5 rounded-full bg-rose-400 shrink-0"></span>
                    <span>${escapeHtml(formatNegativeChecklistLabel(c))}</span>
                  </span>
                `;
              }
              if (!isResolvedCard) {
                return `
                  <span class="bg-slate-800/80 text-slate-300 border border-slate-700 text-[10px] px-2 py-0.5 rounded-md flex items-center gap-1 font-medium">
                    <span>📋 معيار فحص: ${escapeHtml(c)}</span>
                  </span>
                `;
              }
              return `
                <span class="bg-gold-500/10 text-gold-300 border border-gold-500/20 text-[10px] px-2 py-0.5 rounded-md flex items-center gap-1 font-medium">
                  <span class="text-gold-400 font-bold">✓</span>
                  <span>معيار مؤكد: ${escapeHtml(c)}</span>
                </span>
              `;
            }).join('')}
          </div>
        </div>
      ` : ''}

      <!-- صندوق متابعة وتكليف الإجراء والمهمة -->
      ${(() => {
        const cStatuses = getSectionStatuses(sec);
        const hasFollowup = cStatuses.includes('store_followup');
        const hasMgmt = cStatuses.includes('management_action');
        if (!hasFollowup && !hasMgmt) return '';
        const boxTitle = (hasMgmt && hasFollowup)
          ? 'مهمة متابعة للفرع + طلب صيانة / تدخل إداري'
          : (hasMgmt ? 'طلب إجراء صيانة / تدخل إداري' : 'مهمة متابعة ملزمة للفرع');
        return `
        <div class="mb-3.5 p-3 rounded-2xl border ${
          hasMgmt
            ? 'bg-rose-950/40 border-rose-500/50 text-rose-200'
            : 'bg-amber-950/40 border-amber-500/50 text-amber-200'
        } text-xs shadow-md">
          <div class="flex items-center justify-between flex-wrap gap-2 pb-2 mb-2 border-b border-corp-800/80">
            <span class="font-black flex items-center gap-1.5 ${hasMgmt ? 'text-rose-400' : 'text-amber-400'}">
              <i data-lucide="${hasMgmt ? 'alert-triangle' : 'clock'}" class="w-4 h-4"></i>
              <span>${boxTitle}</span>
            </span>
            <span class="text-[10px] px-2 py-0.5 rounded-full font-bold ${hasMgmt ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40' : 'bg-amber-500/20 text-amber-300 border border-amber-500/40'}">
              قيد المتابعة
            </span>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[11px]">
            <div class="flex items-center gap-1.5">
              <span class="text-slate-400 font-medium">👤 المسؤول عن التنفيذ:</span>
              <span class="font-bold text-white bg-corp-950 px-2 py-0.5 rounded-lg border border-corp-800">${escapeHtml(sec.actionAssignee || 'مدير المعرض')}</span>
            </div>
            <div class="flex items-center gap-1.5">
              <span class="text-slate-400 font-medium">📅 تاريخ الإنجاز المستهدف:</span>
              <span class="font-bold text-gold-400 bg-corp-950 px-2 py-0.5 rounded-lg border border-corp-800">${escapeHtml(sec.actionDueDate || 'خلال أسبوع')}</span>
            </div>
          </div>
        </div>
      `;
      })()}


      <!-- تفاصيل ومبررات التعديل الميداني كقائمة رأسية متسلسلة -->
      <div class="bg-corp-950/80 p-3 rounded-xl border border-corp-800 text-xs text-slate-300">
        <div class="text-gold-400 font-bold pb-1.5 mb-2 border-b border-corp-800/80 flex items-center gap-1.5 text-[11px]">
          <span class="w-4 h-4 rounded bg-corp-900 text-gold-400 flex items-center justify-center text-[10px] shrink-0 font-bold border border-corp-700">📋</span>
          <span>الملاحظات والمبررات الميدانية:</span>
        </div>
        <div class="flex flex-col gap-1.5">
          ${(() => {
            const notesList = parseJustificationNotes(sec.notes);
            if (notesList.length === 0) {
              return `<span class="text-[11px] text-slate-400 italic">لا توجد ملاحظات مدونة</span>`;
            }
            return notesList.map(item => `
              <div class="flex items-start gap-2 text-[11px] leading-relaxed">
                <span class="w-3.5 h-3.5 rounded-full bg-gold-500/20 text-gold-400 border border-gold-500/40 flex items-center justify-center text-[8px] font-black shrink-0 mt-0.5">✔</span>
                <span class="font-normal text-slate-200">${escapeHtml(item)}</span>
              </div>
            `).join('');
          })()}
        </div>
      </div>
    `;

    container.appendChild(card);
  });

  syncQuickDisplays();
  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch(e){}
  }
}

// عرض قائمة الأقسام في تقرير الطباعة الرسمي بنظام العرض الأفقي التنفيذي (A4 Landscape)
export function renderPrintSections(customSections = null) {
  const container = document.getElementById('print-sections-container');
  if (!container) return;
  container.innerHTML = '';

  const sections = Array.isArray(customSections) ? customSections : (currentAudit.sections || []);

  if (sections.length === 0) {
    container.innerHTML = `
      <div class="text-center py-12 text-slate-400 text-sm border-2 border-dashed border-slate-200 rounded-xl p-6">
        لا توجد أقسام مسجلة حتى الآن في مسودة هذا التقرير. يرجى توثيق قسم واحد على الأقل للمعاينة.
      </div>
    `;
    return;
  }

  sections.forEach((sec, idx) => {
    const item = document.createElement('div');
    item.className = "print-page-section print-card print-break-inside-avoid border border-slate-200 rounded-xl p-4 bg-white shadow-sm flex flex-col justify-between";
    
    const tagsBadge = (sec.tags || []).map(t => `
      <span class="bg-white text-slate-800 border border-slate-300 text-[10px] px-2.5 py-0.5 rounded-full font-bold shadow-xs">
        ${wrapEnglishBidiHtml(String(t || ''))}
      </span>
    `).join(' ');

    const beforeStyle = getImageTransformStyle(sec.beforeConfig);
    const afterStyle = getImageTransformStyle(sec.afterConfig);
    const panoStyle = getImageTransformStyle(sec.afterConfig || sec.beforeConfig);
    const escPrintBefore = escapeHtml(safeImgSrc(sec.beforeImg, ''));
    const escPrintAfter = escapeHtml(safeImgSrc(sec.afterImg, ''));
    const escPrintPano = escapeHtml(safeImgSrc(sec.afterImg || sec.beforeImg, ''));

    const isStackedMode = (sec.layoutType === 'stacked_panorama') || 
                          (sec.layoutType === 'dual_panorama' && sec.panoramaOrientation === 'stacked_vertical');
    const justs = getDynamicJustifications(sec);
    const checklistCount = (sec.checklist && sec.checklist.length) || 0;
    const totalNotesChars = justs.reduce((sum, line) => sum + (line ? line.length : 0), 0) + (sec.checklist || []).join('').length;
    const isUltraDense = justs.length >= 10 || checklistCount >= 8 || totalNotesChars >= 680;
    const isDense = !isUltraDense && (justs.length >= 6 || checklistCount >= 5 || totalNotesChars >= 380);

    const sideImgMaxH = isUltraDense ? '64mm' : (isDense ? '80mm' : '103mm');
    const sideImgClass = isUltraDense ? 'print-img-side-by-side-ultra' : (isDense ? 'print-img-side-by-side-dense' : 'print-img-side-by-side');
    const stackImgMaxH = isUltraDense ? '31mm' : (isDense ? '39mm' : '49mm');
    const stackImgClass = isUltraDense ? 'print-img-stacked-ultra' : (isDense ? 'print-img-stacked-dense' : 'print-img-stacked');
    const bottomGapClass = isUltraDense ? 'gap-[6mm] pt-[2mm] text-[9.5px]' : (isDense ? 'gap-[9mm] pt-[3mm] text-[10px]' : 'gap-[14mm] pt-[4mm] text-[11px]');
    const justTextSize = isUltraDense ? 'text-[8.8px] leading-tight' : (isDense ? 'text-[9.3px] leading-snug' : 'text-[10px] leading-snug');
    const chipTextSize = isUltraDense ? 'text-[8.2px] px-1 py-0.2' : 'text-[9px] px-1.5 py-0.5';

    item.className = `print-page-section print-card print-break-inside-avoid border border-slate-200 rounded-xl ${isUltraDense ? 'p-2.5' : (isDense ? 'p-3' : 'p-4')} bg-white shadow-sm flex flex-col justify-between`;

    item.innerHTML = `
      <!-- 1. ترويسة القسم المكونة من سطرين متناسقين -->
      <div class="w-full shrink-0">
        <!-- السطر الأول: رقم القسم واسمه موسطان في الأعلى -->
        <div class="flex items-center justify-center gap-2 mb-1 w-full text-center">
          <span class="min-w-[26px] h-6 px-1.5 rounded-lg bg-slate-900 text-amber-400 text-xs font-black flex items-center justify-center shrink-0 shadow-xs whitespace-nowrap tabular-nums" dir="ltr">${idx + 1}</span>
          <h4 class="font-black text-slate-900 text-base md:text-lg tracking-tight m-0 text-center">${wrapEnglishBidiHtml(sec.title || `القسم ${idx + 1}`)}</h4>
        </div>
        <!-- السطر الثاني: شريط مقسم يضم شارات الحالة على اليمين والوسوم على اليسار -->
        <div class="flex items-center justify-between flex-wrap gap-2 ${isUltraDense ? 'pb-[2mm]' : 'pb-[4mm]'} border-b border-slate-100 w-full" dir="rtl">
          <div class="flex items-center gap-1.5 flex-wrap">
            ${getStatusBadgeHtml(sec, true)}
          </div>
          <div class="flex items-center gap-1.5 flex-wrap">
            ${tagsBadge}
          </div>
        </div>
      </div>

      <!-- 2. ساحة الصور الطبيعية بدون أي قص وبإطار متكيف يلتصق بحجم الصورة -->
      ${isStackedMode ? `
        <div class="flex flex-col ${isUltraDense ? 'gap-[3mm]' : 'gap-[6mm]'} w-full items-center justify-center flex-1 my-auto">
          <!-- الصورة العلوية (قبل / صورة 1) -->
          <div class="relative inline-flex items-center justify-center max-w-full rounded-[11px] border border-slate-200 bg-slate-50/70 overflow-hidden shadow-xs">
            ${sec.panoramaTitle ? `
              <span class="absolute top-2 left-1/2 -translate-x-1/2 z-10 px-3 py-0.5 rounded-full bg-slate-900/90 text-amber-300 border border-amber-500/80 shadow-md text-[9.5px] font-black tracking-wide pointer-events-none select-none backdrop-blur-xs whitespace-nowrap">
                ${wrapEnglishBidiHtml(sec.panoramaTitle)}
              </span>
            ` : `
              <span class="absolute top-2 right-2 z-10 px-2.5 py-0.5 rounded-full bg-[#881337]/90 text-white border border-rose-400/80 shadow-md text-[9px] font-black tracking-wide pointer-events-none select-none backdrop-blur-xs whitespace-nowrap" dir="ltr">Before</span>
            `}
            <img src="${escPrintBefore}" alt="Before" class="${stackImgClass}" style="width: auto; height: auto; max-width: 100%; max-height: ${stackImgMaxH}; object-fit: contain; display: block; margin: 0 auto; ${beforeStyle}">
          </div>

          <!-- الصورة السفلية (بعد / صورة 2) -->
          <div class="relative inline-flex items-center justify-center max-w-full rounded-[11px] border border-slate-200 bg-slate-50/70 overflow-hidden shadow-xs">
            ${(!sec.panoramaTitle) ? `
              <span class="absolute top-2 left-2 z-10 px-2.5 py-0.5 rounded-full bg-[#064e3b]/90 text-white border border-emerald-400/80 shadow-md text-[9px] font-black tracking-wide pointer-events-none select-none backdrop-blur-xs whitespace-nowrap" dir="ltr">After</span>
            ` : ''}
            <img src="${escPrintAfter}" alt="After" class="${stackImgClass}" style="width: auto; height: auto; max-width: 100%; max-height: ${stackImgMaxH}; object-fit: contain; display: block; margin: 0 auto; ${afterStyle}">
          </div>
        </div>
      ` : (sec.layoutType === 'single_panorama' ? `
        <!-- وضع البانوراما المنفردة العريضة -->
        <div class="flex items-center justify-center flex-1 w-full my-auto">
          <div class="relative inline-flex items-center justify-center max-w-full rounded-[11px] border border-slate-200 bg-slate-50/70 overflow-hidden shadow-xs">
            <span class="absolute top-2 left-1/2 -translate-x-1/2 z-10 px-3.5 py-0.5 rounded-full bg-slate-900/90 text-amber-300 border border-amber-500/80 shadow-md text-[10px] font-black tracking-wide pointer-events-none select-none backdrop-blur-xs whitespace-nowrap">
              ${wrapEnglishBidiHtml(sec.panoramaTitle || 'نظرة بانورامية شاملة (Panorama View)')}
            </span>
            <img src="${escPrintPano}" alt="Panorama View" class="${sideImgClass}" style="width: auto; height: auto; max-width: 100%; max-height: ${sideImgMaxH}; object-fit: contain; display: block; margin: 0 auto; ${panoStyle}">
          </div>
        </div>
      ` : `
        <!-- الوضع المتجانب الافتراضي -->
        <div class="grid grid-cols-2 gap-[14mm] w-full items-center justify-center flex-1 my-auto">
          <!-- اليمين: قبل التعديل -->
          <div class="relative w-full flex items-center justify-center">
            <div class="relative inline-flex items-center justify-center max-w-full rounded-[11px] border border-slate-200 bg-slate-50/70 overflow-hidden shadow-xs">
              ${(sec.layoutType === 'dual_panorama' && sec.panoramaTitle) ? `
                <span class="absolute top-2 right-2 z-10 px-3 py-0.5 rounded-full bg-slate-900/90 text-amber-300 border border-amber-500/80 shadow-md text-[9.5px] font-black tracking-wide pointer-events-none select-none backdrop-blur-xs whitespace-nowrap">
                  ${wrapEnglishBidiHtml(sec.panoramaTitle)} (1)
                </span>
              ` : `
                <span class="absolute top-2 right-2 z-10 px-2.5 py-0.5 rounded-full bg-[#881337]/90 text-white border border-rose-400/80 shadow-md text-[9px] font-black tracking-wide pointer-events-none select-none backdrop-blur-xs whitespace-nowrap" dir="ltr">Before</span>
              `}
              <img src="${escPrintBefore}" alt="Before" class="${sideImgClass}" style="width: auto; height: auto; max-width: 100%; max-height: ${sideImgMaxH}; object-fit: contain; display: block; margin: 0 auto; ${beforeStyle}">
            </div>
          </div>

          <!-- اليسار: بعد التنفيذ والتعديل -->
          <div class="relative w-full flex items-center justify-center">
            <div class="relative inline-flex items-center justify-center max-w-full rounded-[11px] border border-slate-200 bg-slate-50/70 overflow-hidden shadow-xs">
              ${(sec.layoutType === 'dual_panorama' && sec.panoramaTitle) ? `
                <span class="absolute top-2 left-2 z-10 px-3 py-0.5 rounded-full bg-slate-900/90 text-amber-300 border border-amber-500/80 shadow-md text-[9.5px] font-black tracking-wide pointer-events-none select-none backdrop-blur-xs whitespace-nowrap">
                  ${wrapEnglishBidiHtml(sec.panoramaTitle)} (2)
                </span>
              ` : `
                <span class="absolute top-2 left-2 z-10 px-2.5 py-0.5 rounded-full bg-[#064e3b]/90 text-white border border-emerald-400/80 shadow-md text-[9px] font-black tracking-wide pointer-events-none select-none backdrop-blur-xs whitespace-nowrap" dir="ltr">After</span>
              `}
              <img src="${escPrintAfter}" alt="After" class="${sideImgClass}" style="width: auto; height: auto; max-width: 100%; max-height: ${sideImgMaxH}; object-fit: contain; display: block; margin: 0 auto; ${afterStyle}">
            </div>
          </div>
        </div>
      `)}

      <!-- 3. اللوحة السفلية المدمجة من عمودين -->
      <div class="grid grid-cols-12 ${bottomGapClass} border-t border-slate-200 mt-auto shrink-0 w-full leading-snug" dir="rtl">
        <!-- العمود الأيمن (42% / 5 أعمدة): معايير الـ VM والتكليف الرسمي -->
        <div class="col-span-5 space-y-1">
          ${sec.checklist && sec.checklist.length > 0 ? `
            <div>
              <span class="text-[9.5px] font-bold text-slate-700 block mb-0.5 flex items-center gap-1">
                <span class="text-amber-600 font-bold">📋</span>
                <span>معايير وملاحظات الـ VM (<span class="tabular-nums" dir="ltr">${sec.checklist.length}</span>):</span>
              </span>
              <div class="flex flex-wrap gap-1">
                ${sec.checklist.map(c => {
                  const isNeg = isNegativeOrUnappliedFinding(c, null);
                  const isResolvedSection = getSectionStatuses(sec).includes('resolved');
                  if (isNeg) {
                    return `
                      <span class="bg-rose-50/90 text-rose-900 border border-rose-300/80 ${chipTextSize} rounded font-medium inline-flex items-center gap-1">
                        <span class="inline-block w-1.5 h-1.5 rounded-full bg-rose-600 shrink-0"></span>
                        <span>${wrapEnglishBidiHtml(formatNegativeChecklistLabel(c))}</span>
                      </span>
                    `;
                  }
                  if (!isResolvedSection) {
                    return `
                      <span class="bg-slate-50 text-slate-700 border border-slate-300/80 ${chipTextSize} rounded font-medium">
                        📋 معيار فحص: ${wrapEnglishBidiHtml(c)}
                      </span>
                    `;
                  }
                  return `
                    <span class="bg-amber-50/80 text-amber-900 border border-amber-300/80 ${chipTextSize} rounded font-medium">
                      ✓ معيار مؤكد: ${wrapEnglishBidiHtml(c)}
                    </span>
                  `;
                }).join('')}
              </div>
            </div>
          ` : ''}

          <!-- صندوق تكليف ومتابعة الإجراء إذا وُجد -->
          ${(getSectionStatuses(sec).includes('store_followup') || getSectionStatuses(sec).includes('management_action')) ? `
            <div class="p-1 rounded-lg border ${
              getSectionStatuses(sec).includes('management_action') 
                ? 'bg-rose-50/90 border-rose-200 text-rose-900' 
                : 'bg-amber-50/90 border-amber-200 text-amber-900'
            } text-[10px]">
              <div class="flex items-center justify-between pb-0.5 mb-0.5 border-b ${getSectionStatuses(sec).includes('management_action') ? 'border-rose-200' : 'border-amber-200'}">
                <span class="font-bold text-[9.5px]">
                  ${getSectionStatuses(sec).includes('management_action') && getSectionStatuses(sec).includes('store_followup')
                    ? '⚠️ متابعة موجهة للمتجر وطلب صيانة'
                    : (getSectionStatuses(sec).includes('management_action') ? '🚨 طلب صيانة وتدخل إداري' : '⚠️ مهمة متابعة للفرع')
                  }
                </span>
                <span class="text-[8.5px] px-1 rounded font-bold bg-white border border-slate-200">إجراء رسمي</span>
              </div>
              <div class="grid grid-cols-2 gap-1 text-[9px]">
                <div>المسؤول: <strong class="underline">${wrapEnglishBidiHtml(sec.actionAssignee || 'مدير المعرض')}</strong></div>
                <div>التاريخ: <strong class="underline tabular-nums">${wrapEnglishBidiHtml(sec.actionDueDate || 'خلال أسبوع')}</strong></div>
              </div>
            </div>
          ` : ''}
        </div>

        <!-- العمود الأيسر (58% / 7 أعمدة): تفاصيل ومبررات التعديل الميداني -->
        <div class="col-span-7">
          <div class="font-bold text-slate-800 pb-0.5 mb-1 border-b border-slate-200 flex items-center gap-1.5 text-[10.5px]">
            <span class="w-3.5 h-3.5 rounded bg-slate-900 text-amber-400 flex items-center justify-center text-[8.5px] shrink-0 font-bold">📋</span>
            <span>تفاصيل ومبررات التعديل الميداني:</span>
          </div>
          <div class="flex flex-col gap-0.5">
            ${(() => {
              if (justs.length === 0) {
                return `<span class="text-[9.5px] text-slate-400 italic">لا توجد ملاحظات تفصيلية مدونة لهذا القسم.</span>`;
              }
              return justs.map(itemText => `
                <div class="flex items-start gap-1.5 min-w-0 ${justTextSize}">
                  <span class="w-3 h-3 rounded-full bg-slate-900 text-amber-400 flex items-center justify-center text-[7.5px] font-black shrink-0 mt-0.5">✔</span>
                  <span class="font-medium text-slate-800 min-w-0 break-words" style="overflow-wrap: anywhere; word-break: break-word;">${wrapEnglishBidiHtml(itemText)}</span>
                </div>
              `).join('');
            })()}
          </div>
        </div>
      </div>
    `;

    container.appendChild(item);
  });

  // تحديث مصفوفة التدقيق التنفيذي بالصفحة الثانية تلقائياً وتثبيت تذييل الاعتماد في آخر صفحة محتوى
  renderExecutiveMatrixPage();
  relocatePrintFooterDisclaimer();
}

/**
 * =========================================================================
 * مصفوفة التدقيق التنفيذي: نقاط القوة والبنود المعلقة (Executive Action Matrix - Page 2)
 * عرض النصوص الكاملة بنسبة 100% دون اقتصاص، مع استغلال كامل ارتفاع صفحة A4 الأفقية (188mm)
 * والتحجيم الذكي ثنائي المرحلة (تضييق الهوامش أولاً ثم التصغير المجهري فقط عند تجاوز 188mm)
 * =========================================================================
 */
export function renderExecutiveMatrixPage() {
  const matrixContainer = document.getElementById('print-page-2-matrix');
  if (!matrixContainer) return;

  // التحقق من حالة التفعيل من التفضيلات المحلية
  const isEnabled = (localStorage.getItem('samx_show_matrix_page') !== 'false');
  const toggleCb = document.getElementById('toggle-matrix-page');
  if (toggleCb && toggleCb.checked !== isEnabled) {
    toggleCb.checked = isEnabled;
  }

  if (!isEnabled) {
    matrixContainer.classList.add('hidden', 'no-print', 'is-hidden-print');
    matrixContainer.style.display = 'none';
    return;
  } else {
    matrixContainer.classList.remove('hidden', 'no-print', 'is-hidden-print');
    matrixContainer.style.display = 'flex';
  }

  const sections = Array.isArray(currentAudit?.sections) ? currentAudit.sections : [];

  // صياغة العبارات الإيجابية للملاحظات التي تمت معالجتها في جدول نقاط القوة بالصفحة الثانية فقط (Row 5 Fix)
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

  // 1. تصنيف ومسح الأقسام عبر المحلل الدلالي مع إبقاء النصوص كاملة 100% (صفر اقتصاص)
  const strengthsList = [];
  const pendingList = [];

  sections.forEach((sec, idx) => {
    const sem = analyzeSectionSemantics(sec, idx);

    // أ. إدراج الإنجازات المنفذة في جدول نقاط القوة بالكامل دون اختلاق عند غياب البيانات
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
          dotClass: isDual ? 'bg-teal-600' : 'bg-emerald-600',
          badgeClass: isDual
            ? 'bg-teal-50 text-teal-900 border-teal-300'
            : 'bg-emerald-50 text-emerald-900 border-emerald-300'
        });
      }
    }

    // ب. إدراج البنود المعلقة / القصور فقط في جدول المتابعة بالكامل بعد إزالة التكرار
    if (sem.nature === 'dual' || sem.nature === 'negative') {
      const statusLabel = sem.isAction ? 'طلب صيانة / إدارة' : 'متابعة المعرض';
      const dotClass = sem.isAction ? 'bg-rose-600' : 'bg-amber-500';
      const badgeClass = sem.isAction
        ? 'bg-rose-50 text-rose-900 border-rose-300'
        : 'bg-amber-50 text-amber-900 border-amber-300';

      pendingList.push({
        num: idx + 1,
        title: sem.cleanTitle,
        actionNotes: sem.fullPendingText || sem.primaryPending || 'متابعة المعايير اليومية والتشغيلية بالقسم',
        assignee: sem.assignee,
        dueDate: sem.dueDate || 'خلال أسبوع',
        statusLabel,
        dotClass,
        badgeClass
      });
    }
  });

  // استخراج اسم الفرع وتاريخ التدقيق والأسبوع التنفيذي
  const branchName = sanitizeCorporateText(currentAudit?.branchName, 'معرض غير محدد');
  const auditDate = currentAudit?.auditDate || new Date().toISOString().split('T')[0];
  const auditWeek = currentAudit?.auditWeek || (typeof calculateCurrentWeek === 'function' ? calculateCurrentWeek() : '');

  // 2. بناء قالب المصفوفة التنفيذية بأبعاد الأعمدة المحسّنة (26px / 19% / 64% / 17%) دون أي اقتطاع
  matrixContainer.innerHTML = `
    <div id="matrix-auto-fit-box" class="w-full flex flex-col justify-start transition-all duration-200" style="width: 100%; margin: 0 auto;">
      
      <!-- الشريط العلوي التنفيذي للمصفوفة مع بطاقة هوية الفرع وتاريخ التدقيق -->
      <div id="matrix-header-bar" class="flex items-center justify-between pb-2 mb-2 border-b-2 border-slate-900 gap-2 flex-wrap" dir="rtl">
        <div class="flex items-center gap-2 min-w-0">
          <span class="min-w-[30px] w-auto h-7 px-1.5 rounded-lg bg-slate-900 text-amber-400 flex items-center justify-center text-xs font-black shrink-0 border border-amber-500/40 whitespace-nowrap tabular-nums" dir="ltr">M2</span>
          <div class="min-w-0">
            <div class="flex items-center gap-2 flex-wrap">
              <h3 class="font-black text-slate-900 text-xs md:text-sm leading-tight tracking-tight m-0">مصفوفة التدقيق التنفيذي: نقاط القوة والبنود المعلقة</h3>
              <span class="inline-flex items-center gap-1.5 bg-slate-900 text-amber-300 border border-amber-500/40 px-2 py-0.5 rounded-md text-[10px] font-bold">
                <span class="inline-block w-1.5 h-1.5 rounded-full bg-amber-400 shrink-0"></span>
                <span>${wrapEnglishBidiHtml(branchName)}</span>
                <span class="text-slate-500 font-light">|</span>
                <span class="text-slate-200 tabular-nums" dir="ltr">${escapeHtml(auditDate)}</span>
                ${auditWeek ? `<span class="text-slate-500 font-light">|</span><span class="text-amber-300">${wrapEnglishBidiHtml(auditWeek)}</span>` : ''}
              </span>
            </div>
            <p class="text-[9.5px] text-slate-500 font-medium mt-0.5 m-0">
              <bdi dir="ltr">Executive Action Matrix</bdi> • مقارنة متوازنة للإنجازات الميدانية المعتمدة وبنود المتابعة والتكليف
            </p>
          </div>
        </div>

        <!-- مؤشرات سريعة بنقاط CSS ملونة وأرقام ثابتة (tabular-nums) خالية من رموز Unicode المعكوسة -->
        <div class="flex items-center gap-1.5 text-[10px] font-bold shrink-0">
          <span class="inline-flex items-center gap-1.5 bg-slate-100 text-slate-800 border border-slate-300 px-2.5 py-1 rounded-md whitespace-nowrap">
            <span class="inline-block w-2 h-2 rounded-full bg-slate-600 shrink-0"></span>
            <span>إجمالي الأقسام:</span>
            <strong class="tabular-nums font-black" dir="ltr">${sections.length}</strong>
          </span>
          <span class="inline-flex items-center gap-1.5 bg-emerald-50 text-emerald-900 border border-emerald-300 px-2.5 py-1 rounded-md whitespace-nowrap">
            <span class="inline-block w-2 h-2 rounded-full bg-emerald-600 shrink-0"></span>
            <span>المكتمل:</span>
            <strong class="tabular-nums font-black" dir="ltr">${strengthsList.length}</strong>
          </span>
          <span class="inline-flex items-center gap-1.5 bg-amber-50 text-amber-900 border border-amber-300 px-2.5 py-1 rounded-md whitespace-nowrap">
            <span class="inline-block w-2 h-2 rounded-full bg-amber-500 shrink-0"></span>
            <span>المعلقات:</span>
            <strong class="tabular-nums font-black" dir="ltr">${pendingList.length}</strong>
          </span>
        </div>
      </div>

      <!-- جدول المقارنة الثنائي جنباً إلى جنب (True Side-by-Side Dual Matrix in Screen & Print) -->
      <div class="matrix-dual-grid grid grid-cols-1 md:grid-cols-2 gap-3 w-full items-start" dir="rtl">
        
        <!-- العمود الأيمن: نقاط القوة والمعايير المكتملة (Emerald Theme) -->
        <div class="flex flex-col rounded-xl border border-emerald-300 bg-white w-full overflow-visible">
          <!-- ترويسة العمود الأيمن -->
          <div class="bg-gradient-to-r from-emerald-900 via-emerald-800 to-teal-900 text-white px-3 py-1.5 flex items-center justify-between rounded-t-[11px] border-b border-emerald-700">
            <span class="font-black text-[11px] flex items-center gap-1.5">
              <span class="inline-block w-2 h-2 rounded-full bg-emerald-300 shrink-0"></span>
              <span>نقاط القوة والإنجازات الميدانية</span>
            </span>
            <span class="bg-emerald-950/75 text-emerald-200 text-[9.5px] font-bold px-2 py-0.5 rounded border border-emerald-600/60 tabular-nums whitespace-nowrap">${strengthsList.length} بنود</span>
          </div>

          <!-- محتوى الجدول الأيمن -->
          <div class="w-full">
            ${strengthsList.length === 0 ? `
              <div class="p-5 text-center text-slate-400 text-xs flex flex-col items-center justify-center gap-1">
                <span>لم تُسجل بنود إنجاز ميداني مكتملة حتى الآن في هذه الجولة</span>
              </div>
            ` : `
              <table class="w-full text-right border-collapse" style="table-layout: fixed; width: 100%; border-collapse: collapse;">
                <thead class="bg-emerald-100/95 border-b-2 border-emerald-300 text-emerald-950 font-black text-[9.5px]">
                  <tr>
                    <th class="py-1 px-1 text-center" style="width: 26px;">#</th>
                    <th class="py-1 px-2 text-right" style="width: 19%;">القسم</th>
                    <th class="py-1 px-2 text-right" style="width: 64%;">أبرز الإنجازات والمعايير</th>
                    <th class="py-1 px-1.5 text-center" style="width: 17%;">الحالة</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-emerald-100 text-slate-800">
                  ${strengthsList.map(item => `
                    <tr class="hover:bg-emerald-50/40 align-top">
                      <td class="matrix-fit-cell py-1.5 px-1 text-center font-bold text-emerald-800 tabular-nums text-[9.5px]" style="width: 26px;">${item.num}</td>
                      <td class="matrix-fit-cell py-1.5 px-2 font-black text-slate-900" style="width: 19%; font-size: 9.5px; line-height: 1.3; word-break: break-word; overflow-wrap: break-word; white-space: normal; overflow: visible;">
                        <bdi>${wrapEnglishBidiHtml(item.title)}</bdi>
                      </td>
                      <td class="matrix-fit-cell py-1.5 px-2 text-slate-700 font-medium" style="width: 64%; font-size: 9.8px; line-height: 1.35; word-break: break-word; overflow-wrap: break-word; white-space: normal; overflow: visible;">
                        ${wrapEnglishBidiHtml(item.standardsSummary)}
                      </td>
                      <td class="matrix-fit-cell py-1.5 px-1 text-center" style="width: 17%; overflow: visible;">
                        <span class="matrix-status-badge inline-flex items-center justify-center gap-1 text-[9px] font-bold px-2 py-0.5 rounded border ${item.badgeClass} whitespace-nowrap">
                          <span class="inline-block w-1.5 h-1.5 rounded-full ${item.dotClass} shrink-0"></span>
                          <span>${escapeHtml(item.statusText)}</span>
                        </span>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            `}
          </div>
        </div>

        <!-- العمود الأيسر: البنود المعلقة وجدول التكليف والمتابعة (Amber/Rose Theme) -->
        <div class="flex flex-col rounded-xl border border-amber-300 bg-white w-full overflow-visible">
          <!-- ترويسة العمود الأيسر -->
          <div class="bg-gradient-to-r from-slate-900 via-amber-950 to-rose-950 text-white px-3 py-1.5 flex items-center justify-between rounded-t-[11px] border-b border-amber-800/80">
            <span class="font-black text-[11px] flex items-center gap-1.5">
              <span class="inline-block w-2 h-2 rounded-full bg-amber-400 shrink-0"></span>
              <span>البنود المعلقة وجدول التكليف والمتابعة</span>
            </span>
            <span class="bg-slate-950/80 text-amber-300 text-[9.5px] font-bold px-2 py-0.5 rounded border border-amber-500/40 tabular-nums whitespace-nowrap">${pendingList.length} بنود</span>
          </div>

          <!-- محتوى الجدول الأيسر -->
          <div class="w-full">
            ${pendingList.length === 0 ? `
              <div class="p-5 text-center text-emerald-700 text-xs font-bold flex flex-col items-center justify-center gap-1 bg-emerald-50/50">
                <span>جاهزية ميدانية كاملة 100% — لا توجد بنود معلقة أو ملاحظات تصحيحية حرجة</span>
              </div>
            ` : `
              <table class="w-full text-right border-collapse" style="table-layout: fixed; width: 100%; border-collapse: collapse;">
                <thead class="bg-amber-100/95 border-b-2 border-amber-300 text-amber-950 font-black text-[9.5px]">
                  <tr>
                    <th class="py-1 px-1 text-center" style="width: 26px;">#</th>
                    <th class="py-1 px-2 text-right" style="width: 19%;">القسم</th>
                    <th class="py-1 px-2 text-right" style="width: 64%;">الإجراء والملاحظة المطلوبة</th>
                    <th class="py-1 px-1.5 text-center" style="width: 17%;">التكليف والموعد</th>
                  </tr>
                </thead>
                <tbody class="divide-y divide-amber-100 text-slate-800">
                  ${pendingList.map(item => `
                    <tr class="hover:bg-amber-50/40 align-top">
                      <td class="matrix-fit-cell py-1.5 px-1 text-center font-bold text-amber-800 tabular-nums text-[9.5px]" style="width: 26px;">${item.num}</td>
                      <td class="matrix-fit-cell py-1.5 px-2 font-black text-slate-900" style="width: 19%; font-size: 9.5px; line-height: 1.3; word-break: break-word; overflow-wrap: break-word; white-space: normal; overflow: visible;">
                        <bdi>${wrapEnglishBidiHtml(item.title)}</bdi>
                      </td>
                      <td class="matrix-fit-cell py-1.5 px-2 text-rose-900 font-semibold" style="width: 64%; font-size: 9.8px; line-height: 1.35; word-break: break-word; overflow-wrap: break-word; white-space: normal; overflow: visible;">
                        ${wrapEnglishBidiHtml(item.actionNotes)}
                      </td>
                      <td class="matrix-fit-cell py-1.5 px-1 text-center" style="width: 17%; word-break: break-word; overflow-wrap: break-word; white-space: normal; overflow: visible;">
                        <div class="flex flex-col items-center gap-0.5">
                          <span class="matrix-status-badge inline-flex items-center justify-center gap-1 text-[8.5px] font-bold px-1.5 py-0.5 rounded border ${item.badgeClass} whitespace-nowrap">
                            <span class="inline-block w-1.5 h-1.5 rounded-full ${item.dotClass} shrink-0"></span>
                            <span>${escapeHtml(item.statusLabel)}</span>
                          </span>
                          <span class="text-[8.5px] font-bold text-slate-800 leading-tight">${wrapEnglishBidiHtml(item.assignee)}</span>
                          <span class="text-[8px] font-medium text-slate-500 tabular-nums leading-tight">${wrapEnglishBidiHtml(item.dueDate)}</span>
                        </div>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            `}
          </div>
        </div>

      </div>

    </div>
  `;

  // 3. التمدد الطبيعي الكامل مع الملاءمة الذكية عند تجاوز حد 188mm فقط وتثبيت التذييل إن كانت المصفوفة آخر صفحة
  relocatePrintFooterDisclaimer();
  fitMatrixToSinglePage();
}

/**
 * التحجيم الذكي عند الحافة السفلية لصفحة A4 Landscape (188mm ≈ 710px)
 * المرحلة 1: السماح بالتمدد الطبيعي الكامل بالصفحة (py-1.5 px-2)
 * المرحلة 2: في حال تجاوز الارتفاع الفعلي 188mm فقط، يتم تضييق الحشو الرأسي تدريجياً (py-1 ثم py-0.5)
 * المرحلة 3: إن استمر التجاوز، يُطبّق تصغير مجهري (micro-zoom) للحفاظ على الصفحة الثانية دون اقتطاع أي حرف
 */
export function fitMatrixToSinglePage() {
  const box = document.getElementById('matrix-auto-fit-box');
  if (!box) return;

  // إعادة التعيين إلى الوضع الطبيعي قبل القياس
  box.style.zoom = '1';
  box.style.transform = 'none';
  const cells = box.querySelectorAll('.matrix-fit-cell');
  cells.forEach(cell => {
    cell.classList.remove('py-1', 'py-0.5');
    if (!cell.classList.contains('py-1.5')) cell.classList.add('py-1.5');
  });

  const headerBar = document.getElementById('matrix-header-bar');
  if (headerBar) {
    headerBar.classList.remove('pb-1', 'mb-1');
    if (!headerBar.classList.contains('pb-2')) headerBar.classList.add('pb-2');
    if (!headerBar.classList.contains('mb-2')) headerBar.classList.add('mb-2');
  }

  // الارتفاع الفعلي القابل للاستخدام في A4 Landscape (188mm ≈ 710px على 96dpi)
  const MAX_USABLE_PAGE_HEIGHT_PX = 710;
  if (box.scrollHeight <= MAX_USABLE_PAGE_HEIGHT_PX) {
    return;
  }

  // المرحلة 1: تضييق الحشو الرأسي تدريجياً إلى py-1
  cells.forEach(cell => {
    cell.classList.remove('py-1.5');
    cell.classList.add('py-1');
  });
  if (headerBar) {
    headerBar.classList.remove('pb-2', 'mb-2');
    headerBar.classList.add('pb-1', 'mb-1');
  }
  if (box.scrollHeight <= MAX_USABLE_PAGE_HEIGHT_PX) {
    return;
  }

  // المرحلة 2: تضييق إضافي إلى py-0.5
  cells.forEach(cell => {
    cell.classList.remove('py-1');
    cell.classList.add('py-0.5');
  });
  if (box.scrollHeight <= MAX_USABLE_PAGE_HEIGHT_PX) {
    return;
  }

  // المرحلة 3: التصغير المجهري (micro-zoom) كخيار أخير لضمان احتواء الصفحة الواحدة بدون قص
  const scaleFactor = Math.max(0.75, Math.min(1, MAX_USABLE_PAGE_HEIGHT_PX / box.scrollHeight));
  box.style.zoom = String(Number(scaleFactor.toFixed(3)));
}

// ==================== رسم وإدارة واجهة التصدير المجمع (Bulk Export UI Renderer) ====================

export function syncBulkAuditCheckbox(sourceEl, auditId) {
  if (!sourceEl) return;
  const checked = Boolean(sourceEl.checked);
  const mirrors = document.querySelectorAll(`[data-bulk-cb="${CSS.escape ? CSS.escape(String(auditId)) : String(auditId).replace(/"/g, '\\"')}"]`);
  mirrors.forEach(cb => {
    if (cb !== sourceEl) cb.checked = checked;
  });
  updateBulkExportSelectionCounter();
}

export function updateBulkExportSelectionCounter() {
  const container = document.getElementById('bulk-selected-counter');
  if (!container) return;

  const allAudits = getArchivedAudits();
  const checkedBoxes = document.querySelectorAll('.bulk-audit-checkbox:checked');
  const selectedIdsSet = new Set(Array.from(checkedBoxes).map(cb => cb.dataset.id));
  const selectedAudits = allAudits.filter(a => selectedIdsSet.has(a.id));

  let totalSections = 0;
  let totalPhotos = 0;
  selectedAudits.forEach(aud => {
    (aud.sections || []).forEach(sec => {
      totalSections++;
      if (sec.beforeImg) totalPhotos++;
      if (sec.afterImg) totalPhotos++;
    });
  });

  const selectAllCb = document.getElementById('bulk-select-all-checkbox');
  const totalVisibleCheckboxes = document.querySelectorAll('.bulk-audit-checkbox').length;
  if (selectAllCb) {
    selectAllCb.checked = (totalVisibleCheckboxes > 0 && checkedBoxes.length === totalVisibleCheckboxes);
    selectAllCb.indeterminate = (checkedBoxes.length > 0 && checkedBoxes.length < totalVisibleCheckboxes);
  }

  // تحديث حالة زر حذف المحدد
  const deleteBtn = document.getElementById('btn-delete-selected-audits');
  if (deleteBtn) {
    const hasSelection = selectedAudits.length > 0;
    deleteBtn.disabled = !hasSelection;
    if (hasSelection) {
      deleteBtn.classList.remove('opacity-40', 'cursor-not-allowed');
    } else {
      deleteBtn.classList.add('opacity-40', 'cursor-not-allowed');
    }
  }

  if (selectedAudits.length === 0) {
    container.innerHTML = `
      <span class="text-slate-400 font-medium">لم يتم تحديد أي جولات للتصدير المجمع</span>
    `;
  } else {
    container.innerHTML = `
      <span class="text-gold-400 font-bold tabular-nums">${selectedAudits.length} جولات محددة</span>
      <span class="text-slate-500">•</span>
      <span class="text-slate-200 tabular-nums">${totalSections} قسماً بالدورة</span>
      <span class="text-slate-500">•</span>
      <span class="text-emerald-400 font-semibold tabular-nums">${totalPhotos} صورة ميدانية</span>
    `;
  }
}

export function renderBulkExportUI() {
  const listContainer = document.getElementById('bulk-audits-list-container');
  const monthFilter = document.getElementById('bulk-month-filter');
  const specialistFilter = document.getElementById('bulk-specialist-filter');
  const specialistFilterContainer = document.getElementById('bulk-specialist-filter-container');
  const searchInput = document.getElementById('bulk-search-input');
  if (!listContainer) return;

  const activeUser = getActiveAuthSession() || (isOfflineDraftMode() ? getLocalOfflineDraftProfile() : { username: 'sam', role: 'admin' });
  const rawAllAudits = getArchivedAudits();
  let allAudits = rawAllAudits.slice();

  // 1. عزل البيانات: إذا كان المستخدم أخصائياً مصادقاً، لا يرى إلا جولاته الخاصة
  if (activeUser.role === 'specialist' && !activeUser.isOfflineLocalDraft) {
    if (specialistFilterContainer) specialistFilterContainer.style.display = 'none';
    const myUsername = (activeUser.username || '').toLowerCase();
    const myDisplayName = (activeUser.displayName || '').toLowerCase();
    allAudits = allAudits.filter(a => {
      const oUser = (a.ownerUsername || '').toLowerCase();
      const aName = (a.auditorName || '').toLowerCase();
      const sName = (a.specialistName || '').toLowerCase();
      return oUser === myUsername || aName === myDisplayName || sName === myDisplayName;
    });
  } else if (activeUser.isOfflineLocalDraft) {
    if (specialistFilterContainer) specialistFilterContainer.style.display = 'none';
  } else {
    // مدير النظام: إظهار فلتر الأخصائيين وتعبئته بالأسماء المتاحة
    if (specialistFilterContainer) specialistFilterContainer.style.display = 'block';
    if (specialistFilter) {
      const currentSpecialist = specialistFilter.value || 'all';
      const specialistNames = new Set();
      allAudits.forEach(a => {
        const name = a.specialistName || a.auditorName;
        if (name && name !== 'أخصائي العرض المرئي' && name !== 'أخصائي الـ VM') {
          specialistNames.add(name);
        }
      });
      let specOptionsHtml = '<option value="all">جميع الأخصائيين</option>';
      specialistNames.forEach(name => {
        specOptionsHtml += `<option value="${escapeHtml(name)}" ${currentSpecialist === name ? 'selected' : ''}>${escapeHtml(name)}</option>`;
      });
      specialistFilter.innerHTML = specOptionsHtml;
      if (currentSpecialist && (specialistNames.has(currentSpecialist) || currentSpecialist === 'all')) {
        specialistFilter.value = currentSpecialist;
      }
    }
  }

  // 1b. تحديث رادار المزامنة المعلّقة (Offline Sync Outbox)
  const pendingAudits = getPendingSyncAudits(allAudits);
  const pendingCount = pendingAudits.length;
  const pendingCounterEl = document.getElementById('pending-sync-counter');
  const pendingStatusEl = document.getElementById('pending-sync-status-text');
  const syncPendingBtn = document.getElementById('btn-sync-pending-tours');
  const tabPendingPill = document.getElementById('settings-tab-pending-pill');

  if (pendingCounterEl) {
    pendingCounterEl.textContent = `${pendingCount} معلّقة`;
    pendingCounterEl.className = pendingCount > 0
      ? 'px-2 py-0.5 rounded-lg text-[11px] font-black bg-amber-500/15 border border-amber-500/40 text-amber-300 tabular-nums'
      : 'px-2 py-0.5 rounded-lg text-[11px] font-black bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 tabular-nums';
  }
  if (pendingStatusEl) {
    pendingStatusEl.textContent = pendingCount > 0
      ? `توجد ${pendingCount} جولة محفوظة محلياً فقط بانتظار المزامنة إلى سحابة Cloudflare D1/R2.`
      : 'جميع الجولات المؤرشفة متزامنة مع سحابة Cloudflare D1/R2.';
  }
  if (syncPendingBtn) {
    syncPendingBtn.disabled = pendingCount === 0;
  }
  if (tabPendingPill) {
    if (pendingCount > 0) {
      tabPendingPill.textContent = String(pendingCount);
      tabPendingPill.classList.remove('hidden');
    } else {
      tabPendingPill.classList.add('hidden');
    }
  }

  // 2. تحديث قائمة خيارات الأشهر تلقائياً بناءً على محتوى الأرشيف
  if (monthFilter) {
    const currentSelectedMonth = monthFilter.value || 'all';
    const monthsMap = new Map();
    allAudits.forEach(a => {
      const k = a.monthKey || 'general';
      const n = a.monthName || a.monthKey || 'أخرى';
      if (!monthsMap.has(k)) monthsMap.set(k, n);
    });

    let monthOptionsHtml = `<option value="all">جميع الفترات والدورات (${allAudits.length} جولات)</option>`;
    monthsMap.forEach((name, key) => {
      const count = allAudits.filter(a => (a.monthKey || 'general') === key).length;
      monthOptionsHtml += `<option value="${escapeHtml(key)}" ${currentSelectedMonth === key ? 'selected' : ''}>${escapeHtml(name)} (${count} جولات)</option>`;
    });
    monthFilter.innerHTML = monthOptionsHtml;
    if (monthsMap.has(currentSelectedMonth) || currentSelectedMonth === 'all') {
      monthFilter.value = currentSelectedMonth;
    }
  }

  // 3. تصفية القائمة حسب الشهر والأخصائي والبحث
  const filterMonth = monthFilter ? monthFilter.value : 'all';
  const filterSpecialist = (specialistFilter && activeUser.role === 'admin' && !activeUser.isOfflineLocalDraft) ? specialistFilter.value : 'all';
  const searchTerm = (searchInput ? searchInput.value : '').trim().toLowerCase();

  let filtered = allAudits.filter(aud => {
    if (filterMonth !== 'all' && (aud.monthKey || 'general') !== filterMonth) {
      return false;
    }
    if (filterSpecialist !== 'all') {
      const sp = aud.specialistName || aud.auditorName || '';
      if (sp !== filterSpecialist) {
        return false;
      }
    }
    if (searchTerm) {
      const bName = (aud.branchName || '').toLowerCase();
      const aName = (aud.auditorName || '').toLowerCase();
      const sName = (aud.specialistName || '').toLowerCase();
      const wNum = String(aud.weekNumber || '');
      const dStr = String(aud.auditDate || '');
      if (!bName.includes(searchTerm) && !aName.includes(searchTerm) && !sName.includes(searchTerm) && !wNum.includes(searchTerm) && !dStr.includes(searchTerm)) {
        return false;
      }
    }
    return true;
  });

  // فرز تنازلي حسب التاريخ للأحدث أولاً
  filtered.sort((a, b) => new Date(b.auditDate || 0) - new Date(a.auditDate || 0));

  if (allAudits.length === 0) {
    listContainer.innerHTML = `
      <div class="py-10 px-4 text-center border-2 border-dashed border-corp-800 rounded-2xl bg-corp-950/60">
        <div class="w-12 h-12 rounded-2xl bg-gold-500/10 text-gold-400 mx-auto flex items-center justify-center mb-3">
          <i data-lucide="archive" class="w-6 h-6"></i>
        </div>
        <h4 class="text-sm font-bold text-white mb-1">الأرشيف فارغ حالياً</h4>
        <p class="text-xs text-slate-400 max-w-md mx-auto mb-4 leading-relaxed">
          لا توجد جولات تدقيق محفوظة في الأرشيف حتى الآن. يمكنك حفظ مسودة الجولة الحالية بعد توثيقها أو استيراد ملفات JSON سابقة.
        </p>
        <button type="button" onclick="archiveCurrentAuditToStorage()" class="inline-flex items-center gap-2 bg-gradient-to-r from-gold-500 to-amber-600 text-slate-950 font-bold text-xs px-4 py-2.5 rounded-xl shadow active:scale-95 transition cursor-pointer">
          <i data-lucide="bookmark-plus" class="w-4 h-4"></i>
          <span>حفظ مسودة الجولة الحالية في الأرشيف</span>
        </button>
      </div>
    `;
    updateBulkExportSelectionCounter();
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch(e){}
    }
    return;
  }

  if (filtered.length === 0) {
    listContainer.innerHTML = `
      <div class="py-10 px-4 text-center border-2 border-dashed border-corp-800 rounded-2xl bg-corp-950/60">
        <div class="w-12 h-12 rounded-2xl bg-gold-500/10 text-gold-400 mx-auto flex items-center justify-center mb-3">
          <i data-lucide="folder-search" class="w-6 h-6"></i>
        </div>
        <h4 class="text-sm font-bold text-white mb-1">لا توجد جولات تدقيق مطابقة للبحث أو الفترة المحددة</h4>
        <p class="text-xs text-slate-400 max-w-md mx-auto leading-relaxed">
          يمكنك تعديل كلمات البحث أو اختيار فترة أخرى من القائمة المنسدلة أعلاه.
        </p>
      </div>
    `;
    updateBulkExportSelectionCounter();
    if (window.lucide && typeof window.lucide.createIcons === 'function') {
      try { window.lucide.createIcons(); } catch(e){}
    }
    return;
  }

  // إعداد بيانات الصفوف لمرة واحدة (تُستخدم لجدول الكمبيوتر وبطاقات الجوال)
  const rowsData = filtered.map(aud => {
    const sections = aud.sections || [];
    const secCount = sections.length;
    let photoCount = 0;
    let resolvedCount = 0;
    let followupCount = 0;
    let actionCount = 0;

    sections.forEach(s => {
      if (s.beforeImg) photoCount++;
      if (s.afterImg) photoCount++;
      const sts = getSectionStatuses(s);
      if (sts.includes('management_action')) actionCount++;
      else if (sts.includes('store_followup')) followupCount++;
      else resolvedCount++;
    });

    const readiness = calculateReadinessScore(aud);
    const deltaInfo = computeBranchProgressDelta(aud, rawAllAudits);
    const isSynced = aud.cloudSynced !== false;

    return {
      aud,
      secCount,
      photoCount,
      resolvedCount,
      followupCount,
      actionCount,
      readiness,
      deltaInfo,
      isSynced,
      jsAudId: encodeJsArg(aud.id),
      escAudId: escapeHtml(aud.id)
    };
  });

  // 4. عرض الكمبيوتر: جدول تنفيذي منظم (hidden lg:block) مع الخانات المعتمدة (.bulk-audit-checkbox)
  const desktopTableHtml = `
    <div class="hidden lg:block overflow-x-auto rounded-xl border border-corp-800 bg-corp-950">
      <table class="w-full text-right border-collapse text-xs">
        <thead>
          <tr class="bg-corp-900 border-b border-corp-800 text-[11px] font-bold text-slate-400">
            <th class="py-2.5 px-3 w-10 text-center">تحديد</th>
            <th class="py-2.5 px-3">الفرع / المعرض</th>
            <th class="py-2.5 px-3">التاريخ</th>
            <th class="py-2.5 px-3">الأخصائي</th>
            <th class="py-2.5 px-3">الجاهزية والتطوّر</th>
            <th class="py-2.5 px-3">المزامنة</th>
            <th class="py-2.5 px-3">الأقسام</th>
            <th class="py-2.5 px-3 text-left">الإجراءات</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-corp-800/70">
          ${rowsData.map(r => {
            const syncBadge = r.isSynced
              ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 whitespace-nowrap">متزامن سحابياً</span>'
              : '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 border border-amber-500/35 text-amber-300 whitespace-nowrap">محلي فقط</span>';
            const pct = (r.secCount > 0 && r.readiness && Number.isFinite(Number(r.readiness.percent))) ? Math.round(Number(r.readiness.percent)) : null;
            const scoreBadge = pct !== null
              ? `<span class="font-black tabular-nums ${pct >= 85 ? 'text-emerald-400' : pct >= 60 ? 'text-amber-400' : 'text-rose-400'}">${pct}%</span>`
              : '<span class="text-slate-500">—</span>';
            return `
              <tr class="hover:bg-corp-900/70 transition-colors" data-audit-row="${r.escAudId}">
                <td class="py-2.5 px-3 text-center">
                  <input type="checkbox" checked data-id="${r.escAudId}" data-bulk-cb="${r.escAudId}" onchange="syncBulkAuditCheckbox(this, '${r.jsAudId}')" class="bulk-audit-checkbox w-4 h-4 rounded text-gold-500 bg-corp-900 border-corp-700 focus:ring-gold-500 cursor-pointer">
                </td>
                <td class="py-2.5 px-3 font-black text-white">${escapeHtml(r.aud.branchName || 'معرض غير محدد')}</td>
                <td class="py-2.5 px-3 font-mono text-slate-300 tabular-nums whitespace-nowrap">${escapeHtml(r.aud.auditDate || '--')}</td>
                <td class="py-2.5 px-3 text-slate-300">${escapeHtml(r.aud.auditorName || 'أخصائي الـ VM')}</td>
                <td class="py-2.5 px-3">
                  <div class="flex items-center gap-1.5 flex-wrap">
                    ${scoreBadge}
                    ${renderProgressDeltaBadgeHtml(r.deltaInfo, true)}
                  </div>
                </td>
                <td class="py-2.5 px-3">${syncBadge}</td>
                <td class="py-2.5 px-3 whitespace-nowrap text-slate-300 tabular-nums">
                  <span>${r.secCount} قسم</span>
                  <span class="text-slate-600 mx-1">•</span>
                  <span class="text-slate-400">${r.photoCount} صورة</span>
                </td>
                <td class="py-2.5 px-3">
                  <div class="flex items-center justify-end gap-1">
                    <button type="button" onclick="previewArchivedAudit('${r.jsAudId}')" class="px-2 py-1 bg-corp-850 hover:bg-corp-800 text-slate-200 rounded-lg text-[11px] font-bold border border-corp-700 transition cursor-pointer" title="معاينة التقرير">معاينة</button>
                    <button type="button" onclick="loadArchivedAuditToEditor('${r.jsAudId}')" class="px-2 py-1 bg-corp-850 hover:bg-corp-800 text-amber-300 rounded-lg text-[11px] font-bold border border-amber-500/30 transition cursor-pointer" title="استعادة للتعديل">استعادة</button>
                    <button type="button" onclick="downloadSingleArchivedAuditJson('${r.jsAudId}')" class="p-1.5 bg-corp-850 hover:bg-corp-800 text-slate-400 hover:text-sky-300 rounded-lg border border-corp-700 transition cursor-pointer" title="تحميل JSON"><i data-lucide="download" class="w-3.5 h-3.5"></i></button>
                    <button type="button" onclick="confirmDeleteArchivedAudit('${r.jsAudId}')" class="p-1.5 bg-corp-850 hover:bg-rose-950/60 text-slate-400 hover:text-rose-400 rounded-lg border border-corp-700 transition cursor-pointer" title="حذف الجولة"><i data-lucide="trash-2" class="w-3.5 h-3.5"></i></button>
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;

  // 5. عرض الجوال والتابلت: بطاقات مضغوطة لمسية (lg:hidden) بخانات مرآة (.bulk-audit-checkbox-mirror)
  const mobileCardsHtml = `
    <div class="lg:hidden space-y-2.5">
      ${rowsData.map(r => {
        const syncBadge = r.isSynced
          ? '<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 whitespace-nowrap">متزامن سحابياً</span>'
          : '<span class="inline-flex items-center px-2 py-0.5 rounded-md text-[10px] font-bold bg-amber-500/15 border border-amber-500/35 text-amber-300 whitespace-nowrap">محلي فقط</span>';
        const pct = (r.secCount > 0 && r.readiness && Number.isFinite(Number(r.readiness.percent))) ? Math.round(Number(r.readiness.percent)) : null;
        const scoreBadge = pct !== null
          ? `<span class="px-2 py-0.5 rounded-md text-[10px] font-black bg-corp-900 border border-corp-700 tabular-nums ${pct >= 85 ? 'text-emerald-400' : pct >= 60 ? 'text-amber-400' : 'text-rose-400'}">جاهزية ${pct}%</span>`
          : '';
        return `
          <div class="p-3.5 bg-corp-950 border border-corp-800 rounded-xl space-y-2.5 shadow-sm" data-audit-card="${r.escAudId}">
            <div class="flex items-start justify-between gap-2.5">
              <label class="flex items-start gap-2.5 min-w-0 flex-1 cursor-pointer">
                <input type="checkbox" checked data-id="${r.escAudId}" data-bulk-cb="${r.escAudId}" onchange="syncBulkAuditCheckbox(this, '${r.jsAudId}')" class="bulk-audit-checkbox-mirror mt-0.5 w-4 h-4 rounded text-gold-500 bg-corp-900 border-corp-700 focus:ring-gold-500 cursor-pointer shrink-0">
                <div class="min-w-0">
                  <div class="text-sm font-black text-white truncate">${escapeHtml(r.aud.branchName || 'معرض غير محدد')}</div>
                  <div class="text-[11px] text-slate-400 flex items-center gap-2 flex-wrap mt-0.5">
                    <span class="font-mono text-amber-300 tabular-nums">${escapeHtml(r.aud.auditDate || '--')}</span>
                    <span>•</span>
                    <span class="truncate">${escapeHtml(r.aud.auditorName || 'أخصائي الـ VM')}</span>
                  </div>
                </div>
              </label>
              ${syncBadge}
            </div>

            <div class="flex items-center gap-1.5 flex-wrap text-[11px]">
              ${scoreBadge}
              ${renderProgressDeltaBadgeHtml(r.deltaInfo, true)}
              <span class="px-2 py-0.5 rounded-md bg-corp-900 border border-corp-800 text-slate-300 tabular-nums">${r.secCount} أقسام • ${r.photoCount} صور</span>
            </div>

            <div class="grid grid-cols-4 gap-1.5 pt-2 border-t border-corp-800/80">
              <button type="button" onclick="previewArchivedAudit('${r.jsAudId}')" class="min-h-[40px] col-span-1 px-2 py-1.5 bg-corp-850 hover:bg-corp-800 text-slate-200 rounded-lg text-[11px] font-bold border border-corp-700 flex items-center justify-center gap-1 cursor-pointer">معاينة</button>
              <button type="button" onclick="loadArchivedAuditToEditor('${r.jsAudId}')" class="min-h-[40px] col-span-1 px-2 py-1.5 bg-corp-850 hover:bg-corp-800 text-amber-300 rounded-lg text-[11px] font-bold border border-amber-500/30 flex items-center justify-center gap-1 cursor-pointer">استعادة</button>
              <button type="button" onclick="downloadSingleArchivedAuditJson('${r.jsAudId}')" class="min-h-[40px] col-span-1 px-2 py-1.5 bg-corp-850 hover:bg-corp-800 text-sky-300 rounded-lg text-[11px] font-bold border border-corp-700 flex items-center justify-center cursor-pointer" title="JSON"><i data-lucide="download" class="w-4 h-4"></i></button>
              <button type="button" onclick="confirmDeleteArchivedAudit('${r.jsAudId}')" class="min-h-[40px] col-span-1 px-2 py-1.5 bg-corp-850 hover:bg-rose-950/60 text-rose-400 rounded-lg text-[11px] font-bold border border-corp-700 flex items-center justify-center cursor-pointer" title="حذف"><i data-lucide="trash-2" class="w-4 h-4"></i></button>
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;

  listContainer.innerHTML = desktopTableHtml + mobileCardsHtml;

  updateBulkExportSelectionCounter();
  renderOpenActionsRadar();

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch(e){}
  }
}

/**
 * رسم رادار المتابعات المفتوحة (Open Actions Radar) داخل تبويب الأرشيف بالإعدادات
 */
export function renderOpenActionsRadar() {
  const listEl = document.getElementById('open-actions-radar-list');
  const totalEl = document.getElementById('radar-total-count');
  const followupEl = document.getElementById('radar-followup-count');
  const mgmtEl = document.getElementById('radar-management-count');
  const branchFilter = document.getElementById('radar-branch-filter');
  const assigneeFilter = document.getElementById('radar-assignee-filter');
  const statusFilter = document.getElementById('radar-status-filter');
  if (!listEl) return;

  const activeUser = getActiveAuthSession() || (isOfflineDraftMode() ? getLocalOfflineDraftProfile() : { username: 'sam', role: 'admin' });
  let accessibleArchived = getArchivedAudits();
  if (activeUser.role === 'specialist' && !activeUser.isOfflineLocalDraft) {
    const myUsername = (activeUser.username || '').toLowerCase();
    const myDisplayName = (activeUser.displayName || '').toLowerCase();
    accessibleArchived = accessibleArchived.filter(a => {
      const oUser = (a.ownerUsername || '').toLowerCase();
      const aName = (a.auditorName || '').toLowerCase();
      const sName = (a.specialistName || '').toLowerCase();
      return oUser === myUsername || aName === myDisplayName || sName === myDisplayName;
    });
  }

  const allOpen = extractOpenActions(currentAudit, accessibleArchived);

  // تحديث الفلاتر مع الحفاظ على الاختيار الحالي
  if (branchFilter) {
    const curVal = branchFilter.value || 'all';
    const branches = Array.from(new Set(allOpen.map(x => x.branchName).filter(Boolean)));
    branchFilter.innerHTML = '<option value="all">جميع الفروع</option>' +
      branches.map(b => `<option value="${escapeHtml(b)}" ${curVal === b ? 'selected' : ''}>${escapeHtml(b)}</option>`).join('');
    if (curVal === 'all' || branches.includes(curVal)) branchFilter.value = curVal;
  }

  if (assigneeFilter) {
    const curVal = assigneeFilter.value || 'all';
    const assignees = Array.from(new Set(allOpen.map(x => x.assignee || 'غير محدد')));
    assigneeFilter.innerHTML = '<option value="all">جميع جهات التكليف</option>' +
      assignees.map(a => `<option value="${escapeHtml(a)}" ${curVal === a ? 'selected' : ''}>${escapeHtml(a)}</option>`).join('');
    if (curVal === 'all' || assignees.includes(curVal)) assigneeFilter.value = curVal;
  }

  const selBranch = branchFilter ? branchFilter.value : 'all';
  const selAssignee = assigneeFilter ? assigneeFilter.value : 'all';
  const selStatus = statusFilter ? statusFilter.value : 'all';

  const filtered = allOpen.filter(item => {
    if (selBranch !== 'all' && item.branchName !== selBranch) return false;
    if (selAssignee !== 'all' && (item.assignee || 'غير محدد') !== selAssignee) return false;
    if (selStatus !== 'all' && !item.statuses.includes(selStatus)) return false;
    return true;
  });

  const followupCount = filtered.filter(i => i.statuses.includes('store_followup')).length;
  const mgmtCount = filtered.filter(i => i.statuses.includes('management_action')).length;

  if (totalEl) totalEl.textContent = String(filtered.length);
  if (followupEl) followupEl.textContent = String(followupCount);
  if (mgmtEl) mgmtEl.textContent = String(mgmtCount);

  if (filtered.length === 0) {
    listEl.innerHTML = `
      <div class="py-8 px-4 text-center rounded-xl border border-dashed border-corp-800 bg-corp-900/40">
        <p class="text-xs font-bold text-emerald-400">لا توجد متابعات مفتوحة مطابقة حالياً</p>
        <p class="text-[11px] text-slate-400 mt-1">جميع الأقسام ضمن الفلتر الحالي مغلقة أو مكتملة المعالجة.</p>
      </div>
    `;
    return;
  }

  listEl.innerHTML = filtered.map(item => {
    const isMgmt = item.statuses.includes('management_action');
    const isFollow = item.statuses.includes('store_followup');
    const jsSource = encodeJsArg(item.source);
    const jsAuditId = encodeJsArg(item.auditId);
    const jsSecId = encodeJsArg(item.sectionId);
    const subChips = (item.subOptions || []).slice(0, 4).map(opt =>
      `<span class="px-2 py-0.5 rounded bg-corp-900 border border-corp-700 text-[10px] text-slate-300">${escapeHtml(opt)}</span>`
    ).join('');

    return `
      <div class="p-3.5 rounded-xl bg-corp-900/70 border ${isMgmt ? 'border-rose-500/35' : 'border-amber-500/35'} flex flex-col md:flex-row md:items-center justify-between gap-3">
        <div class="min-w-0 flex-1 space-y-1.5">
          <div class="flex items-center gap-2 flex-wrap">
            <span class="text-xs font-black text-white">${escapeHtml(item.branchName)}</span>
            <span class="text-slate-600">•</span>
            <span class="text-xs font-bold text-gold-400">${escapeHtml(item.sectionTitle)}</span>
            <span class="px-1.5 py-0.5 rounded text-[10px] font-bold ${item.source === 'active' ? 'bg-sky-500/15 text-sky-300 border border-sky-500/30' : 'bg-corp-850 text-slate-400 border border-corp-700'}">
              ${item.source === 'active' ? 'الجولة النشطة' : 'الأرشيف'}
            </span>
            ${isFollow ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-amber-500/15 text-amber-300 border border-amber-500/30">متابعة الفرع</span>' : ''}
            ${isMgmt ? '<span class="px-2 py-0.5 rounded text-[10px] font-bold bg-rose-500/15 text-rose-300 border border-rose-500/30">صيانة / إدارة</span>' : ''}
          </div>

          <div class="flex items-center gap-3 flex-wrap text-[11px] text-slate-400">
            <span>جهة التكليف: <strong class="text-slate-200">${escapeHtml(item.assignee || 'غير محدد')}</strong></span>
            ${item.dueDate ? `<span>الموعد: <strong class="font-mono text-amber-300 tabular-nums">${escapeHtml(item.dueDate)}</strong></span>` : ''}
            <span>تاريخ الزيارة: <strong class="font-mono text-slate-300 tabular-nums">${escapeHtml(item.auditDate || '--')}</strong></span>
          </div>

          ${subChips ? `<div class="flex items-center gap-1 flex-wrap">${subChips}</div>` : ''}
          ${item.notes ? `<p class="text-[11px] text-slate-300 line-clamp-2 leading-relaxed">${escapeHtml(item.notes)}</p>` : ''}
        </div>

        <div class="flex items-center justify-end shrink-0">
          <button type="button" onclick="openActionAuditTarget('${jsSource}', '${jsAuditId}', '${jsSecId}')" class="min-h-[38px] px-3 py-1.5 rounded-lg bg-corp-850 hover:bg-corp-800 border border-gold-500/35 text-gold-300 text-xs font-bold flex items-center gap-1.5 transition active:scale-95 cursor-pointer whitespace-nowrap">
            <i data-lucide="external-link" class="w-3.5 h-3.5"></i>
            <span>فتح للمتابعة</span>
          </button>
        </div>
      </div>
    `;
  }).join('');

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch(e){}
  }
}

/**
 * رسم محتوى التبويب الفرعي 3 في #view-settings (المعايير، الوسوم، جهات التكليف، والحالات الفرعية)
 */
export function renderSettingsStandardsPanel() {
  const secCountEl = document.getElementById('settings-standards-sections-count');
  const rulesCountEl = document.getElementById('settings-standards-rules-count');
  const tagsListEl = document.getElementById('settings-quick-tags-list');
  const assigneesListEl = document.getElementById('settings-quick-assignees-list');
  const subOptSelect = document.getElementById('settings-subopt-status-select');
  const subOptListEl = document.getElementById('settings-subopt-list');

  const sections = getStoreSections();
  const totalRules = sections.reduce((acc, secName) => {
    const arr = getSectionStandards(secName);
    return acc + (Array.isArray(arr) ? arr.length : 0);
  }, 0);

  if (secCountEl) secCountEl.textContent = `${sections.length} أقسام`;
  if (rulesCountEl) rulesCountEl.textContent = `يحتوي الدليل حالياً على ${sections.length} قسماً معرفاً و${totalRules} معياراً فنياً معتمداً للتقييم الميداني.`;

  if (tagsListEl) {
    const tags = getQuickTags();
    tagsListEl.innerHTML = tags.map(t => {
      const jsTag = encodeJsArg(t);
      return `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-corp-900 border border-corp-700 text-xs text-slate-200 font-semibold">
          <span>${escapeHtml(t)}</span>
          <button type="button" onclick="removeQuickTagFromSettings('${jsTag}')" class="text-slate-400 hover:text-rose-400 font-black leading-none cursor-pointer" title="حذف الوسم">×</button>
        </span>
      `;
    }).join('');
  }

  if (assigneesListEl) {
    const assignees = getQuickAssignees();
    assigneesListEl.innerHTML = assignees.map(a => {
      const jsAssignee = encodeJsArg(a);
      return `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-corp-900 border border-corp-700 text-xs text-slate-200 font-semibold">
          <span>${escapeHtml(a)}</span>
          <button type="button" onclick="removeQuickAssigneeFromSettings('${jsAssignee}')" class="text-slate-400 hover:text-rose-400 font-black leading-none cursor-pointer" title="حذف جهة التكليف">×</button>
        </span>
      `;
    }).join('');
  }

  if (subOptListEl) {
    const statusKey = subOptSelect ? subOptSelect.value : 'resolved';
    const subOptsMap = getStatusSubOptions();
    const subOpts = Array.isArray(subOptsMap)
      ? subOptsMap
      : (Array.isArray(subOptsMap?.[statusKey]) ? subOptsMap[statusKey] : []);
    const jsStatus = encodeJsArg(statusKey);
    subOptListEl.innerHTML = subOpts.map(opt => {
      const jsOpt = encodeJsArg(opt);
      return `
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-corp-900 border border-corp-700 text-xs text-slate-200 font-semibold">
          <span>${escapeHtml(opt)}</span>
          <button type="button" onclick="removeStatusSubOptionFromSettings('${jsStatus}', '${jsOpt}')" class="text-slate-400 hover:text-rose-400 font-black leading-none cursor-pointer" title="حذف الحالة الفرعية">×</button>
        </span>
      `;
    }).join('');
  }
}

export function openArchivedAuditPreview(auditId) {
  const audit = getArchivedAuditById(auditId);
  if (!audit) {
    showToast('تعذر العثور على بيانات الجولة المطلوبة', 'error');
    return;
  }

  const modal = document.getElementById('archived-audit-preview-modal');
  const title = document.getElementById('archived-modal-store-title');
  const meta = document.getElementById('archived-modal-meta-info');
  const body = document.getElementById('archived-modal-sections-body');

  if (title) title.innerText = audit.branchName || 'معرض غير محدد';
  if (meta) {
    meta.innerHTML = `
      التاريخ: <strong>${escapeHtml(audit.auditDate || 'غير محدد')}</strong> | الأخصائي: <strong>${escapeHtml(audit.auditorName || 'غير محدد')}</strong> | الأقسام: <strong>${(audit.sections || []).length}</strong>
    `;
  }

  if (body) {
    const sections = audit.sections || [];
    if (sections.length === 0) {
      body.innerHTML = `<div class="p-8 text-center text-slate-400 text-xs">لا توجد أقسام مسجلة في هذا التقرير</div>`;
    } else {
      body.innerHTML = sections.map((sec, i) => `
        <div class="p-3 bg-corp-950 border border-corp-800 rounded-xl space-y-2">
          <div class="flex items-center justify-between pb-1 border-b border-corp-800">
            <span class="font-bold text-xs text-white">#${i + 1} ${escapeHtml(sec.title)}</span>
            ${getStatusBadgeHtml(sec)}
          </div>
          <div class="grid grid-cols-2 gap-2">
            <div class="aspect-[16/10] rounded-lg overflow-hidden relative border border-corp-800 bg-corp-900">
              <span class="absolute top-1 right-1 text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-950/80 text-rose-300 border border-rose-500/40">Before</span>
              <img src="${escapeHtml(safeImgSrc(sec.beforeImg, ''))}" alt="Before" class="w-full h-full object-cover">
            </div>
            <div class="aspect-[16/10] rounded-lg overflow-hidden relative border border-corp-800 bg-corp-900">
              <span class="absolute top-1 right-1 text-[9px] font-bold px-1.5 py-0.5 rounded bg-emerald-950/80 text-emerald-300 border border-emerald-500/40">After</span>
              <img src="${escapeHtml(safeImgSrc(sec.afterImg, ''))}" alt="After" class="w-full h-full object-cover">
            </div>
          </div>
          ${sec.notes ? `<p class="text-[11px] text-slate-300 bg-corp-900 p-2 rounded-lg border border-corp-800/80">${escapeHtml(sec.notes)}</p>` : ''}
        </div>
      `).join('');
    }
  }

  const previewBtn = document.getElementById('archived-modal-open-preview-btn');
  const restoreBtn = document.getElementById('archived-modal-restore-btn');
  if (previewBtn) {
    previewBtn.onclick = () => {
      closeArchivedAuditPreview();
      if (typeof window.previewArchivedAudit === 'function') {
        window.previewArchivedAudit(auditId);
      }
    };
  }
  if (restoreBtn) {
    restoreBtn.onclick = () => {
      closeArchivedAuditPreview();
      if (typeof window.loadArchivedAuditToEditor === 'function') {
        window.loadArchivedAuditToEditor(auditId);
      }
    };
  }

  if (typeof window.showModal === 'function') {
    window.showModal('archived-audit-preview-modal');
  } else if (modal) {
    modal.style.display = 'flex';
  }

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch(e){}
  }
}

export function closeArchivedAuditPreview() {
  if (typeof window.hideModal === 'function') {
    window.hideModal('archived-audit-preview-modal');
  } else {
    const modal = document.getElementById('archived-audit-preview-modal');
    if (modal) {
      modal.style.display = 'none';
    }
  }
}

/**
 * إدارة وعرض فريق العمل والأخصائيين المعتمدين في تبويب مدير النظام
 */
export async function renderTeamManagementUI() {
  const membersListContainer = document.getElementById('team-members-list');
  const branchesContainer = document.getElementById('team-branches-checkboxes');
  const countBadge = document.getElementById('team-members-count');
  if (!membersListContainer) return;

  // 1. تعبئة قائمة مربعات اختيار الفروع
  if (branchesContainer) {
    const allBranches = getBranches();
    if (allBranches.length === 0) {
      branchesContainer.innerHTML = '<span class="text-xs text-slate-500 col-span-4 py-2">لا توجد فروع مسجلة حالياً في النظام. أضف فروعاً من إدارة الفروع أولاً.</span>';
    } else {
      branchesContainer.innerHTML = allBranches.map(b => {
        const name = typeof b === 'string' ? b : (b.name || '');
        return `
          <label class="flex items-center gap-2 text-xs font-semibold text-slate-300 hover:text-white cursor-pointer select-none bg-corp-950/70 p-2 rounded-lg border border-corp-800 transition">
            <input type="checkbox" name="team-branch" value="${escapeHtml(name)}" class="team-branch-cb rounded text-amber-500 bg-corp-900 border-corp-700 focus:ring-amber-500 cursor-pointer" />
            <span class="truncate">${escapeHtml(name)}</span>
          </label>
        `;
      }).join('');
    }
  }

  // 2. جلب قائمة المستخدمين من السحابة أو من الكاش غير الحساس
  let users = [];
  try {
    const { fetchUsersCloud } = await import('./api.js');
    const cloudRes = await fetchUsersCloud();
    if (cloudRes && cloudRes.success && Array.isArray(cloudRes.data)) {
      users = cloudRes.data.map(u => ({
        username: String(u.username || '').toLowerCase(),
        displayName: u.displayName || u.username,
        role: u.role === 'admin' ? 'admin' : 'specialist',
        assignedBranches: Array.isArray(u.assignedBranches) ? u.assignedBranches : ['*'],
        updatedAt: u.updatedAt || null
      }));
      try {
        localStorage.setItem(STORAGE_KEY_USERS_REGISTRY, JSON.stringify(users));
      } catch (_) {}
    }
  } catch (e) {}

  if (!users || users.length === 0) {
    const raw = localStorage.getItem(STORAGE_KEY_USERS_REGISTRY);
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          users = parsed.map(u => ({
            username: String(u.username || '').toLowerCase(),
            displayName: u.displayName || u.username,
            role: u.role === 'admin' ? 'admin' : 'specialist',
            assignedBranches: Array.isArray(u.assignedBranches) ? u.assignedBranches : ['*'],
            updatedAt: u.updatedAt || null
          }));
        }
      } catch (_) {}
    }
  }

  if (countBadge) {
    countBadge.innerText = `${users.length} حسابات مسجلة`;
  }

  // 3. فصل العرض: جدول تنفيذي للكمبيوتر (>= 1024px) وبطاقات لمسية مضغوطة للجوال (< 1024px) بدون أي كلمات مرور
  if (!users || users.length === 0) {
    membersListContainer.innerHTML = `
      <div class="py-10 px-4 text-center rounded-xl border border-dashed border-corp-800 bg-corp-950/60 text-xs text-slate-400">
        لا توجد حسابات مسجلة حالياً.
      </div>
    `;
    return;
  }

  const desktopTeamTableHtml = `
    <div class="hidden lg:block overflow-x-auto rounded-xl border border-corp-800 bg-corp-950">
      <table class="w-full text-right border-collapse text-xs">
        <thead>
          <tr class="bg-corp-900 border-b border-corp-800 text-[11px] font-bold text-slate-400">
            <th class="py-2.5 px-3.5">الاسم</th>
            <th class="py-2.5 px-3.5">اسم المستخدم</th>
            <th class="py-2.5 px-3.5">الدور</th>
            <th class="py-2.5 px-3.5">الفروع المخصّصة</th>
            <th class="py-2.5 px-3.5 text-left">الإجراءات</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-corp-800/70">
          ${users.map(user => {
            const isAdmin = user.role === 'admin';
            const isSam = user.username === 'sam';
            const branches = Array.isArray(user.assignedBranches) ? user.assignedBranches : ['*'];
            const isAllBranches = branches.includes('*');
            const jsUsername = encodeJsArg(user.username);

            const branchBadgesHtml = isAllBranches
              ? '<span class="inline-flex items-center text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-md">كافة الفروع (*)</span>'
              : branches.length > 0
              ? branches.map(b => `<span class="inline-flex items-center text-[10px] font-semibold bg-corp-900 text-slate-300 border border-corp-700 px-2 py-0.5 rounded-md">${escapeHtml(b)}</span>`).join(' ')
              : '<span class="text-[10px] text-rose-400 font-bold">غير محدد</span>';

            return `
              <tr class="hover:bg-corp-900/60 transition-colors">
                <td class="py-3 px-3.5 font-black text-white whitespace-nowrap">${escapeHtml(user.displayName || user.username)}</td>
                <td class="py-3 px-3.5 font-mono text-slate-300 whitespace-nowrap" dir="ltr">@${escapeHtml(user.username)}</td>
                <td class="py-3 px-3.5 whitespace-nowrap">
                  <span class="inline-flex items-center text-[10px] font-bold px-2 py-0.5 rounded-md ${isAdmin ? 'bg-amber-400/15 text-amber-300 border border-amber-400/30' : 'bg-sky-400/15 text-sky-300 border border-sky-400/30'}">
                    ${isAdmin ? 'مدير النظام' : 'أخصائي VM'}
                  </span>
                </td>
                <td class="py-3 px-3.5">
                  <div class="flex flex-wrap gap-1">${branchBadgesHtml}</div>
                </td>
                <td class="py-3 px-3.5">
                  <div class="flex items-center justify-end gap-1.5">
                    <button type="button" onclick="editSpecialistUser('${jsUsername}')" class="px-2.5 py-1.5 text-xs font-bold text-amber-400 bg-amber-400/10 hover:bg-amber-400/20 border border-amber-400/30 rounded-lg transition active:scale-95 inline-flex items-center gap-1 cursor-pointer">
                      <i data-lucide="edit-2" class="w-3.5 h-3.5"></i>
                      <span>تعديل</span>
                    </button>
                    ${isSam ? '' : `
                      <button type="button" onclick="deleteSpecialistUserPrompt('${jsUsername}')" class="px-2.5 py-1.5 text-xs font-bold text-rose-400 bg-rose-400/10 hover:bg-rose-400/20 border border-rose-400/30 rounded-lg transition active:scale-95 inline-flex items-center gap-1 cursor-pointer">
                        <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                        <span>حذف</span>
                      </button>
                    `}
                  </div>
                </td>
              </tr>
            `;
          }).join('')}
        </tbody>
      </table>
    </div>
  `;

  const mobileTeamCardsHtml = `
    <div class="lg:hidden grid grid-cols-1 sm:grid-cols-2 gap-3">
      ${users.map(user => {
        const isAdmin = user.role === 'admin';
        const isSam = user.username === 'sam';
        const branches = Array.isArray(user.assignedBranches) ? user.assignedBranches : ['*'];
        const isAllBranches = branches.includes('*');
        const jsUsername = encodeJsArg(user.username);

        return `
          <div class="bg-corp-950 p-4 rounded-xl border ${isAdmin ? 'border-amber-500/40' : 'border-corp-800'} flex flex-col justify-between gap-3">
            <div class="flex items-start justify-between gap-2 min-w-0">
              <div class="min-w-0">
                <h4 class="text-sm font-black text-white truncate">${escapeHtml(user.displayName || user.username)}</h4>
                <div class="text-xs text-slate-400 font-mono mt-0.5 truncate">@${escapeHtml(user.username)}</div>
              </div>
              <span class="shrink-0 text-[10px] font-bold px-2 py-0.5 rounded-md ${isAdmin ? 'bg-amber-400/15 text-amber-300 border border-amber-400/30' : 'bg-sky-400/15 text-sky-300 border border-sky-400/30'}">
                ${isAdmin ? 'مدير النظام' : 'أخصائي VM'}
              </span>
            </div>

            <div class="space-y-1">
              <span class="text-[10px] text-slate-400 font-bold">الفروع المخصّصة:</span>
              <div class="flex flex-wrap gap-1">
                ${isAllBranches ? `
                  <span class="text-[10px] font-bold bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 px-2 py-0.5 rounded-md">
                    كافة الفروع (*)
                  </span>
                ` : branches.length > 0 ? branches.map(b => `
                  <span class="text-[10px] font-semibold bg-corp-900 text-slate-300 border border-corp-700 px-2 py-0.5 rounded-md">
                    ${escapeHtml(b)}
                  </span>
                `).join('') : `
                  <span class="text-[10px] text-rose-400 font-bold">لم تُحدد فروع بعد</span>
                `}
              </div>
            </div>

            <div class="flex items-center gap-2 pt-2 border-t border-corp-850">
              <button type="button" onclick="editSpecialistUser('${jsUsername}')" class="flex-1 min-h-[44px] px-3 py-2 text-xs font-bold text-amber-400 bg-amber-400/10 hover:bg-amber-400/20 border border-amber-400/30 rounded-xl transition active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer">
                <i data-lucide="edit-2" class="w-3.5 h-3.5"></i>
                <span>تعديل</span>
              </button>
              ${isSam ? '' : `
                <button type="button" onclick="deleteSpecialistUserPrompt('${jsUsername}')" class="flex-1 min-h-[44px] px-3 py-2 text-xs font-bold text-rose-400 bg-rose-400/10 hover:bg-rose-400/20 border border-rose-400/30 rounded-xl transition active:scale-95 flex items-center justify-center gap-1.5 cursor-pointer">
                  <i data-lucide="trash-2" class="w-3.5 h-3.5"></i>
                  <span>حذف</span>
                </button>
              `}
            </div>
          </div>
        `;
      }).join('')}
    </div>
  `;

  membersListContainer.innerHTML = desktopTeamTableHtml + mobileTeamCardsHtml;

  if (window.lucide && typeof window.lucide.createIcons === 'function') {
    try { window.lucide.createIcons(); } catch(e){}
  }
}

// تصدير دوال العرض للنافذة العامة (Zero Regression Global Bridge)
if (typeof window !== 'undefined') {
  window.getStatusBadgeHtml = getStatusBadgeHtml;
  window.showToast = showToast;
  window.showModalInlineFeedback = showModalInlineFeedback;
  window.updateKPIs = updateKPIs;
  window.syncQuickDisplays = syncQuickDisplays;
  window.populateBranchSelect = populateBranchSelect;
  window.populateSpecialistSelect = populateSpecialistSelect;
  window.refreshMainSelects = refreshMainSelects;
  window.refreshBranchesUI = refreshBranchesUI;
  window.refreshSpecialistsUI = refreshSpecialistsUI;
  window.renderModalList = renderModalList;
  window.renderInlineDrawerList = renderInlineDrawerList;
  window.populateSectionTypeSelect = populateSectionTypeSelect;
  window.renderCategoryChecklist = renderCategoryChecklist;
  window.renderSectionManager = renderSectionManager;
  window.renderAuditStatusFilterBar = renderAuditStatusFilterBar;
  window.renderDesktopSectionsIndex = renderDesktopSectionsIndex;
  window.renderAuditCards = renderAuditCards;
  window.renderPrintSections = renderPrintSections;
  window.renderQuickTagsList = renderQuickTagsList;
  window.renderQuickAssigneesList = renderQuickAssigneesList;
  window.syncBrandingUI = syncBrandingUI;
  window.updateBrandingLivePreview = updateBrandingLivePreview;
  window.updateSettingsBrandingLivePreview = updateSettingsBrandingLivePreview;
  window.renderProgressDeltaBadgeHtml = renderProgressDeltaBadgeHtml;
  window.syncPreviewContextBar = syncPreviewContextBar;
  window.syncBulkAuditCheckbox = syncBulkAuditCheckbox;
  window.updateBulkExportSelectionCounter = updateBulkExportSelectionCounter;
  window.renderBulkExportUI = renderBulkExportUI;
  window.renderOpenActionsRadar = renderOpenActionsRadar;
  window.renderSettingsStandardsPanel = renderSettingsStandardsPanel;
  window.renderTeamManagementUI = renderTeamManagementUI;
  window.openArchivedAuditPreview = openArchivedAuditPreview;
  window.closeArchivedAuditPreview = closeArchivedAuditPreview;
  window.renderVisitSummary = renderVisitSummary;
  window.aggregateVisitAchievements = aggregateVisitAchievements;
  window.getEffectiveVisitSummary = getEffectiveVisitSummary;
  window.parseJustificationNotes = parseJustificationNotes;
  window.getDynamicJustifications = getDynamicJustifications;
  window.formatArabicVmAction = formatArabicVmAction;
  window.cleanSummaryPointText = cleanSummaryPointText;
  window.formatSummaryPointHtml = formatSummaryPointHtml;
  window.parseVisitSummaryPoints = parseVisitSummaryPoints;
  window.sanitizeCorporateText = sanitizeCorporateText;
  window.getImageTransformStyle = getImageTransformStyle;
  window.renderExecutiveMatrixPage = renderExecutiveMatrixPage;
  window.fitMatrixToSinglePage = fitMatrixToSinglePage;
  window.relocatePrintFooterDisclaimer = relocatePrintFooterDisclaimer;
  window.isNegativeOrUnappliedFinding = isNegativeOrUnappliedFinding;
  window.sanitizeSectionTitle = sanitizeSectionTitle;
  window.analyzeSectionSemantics = analyzeSectionSemantics;
  window.fixBrokenBidiText = fixBrokenBidiText;
  window.wrapEnglishBidiHtml = wrapEnglishBidiHtml;
  window.escapeHtml = escapeHtml;
  window.safeImgSrc = safeImgSrc;
  window.encodeJsArg = encodeJsArg;
}
