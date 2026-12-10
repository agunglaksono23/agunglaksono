/* ============================================================================
 * 3S NURSING REFERENCE — database.js
 * ----------------------------------------------------------------------------
 * Lapisan akses IndexedDB untuk 3S_NURSING_DATABASE.
 * Menangani koneksi, transaksi baca/tulis, CRUD record, favorit, konflik,
 * riwayat impor, pengaturan, metadata, statistik, dan pemeriksaan integritas.
 *
 * Ketergantungan:
 *   - js/schema.js → ThreeS.Schema
 *
 * Ekspor via window.ThreeS.Database.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};
  var Schema = ThreeS.Schema;

  if (!Schema) {
    throw new Error('[database.js] ThreeS.Schema tidak ditemukan. Muat js/schema.js terlebih dahulu.');
  }

  var dbInstance = null;
  var openPromise = null;

  /* --------------------------------------------------------------------------
   * 1. PENANGANAN ERROR
   * ------------------------------------------------------------------------ */

  function toDatabaseError(err, fallbackMsg) {
    if (err instanceof Error && err._isDatabaseError) {
      return err;
    }
    var name = (err && err.name) ? err.name : '';
    var rawMsg = (err && err.message) ? err.message : String(err || '');
    var msg = fallbackMsg || 'Terjadi kesalahan pada database lokal.';

    if (name === 'QuotaExceededError') {
      msg = 'Kapasitas penyimpanan browser penuh (QuotaExceededError). Hapus sebagian data lama atau lakukan backup lalu bersihkan cache.';
    } else if (name === 'VersionError') {
      msg = 'Versi skema IndexedDB lokal lebih baru dari kode aplikasi. Muat ulang halaman.';
    } else if (name === 'AbortError') {
      msg = fallbackMsg ? fallbackMsg + ' (Transaksi dibatalkan).' : 'Transaksi database dibatalkan.';
    } else if (name === 'ConstraintError') {
      msg = 'Data dengan identitas yang sama sudah ada di database (ConstraintError).';
    } else if (rawMsg && rawMsg !== '[object Object]') {
      msg = fallbackMsg ? fallbackMsg + ': ' + rawMsg : rawMsg;
    }

    var out = new Error(msg);
    out._isDatabaseError = true;
    out.cause = err;
    return out;
  }

  /* --------------------------------------------------------------------------
   * 2. KONEKSI DATABASE
   * ------------------------------------------------------------------------ */

  function getDatabase() {
    if (dbInstance) {
      return Promise.resolve(dbInstance);
    }
    if (openPromise) {
      return openPromise;
    }
    if (!global.indexedDB) {
      return Promise.reject(toDatabaseError(new Error('Browser tidak mendukung IndexedDB.')));
    }

    openPromise = new Promise(function (resolve, reject) {
      var req;
      try {
        req = global.indexedDB.open(Schema.DB_NAME, Schema.DB_VERSION);
      } catch (err) {
        openPromise = null;
        reject(toDatabaseError(err, 'Gagal membuka IndexedDB.'));
        return;
      }

      req.onupgradeneeded = function (event) {
        var db = req.result;
        var tx = req.transaction;
        try {
          Schema.runMigrations(db, event.oldVersion, event.newVersion, tx);
        } catch (err) {
          try { tx.abort(); } catch (_e) { /* noop */ }
          openPromise = null;
          reject(toDatabaseError(err, 'Migrasi skema database gagal.'));
        }
      };

      req.onsuccess = function () {
        dbInstance = req.result;
        dbInstance.onversionchange = function () {
          try { dbInstance.close(); } catch (_e) { /* noop */ }
          dbInstance = null;
          openPromise = null;
        };
        dbInstance.onclose = function () {
          dbInstance = null;
          openPromise = null;
        };
        openPromise = null;
        resolve(dbInstance);
      };

      req.onerror = function () {
        openPromise = null;
        reject(toDatabaseError(req.error, 'Tidak dapat membuka database IndexedDB.'));
      };

      req.onblocked = function () {
        openPromise = null;
        reject(toDatabaseError(new Error('Koneksi database diblokir oleh tab lain. Tutup tab lain dan coba lagi.')));
      };
    });

    return openPromise;
  }

  function isReady() {
    return !!dbInstance;
  }

  function close() {
    if (dbInstance) {
      try { dbInstance.close(); } catch (_e) { /* noop */ }
      dbInstance = null;
    }
    openPromise = null;
  }

  /* --------------------------------------------------------------------------
   * 3. WRAPPER TRANSAKSI
   * ------------------------------------------------------------------------ */

  function runTransaction(storeNames, mode, executor) {
    var stores = Array.isArray(storeNames) ? storeNames : [storeNames];
    return getDatabase().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx;
        try {
          tx = db.transaction(stores, mode);
        } catch (err) {
          reject(toDatabaseError(err, 'Gagal membuka transaksi database.'));
          return;
        }

        var resultValue;
        var settled = false;

        tx.oncomplete = function () {
          if (settled) { return; }
          settled = true;
          resolve(resultValue);
        };
        tx.onabort = function () {
          if (settled) { return; }
          settled = true;
          reject(toDatabaseError(tx.error, 'Transaksi database dibatalkan.'));
        };
        tx.onerror = function () {
          /* Ditangani oleh onabort jika transaksi batal */
        };

        try {
          var maybePromise = executor(tx);
          if (maybePromise && typeof maybePromise.then === 'function') {
            maybePromise.then(function (val) {
              resultValue = val;
            }).catch(function (err) {
              try { tx.abort(); } catch (_e) { /* noop */ }
              if (!settled) {
                settled = true;
                reject(toDatabaseError(err));
              }
            });
          } else {
            resultValue = maybePromise;
          }
        } catch (err) {
          try { tx.abort(); } catch (_e) { /* noop */ }
          if (!settled) {
            settled = true;
            reject(toDatabaseError(err));
          }
        }
      });
    });
  }

  function runReadTransaction(storeNames, executor) {
    return runTransaction(storeNames, 'readonly', executor);
  }

  function runWriteTransaction(storeNames, executor) {
    return runTransaction(storeNames, 'readwrite', executor);
  }

  function reqToPromise(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error); };
    });
  }

  /* --------------------------------------------------------------------------
   * 4. OPERASI DASAR OBJECT STORE
   * ------------------------------------------------------------------------ */

  function get(storeName, key) {
    if (!Schema.isValidStore(storeName)) {
      return Promise.reject(new Error('Store tidak valid: ' + storeName));
    }
    return runReadTransaction(storeName, function (tx) {
      return reqToPromise(tx.objectStore(storeName).get(key));
    });
  }

  function put(storeName, value) {
    if (!Schema.isValidStore(storeName)) {
      return Promise.reject(new Error('Store tidak valid: ' + storeName));
    }
    return runWriteTransaction(storeName, function (tx) {
      return reqToPromise(tx.objectStore(storeName).put(value));
    });
  }

  function remove(storeName, key) {
    if (!Schema.isValidStore(storeName)) {
      return Promise.reject(new Error('Store tidak valid: ' + storeName));
    }
    return runWriteTransaction(storeName, function (tx) {
      return reqToPromise(tx.objectStore(storeName).delete(key));
    });
  }

  function getAll(storeName) {
    if (!Schema.isValidStore(storeName)) {
      return Promise.reject(new Error('Store tidak valid: ' + storeName));
    }
    return runReadTransaction(storeName, function (tx) {
      return reqToPromise(tx.objectStore(storeName).getAll());
    });
  }

  function count(storeName) {
    if (!Schema.isValidStore(storeName)) {
      return Promise.reject(new Error('Store tidak valid: ' + storeName));
    }
    return runReadTransaction(storeName, function (tx) {
      return reqToPromise(tx.objectStore(storeName).count());
    });
  }

  /* --------------------------------------------------------------------------
   * 5. OPERASI RECORD 3S
   * ------------------------------------------------------------------------ */

  function getRecord(category, sourceId) {
    var cat = String(category || '').toUpperCase();
    if (!Schema.isValidCategory(cat)) {
      return Promise.reject(new Error('Kategori tidak valid: ' + category));
    }
    var storeName = Schema.getStoreForCategory(cat);
    var recordId = String(sourceId || '').indexOf(cat + '::') === 0
      ? String(sourceId)
      : (cat + '::' + String(sourceId));
    return get(storeName, recordId);
  }

  function getRecordById(recordId) {
    var str = String(recordId || '');
    var parts = str.split('::');
    if (parts.length >= 2 && Schema.isValidCategory(parts[0])) {
      return get(Schema.getStoreForCategory(parts[0]), str);
    }
    return Promise.all([
      get(Schema.STORES.SDKI, 'SDKI::' + str),
      get(Schema.STORES.SLKI, 'SLKI::' + str),
      get(Schema.STORES.SIKI, 'SIKI::' + str)
    ]).then(function (res) {
      return res[0] || res[1] || res[2] || null;
    });
  }

  function getAllRecords(category) {
    var storeName = Schema.getStoreForCategory(category);
    return getAll(storeName);
  }

  function countRecords(category) {
    var storeName = Schema.getStoreForCategory(category);
    return count(storeName);
  }

  function deleteRecord(category, sourceId) {
    var cat = String(category || '').toUpperCase();
    var storeName = Schema.getStoreForCategory(cat);
    var recordId = String(sourceId || '').indexOf(cat + '::') === 0
      ? String(sourceId)
      : (cat + '::' + String(sourceId));

    return runWriteTransaction([storeName, Schema.STORES.FAVORITES], function (tx) {
      var p1 = reqToPromise(tx.objectStore(storeName).delete(recordId));
      var p2 = reqToPromise(tx.objectStore(Schema.STORES.FAVORITES).delete(recordId));
      return Promise.all([p1, p2]).then(function () { return true; });
    });
  }

  function clearCategory(category) {
    var cat = String(category || '').toUpperCase();
    var storeName = Schema.getStoreForCategory(cat);
    return runWriteTransaction([storeName, Schema.STORES.FAVORITES, Schema.STORES.CONFLICTS], function (tx) {
      var tasks = [reqToPromise(tx.objectStore(storeName).clear())];

      /* Bersihkan favorit dan konflik milik kategori ini */
      tasks.push(new Promise(function (resolve, reject) {
        var favStore = tx.objectStore(Schema.STORES.FAVORITES);
        var req = favStore.openCursor();
        req.onsuccess = function () {
          var cursor = req.result;
          if (!cursor) { resolve(); return; }
          if (cursor.value && cursor.value.category === cat) {
            cursor.delete();
          }
          cursor.continue();
        };
        req.onerror = function () { reject(req.error); };
      }));

      tasks.push(new Promise(function (resolve, reject) {
        var cStore = tx.objectStore(Schema.STORES.CONFLICTS);
        var req = cStore.openCursor();
        req.onsuccess = function () {
          var cursor = req.result;
          if (!cursor) { resolve(); return; }
          if (cursor.value && cursor.value.category === cat) {
            cursor.delete();
          }
          cursor.continue();
        };
        req.onerror = function () { reject(req.error); };
      }));

      return Promise.all(tasks).then(function () { return true; });
    });
  }

  function getSearchToken(token) {
    return get(Schema.STORES.SEARCH_INDEX, token);
  }

  /* --------------------------------------------------------------------------
   * 6. FAVORIT
   * ------------------------------------------------------------------------ */

  function listFavorites(opts) {
    opts = opts || {};
    return getAll(Schema.STORES.FAVORITES).then(function (items) {
      var list = items || [];
      if (opts.category && Schema.isValidCategory(opts.category)) {
        var cat = String(opts.category).toUpperCase();
        list = list.filter(function (f) { return f && f.category === cat; });
      }
      list.sort(function (a, b) {
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });
      return list;
    });
  }

  function isFavorite(recordId) {
    return get(Schema.STORES.FAVORITES, recordId).then(function (row) {
      return !!row;
    });
  }

  function addFavorite(record) {
    if (!record || !record.recordId) {
      return Promise.reject(new Error('Record tidak valid untuk favorit.'));
    }
    var item = {
      favoriteId: record.recordId,
      recordId: record.recordId,
      category: record.category,
      sourceId: record.sourceId,
      code: record.code || '',
      name: record.name || '',
      createdAt: new Date().toISOString()
    };
    return put(Schema.STORES.FAVORITES, item).then(function () { return true; });
  }

  function removeFavorite(recordId) {
    return remove(Schema.STORES.FAVORITES, recordId).then(function () { return false; });
  }

  function toggleFavorite(record) {
    if (!record || !record.recordId) {
      return Promise.reject(new Error('Record tidak valid.'));
    }
    return isFavorite(record.recordId).then(function (exists) {
      return exists ? removeFavorite(record.recordId) : addFavorite(record);
    });
  }

  /* --------------------------------------------------------------------------
   * 7. RIWAYAT IMPOR & KONFLIK
   * ------------------------------------------------------------------------ */

  function listImportHistory(opts) {
    opts = opts || {};
    return getAll(Schema.STORES.IMPORT_HISTORY).then(function (rows) {
      var sorted = (rows || []).slice().sort(function (a, b) {
        return String(b.importedAt || '').localeCompare(String(a.importedAt || ''));
      });
      if (typeof opts.limit === 'number' && opts.limit > 0) {
        return sorted.slice(0, opts.limit);
      }
      return sorted;
    });
  }

  function listConflicts(opts) {
    opts = opts || {};
    return getAll(Schema.STORES.CONFLICTS).then(function (rows) {
      var list = rows || [];
      if (opts.status) {
        list = list.filter(function (c) { return c && c.status === opts.status; });
      }
      list.sort(function (a, b) {
        return String(b.createdAt || '').localeCompare(String(a.createdAt || ''));
      });
      return list;
    });
  }

  /**
   * Selesaikan konflik impor secara aman.
   * @param {string} conflictId
   * @param {'keep-old'|'use-new'|'save-alt'} action
   * @returns {Promise<object>}
   */
  function resolveConflict(conflictId, action) {
    return get(Schema.STORES.CONFLICTS, conflictId).then(function (conflict) {
      if (!conflict) {
        throw new Error('Konflik tidak ditemukan.');
      }
      var category = String(conflict.category || '').toUpperCase();
      var storeName = Schema.getStoreForCategory(category);
      var nowIso = new Date().toISOString();

      if (action === 'keep-old') {
        conflict.status = 'resolved-keep-old';
        conflict.resolvedAt = nowIso;
        return put(Schema.STORES.CONFLICTS, conflict).then(function () {
          return { ok: true, action: action, conflict: conflict };
        });
      }

      if (action === 'use-new' || action === 'save-alt') {
        var incoming = conflict.incomingRecord;
        if (!incoming || typeof incoming !== 'object') {
          throw new Error('Data incoming pada konflik tidak tersedia.');
        }

        /* Salin tanpa memutasi rawRecord tersimpan */
        var copy = {};
        Object.keys(incoming).forEach(function (k) { copy[k] = incoming[k]; });

        var ImportMod = ThreeS.ImportJSON;
        if (action === 'save-alt') {
          var baseId = String(copy.id || copy.kode || conflict.recordId.split('::')[1] || 'ALT');
          var altId = baseId + '-ALT-' + Date.now().toString(36).toUpperCase();
          copy.id = altId;
        } else {
          if (!copy.id) {
            copy.id = conflict.recordId.split('::')[1] || copy.kode;
          }
        }
        copy.category = category;

        var envelope = Schema.buildRecordEnvelope(category, copy);
        if (!envelope.code && copy.kode !== undefined && copy.kode !== null) {
          envelope.code = String(copy.kode);
        }
        if (!envelope.name && copy.nama !== undefined && copy.nama !== null) {
          envelope.name = String(copy.nama);
          envelope.nameLower = envelope.name.toLowerCase();
        }
        envelope.contentHash = ImportMod ? ImportMod.computeContentHash(copy) : conflict.incomingHash;
        envelope.searchText = ImportMod ? ImportMod.buildSearchText(copy) : '';
        envelope.batchId = 'CONFLICT-RESOLVED';
        envelope.importGroupId = conflict.importId || '';
        envelope.importedAt = nowIso;
        envelope.validationStatus = 'valid';

        conflict.status = action === 'use-new' ? 'resolved-use-new' : 'resolved-save-alt';
        conflict.resolvedAt = nowIso;

        return runWriteTransaction([storeName, Schema.STORES.CONFLICTS], function (tx) {
          var p1 = reqToPromise(tx.objectStore(storeName).put(envelope));
          var p2 = reqToPromise(tx.objectStore(Schema.STORES.CONFLICTS).put(conflict));
          return Promise.all([p1, p2]).then(function () {
            return { ok: true, action: action, record: envelope, conflict: conflict };
          });
        });
      }

      throw new Error('Aksi resolusi konflik tidak dikenal: ' + action);
    });
  }

  /* --------------------------------------------------------------------------
   * 8. PENGATURAN & METADATA
   * ------------------------------------------------------------------------ */

  function getSetting(key, defaultValue) {
    return get(Schema.STORES.SETTINGS, key).then(function (row) {
      return row && row.value !== undefined ? row.value : defaultValue;
    }).catch(function () {
      return defaultValue;
    });
  }

  function setSetting(key, value) {
    return put(Schema.STORES.SETTINGS, {
      key: String(key),
      value: value,
      updatedAt: new Date().toISOString()
    });
  }

  function getAllSettings() {
    return getAll(Schema.STORES.SETTINGS).then(function (rows) {
      var out = {};
      (rows || []).forEach(function (r) {
        if (r && r.key) { out[r.key] = r.value; }
      });
      return out;
    });
  }

  function getMetadata(key) {
    return get(Schema.STORES.METADATA, key).then(function (row) {
      return row ? row.value : null;
    });
  }

  function setMetadata(key, value) {
    return put(Schema.STORES.METADATA, {
      key: String(key),
      value: value,
      updatedAt: new Date().toISOString()
    });
  }

  /* --------------------------------------------------------------------------
   * 9. STATISTIK, RESET, DAN INTEGRITAS
   * ------------------------------------------------------------------------ */

  function getStats() {
    return Promise.all([
      count(Schema.STORES.SDKI),
      count(Schema.STORES.SLKI),
      count(Schema.STORES.SIKI),
      count(Schema.STORES.FAVORITES),
      listImportHistory({ limit: 50 }),
      listConflicts({ status: 'pending' }),
      getMetadata('lastImportAt'),
      getMetadata('lastRestoreAt')
    ]).then(function (res) {
      var sdki = res[0] || 0;
      var slki = res[1] || 0;
      var siki = res[2] || 0;
      var favoritesCount = res[3] || 0;
      var imports = res[4] || [];
      var pendingConflicts = res[5] || [];
      var lastImportAt = res[6] || null;
      var lastRestoreAt = res[7] || null;

      var latestImport = imports.length > 0 ? imports[0] : null;
      var recentAdded = latestImport ? (latestImport.newRecords || 0) : 0;

      return {
        total: sdki + slki + siki,
        counts: { SDKI: sdki, SLKI: slki, SIKI: siki },
        favoritesCount: favoritesCount,
        importBatches: imports.length,
        recentAdded: recentAdded,
        pendingConflicts: pendingConflicts.length,
        lastImportAt: lastImportAt,
        lastRestoreAt: lastRestoreAt,
        recentImports: imports.slice(0, 6)
      };
    });
  }

  function resetDatabase() {
    return runWriteTransaction(Schema.ALL_STORES, function (tx) {
      var tasks = Schema.ALL_STORES.map(function (storeName) {
        return reqToPromise(tx.objectStore(storeName).clear());
      });
      return Promise.all(tasks).then(function () { return true; });
    });
  }

  function checkIntegrity() {
    var issues = [];
    var warnings = [];
    var storeStats = {};

    return getDatabase().then(function (db) {
      Schema.ALL_STORES.forEach(function (name) {
        if (!db.objectStoreNames.contains(name)) {
          issues.push('Object store hilang: ' + name);
        }
      });

      if (issues.length > 0) {
        return {
          ok: false,
          checkedAt: new Date().toISOString(),
          issues: issues,
          warnings: warnings,
          stores: storeStats
        };
      }

      return runReadTransaction(Schema.ALL_STORES, function (tx) {
        var promises = Schema.ALL_STORES.map(function (name) {
          var store = tx.objectStore(name);
          return reqToPromise(store.getAll()).then(function (items) {
            storeStats[name] = { count: items.length, indexCount: store.indexNames.length };
            if (Schema.isRecordStore(name)) {
              var missingRaw = 0;
              var missingHash = 0;
              items.forEach(function (rec) {
                if (!rec || !rec.rawRecord) { missingRaw++; }
                if (!rec || !rec.contentHash) { missingHash++; }
              });
              if (missingRaw > 0) {
                issues.push(name + ': ' + missingRaw + ' record tidak memiliki rawRecord.');
              }
              if (missingHash > 0) {
                warnings.push(name + ': ' + missingHash + ' record belum memiliki contentHash.');
              }
            }
          });
        });

        return Promise.all(promises).then(function () {
          return {
            ok: issues.length === 0,
            checkedAt: new Date().toISOString(),
            dbName: db.name,
            dbVersion: db.version,
            issues: issues,
            warnings: warnings,
            stores: storeStats
          };
        });
      });
    });
  }

  /* --------------------------------------------------------------------------
   * 10. EKSPOR API
   * ------------------------------------------------------------------------ */

  ThreeS.Database = {
    open: getDatabase,
    getDatabase: getDatabase,
    isReady: isReady,
    close: close,
    toDatabaseError: toDatabaseError,
    runReadTransaction: runReadTransaction,
    runWriteTransaction: runWriteTransaction,
    get: get,
    put: put,
    remove: remove,
    getAll: getAll,
    count: count,
    getRecord: getRecord,
    getRecordById: getRecordById,
    getAllRecords: getAllRecords,
    countRecords: countRecords,
    deleteRecord: deleteRecord,
    clearCategory: clearCategory,
    getSearchToken: getSearchToken,
    listFavorites: listFavorites,
    isFavorite: isFavorite,
    addFavorite: addFavorite,
    removeFavorite: removeFavorite,
    toggleFavorite: toggleFavorite,
    listImportHistory: listImportHistory,
    listConflicts: listConflicts,
    resolveConflict: resolveConflict,
    getSetting: getSetting,
    setSetting: setSetting,
    getAllSettings: getAllSettings,
    getMetadata: getMetadata,
    setMetadata: setMetadata,
    getStats: getStats,
    resetDatabase: resetDatabase,
    checkIntegrity: checkIntegrity
  };

})(typeof window !== 'undefined' ? window : this);
