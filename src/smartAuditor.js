/**
 * SAMX-VM Smart AI Readiness Auditor Engine (SAMX_ReadinessAuditor)
 * Version: 1.7.10
 * 
 * Features:
 * - Scans all documented tour section notes, checklist items, and executive summary bullet points.
 * - Clause-level negation isolation: prevents negated phrases from creating false positive achievements.
 * - Distinguishes VM standard descriptions (checklists) from actual execution evidence.
 * - Scores undocumented sections conservatively instead of granting 100%, while respecting manually audited scores.
 * - Prevents duplicate/contradictory findings across sections and summary points.
 */

// الكلمات والعبارات التشغيلية السلبية الحرجة (Operational Negative Triggers)
export const OPERATIONAL_NEGATIVE_TRIGGERS = [
  'متسخ',
  'عدم المحافظة على الشكل العام',
  'عدم المحافظة',
  'عدم تجهيز القسم للتعديل',
  'عدم تجهيز القسم',
  'قصور',
  'تأخير',
  'فوضى',
  'غير جاهز',
  'غير مطبق',
  'غير مكتمل',
  'غير مطابق',
  'تلف',
  'تالف',
  'إهمال',
  'عدم التزام',
  'سوء التنظيم',
  'سوء تنظيم',
  'سواء التنظيم',
  'سواء تنظيم',
  'سوء العرض',
  'سواء العرض',
  'سوء الترتيب',
  'سوء النظافة',
  'معالجة جزئية',
  'معالجة جزئيه',
  'ملاحظة حرجة',
  'لم يتم الإنجاز',
  'لم يتم التنفيذ',
  'لم يتم تطبيق',
  'لم يتم',
  'عدم تطبيق',
  'نقص معروضات',
  'نقص قطع',
  'نقص',
  'عطل في',
  'لا يوجد',
  'غياب',
  'متابعة طلب',
  'العمل على إزالة',
  'تعديل التسعير',
  'بانتظار الصيانة'
];

// الكلمات والعبارات الإيجابية لإنجاز المعايير (Positive Achievement Keywords)
export const POSITIVE_ACHIEVEMENT_KEYWORDS = [
  'تم إنجاز',
  'تم انجاز',
  'تم التنفيذ',
  'تم تطبيق',
  'تم ترتيب',
  'تم تنظيم',
  'تم تنسيق',
  'تم ضبط',
  'تم توحيد',
  'تم تحديث',
  'تم تبديل',
  'تم تجهيز',
  'بالكامل',
  'إحلال',
  'تطوير',
  'تنسيق',
  'إعادة تخطيط',
  'إعادة ترتيب',
  'إعادة تنسيق',
  'نقل',
  'تهيئة',
  'تحرير مسارات',
  'تحرير',
  'ترتيب',
  'تنظيم',
  'ضبط',
  'توحيد',
  'معالجة تامة',
  'تنسيق متناسق',
  'تطبيق الدليل',
  'تمت المعالجة',
  'مكتمل',
  'جاهز',
  'معتمد',
  'وفق المعيار',
  'مطابق',
  'ممتاز',
  'ترتيب مثالي',
  'إعادة توزيع متقنة',
  'تعديل ناجح',
  'معايير مكتملة'
];

const TEXT_NEGATIVE_CHECK_REGEX = /(لم\s+يتم|عدم\s+|سوء\s+|سواء\s+(?:التنظيم|تنظيم|العرض|عرض|الترتيب|النظافة)|نقص(?:\s|$)|عطل|عطال|تلف|تالف|غياب|لا\s+يوجد|قصور|تأخير|فوضى|إهمال|غير\s+مطابق|غير\s+مطبق|غير\s+جاهز|غير\s+مكتمل|معالجة\s+جزئية|متابعة\s+طلب|العمل\s+على\s+إزالة|تعديل\s+التسعير|بحاجة\s+(?:إلى\s+)?(?:صيانة|تعديل|إصلاح|تغيير|استكمال)|بانتظار|ملاحظة\s+حرجة)/i;

const SORTED_NEGATIVE_TRIGGERS = [...OPERATIONAL_NEGATIVE_TRIGGERS].sort((a, b) => b.length - a.length);

