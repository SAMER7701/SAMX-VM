/**
 * SAMX-VM Native IndexedDB Storage Engine (SAMX_StorageDB)
 * Database: samx_vm_idb (v1)
 * Version: 1.7.10
 * Object Stores:
 *   1. 'active_state'   - KeyPath: 'key' (Stores currentTour with its attached images)
 *   2. 'archived_tours' - KeyPath: 'id'  (Stores saved/archived tours)
 *
 * Uses browser IndexedDB capacity (subject to browser/device storage quota) and strictly
 * resolves write transactions on `tx.oncomplete` while handling QuotaExceededError safely.
 */

export const DB_NAME = 'samx_vm_idb';
export const DB_VERSION = 1;
export const STORE_ACTIVE = 'active_state';
export const STORE_ARCHIVED = 'archived_tours';

let dbInstance = null;
let dbOpenPromise = null;
let lastIDBError = null;

export function isQuotaExceededError(err) {
  if (!err) return false;
  const name = String(err.name || '');
  const msg = String(err.message || '');
  return (
    name === 'QuotaExceededError' ||
    name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    err.code === 22 ||
    err.code === 1014 ||
    /quota|storage\s+full|disk\s+full/i.test(msg)
  );
}

function recordIDBError(context, err) {
  lastIDBError = {
    context,
    name: err?.name || 'IndexedDBError',
    message: err?.message || String(err || 'Unknown IndexedDB error'),
    isQuotaExceeded: isQuotaExceededError(err),
    at: new Date().toISOString()
  };
  return lastIDBError;
}

export function getLastIDBError() {
  return lastIDBError;
}

function runWriteTransaction(db, storeName, writeAction, contextLabel) {
  return new Promise((resolve) => {
    if (!db) {
      recordIDBError(contextLabel, new Error('IndexedDB unavailable'));
      resolve(false);
      return;
    }

    lastIDBError = null;
    let settled = false;
    const finish = (ok, err = null) => {
      if (settled) return;
      settled = true;
      if (!ok && err) {
        recordIDBError(contextLabel, err);
      }
      resolve(ok);
    };

    try {
      const tx = db.transaction(storeName, 'readwrite');
      const store = tx.objectStore(storeName);

      tx.oncomplete = () => finish(true);
      tx.onabort = (e) => finish(false, tx.error || e?.target?.error || new Error('Transaction aborted'));
      tx.onerror = (e) => finish(false, tx.error || e?.target?.error || new Error('Transaction error'));

      const req = writeAction(store, tx);
      if (req && typeof req === 'object' && 'onerror' in req) {
        req.onerror = (e) => {
          const err = req.error || e?.target?.error || new Error('Request error');
          recordIDBError(contextLabel, err);
        };
      }
    } catch (err) {
      finish(false, err);
    }
  });
}

/**
 * فتح اتصال قاعدة بيانات IndexedDB وضمان إنشاء الجداول (Object Stores)
 */
