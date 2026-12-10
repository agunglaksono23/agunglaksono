/* ============================================================================
 * 3S NURSING REFERENCE — export-json.js
 * ----------------------------------------------------------------------------
 * Sistem ekspor, backup, dan restore database.
 * Ekspor via window.ThreeS.ExportJSON.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};
  var Schema = ThreeS.Schema;
  var Database = ThreeS.Database;

  if (!Schema) {
    throw new Error('[export-json.js] ThreeS.Schema tidak ditemukan. Muat js/schema.js terlebih dahulu.');
  }
  if (!Database) {
    throw new Error('[export-json.js] ThreeS.Database tidak ditemukan. Muat js/database.js terlebih dahulu.');
  }

  var CONFIG = {
    EXPORT_FORMAT_BATCH: '3s-nursing-reference',
    EXPORT_FORMAT_BACKUP: '3s-nursing-reference-backup',
    EXPORT_FORMAT_EXPORT: '3s-nursing-reference-export',
    SCHEMA_VERSION: 1,
    APP_VERSION: '1.0.0',
    PAGE_SIZE: 500
  };

  var CATEGORIES = ['SDKI', 'SLKI', 'SIKI'];

  function timestampForFilename(d) {
    var date = d || new Date();
    var iso = date.toISOString();
    return iso.replace(/[:]/g, '-').replace(/\..+$/, '');
  }

  function showToast(message, type) {
    if (ThreeS.Notifications) {
      ThreeS.Notifications.showToast(message, type);
      return;
    }
    console.log('[ExportJSON]', message);
  }

  function triggerDownload(jsonString, filename) {
    var blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    try {
      a.click();
    } finally {
      setTimeout(function () {
        try { URL.revokeObjectURL(url); } catch (_e) { /* noop */ }
        if (a.parentNode) { a.parentNode.removeChild(a); }
      }, 500);
    }
  }

  function readFileAsText(file) {
    return new Promise(function (resolve, reject) {
      if (!file) { reject(new Error('File kosong.')); return; }
      var reader = new FileReader();
      reader.onload = function () { resolve(reader.result); };
      reader.onerror = function () { reject(new Error('Gagal membaca file.')); };
      try { reader.readAsText(file); }
      catch (err) { reject(new Error('Tidak dapat memulai pembacaan file: ' + err.message)); }
    });
  }

  function gatherAllRecords(onProgress) {
    var out = { SDKI: [], SLKI: [], SIKI: [] };
    return CATEGORIES.reduce(function (chain, cat) {
      return chain.then(function () {
        if (onProgress) { onProgress('gather-category', { category: cat }); }
        return Database.getAllRecords(cat).then(function (records) {
          out[cat] = records || [];
        });
      });
    }, Promise.resolve()).then(function () { return out; });
  }

  function buildBatchExport(categories, opts) {
    opts = opts || {};
    var list = categories && categories.length
      ? categories.map(function (c) { return String(c).toUpperCase(); })
      : CATEGORIES.slice();
    list.forEach(function (c) {
      if (Schema.VALID_CATEGORIES.indexOf(c) === -1) {
        throw new Error('Kategori tidak valid: ' + c);
      }
    });

    var primaryCategory = list.length === 1 ? list[0] : '3S';
    var batchId = 'EXPORT-' + primaryCategory + '-' + timestampForFilename();

    var combined = [];
    var chain = Promise.resolve();
    list.forEach(function (cat) {
      chain = chain.then(function () {
        if (opts.onProgress) { opts.onProgress('export-category', { category: cat }); }
        return Database.getAllRecords(cat).then(function (records) {
          (records || []).forEach(function (rec) {
            var raw = rec.rawRecord || rec;
            var copy = {};
            Object.keys(raw).forEach(function (k) { copy[k] = raw[k]; });
            if (!copy.id) { copy.id = rec.sourceId || ''; }
            if (!copy.category) { copy.category = cat; }
            combined.push(copy);
          });
        });
      });
    });

    return chain.then(function () {
      return {
        format: CONFIG.EXPORT_FORMAT_BATCH,
        schemaVersion: CONFIG.SCHEMA_VERSION,
        dataset: '3S',
        source: {
          publisher: '',
          book: primaryCategory,
          edition: '',
          year: '',
          pageReference: '',
          usageAuthorization: ''
        },
        batch: {
          batchId: batchId,
          sequence: 1,
          totalBatches: null,
          category: primaryCategory
        },
        records: combined
      };
    });
  }

  function buildBackup(opts) {
    opts = opts || {};
    var includeConflicts = opts.includeConflicts !== false;
    var includeImportHistory = opts.includeImportHistory !== false;
    var onProgress = opts.onProgress;

    return gatherAllRecords(onProgress).then(function (records) {
      return Promise.all([
        Database.listFavorites({}),
        includeImportHistory ? Database.getAll(Schema.STORES.IMPORT_HISTORY) : Promise.resolve([]),
        Database.getAll(Schema.STORES.SETTINGS),
        Database.getAll(Schema.STORES.METADATA),
        includeConflicts ? Database.getAll(Schema.STORES.CONFLICTS) : Promise.resolve([])
      ]).then(function (results) {
        var favorites = results[0];
        var importHistory = results[1];
        var settings = results[2];
        var metadata = results[3];
        var conflicts = results[4];

        return {
          format: CONFIG.EXPORT_FORMAT_BACKUP,
          schemaVersion: CONFIG.SCHEMA_VERSION,
          dbVersion: Schema.DB_VERSION,
          appVersion: CONFIG.APP_VERSION,
          exportedAt: new Date().toISOString(),
          counts: {
            SDKI: records.SDKI.length,
            SLKI: records.SLKI.length,
            SIKI: records.SIKI.length,
            favorites: favorites.length,
            importHistory: importHistory.length,
            conflicts: conflicts.length
          },
          records: records,
          favorites: favorites,
          importHistory: importHistory,
          settings: settings,
          metadata: metadata,
          conflicts: conflicts
        };
      });
    });
  }

  function exportAll(opts) {
    opts = opts || {};
    showToast('Menyiapkan ekspor semua data…', 'info');
    return buildBatchExport(CATEGORIES.slice(), opts).then(function (payload) {
      var filename = '3s-nursing-export-all-' + timestampForFilename() + '.json';
      if (opts.autoDownload !== false) {
        triggerDownload(JSON.stringify(payload, null, 2), filename);
        showToast('Ekspor selesai: ' + payload.records.length + ' record.', 'success');
      }
      return { payload: payload, filename: filename };
    }).catch(function (err) {
      showToast('Ekspor gagal: ' + (err && err.message ? err.message : String(err)), 'error');
      throw err;
    });
  }

  function exportCategory(category, opts) {
    opts = opts || {};
    var cat = String(category || '').toUpperCase();
    if (CATEGORIES.indexOf(cat) === -1) {
      return Promise.reject(new Error('Kategori tidak valid: ' + category));
    }
    showToast('Menyiapkan ekspor ' + cat + '…', 'info');
    return buildBatchExport([cat], opts).then(function (payload) {
      var filename = '3s-nursing-export-' + cat.toLowerCase() + '-' + timestampForFilename() + '.json';
      if (opts.autoDownload !== false) {
        triggerDownload(JSON.stringify(payload, null, 2), filename);
        showToast('Ekspor ' + cat + ' selesai: ' + payload.records.length + ' record.', 'success');
      }
      return { payload: payload, filename: filename };
    }).catch(function (err) {
      showToast('Ekspor ' + cat + ' gagal: ' + (err && err.message ? err.message : String(err)), 'error');
      throw err;
    });
  }

  function exportBackup(opts) {
    opts = opts || {};
    showToast('Menyiapkan backup lengkap…', 'info');
    return buildBackup(opts).then(function (payload) {
      var filename = '3s-nursing-backup-' + timestampForFilename() + '.json';
      if (opts.autoDownload !== false) {
        triggerDownload(JSON.stringify(payload, null, 2), filename);
        var total = payload.counts.SDKI + payload.counts.SLKI + payload.counts.SIKI;
        showToast('Backup selesai: ' + total + ' record, ' +
                  payload.counts.favorites + ' favorit, ' +
                  payload.counts.importHistory + ' riwayat impor.', 'success');
      }
      return { payload: payload, filename: filename };
    }).catch(function (err) {
      showToast('Backup gagal: ' + (err && err.message ? err.message : String(err)), 'error');
      throw err;
    });
  }

  function parseAndValidate(text) {
    var issues = [];
    var warnings = [];

    if (typeof text !== 'string' || text.trim() === '') {
      return Promise.resolve({ ok: false, error: 'Input kosong.', issues: ['Input kosong.'], warnings: [] });
    }

    var obj;
    try {
      obj = JSON.parse(text);
    } catch (err) {
      return Promise.resolve({
        ok: false,
        error: 'Sintaks JSON tidak valid: ' + err.message,
        issues: ['Sintaks JSON tidak valid.'],
        warnings: []
      });
    }

    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      return Promise.resolve({
        ok: false,
        error: 'File bukan objek JSON.',
        issues: ['File bukan objek JSON.'],
        warnings: []
      });
    }

    var fmt = obj.format;
    var kind = null;

    if (fmt === CONFIG.EXPORT_FORMAT_BACKUP) {
      kind = 'backup';
    } else if (fmt === CONFIG.EXPORT_FORMAT_BATCH || fmt === '3s-nursing-reference') {
      kind = 'batch';
    } else if (Array.isArray(obj.records)) {
      kind = 'batch';
      warnings.push('Field "format" tidak dikenali; mencoba memperlakukan sebagai batch.');
    } else {
      issues.push('Format file tidak dikenali.');
      return Promise.resolve({ ok: false, error: issues[0], issues: issues, warnings: warnings });
    }

    if (kind === 'batch') {
      if (!Array.isArray(obj.records)) {
        issues.push('Field "records" wajib berupa array.');
      } else {
        for (var i = 0; i < obj.records.length; i++) {
          var r = obj.records[i];
          if (!r || typeof r !== 'object' || Array.isArray(r)) {
            issues.push('Record #' + (i + 1) + ' bukan objek.');
            break;
          }
          var cat = r.category || (obj.batch && obj.batch.category ? obj.batch.category : '');
          cat = String(cat || '').toUpperCase();
          if (Schema.VALID_CATEGORIES.indexOf(cat) === -1) {
            issues.push('Record #' + (i + 1) + ' tidak memiliki kategori valid (' + (cat || 'kosong') + ').');
            break;
          }
        }
      }
    } else {
      if (!obj.records || typeof obj.records !== 'object') {
        issues.push('Backup tidak memiliki objek "records".');
      } else {
        ['SDKI', 'SLKI', 'SIKI'].forEach(function (cat) {
          if (obj.records[cat] !== undefined && !Array.isArray(obj.records[cat])) {
            issues.push('records.' + cat + ' bukan array.');
          }
        });
      }
      if (obj.schemaVersion !== undefined && obj.schemaVersion !== CONFIG.SCHEMA_VERSION) {
        warnings.push('schemaVersion backup berbeda dari skema saat ini.');
      }
    }

    return Promise.resolve({
      ok: issues.length === 0,
      error: issues.length > 0 ? issues[0] : undefined,
      kind: kind,
      payload: obj,
      issues: issues,
      warnings: warnings
    });
  }

  function hashRecord(obj) {
    var canonical = canonicalize(obj);
    return cyrb53(canonical).toString(16) + '-' + canonical.length.toString(16);
  }

  function canonicalize(value) {
    if (value === null || value === undefined) { return 'null'; }
    var t = typeof value;
    if (t === 'number') { return isFinite(value) ? String(value) : 'null'; }
    if (t === 'boolean') { return value ? 'true' : 'false'; }
    if (t === 'string') { return JSON.stringify(value); }
    if (Array.isArray(value)) {
      var arr = [];
      for (var i = 0; i < value.length; i++) { arr.push(canonicalize(value[i])); }
      return '[' + arr.join(',') + ']';
    }
    if (t === 'object') {
      var keys = Object.keys(value).sort();
      var parts = [];
      for (var j = 0; j < keys.length; j++) {
        var k = keys[j];
        if (value[k] === undefined) { continue; }
        parts.push(JSON.stringify(k) + ':' + canonicalize(value[k]));
      }
      return '{' + parts.join(',') + '}';
    }
    return JSON.stringify(value);
  }

  function cyrb53(str, seed) {
    seed = seed || 0;
    var h1 = 0xdeadbeef ^ seed;
    var h2 = 0x41c6ce57 ^ seed;
    for (var i = 0; i < str.length; i++) {
      var ch = str.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 2654435761);
      h2 = Math.imul(h2 ^ ch, 1597334677);
    }
    h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
    h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
    return 4294967296 * (2097151 & h2) + (h1 >>> 0);
  }

  function analyzeRestorePayload(payload, kind) {
    var candidates = [];

    if (kind === 'batch') {
      (payload.records || []).forEach(function (raw) {
        var cat = String(raw.category || (payload.batch && payload.batch.category) || '').toUpperCase();
        var sid = raw.id || raw.kode;
        if (cat && sid !== undefined && sid !== null) {
          candidates.push({ category: cat, raw: raw, sourceId: String(sid) });
        }
      });
    } else {
      ['SDKI', 'SLKI', 'SIKI'].forEach(function (cat) {
        var arr = payload.records && payload.records[cat];
        if (!Array.isArray(arr)) { return; }
        arr.forEach(function (envelope) {
          var raw = (envelope && envelope.rawRecord) ? envelope.rawRecord : envelope;
          if (!raw || typeof raw !== 'object') { return; }
          var sid = raw.id || raw.kode || (envelope && envelope.sourceId);
          if (sid !== undefined && sid !== null) {
            candidates.push({ category: cat, raw: raw, sourceId: String(sid) });
          }
        });
      });
    }

    var newRecords = [];
    var duplicateRecords = [];
    var conflictRecords = [];
    var invalidRecords = [];
    var seenInFile = {};

    var chain = Promise.resolve();
    candidates.forEach(function (cand) {
      chain = chain.then(function () {
        if (Schema.VALID_CATEGORIES.indexOf(cand.category) === -1) {
          invalidRecords.push({ reason: 'Kategori tidak valid', candidate: cand });
          return;
        }
        var recordId = cand.category + '::' + cand.sourceId;
        var hash;
        try {
          hash = hashRecord(cand.raw);
        } catch (err) {
          invalidRecords.push({ reason: 'Hash gagal: ' + err.message, candidate: cand });
          return;
        }
        if (seenInFile[recordId] === hash) {
          duplicateRecords.push({ recordId: recordId, sourceId: cand.sourceId, category: cand.category, existingIn: 'file' });
          return;
        }
        seenInFile[recordId] = hash;

        return Database.getRecord(cand.category, cand.sourceId).then(function (existing) {
          if (!existing) {
            newRecords.push({ category: cand.category, raw: cand.raw, sourceId: cand.sourceId, hash: hash });
          } else if (existing.contentHash === hash) {
            duplicateRecords.push({ recordId: recordId, sourceId: cand.sourceId, category: cand.category, existingIn: 'db' });
          } else {
            conflictRecords.push({
              recordId: recordId,
              sourceId: cand.sourceId,
              category: cand.category,
              existing: existing,
              incomingRaw: cand.raw,
              incomingHash: hash
            });
          }
        });
      });
    });

    return chain.then(function () {
      return {
        kind: kind,
        payload: payload,
        summary: {
          total: candidates.length,
          new: newRecords.length,
          duplicate: duplicateRecords.length,
          conflict: conflictRecords.length,
          invalid: invalidRecords.length
        },
        newRecords: newRecords,
        duplicateRecords: duplicateRecords,
        conflictRecords: conflictRecords,
        invalidRecords: invalidRecords,
        ancillary: kind === 'backup' ? {
          favorites: (payload.favorites || []).length,
          importHistory: (payload.importHistory || []).length,
          settings: (payload.settings || []).length,
          metadata: (payload.metadata || []).length,
          conflicts: (payload.conflicts || []).length
        } : null
      };
    });
  }

  function buildSearchText(obj) {
    var parts = [];
    function walk(v) {
      if (v === null || v === undefined) { return; }
      var t = typeof v;
      if (t === 'string') { var s = v.trim(); if (s) { parts.push(s); } return; }
      if (t === 'number' || t === 'boolean') { parts.push(String(v)); return; }
      if (Array.isArray(v)) { for (var i = 0; i < v.length; i++) { walk(v[i]); } return; }
      if (t === 'object') {
        var ks = Object.keys(v);
        for (var j = 0; j < ks.length; j++) { walk(v[ks[j]]); }
      }
    }
    walk(obj);
    return parts.join(' \n ');
  }

  function scheduleAddRecord(tx, category, raw, hash, importGroupId, importedAt) {
    var copy = {};
    Object.keys(raw).forEach(function (k) { copy[k] = raw[k]; });
    if (!copy.id && copy.kode) { copy.id = copy.kode; }
    copy.category = category;

    var envelope = Schema.buildRecordEnvelope(category, copy);
    if (!envelope.code && copy.kode !== undefined && copy.kode !== null) {
      envelope.code = String(copy.kode);
    }
    if (!envelope.name && copy.nama !== undefined && copy.nama !== null) {
      envelope.name = String(copy.nama);
      envelope.nameLower = envelope.name.toLowerCase();
    }
    envelope.contentHash = hash;
    envelope.importGroupId = importGroupId;
    envelope.importedAt = importedAt;
    envelope.searchText = buildSearchText(copy);
    envelope.batchId = 'RESTORE-BATCH';
    envelope.validationStatus = 'valid';
    var store = tx.objectStore(Schema.getStoreForCategory(category));
    return store.add(envelope);
  }

  function executeMergeRestore(analysis) {
    var importGroupId = 'RESTORE-' + Date.now();
    var importedAt = new Date().toISOString();
    var addedIds = [];
    var storedConflictIds = [];

    var stores = [Schema.STORES.METADATA, Schema.STORES.SETTINGS,
                  Schema.STORES.FAVORITES, Schema.STORES.CONFLICTS,
                  Schema.STORES.SEARCH_INDEX];
    ['SDKI', 'SLKI', 'SIKI'].forEach(function (cat) {
      stores.push(Schema.getStoreForCategory(cat));
    });
    if (analysis.kind === 'backup' && analysis.ancillary && analysis.ancillary.importHistory > 0) {
      stores.push(Schema.STORES.IMPORT_HISTORY);
    }

    return Database.getDatabase().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx;
        try {
          tx = db.transaction(stores, 'readwrite');
        } catch (err) {
          reject(Database.toDatabaseError(err, 'Tidak dapat membuka transaksi restore.'));
          return;
        }

        var pending = 0;
        var resolved = false;

        function abort(err) {
          try { tx.abort(); } catch (_e) { /* noop */ }
          if (resolved) { return; }
          resolved = true;
          reject(Database.toDatabaseError(err, 'Restore gagal.'));
        }
        function schedule(req, onSuccess) {
          pending++;
          req.onsuccess = function () {
            try { if (onSuccess) { onSuccess(req.result); } }
            catch (e) { pending--; abort(e); return; }
            pending--;
          };
          req.onerror = function (ev) {
            ev.preventDefault();
            pending--;
            abort(ev.target.error || new Error('Operasi DB gagal.'));
          };
        }

        analysis.newRecords.forEach(function (item) {
          try {
            var req = scheduleAddRecord(tx, item.category, item.raw, item.hash, importGroupId, importedAt);
            schedule(req, function () { addedIds.push(item.category + '::' + item.sourceId); });
          } catch (err) { abort(err); }
        });

        analysis.conflictRecords.forEach(function (item) {
          var conflict = {
            conflictId: 'RESTORE-CONFLICT-' + importGroupId + '-' + item.sourceId,
            recordId: item.recordId,
            category: item.category,
            existingHash: (item.existing && item.existing.contentHash) || '',
            incomingHash: item.incomingHash,
            incomingRecord: item.incomingRaw,
            importId: importGroupId,
            createdAt: importedAt,
            status: 'pending'
          };
          try {
            var req = tx.objectStore(Schema.STORES.CONFLICTS).put(conflict);
            schedule(req, function () { storedConflictIds.push(conflict.conflictId); });
          } catch (err) { abort(err); }
        });

        function mergeByKey(storeName, items, keyName) {
          if (!Array.isArray(items)) { return; }
          items.forEach(function (row) {
            if (!row || !row[keyName]) { return; }
            var store = tx.objectStore(storeName);
            var getReq = store.get(row[keyName]);
            pending++;
            getReq.onsuccess = function () {
              pending--;
              if (!getReq.result) {
                try { schedule(store.put(row)); } catch (err) { abort(err); }
              }
            };
            getReq.onerror = function (ev) { ev.preventDefault(); pending--; abort(ev.target.error); };
          });
        }

        if (analysis.kind === 'backup') {
          mergeByKey(Schema.STORES.FAVORITES, analysis.payload.favorites, 'favoriteId');
          mergeByKey(Schema.STORES.SETTINGS, analysis.payload.settings, 'key');
          mergeByKey(Schema.STORES.IMPORT_HISTORY, analysis.payload.importHistory, 'importId');
        }

        try {
          schedule(tx.objectStore(Schema.STORES.METADATA).put({
            key: 'lastRestoreAt',
            value: importedAt,
            updatedAt: importedAt
          }));
        } catch (err) { abort(err); }

        tx.oncomplete = function () {
          if (resolved) { return; }
          resolved = true;
          resolve({
            ok: true,
            mode: 'merge',
            importGroupId: importGroupId,
            importedAt: importedAt,
            addedRecordIds: addedIds,
            storedConflictIds: storedConflictIds,
            summary: {
              added: addedIds.length,
              conflictsPending: storedConflictIds.length,
              duplicatesSkipped: analysis.duplicateRecords.length,
              invalidSkipped: analysis.invalidRecords.length
            }
          });
        };
        tx.onabort = function () {
          if (resolved) { return; }
          resolved = true;
          reject(Database.toDatabaseError(tx.error, 'Restore dibatalkan.'));
        };
      });
    });
  }

  function executeReplaceRestore(analysis) {
    var importGroupId = 'REPLACE-' + Date.now();
    var importedAt = new Date().toISOString();
    var addedIds = [];

    if (analysis.kind !== 'backup') {
      return Promise.reject(new Error('Restore replace hanya didukung untuk file backup lengkap.'));
    }

    var stores = [Schema.STORES.METADATA, Schema.STORES.SETTINGS,
                  Schema.STORES.FAVORITES, Schema.STORES.IMPORT_HISTORY,
                  Schema.STORES.CONFLICTS, Schema.STORES.SEARCH_INDEX,
                  Schema.getStoreForCategory('SDKI'),
                  Schema.getStoreForCategory('SLKI'),
                  Schema.getStoreForCategory('SIKI')];

    return Database.getDatabase().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx;
        try {
          tx = db.transaction(stores, 'readwrite');
        } catch (err) {
          reject(Database.toDatabaseError(err, 'Tidak dapat membuka transaksi replace.'));
          return;
        }

        var resolved = false;
        function abort(err) {
          try { tx.abort(); } catch (_e) { /* noop */ }
          if (resolved) { return; }
          resolved = true;
          reject(Database.toDatabaseError(err, 'Replace restore gagal.'));
        }
        function schedule(req, onSuccess) {
          req.onsuccess = function () {
            try { if (onSuccess) { onSuccess(req.result); } }
            catch (e) { abort(e); }
          };
          req.onerror = function (ev) {
            ev.preventDefault();
            abort(ev.target.error || new Error('Operasi DB gagal.'));
          };
        }

        ['SDKI', 'SLKI', 'SIKI'].forEach(function (cat) {
          try { schedule(tx.objectStore(Schema.getStoreForCategory(cat)).clear()); }
          catch (err) { abort(err); }
        });
        [Schema.STORES.FAVORITES, Schema.STORES.IMPORT_HISTORY,
         Schema.STORES.CONFLICTS, Schema.STORES.SEARCH_INDEX].forEach(function (name) {
          try { schedule(tx.objectStore(name).clear()); }
          catch (err) { abort(err); }
        });

        ['SDKI', 'SLKI', 'SIKI'].forEach(function (cat) {
          var arr = (analysis.payload.records && analysis.payload.records[cat]) || [];
          arr.forEach(function (envelope) {
            var raw = (envelope && envelope.rawRecord) ? envelope.rawRecord : envelope;
            if (!raw || typeof raw !== 'object') { return; }
            var sid = raw.id || raw.kode || (envelope && envelope.sourceId);
            if (!sid) { return; }
            try {
              var hash = hashRecord(raw);
              schedule(scheduleAddRecord(tx, cat, raw, hash, importGroupId, importedAt), function () {
                addedIds.push(cat + '::' + String(sid));
              });
            } catch (err) { abort(err); }
          });
        });

        if (Array.isArray(analysis.payload.favorites)) {
          analysis.payload.favorites.forEach(function (fav) {
            if (!fav || !fav.favoriteId) { return; }
            try { schedule(tx.objectStore(Schema.STORES.FAVORITES).put(fav)); } catch (err) { abort(err); }
          });
        }
        if (Array.isArray(analysis.payload.settings)) {
          analysis.payload.settings.forEach(function (row) {
            if (!row || !row.key) { return; }
            try { schedule(tx.objectStore(Schema.STORES.SETTINGS).put(row)); } catch (err) { abort(err); }
          });
        }
        if (Array.isArray(analysis.payload.importHistory)) {
          analysis.payload.importHistory.forEach(function (row) {
            if (!row || !row.importId) { return; }
            try { schedule(tx.objectStore(Schema.STORES.IMPORT_HISTORY).put(row)); } catch (err) { abort(err); }
          });
        }

        try {
          schedule(tx.objectStore(Schema.STORES.METADATA).put({
            key: 'lastRestoreAt',
            value: importedAt,
            updatedAt: importedAt
          }));
        } catch (err) { abort(err); }

        tx.oncomplete = function () {
          if (resolved) { return; }
          resolved = true;
          resolve({
            ok: true,
            mode: 'replace',
            importGroupId: importGroupId,
            importedAt: importedAt,
            addedRecordIds: addedIds,
            summary: { added: addedIds.length }
          });
        };
        tx.onabort = function () {
          if (resolved) { return; }
          resolved = true;
          reject(Database.toDatabaseError(tx.error, 'Replace restore dibatalkan.'));
        };
      });
    });
  }

  function prepareRestoreFromFile(file) {
    return readFileAsText(file).then(function (text) {
      return parseAndValidate(text);
    }).then(function (validation) {
      if (!validation.ok) { return validation; }
      return analyzeRestorePayload(validation.payload, validation.kind).then(function (analysis) {
        analysis.validation = validation;
        return analysis;
      });
    });
  }

  function restoreFromFile(file, opts) {
    opts = opts || {};
    return prepareRestoreFromFile(file).then(function (analysis) {
      if (!analysis || analysis.ok === false) {
        return analysis;
      }
      var mode = opts.mode || 'merge';
      if (mode === 'replace') {
        if (analysis.kind !== 'backup') {
          return { ok: false, error: 'Restore replace hanya untuk file backup lengkap.' };
        }
        if (!opts.confirmReplace) {
          return { ok: false, error: 'Restore replace memerlukan konfirmasi eksplisit (confirmReplace=true).' };
        }
      }
      if (analysis.summary.new === 0 && analysis.summary.conflict === 0 && mode === 'merge') {
        return {
          ok: true,
          status: 'no-change',
          message: 'Tidak ada record baru atau konflik; database tidak diubah.',
          analysis: analysis
        };
      }
      return (mode === 'replace'
        ? executeReplaceRestore(analysis)
        : executeMergeRestore(analysis)
      ).then(function (res) {
        res.analysis = analysis;
        return res;
      });
    }).catch(function (err) {
      return { ok: false, error: (err && err.message) ? err.message : String(err) };
    });
  }

  function createModal(opts) {
    if (ThreeS.Notifications) {
      return ThreeS.Notifications.openModal({
        title: opts.title,
        body: opts.body,
        buttons: (opts.buttons || []).map(function (b) {
          return {
            label: b.label,
            primary: b.primary,
            danger: b.danger,
            onClick: function () { b.onClick(); }
          };
        })
      });
    }
    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    var modal = document.createElement('div');
    modal.className = 'modal-panel';
    var title = document.createElement('h3');
    title.className = 'modal-title';
    title.textContent = opts.title || '';
    modal.appendChild(title);
    if (opts.body) { modal.appendChild(opts.body); }
    var actions = document.createElement('div');
    actions.className = 'modal-actions';
    (opts.buttons || []).forEach(function (b) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = b.label;
      button.className = b.danger ? 'btn btn-danger-outline' : (b.primary ? 'btn btn-primary' : 'btn btn-secondary');
      button.addEventListener('click', function () { b.onClick(); });
      actions.appendChild(button);
    });
    modal.appendChild(actions);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    return {
      close: function () { if (backdrop.parentNode) { backdrop.parentNode.removeChild(backdrop); } }
    };
  }

  function renderSummaryRows(summary) {
    var wrap = document.createElement('div');
    var rows = [
      ['Total di file', summary.total],
      ['Record baru', summary.new],
      ['Duplikat (identik)', summary.duplicate],
      ['Konflik (isi berbeda)', summary.conflict],
      ['Tidak valid', summary.invalid]
    ];
    rows.forEach(function (r) {
      var line = document.createElement('div');
      line.className = 'kv-row';
      var l = document.createElement('span');
      l.textContent = r[0];
      var v = document.createElement('strong');
      v.className = 'tabular-nums';
      v.textContent = String(r[1]);
      line.appendChild(l);
      line.appendChild(v);
      wrap.appendChild(line);
    });
    return wrap;
  }

  function openRestoreDialog(file) {
    showToast('Membaca file backup…', 'info');
    prepareRestoreFromFile(file).then(function (analysis) {
      if (!analysis || analysis.ok === false) {
        showToast('File tidak valid: ' + (analysis && analysis.error ? analysis.error : 'tidak diketahui'), 'error');
        return;
      }
      if (analysis.kind === 'batch') {
        showToast('File ini adalah batch ekspor. Gunakan Impor JSON untuk memuatnya.', 'warning');
        return;
      }

      var body = document.createElement('div');
      var info = document.createElement('p');
      info.className = 'muted-text';
      info.style.marginBottom = '10px';
      info.textContent = 'Backup diekspor: ' + (analysis.payload.exportedAt || '(tidak ada informasi)');
      body.appendChild(info);
      body.appendChild(renderSummaryRows(analysis.summary));

      if (analysis.ancillary) {
        var anc = document.createElement('p');
        anc.className = 'muted-text';
        anc.style.marginTop = '10px';
        anc.textContent = 'Favorit: ' + analysis.ancillary.favorites +
          ' · Riwayat impor: ' + analysis.ancillary.importHistory +
          ' · Settings: ' + analysis.ancillary.settings +
          ' · Metadata: ' + analysis.ancillary.metadata;
        body.appendChild(anc);
      }

      var note = document.createElement('div');
      note.className = 'status-banner is-ok';
      note.style.marginTop = '12px';
      note.textContent = 'Mode merge menambahkan record baru tanpa menghapus data lama. Duplikat dilewati dan konflik ditahan untuk ditinjau.';
      body.appendChild(note);

      var modal = createModal({
        title: 'Restore Backup (Merge)',
        body: body,
        buttons: [
          { label: 'Batal', primary: false, onClick: function () { modal.close(); } },
          {
            label: 'Restore (Merge)',
            primary: true,
            onClick: function () {
              modal.close();
              showToast('Restore merge dijalankan…', 'info');
              restoreFromFile(file, { mode: 'merge' }).then(function (result) {
                if (result.ok) {
                  var added = result.summary ? (result.summary.added || 0) : 0;
                  var pendingConf = result.summary ? (result.summary.conflictsPending || 0) : 0;
                  showToast('Restore selesai: +' + added + ' record baru, ' + pendingConf + ' konflik.', 'success');
                  document.dispatchEvent(new CustomEvent('threeS:db-changed'));
                } else {
                  showToast('Restore gagal: ' + (result.error || 'tidak diketahui'), 'error');
                }
              });
            }
          }
        ]
      });
    });
  }

  function openRestoreReplaceDialog(file) {
    prepareRestoreFromFile(file).then(function (analysis) {
      if (!analysis || analysis.ok === false || analysis.kind !== 'backup') {
        showToast('Restore Replace hanya menerima file backup lengkap yang valid.', 'error');
        return;
      }

      var body = document.createElement('div');
      var warn = document.createElement('div');
      warn.className = 'status-banner is-error';
      warn.textContent = 'PERHATIAN: Mode replace akan MENGHAPUS seluruh record, favorit, dan riwayat impor saat ini sebelum memuat backup (' +
        analysis.summary.total + ' record pada file backup). Auto-backup akan diunduh terlebih dahulu.';
      body.appendChild(warn);

      var check = document.createElement('label');
      check.style.display = 'flex';
      check.style.alignItems = 'center';
      check.style.gap = '8px';
      check.style.marginTop = '12px';
      var cb = document.createElement('input');
      cb.type = 'checkbox';
      check.appendChild(cb);
      var span = document.createElement('span');
      span.textContent = 'Saya mengerti dan menyetujui penggantian total database lokal.';
      check.appendChild(span);
      body.appendChild(check);

      var modal = createModal({
        title: 'Konfirmasi Restore Replace',
        body: body,
        buttons: [
          { label: 'Batal', primary: false, onClick: function () { modal.close(); } },
          {
            label: 'Auto-backup lalu Replace',
            danger: true,
            onClick: function () {
              if (!cb.checked) {
                showToast('Centang konfirmasi terlebih dahulu.', 'warning');
                return;
              }
              modal.close();
              showToast('Membuat auto-backup…', 'info');
              exportBackup({ autoDownload: true }).then(function () {
                return restoreFromFile(file, { mode: 'replace', confirmReplace: true });
              }).then(function (result) {
                if (result.ok) {
                  showToast('Replace restore selesai: ' + (result.summary.added || 0) + ' record.', 'success');
                  document.dispatchEvent(new CustomEvent('threeS:db-changed'));
                } else {
                  showToast('Replace restore gagal: ' + (result.error || 'tidak diketahui'), 'error');
                }
              }).catch(function (err) {
                showToast('Replace restore gagal: ' + (err && err.message ? err.message : String(err)), 'error');
              });
            }
          }
        ]
      });
    });
  }

  function init(opts) {
    opts = opts || {};
    var pageSelector = opts.pageSelector || '#page-manage';
    var page = document.querySelector(pageSelector) || document.querySelector('[data-page-section="manage"]');
    if (!page) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { init(opts); }, { once: true });
      }
      return null;
    }

    var restoreInput = document.querySelector('input[type="file"][data-restore-file]');
    if (!restoreInput) {
      restoreInput = document.createElement('input');
      restoreInput.type = 'file';
      restoreInput.accept = '.json,application/json';
      restoreInput.style.display = 'none';
      restoreInput.setAttribute('data-restore-file', '');
      document.body.appendChild(restoreInput);
    }

    var restoreReplaceInput = document.querySelector('input[type="file"][data-restore-replace-file]');
    if (!restoreReplaceInput) {
      restoreReplaceInput = document.createElement('input');
      restoreReplaceInput.type = 'file';
      restoreReplaceInput.accept = '.json,application/json';
      restoreReplaceInput.style.display = 'none';
      restoreReplaceInput.setAttribute('data-restore-replace-file', '');
      document.body.appendChild(restoreReplaceInput);
    }

    restoreInput.addEventListener('change', function () {
      var files = restoreInput.files;
      if (!files || files.length === 0) { return; }
      var f = files[0];
      restoreInput.value = '';
      openRestoreDialog(f);
    });

    restoreReplaceInput.addEventListener('change', function () {
      var files = restoreReplaceInput.files;
      if (!files || files.length === 0) { return; }
      var f = files[0];
      restoreReplaceInput.value = '';
      openRestoreReplaceDialog(f);
    });

    var allButtons = page.querySelectorAll('button, a.btn');
    var exportBtn = null;
    var restoreBtn = null;

    for (var i = 0; i < allButtons.length; i++) {
      var b = allButtons[i];
      var txt = (b.textContent || '').trim().toLowerCase();
      if (/ekspor.*database|backup.*database/.test(txt) && !exportBtn) { exportBtn = b; }
      else if (/restore.*database|pulihkan/.test(txt) && !restoreBtn) { restoreBtn = b; }
    }

    function wireBtn(btn, handler) {
      if (!btn) { return null; }
      btn.removeAttribute('data-coming-soon');
      var clone = btn.cloneNode(true);
      btn.parentNode.replaceChild(clone, btn);
      clone.addEventListener('click', function (ev) {
        ev.preventDefault();
        handler(clone);
      });
      return clone;
    }

    exportBtn = wireBtn(exportBtn, function (btn) {
      btn.disabled = true;
      exportBackup().finally(function () { btn.disabled = false; });
    });

    if (restoreBtn) {
      restoreBtn = wireBtn(restoreBtn, function () {
        restoreInput.click();
      });
    }

    var exportAllBatchBtn = page.querySelector('[data-export-all-batch]');
    if (exportAllBatchBtn) {
      exportAllBatchBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        exportAllBatchBtn.disabled = true;
        exportAll().finally(function () { exportAllBatchBtn.disabled = false; });
      });
    }

    var replaceBtn = page.querySelector('[data-restore-replace-btn]');
    if (replaceBtn) {
      replaceBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        restoreReplaceInput.click();
      });
    }

    /* Tombol ekspor per kategori */
    var backupCard = exportBtn ? exportBtn.closest('.card') : null;
    if (backupCard && !backupCard.querySelector('[data-category-export-row]')) {
      var container = document.createElement('div');
      container.setAttribute('data-category-export-row', '');
      container.className = 'btn-group-wrap';
      container.style.marginTop = '10px';

      ['SDKI', 'SLKI', 'SIKI'].forEach(function (cat) {
        var b = document.createElement('button');
        b.type = 'button';
        b.className = 'btn btn-secondary btn-sm';
        b.textContent = 'Ekspor ' + cat;
        b.addEventListener('click', function (ev) {
          ev.preventDefault();
          b.disabled = true;
          exportCategory(cat).finally(function () { b.disabled = false; });
        });
        container.appendChild(b);
      });
      var cardBody = backupCard.querySelector('.card-body');
      if (cardBody) { cardBody.appendChild(container); }
    }

    return {
      exportAll: exportAll,
      exportBackup: exportBackup,
      exportCategory: exportCategory,
      restoreFromFile: restoreFromFile,
      prepareRestoreFromFile: prepareRestoreFromFile
    };
  }

  ThreeS.ExportJSON = {
    CONFIG: CONFIG,
    buildBatchExport: buildBatchExport,
    buildBackup: buildBackup,
    exportAll: exportAll,
    exportCategory: exportCategory,
    exportBackup: exportBackup,
    parseAndValidate: parseAndValidate,
    analyzeRestorePayload: analyzeRestorePayload,
    prepareRestoreFromFile: prepareRestoreFromFile,
    executeMergeRestore: executeMergeRestore,
    executeReplaceRestore: executeReplaceRestore,
    restoreFromFile: restoreFromFile,
    init: init
  };

})(typeof window !== 'undefined' ? window : this);