const CLAUSE_SPLIT_CONTRAST_REGEX = /،\s*(?=(?:مع\s+بقاء|مع\s+وجود|مع\s+ضرورة|مع\s+ملاحظة|إلا\s+أن|غير\s+أن|لكن|ولكن|متابعة\s+طلب|العمل\s+على|تعديل\s+التسعير|يرجى|مطلوب|لم\s+يتم|عدم\s+|سوء\s+|سواء\s+|نقص(?:\s|$)|عطل|عطال|تلف|تالف|غياب|قصور|لا\s+يوجد|بحاجة|بانتظار))/i;

function splitAuditorClauses(text) {
  if (!text || typeof text !== 'string') return [];
  const rawLines = text.split(/\n+|\||؛/).map(l => l.trim()).filter(Boolean);
  const clauses = [];
  rawLines.forEach(line => {
    const sentenceParts = line.split(/\.\s+(?=[\u0600-\u06FFA-Za-z])/);
    sentenceParts.forEach(part => {
      const cleanPart = part.trim();
      if (!cleanPart) return;
      const subParts = cleanPart.includes('،')
        ? cleanPart.split(CLAUSE_SPLIT_CONTRAST_REGEX)
        : [cleanPart];
      subParts.forEach(sub => {
        const trimmed = sub.replace(/^[\s•\-\*✓▪✔⚠️🚨،؛:]+/, '').trim();
        if (trimmed.length > 1) clauses.push(trimmed);
      });
    });
  });
  return clauses;
}

function isClauseNegative(clause) {
  if (!clause || typeof clause !== 'string') return false;
  const lower = clause.toLowerCase();
  if (TEXT_NEGATIVE_CHECK_REGEX.test(lower)) return true;
  if (/^(?:تكليف|طلب\s+صيانة|رصد\s+قصور|مع\s+(?:بقاء|وجود)\s+(?:نقص|عطل|تلف|قصور|ملاحظة))/i.test(clause)) {
    return true;
  }
  return SORTED_NEGATIVE_TRIGGERS.some(t => lower.includes(t.toLowerCase()));
}

function formatNegativeFindingItem(text) {
  const clean = String(text || '').trim();
  if (/^(?:عدم|لم\s+يتم|سوء|نقص|عطل|تلف|غياب|فوضى|قصور|تأخير|إهمال|غير|لا\s+يوجد|ملاحظة)/i.test(clean)) {
    return clean;
  }
  return `عدم التزام بـ: ${clean}`;
}

/**
 * المحلل الذكي لمؤشر الجاهزية (SAMX_ReadinessAuditor)
 * @param {Object} audit - كائن التقرير الحالي (currentAudit)
 * @returns {Object} نتائج التدقيق الدقيقة والمؤشر المحسوب
 */