export function openDatabase() {
  if (dbInstance) return Promise.resolve(dbInstance);
  if (dbOpenPromise) return dbOpenPromise;

  dbOpenPromise = new Promise((resolve) => {
    const idbFactory = typeof globalThis !== 'undefined'
      ? (globalThis.indexedDB || (typeof window !== 'undefined' ? window.indexedDB : null))
      : null;

    if (!idbFactory) {
      recordIDBError('openDatabase', new Error('IndexedDB is not supported in this environment.'));
      console.warn('[SAMX IDB] IndexedDB is not supported in this environment.');
      dbOpenPromise = null;
      resolve(null);
      return;
    }

    try {
      const request = idbFactory.open(DB_NAME, DB_VERSION);

      request.onupgradeneeded = (event) => {
        const db = event.target.result;

        // 1. جدول الجولة النشطة الحالية (active_state)
        if (!db.objectStoreNames.contains(STORE_ACTIVE)) {
          db.createObjectStore(STORE_ACTIVE, { keyPath: 'key' });
        }

        // 2. جدول أرشيف الجولات الميدانية (archived_tours)
        if (!db.objectStoreNames.contains(STORE_ARCHIVED)) {
          const archiveStore = db.createObjectStore(STORE_ARCHIVED, { keyPath: 'id' });
          try {
            archiveStore.createIndex('ownerUsername', 'ownerUsername', { unique: false });
            archiveStore.createIndex('branchName', 'branchName', { unique: false });
            archiveStore.createIndex('weekNumber', 'weekNumber', { unique: false });
          } catch (_) {}
        }
      };

      request.onsuccess = (event) => {
        dbInstance = event.target.result;
        dbInstance.onversionchange = () => {
          try { dbInstance.close(); } catch (_) {}
          dbInstance = null;
          dbOpenPromise = null;
        };
        resolve(dbInstance);
      };

      request.onerror = (event) => {
        const err = event?.target?.error || new Error('Failed to open IndexedDB');
        recordIDBError('openDatabase', err);
        console.error('[SAMX IDB] Failed to open database:', err);
        dbOpenPromise = null;
        resolve(null);
      };

      request.onblocked = () => {
        console.warn('[SAMX IDB] Database open blocked by another tab');
      };
    } catch (e) {
      recordIDBError('openDatabase', e);
      console.error('[SAMX IDB] Exception opening database:', e);
      dbOpenPromise = null;
      resolve(null);
    }
  });

  return dbOpenPromise;
}

// ====================================================================
// 1. إدارة مسودة العمل والجولة النشطة (ACTIVE TOUR IN IDB)
// ====================================================================

/**
 * حفظ الجولة النشطة بكامل صورها في IndexedDB مع انتظار اكتمال المعاملة (tx.oncomplete)
 */
export async function saveActiveTourIDB(tourData) {
  if (!tourData) return false;
  const db = await openDatabase();
  if (!db) return false;

  const record = {
    key: 'currentTour',
    tour: JSON.parse(JSON.stringify(tourData)),
    updatedAt: new Date().toISOString()
  };

  return runWriteTransaction(db, STORE_ACTIVE, (store) => store.put(record), 'saveActiveTourIDB');
}

export async function saveActiveTourIDBWithStatus(tourData) {
  const ok = await saveActiveTourIDB(tourData);
  const err = getLastIDBError();
  return {
    ok: Boolean(ok),
    isQuotaExceeded: Boolean(!ok && err && err.isQuotaExceeded),
    error: !ok && err ? err.message : null
  };
}

/**
 * استرجاع الجولة النشطة بكامل صورها من IndexedDB
 */
export async function loadActiveTourIDB() {
  const db = await openDatabase();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_ACTIVE, 'readonly');
      const store = tx.objectStore(STORE_ACTIVE);
      const req = store.get('currentTour');
      req.onsuccess = () => {
        if (req.result && req.result.tour) {
          resolve(req.result.tour);
        } else {
          resolve(null);
        }
      };
      req.onerror = () => resolve(null);
    } catch (err) {
      console.warn('[SAMX IDB] Error loading active tour:', err);
      resolve(null);
    }
  });
}

/**
 * مسح الجولة النشطة من IndexedDB
 */
export async function clearActiveTourIDB() {
  const db = await openDatabase();
  if (!db) return false;

  return runWriteTransaction(db, STORE_ACTIVE, (store) => store.delete('currentTour'), 'clearActiveTourIDB');
}

// ====================================================================
// 2. إدارة أرشيف الجولات (ARCHIVED TOURS IN IDB)
// ====================================================================

/**
 * حفظ أو تحديث جولة مؤرشفة مفردة في IndexedDB (بعد اكتمال المعاملة)
 */
export async function saveArchivedTourIDB(tour) {
  if (!tour || !tour.id) return false;
  const db = await openDatabase();
  if (!db) return false;

  const cleanTour = JSON.parse(JSON.stringify(tour));
  return runWriteTransaction(db, STORE_ARCHIVED, (store) => store.put(cleanTour), 'saveArchivedTourIDB');
}

/**
 * حفظ قائمة كاملة من الجولات المؤرشفة دفعة واحدة في IndexedDB
 */
export async function saveAllArchivedToursIDB(toursList) {
  if (!Array.isArray(toursList)) return false;
  const db = await openDatabase();
  if (!db) return false;

  return runWriteTransaction(
    db,
    STORE_ARCHIVED,
    (store) => {
      store.clear();
      toursList.forEach((tour) => {
        if (tour && tour.id) {
          store.put(JSON.parse(JSON.stringify(tour)));
        }
      });
      return null;
    },
    'saveAllArchivedToursIDB'
  );
}

/**
 * استرجاع جميع الجولات المؤرشفة من IndexedDB
 */
export async function getAllArchivedToursIDB() {
  const db = await openDatabase();
  if (!db) return [];

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_ARCHIVED, 'readonly');
      const store = tx.objectStore(STORE_ARCHIVED);
      const req = store.getAll();
      req.onsuccess = () => {
        const results = req.result || [];
        resolve(Array.isArray(results) ? results : []);
      };
      req.onerror = () => resolve([]);
    } catch (err) {
      console.warn('[SAMX IDB] Error getting all archived tours:', err);
      resolve([]);
    }
  });
}

/**
 * جلب جولة واحدة بالمعرف
 */
export async function getArchivedTourByIdIDB(id) {
  if (!id) return null;
  const db = await openDatabase();
  if (!db) return null;

  return new Promise((resolve) => {
    try {
      const tx = db.transaction(STORE_ARCHIVED, 'readonly');
      const store = tx.objectStore(STORE_ARCHIVED);
      const req = store.get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    } catch (e) {
      resolve(null);
    }
  });
}

/**
 * حذف جولة من الأرشيف بواسطة المعرف
 */
export async function deleteArchivedTourIDB(id) {
  if (!id) return false;
  const db = await openDatabase();
  if (!db) return false;

  return runWriteTransaction(db, STORE_ARCHIVED, (store) => store.delete(id), 'deleteArchivedTourIDB');
}

/**
 * تفريغ جدول الأرشيف بالكامل
 */
export async function clearArchivedToursIDB() {
  const db = await openDatabase();
  if (!db) return false;

  return runWriteTransaction(db, STORE_ARCHIVED, (store) => store.clear(), 'clearArchivedToursIDB');
}

// ====================================================================
// 3. الهجرة الآمنة والتحقق من القراءة قبل إزالة بيانات localStorage القديمة
// ====================================================================

/**
 * فحص وهجرة أي جولات مخزنة في localStorage ونقلها إلى IndexedDB،
 * مع عدم حذف المفاتيح القديمة إلا بعد اكتمال معاملة الكتابة وإعادة القراءة والتحقق الفعلي.
 */