export function analyzeTourWithAI(audit) {
  const sections = (audit && Array.isArray(audit.sections)) ? audit.sections : [];
  const summaryText = (audit && typeof audit.visitSummary === 'string') ? audit.visitSummary : '';
  const summaryPoints = summaryText
    .split('\n')
    .map(p => p.trim())
    .filter(p => p.length > 2);

  if (sections.length === 0 && summaryPoints.length === 0) {
    return {
      hasSections: false,
      score: 0,
      label: '—',
      badgeClass: 'bg-slate-100 text-slate-600 border-slate-300',
      positiveFindings: [],
      negativeFindings: [],
      stats: {
        totalSections: 0,
        positiveCount: 0,
        negativeCount: 0,
        criticalPenalty: 0
      }
    };
  }

  const positiveFindings = [];
  const negativeFindings = [];
  const seenFindingKeys = new Set();

  const pushUniqueFinding = (targetArr, finding) => {
    const key = `${finding.source}|${finding.type}|${finding.text}`.toLowerCase();
    if (!seenFindingKeys.has(key)) {
      seenFindingKeys.add(key);
      targetArr.push(finding);
    }
  };

  let baseScoreSum = 0;
  let penaltyPoints = 0;

  // 1. مسح وتدقيق الأقسام الموثقة مع تحليل مستقل لكل جملة/عبارة (Clause-Level)
  sections.forEach((sec, idx) => {
    const rawSecTitle = sec.title || sec.name || `القسم ${idx + 1}`;
    const secTitle = rawSecTitle
      .replace(/\(\)\s*([A-Za-z][A-Za-z0-9\s&’'\-\/\.]*)/g, '($1)')
      .replace(/[:;]\s*\)\s*([A-Za-z][A-Za-z0-9\s&’'\-\/\.]*)/g, ' ($1)')
      .trim();
    const rawNotes = (sec.notes || sec.note || sec.justification || '').trim();
    const notes = autocorrectVmText(rawNotes);
    const rawActionNotes = autocorrectVmText((sec.actionNotes || sec.actionRequired || '').trim());
    const checklist = Array.isArray(sec.checklist) ? sec.checklist : [];
    const tags = Array.isArray(sec.tags) ? sec.tags : [];
    const statuses = Array.isArray(sec.statuses) && sec.statuses.length > 0
      ? sec.statuses
      : (sec.status ? [sec.status] : ['resolved']);

    const isGenericBoilerplate = !notes ||
      notes.includes('تم التنفيذ والتعديل الميداني وفق المعايير المعتمدة بدليل العرض والتنسيق التجاري') ||
      notes.includes('التأكد من سلامة وتناسق واجهات العرض وتركيز الإضاءة وزوايا التوجيه');
    const hasMeaningfulNotes = Boolean(notes && !isGenericBoilerplate);
    const hasPhotos = Boolean(sec.beforeImg || sec.afterImg);

    const resolvedSubs = (sec.statusSubOptions && Array.isArray(sec.statusSubOptions.resolved))
      ? sec.statusSubOptions.resolved
      : [];
    const meaningfulResolvedSubs = resolvedSubs.filter(
      s => s && s !== 'معالجة كاملة 100%' && s !== 'معالجة كاملة' && !String(s).includes('100%')
    );

    const isDocumented = hasMeaningfulNotes ||
      Boolean(rawActionNotes) ||
      checklist.length > 0 ||
      tags.length > 0 ||
      hasPhotos ||
      meaningfulResolvedSubs.length > 0;

    // تفكيك الملاحظات إلى جمل مستقلة: الجملة السلبية لا تنتج أبداً كلمة إيجابية
    const noteClauses = hasMeaningfulNotes ? splitAuditorClauses(notes) : [];
    const positiveClauses = [];
    const negativeClauses = [];

    noteClauses.forEach(clause => {
      if (isClauseNegative(clause)) {
        negativeClauses.push(clause);
      } else if (POSITIVE_ACHIEVEMENT_KEYWORDS.some(kw => clause.toLowerCase().includes(kw.toLowerCase()))) {
        positiveClauses.push(clause);
      }
    });

    const hasPositiveAchievementInNotes = positiveClauses.length > 0;
    const hasExplicitExecutedChecklist = checklist.some(c => {
      const cleanC = autocorrectVmText(c);
      if (!cleanC || isClauseNegative(cleanC)) return false;
      return /^(?:تم|تمت|أُنجز)\s+/i.test(cleanC);
    });
    const hasNonNegativeChecklist = checklist.some(c => !isClauseNegative(autocorrectVmText(c)));
    const hasPositiveTags = tags.some(t => !isClauseNegative(autocorrectVmText(String(t || ''))));

    const hasOnlyResolved = statuses.includes('resolved') && statuses.length === 1;
    const hasStoreFollowup = statuses.includes('store_followup');
    const hasManagementAction = statuses.includes('management_action');

    // التمييز بين وصف المعيار في قائمة التحقق وبين دليل الإنجاز الفعلي:
    // قائمة التحقق غير السلبية تعد دليل التزام فقط إذا كانت حالة القسم منجزة ولم تُنفَ بملاحظات سلبية صرفة
    const checklistExecutionConfirmed = hasExplicitExecutedChecklist ||
      (statuses.includes('resolved') && hasNonNegativeChecklist && negativeClauses.length === 0 && (hasPositiveAchievementInNotes || hasPhotos || isOnlyResolvedResolvedEvidence(meaningfulResolvedSubs, isOnlyResolvedFlag(statuses))));

    function isOnlyResolvedFlag(st) {
      return st.includes('resolved') && st.length === 1;
    }
    function isOnlyResolvedResolvedEvidence(subs, onlyRes) {
      return Boolean(onlyRes || subs.length > 0);
    }

    const hasAnyExecutedWork = hasPositiveAchievementInNotes ||
      checklistExecutionConfirmed ||
      (statuses.includes('resolved') && (meaningfulResolvedSubs.length > 0 || (hasPhotos && negativeClauses.length === 0)));

    let secScore = 80;

    // فحص المحفزات السلبية التشغيلية داخل العبارات السلبية فقط (مرة واحدة لكل عبارة/محفز مميز)
    let sectionHasCriticalNegative = false;
    const sectionTriggeredConcepts = new Set();

    negativeClauses.forEach(negClause => {
      const lowerClause = negClause.toLowerCase();
      const matchedTrigger = SORTED_NEGATIVE_TRIGGERS.find(trigger => lowerClause.includes(trigger.toLowerCase()));
      const triggerLabel = matchedTrigger || 'ملاحظة سلبية';
      const dedupKey = `${triggerLabel}|${negClause.slice(0, 60)}`;
      if (!sectionTriggeredConcepts.has(dedupKey)) {
        sectionTriggeredConcepts.add(dedupKey);
        sectionHasCriticalNegative = true;
        penaltyPoints += 4;
        pushUniqueFinding(negativeFindings, {
          source: secTitle,
          type: 'operational_negative',
          text: `رصد ملحوظة تتطلب المعالجة (${triggerLabel}): "${negClause.slice(0, 90)}"`
        });
      }
    });

    checklist.forEach(c => {
      const cleanC = autocorrectVmText(c);
      if (isClauseNegative(cleanC)) {
        sectionHasCriticalNegative = true;
        penaltyPoints += 3;
        pushUniqueFinding(negativeFindings, {
          source: secTitle,
          type: 'unapplied_standard',
          text: formatNegativeFindingItem(cleanC)
        });
      }
    });

    // احتساب الدرجة المبدئية للحالة مع منع منح 100% للأقسام غير الموثقة
    if (hasOnlyResolved) {
      if (!isDocumented) {
        secScore = 60;
        pushUniqueFinding(negativeFindings, {
          source: secTitle,
          type: 'undocumented_section',
          text: `قسم "${secTitle}" غير موثق بملاحظات أو معايير أو صور — احتُسب بدرجة منقوصة.`
        });
      } else {
        secScore = 100;
        if (!sectionHasCriticalNegative && (hasAnyExecutedWork || hasPositiveTags || hasPhotos)) {
          pushUniqueFinding(positiveFindings, {
            source: secTitle,
            type: 'status_resolved',
            text: `تم استيفاء معايير قسم "${secTitle}" وحالته منجزة ميدانياً.`
          });
        } else if (hasPositiveAchievementInNotes) {
          pushUniqueFinding(positiveFindings, {
            source: secTitle,
            type: 'dual_achievement',
            text: `تم تنفيذ جزء من معايير "${secTitle}": "${positiveClauses[0].slice(0, 80)}"`
          });
        }
      }
    } else {
      if (hasManagementAction && hasStoreFollowup) {
        secScore = hasAnyExecutedWork ? 64 : 50;
      } else if (hasManagementAction) {
        secScore = hasAnyExecutedWork ? 68 : 55;
      } else if (hasStoreFollowup) {
        secScore = hasAnyExecutedWork ? 82 : 72;
      } else {
        secScore = 85;
      }

      if (hasAnyExecutedWork) {
        pushUniqueFinding(positiveFindings, {
          source: secTitle,
          type: 'dual_achievement',
          text: hasManagementAction
            ? `تم تنفيذ معالجات ميدانية في "${secTitle}" مع وجود متابعة/تدخل إداري مطلوب.`
            : `تم إنجاز تطوير وتنسيق ميداني في قسم "${secTitle}" مع وجود بند متابعة للفرع.`
        });
      }

      if (hasManagementAction) {
        pushUniqueFinding(negativeFindings, {
          source: secTitle,
          type: 'status_escalation',
          text: `قسم "${secTitle}" يتطلب تدخلاً عاجلاً من الإدارة / الصيانة.`
        });
      }

      if (hasStoreFollowup) {
        pushUniqueFinding(negativeFindings, {
          source: secTitle,
          type: 'status_followup',
          text: `تكليف متابعة في "${secTitle}": ${(rawActionNotes || 'متابعة المعايير اليومية والتشغيلية').slice(0, 80)}`
        });
      }
    }

    // مكافأة المعايير الإيجابية الموثقة
    if (hasPositiveAchievementInNotes) {
      secScore = Math.min(100, secScore + (sectionHasCriticalNegative ? 2 : 5));
    }

    if (sectionHasCriticalNegative && !hasAnyExecutedWork) {
      secScore = Math.max(0, secScore - 20);
    } else if (sectionHasCriticalNegative) {
      secScore = Math.max(0, secScore - 10);
    }

    baseScoreSum += secScore;
  });

  // 2. مسح وتدقيق نقاط ملخص الزيارة التنفيذي مع تحليل شقَّي فاصل | وعبارات الفاصلة بشكل مستقل
  summaryPoints.forEach(point => {
    const segments = splitAuditorClauses(point);
    segments.forEach(rawSeg => {
      const cleanSeg = autocorrectVmText(rawSeg);
      const lowerSeg = cleanSeg.toLowerCase();
      const segHasNegative =
        isClauseNegative(cleanSeg) ||
        /^(?:تكليف|طلب\s+صيانة|رصد\s+قصور)/.test(cleanSeg);

      if (segHasNegative) {
        penaltyPoints += 3;
        pushUniqueFinding(negativeFindings, {
          source: 'ملخص الزيارة',
          type: 'summary_negative',
          text: `ملحوظة قصور في الملخص: "${cleanSeg.slice(0, 90)}"`
        });
      } else if (POSITIVE_ACHIEVEMENT_KEYWORDS.some(kw => lowerSeg.includes(kw.toLowerCase()))) {
        pushUniqueFinding(positiveFindings, {
          source: 'ملخص الزيارة',
          type: 'summary_positive',
          text: `نقطة إنجاز موثقة في الملخص: "${cleanSeg.slice(0, 90)}"`
        });
      }
    });
  });

  // حساب النسبة الموزونة مع تطبيق الخصومات الدقيقة بدون حد أدنى مصطنع
  const effectiveSectionsCount = Math.max(1, sections.length);
  let rawPercent = Math.round(baseScoreSum / effectiveSectionsCount);

  let finalPercent = rawPercent - Math.min(35, penaltyPoints);
  finalPercent = Math.max(0, Math.min(100, finalPercent));

  let label = 'ممتاز';
  let badgeClass = 'bg-emerald-100 text-emerald-800 border-emerald-300';

  if (finalPercent >= 88) {
    label = 'ممتاز ومطابق للمعايير';
    badgeClass = 'bg-emerald-100 text-emerald-800 border-emerald-300';
  } else if (finalPercent >= 75) {
    label = 'جيد مع بنود متابعة';
    badgeClass = 'bg-amber-100 text-amber-800 border-amber-300';
  } else {
    label = 'يحتاج إجراءات تصحيحية عاجلة';
    badgeClass = 'bg-rose-100 text-rose-800 border-rose-300';
  }

  return {
    hasSections: true,
    score: finalPercent,
    label,
    badgeClass,
    text: `${finalPercent}% • ${label}`,
    positiveFindings,
    negativeFindings,
    stats: {
      totalSections: sections.length,
      positiveCount: positiveFindings.length,
      negativeCount: negativeFindings.length,
      criticalPenalty: penaltyPoints
    }
  };
}

/**
 * التصحيح اللغوي الذكي لمصطلحات وتوصيفات العرض المرئي ومعالجة الأخطاء الإملائية الشائعة
 */
export function autocorrectVmText(text) {
  if (!text || typeof text !== 'string') return '';
  let str = text;
  const B = '(^|[\\s\\(\\[\\"\\\'،؛:\\-•])';
  const E = '(?=[\\s\\)\\]\\.,،؛:\\n\\-]|$)';

  // 1. تصحيح خطأ "سواء" الشائع بدلاً من "سوء" عند التوصيف السلبي (مع دعم واو العطف "وسواء")
  str = str.replace(/(^|[\s\(\[\"\'،؛:])(و)?سواء\s+(التنظيم|تنظيم|العرض|عرض|الترتيب|ترتيب|التوزيع|توزيع|النظافة|نظافة|الحالة|حالة|الاستخدام|استخدام|المظهر|مظهر|التخزين|تخزين)/gi, (match, p1, w, target) => {
    return (p1 || '') + (w ? 'وسوء ' : 'سوء ') + target;
  });

  // 2. قاموس تصحيح الإملاء الميداني (Field Dictation Auto-Corrector)
  str = str.replace(new RegExp(`${B}(و|ل)?(اعادت|أعادة|اعاده|أعادت)${E}`, 'g'), '$1$2إعادة');
  str = str.replace(new RegExp(`${B}(و|ل)?(ازالت|ازالة|ازاله)${E}`, 'g'), '$1$2إزالة');
  str = str.replace(new RegExp(`${B}(و|ب|ل)?المضهر${E}`, 'g'), '$1$2المظهر');
  str = str.replace(new RegExp(`${B}(و|ب)?مضهر${E}`, 'g'), '$1$2مظهر');
  str = str.replace(new RegExp(`${B}(و|ب|ل)?الرئية${E}`, 'g'), '$1$2الرؤية');
  str = str.replace(new RegExp(`${B}(و|ب)?رئية${E}`, 'g'), '$1$2رؤية');
  str = str.replace(new RegExp(`${B}(و|ب|ل)?الادرة${E}`, 'g'), '$1$2الإدارة');
  str = str.replace(new RegExp(`${B}(و|ب|ل)?ادرة${E}`, 'g'), '$1$2إدارة');
  str = str.replace(/الحراية/g, 'الحرارية');
  str = str.replace(new RegExp(`${B}(و)?مزاياء${E}`, 'g'), '$1$2مزايا');
  str = str.replace(new RegExp(`${B}(و|ل)?البيح${E}`, 'g'), '$1$2البيج');
  str = str.replace(new RegExp(`${B}(و|ل|ب)?المنكانات${E}`, 'g'), '$1$2المانيكانات');
  str = str.replace(new RegExp(`${B}(و|ل|ب)?منكانات${E}`, 'g'), '$1$2مانيكانات');
  str = str.replace(new RegExp(`${B}(و|ل|ب)?المنكان${E}`, 'g'), '$1$2المانيكان');
  str = str.replace(new RegExp(`${B}(و|ل|ب)?منكان${E}`, 'g'), '$1$2مانيكان');
  str = str.replace(new RegExp(`${B}ع\\s+الشكل`, 'g'), '$1على الشكل');
  str = str.replace(new RegExp(`${B}ع\\s+الجانب`, 'g'), '$1على الجانب');
  str = str.replace(new RegExp(`${B}الي(?=\\s|$)`, 'g'), '$1إلى');
  str = str.replace(new RegExp(`${B}(و)?تنظيمة${E}`, 'g'), '$1$2تنظيمه');
  str = str.replace(new RegExp(`${B}(و)?ضبظ${E}`, 'g'), '$1$2ضبط');

  // 3. تصحيحات إضافية سابقة في العرض المرئي
  str = str.replace(/(^|[\s\(\[\"\'،؛])لم\s+[يب][تث][نم](?=[\s\)\]\"\'،؛\.]|$)/g, '$1لم يتم');
  str = str.replace(/(^|[\s\(\[\"\'،؛])عدو\s+(تطبيق|التزام|توفر|وجود|اكتمال)/g, '$1عدم $2');
  str = str.replace(/معالج[هة]\s+جزئي[هة]/g, 'معالجة جزئية');
  str = str.replace(/المانيكان\s*ات/g, 'المانيكانات');
  str = str.replace(/مانيكان\s*ات/g, 'مانيكانات');
  str = str.replace(/(^|[\s\(\[\"\'،؛])عطال\s+في/g, '$1عطل في');

  // 4. تصحيح أقواس المسميات الإنجليزية المكسورة (مثل ()POSM -> (POSM))
  str = str.replace(/\(\)\s*([A-Za-z0-9&\-\/\s]{2,25}?)(?=\s|$|[،؛\.\)])/g, (_, inner) => `(${inner.trim()})`);
  str = str.replace(/([A-Za-z0-9&\-]{2,25})\s*\(\)/g, (_, inner) => `(${inner.trim()})`);

  return str;
}

export function proofreadText(text) {
  if (!text || typeof text !== 'string') return '';
  return autocorrectVmText(text.trim());
}

// تصدير دوال المدقق الذكي للنافذة العامة (Global Scope Bridge)
if (typeof window !== 'undefined') {
  window.analyzeTourWithAI = analyzeTourWithAI;
  window.proofreadText = proofreadText;
  window.autocorrectVmText = autocorrectVmText;
}