export async function migrateLocalStorageToIndexedDB() {
  if (typeof localStorage === 'undefined') return { migrated: false };

  let migratedActive = false;
  let migratedArchivedCount = 0;
  let activeOk = true;
  let archiveOk = true;

  try {
    // 1. هجرة الجولة النشطة من localStorage إذا وجدت
    const activeRaw = localStorage.getItem('samx_vm_active_audit') || localStorage.getItem('currentTour');
    if (activeRaw) {
      activeOk = false;
      try {
        const parsedActive = JSON.parse(activeRaw);
        if (parsedActive && typeof parsedActive === 'object' && !Array.isArray(parsedActive)) {
          const saved = await saveActiveTourIDB(parsedActive);
          if (saved) {
            const verified = await loadActiveTourIDB();
            const idMatches = !parsedActive.id || (verified && verified.id === parsedActive.id);
            const sectionsMatch = !Array.isArray(parsedActive.sections) ||
              (verified && Array.isArray(verified.sections) && verified.sections.length === parsedActive.sections.length);
            if (verified && typeof verified === 'object' && idMatches && sectionsMatch) {
              migratedActive = true;
              activeOk = true;
              try {
                localStorage.removeItem('samx_vm_active_audit');
                localStorage.removeItem('currentTour');
              } catch (_) {}
            } else {
              console.warn('[SAMX IDB Migration] Active tour verification mismatch; preserving localStorage backup');
            }
          }
        } else {
          console.warn('[SAMX IDB Migration] Active tour payload is not a valid object; preserving localStorage backup');
        }
      } catch (parseErr) {
        console.warn('[SAMX IDB Migration] Could not parse active tour from localStorage; preserving localStorage backup', parseErr);
      }
    }

    // 2. هجرة الأرشيف من localStorage إذا وجد
    const archiveRaw = localStorage.getItem('samx_audit_history_v1') || localStorage.getItem('savedTours');
    if (archiveRaw) {
      archiveOk = false;
      try {
        const parsedArchive = JSON.parse(archiveRaw);
        if (Array.isArray(parsedArchive)) {
          if (parsedArchive.length === 0) {
            archiveOk = true;
            try {
              localStorage.removeItem('samx_audit_history_v1');
              localStorage.removeItem('savedTours');
            } catch (_) {}
          } else {
            const existingIDBTours = await getAllArchivedToursIDB();
            const existingIds = new Set((existingIDBTours || []).map(t => String(t?.id || '')));
            const expectedMap = new Map();
            let allWritesOk = true;

            for (const item of parsedArchive) {
              if (item && item.id) {
                const strId = String(item.id);
                expectedMap.set(strId, Array.isArray(item.sections) ? item.sections.length : 0);
                if (!existingIds.has(strId)) {
                  const savedItem = await saveArchivedTourIDB(item);
                  if (!savedItem) {
                    allWritesOk = false;
                    break;
                  }
                  migratedArchivedCount++;
                }
              }
            }

            if (allWritesOk) {
              const verifiedTours = await getAllArchivedToursIDB();
              const verifiedById = new Map((verifiedTours || []).map(t => [String(t?.id || ''), t]));
              const allVerified = Array.from(expectedMap.entries()).every(([id, expectedLen]) => {
                const rec = verifiedById.get(id);
                if (!rec) return false;
                const recLen = Array.isArray(rec.sections) ? rec.sections.length : 0;
                return recLen === expectedLen;
              });
              if (allVerified) {
                archiveOk = true;
                try {
                  localStorage.removeItem('samx_audit_history_v1');
                  localStorage.removeItem('savedTours');
                } catch (_) {}
              } else {
                console.warn('[SAMX IDB Migration] Archive verification failed; preserving localStorage backup');
              }
            } else {
              console.warn('[SAMX IDB Migration] One or more archive writes failed; preserving localStorage backup');
            }
          }
        } else {
          console.warn('[SAMX IDB Migration] Archived tours payload is not an array; preserving localStorage backup');
        }
      } catch (archErr) {
        console.warn('[SAMX IDB Migration] Could not parse archived tours from localStorage; preserving localStorage backup', archErr);
      }
    }

    if (migratedActive || migratedArchivedCount > 0) {
      console.log(`[SAMX IDB Migration] Successfully migrated and verified in IndexedDB: Active=${migratedActive}, Archived=${migratedArchivedCount}. LocalStorage freed!`);
    }

    return { migrated: activeOk && archiveOk, migratedActive, migratedArchivedCount, activeOk, archiveOk };
  } catch (err) {
    console.error('[SAMX IDB Migration] Error during migration:', err);
    return { migrated: false, error: err.message };
  }
}

/**
 * قياس واستعراض مساحة التخزين المتوفرة للمتصفح
 */
export async function getStorageQuotaInfo() {
  if (typeof navigator !== 'undefined' && navigator.storage && navigator.storage.estimate) {
    try {
      const estimate = await navigator.storage.estimate();
      const usageMB = (estimate.usage / (1024 * 1024)).toFixed(1);
      const quotaMB = (estimate.quota / (1024 * 1024)).toFixed(0);
      const usagePercent = estimate.quota > 0 ? ((estimate.usage / estimate.quota) * 100).toFixed(1) : '0.0';
      return {
        usageBytes: estimate.usage,
        quotaBytes: estimate.quota,
        usageMB,
        quotaMB,
        usagePercent,
        formatted: `${usageMB} ميجابايت من أصل ${quotaMB} ميجابايت (${usagePercent}%)`
      };
    } catch (_) {}
  }
  return null;
}
