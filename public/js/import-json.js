/* ============================================================================
 * 3S NURSING REFERENCE — import-json.js
 * ----------------------------------------------------------------------------
 * Sistem impor JSON bertahap.
 * Ekspor via window.ThreeS.ImportJSON.
 * ========================================================================== */

(function (global) {
  'use strict';

  var Schema = global.ThreeS && global.ThreeS.Schema;
  var Database = global.ThreeS && global.ThreeS.Database;

  if (!Schema) {
    throw new Error('[import-json.js] ThreeS.Schema tidak ditemukan. Muat js/schema.js terlebih dahulu.');
  }
  if (!Database) {
    throw new Error('[import-json.js] ThreeS.Database tidak ditemukan. Muat js/database.js terlebih dahulu.');
  }

  var CONFIG = {
    maxFileSizeMB: 25
  };

  function getMaxBytes() {
    var mb = Number(global.ThreeS_MAX_IMPORT_MB || CONFIG.maxFileSizeMB || 25);
    if (!isFinite(mb) || mb <= 0) { mb = 25; }
    return mb * 1024 * 1024;
  }

  function setMaxFileSizeMB(mb) {
    var val = Number(mb);
    if (isFinite(val) && val > 0) {
      CONFIG.maxFileSizeMB = val;
      global.ThreeS_MAX_IMPORT_MB = val;
    }
  }

  function generateImportId() {
    return 'IMP-' + Date.now() + '-' + Math.random().toString(36).slice(2, 10);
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

  function computeContentHash(record) {
    var canonical = canonicalize(record);
    return cyrb53(canonical).toString(16) + '-' + canonical.length.toString(16);
  }

  function buildSearchText(record) {
    var parts = [];
    function walk(v) {
      if (v === null || v === undefined) { return; }
      var t = typeof v;
      if (t === 'string') {
        var s = v.trim();
        if (s) { parts.push(s); }
        return;
      }
      if (t === 'number' || t === 'boolean') {
        parts.push(String(v));
        return;
      }
      if (Array.isArray(v)) {
        for (var i = 0; i < v.length; i++) { walk(v[i]); }
        return;
      }
      if (t === 'object') {
        var keys = Object.keys(v);
        for (var j = 0; j < keys.length; j++) { walk(v[keys[j]]); }
      }
    }
    walk(record);
    return parts.join(' \n ');
  }

  function tokenize(text) {
    if (!text) { return []; }
    var norm = String(text).toLowerCase()
      .replace(/[^a-z0-9\u00C0-\u024F\u1E00-\u1EFF]+/g, ' ')
      .trim();
    if (!norm) { return []; }
    var arr = norm.split(/\s+/);
    var seen = {};
    var out = [];
    for (var i = 0; i < arr.length; i++) {
      var t = arr[i];
      if (t.length >= 2 && !seen[t]) {
        seen[t] = true;
        out.push(t);
      }
    }
    return out;
  }

  function mergeRecordRefs(existing, incoming) {
    var map = {};
    var i, ref;
    if (Array.isArray(existing)) {
      for (i = 0; i < existing.length; i++) {
        ref = existing[i];
        if (ref && ref.recordId) {
          map[ref.recordId] = {
            recordId: ref.recordId,
            category: ref.category || '',
            weight: ref.weight || 1
          };
        }
      }
    }
    if (Array.isArray(incoming)) {
      for (i = 0; i < incoming.length; i++) {
        ref = incoming[i];
        if (ref && ref.recordId) {
          var prev = map[ref.recordId];
          if (prev) {
            prev.weight = Math.max(prev.weight || 1, ref.weight || 1);
            if (!prev.category && ref.category) { prev.category = ref.category; }
          } else {
            map[ref.recordId] = {
              recordId: ref.recordId,
              category: ref.category || '',
              weight: ref.weight || 1
            };
          }
        }
      }
    }
    var out = [];
    var keys = Object.keys(map);
    for (i = 0; i < keys.length; i++) { out.push(map[keys[i]]); }
    return out;
  }

  function normalizeRecord(record, batchContext) {
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('Record bukan objek JSON.');
    }

    var warnings = [];

    var category = record.category;
    if (!category && batchContext && batchContext.category) {
      category = batchContext.category;
      warnings.push('Kategori diambil dari batch.category.');
    }
    if (category !== undefined && category !== null && String(category).trim() !== '') {
      category = String(category).trim().toUpperCase();
    } else {
      category = '';
    }
    if (!category) {
      throw new Error('Record tidak memiliki kategori (field "category" atau "batch.category").');
    }
    if (!Schema.isValidCategory(category)) {
      throw new Error('Kategori tidak valid: "' + category + '". Harus SDKI, SLKI, atau SIKI.');
    }

    var id = record.id;
    var idSource = 'id';
    if (id === undefined || id === null || String(id).trim() === '') {
      if (record.kode !== undefined && record.kode !== null && String(record.kode).trim() !== '') {
        id = record.kode;
        idSource = 'kode';
        warnings.push('Field "id" kosong; menggunakan "kode" sebagai identitas.');
      }
    }
    if (id === undefined || id === null || String(id).trim() === '') {
      throw new Error('Record tidak memiliki identitas (field "id" atau "kode").');
    }
    id = String(id).trim();

    var copy = {};
    var keys = Object.keys(record);
    for (var i = 0; i < keys.length; i++) {
      copy[keys[i]] = record[keys[i]];
    }
    copy.id = id;
    copy.category = category;

    return {
      record: copy,
      category: category,
      sourceId: id,
      idSource: idSource,
      warnings: warnings
    };
  }

  function buildEnvelope(normalized, batchId, importGroupId, importedAt, sourceMeta) {
    var envelope = Schema.buildRecordEnvelope(normalized.category, normalized.record);

    if (!envelope.code && normalized.record.kode !== undefined && normalized.record.kode !== null) {
      envelope.code = String(normalized.record.kode);
    }
    if (!envelope.name && normalized.record.nama !== undefined && normalized.record.nama !== null) {
      envelope.name = String(normalized.record.nama);
      envelope.nameLower = envelope.name.toLowerCase();
    }

    envelope.contentHash = computeContentHash(normalized.record);
    envelope.searchText = buildSearchText(normalized.record);
    envelope.batchId = batchId || '';
    envelope.importGroupId = importGroupId || '';
    envelope.importedAt = importedAt;
    envelope.sourceMeta = sourceMeta || {};
    envelope.validationStatus = 'valid';

    if (sourceMeta && sourceMeta.edition !== undefined && sourceMeta.edition !== null) {
      envelope.edition = String(sourceMeta.edition);
    }

    return envelope;
  }

  function safePreview(value) {
    try {
      var s = JSON.stringify(value);
      if (s === undefined) { return String(value).slice(0, 200); }
      return s.length > 200 ? s.slice(0, 200) + '…' : s;
    } catch (_err) {
      return String(value).slice(0, 200);
    }
  }

  function parseText(text) {
    if (typeof text !== 'string' || text.trim() === '') {
      return { ok: false, error: 'Input kosong.' };
    }
    var maxBytes = getMaxBytes();
    if (text.length * 2 > maxBytes) {
      return {
        ok: false,
        error: 'Ukuran teks JSON melebihi batas konfigurasi (' + Math.round(maxBytes / (1024 * 1024)) + ' MB).'
      };
    }
    try {
      return { ok: true, data: JSON.parse(text) };
    } catch (err) {
      return { ok: false, error: 'Sintaks JSON tidak valid: ' + err.message };
    }
  }

  function validateContract(obj) {
    var issues = [];
    var warnings = [];

    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
      issues.push('Kontrak JSON harus berupa objek (bukan array/primitif).');
      return { ok: false, issues: issues, warnings: warnings };
    }

    if (obj.format === undefined) {
      warnings.push('Field "format" tidak ada. Diasumsikan "3s-nursing-reference".');
    } else if (obj.format !== '3s-nursing-reference') {
      warnings.push('Field "format" bernilai "' + obj.format + '" (diharapkan "3s-nursing-reference").');
    }

    if (obj.schemaVersion === undefined) {
      warnings.push('Field "schemaVersion" tidak ada. Diasumsikan 1.');
    } else if (obj.schemaVersion !== 1) {
      warnings.push('schemaVersion "' + obj.schemaVersion + '" tidak dikenal. Periksa hasil impor.');
    }

    if (!Array.isArray(obj.records)) {
      issues.push('Field "records" wajib berupa array.');
    } else if (obj.records.length === 0) {
      warnings.push('"records" kosong. Tidak ada data untuk diimpor.');
    }

    if (obj.batch === undefined) {
      warnings.push('Field "batch" tidak ada. Batch ID akan dibuat otomatis.');
    } else if (!obj.batch || typeof obj.batch !== 'object') {
      warnings.push('Field "batch" bukan objek. Batch ID akan dibuat otomatis.');
    } else if (!obj.batch.batchId) {
      warnings.push('batch.batchId tidak ada. Batch ID akan dibuat otomatis.');
    }

    if (obj.source !== undefined && (typeof obj.source !== 'object' || obj.source === null)) {
      warnings.push('Field "source" bukan objek. Metadata sumber akan diabaikan.');
    }

    return { ok: issues.length === 0, issues: issues, warnings: warnings };
  }

  function detectBatchId(contract) {
    if (contract && contract.batch && contract.batch.batchId) {
      var s = String(contract.batch.batchId).trim();
      if (s) { return s; }
    }
    return 'AUTO-BATCH-' + Date.now();
  }

  function detectPrimaryCategory(contract) {
    if (contract && contract.batch && contract.batch.category) {
      return String(contract.batch.category).trim().toUpperCase();
    }
    if (contract && contract.source && contract.source.book) {
      var bk = String(contract.source.book).trim().toUpperCase();
      if (Schema.isValidCategory(bk)) { return bk; }
    }
    if (contract && Array.isArray(contract.records) && contract.records.length > 0) {
      var first = contract.records[0];
      if (first && first.category) {
        return String(first.category).trim().toUpperCase();
      }
    }
    return '';
  }

  function processOneForAnalysis(rawRecord, index, batchContext) {
    var normalized;
    try {
      normalized = normalizeRecord(rawRecord, batchContext);
    } catch (err) {
      return Promise.resolve({
        index: index,
        error: err.message,
        recordPreview: safePreview(rawRecord)
      });
    }

    var envelope;
    try {
      envelope = Schema.buildRecordEnvelope(normalized.category, normalized.record);
      if (!envelope.code && normalized.record.kode !== undefined && normalized.record.kode !== null) {
        envelope.code = String(normalized.record.kode);
      }
      if (!envelope.name && normalized.record.nama !== undefined && normalized.record.nama !== null) {
        envelope.name = String(normalized.record.nama);
        envelope.nameLower = envelope.name.toLowerCase();
      }
    } catch (err) {
      return Promise.resolve({
        index: index,
        error: err.message,
        recordPreview: safePreview(rawRecord)
      });
    }

    return Database.getRecord(normalized.category, normalized.sourceId).then(function (existing) {
      return {
        index: index,
        normalized: normalized,
        envelope: envelope,
        existing: existing || null
      };
    }).catch(function (err) {
      return {
        index: index,
        error: 'Gagal membaca database: ' + (err && err.message ? err.message : String(err)),
        recordPreview: safePreview(rawRecord)
      };
    });
  }

  function analyze(contract, options) {
    options = options || {};
    var contractCheck = validateContract(contract);

    if (!contractCheck.ok) {
      return Promise.resolve({
        ok: false,
        error: 'Kontrak JSON tidak valid.',
        issues: contractCheck.issues,
        warnings: contractCheck.warnings,
        summary: { total: 0, valid: 0, invalid: 0, new: 0, duplicate: 0, conflict: 0 }
      });
    }

    var batchId = detectBatchId(contract);
    var primaryCategory = detectPrimaryCategory(contract);
    var sourceMeta = (contract.source && typeof contract.source === 'object') ? contract.source : {};
    var importedAt = new Date().toISOString();
    var importId = generateImportId();
    var batchContext = { category: primaryCategory || undefined };

    var records = Array.isArray(contract.records) ? contract.records : [];
    var total = records.length;

    if (options.onProgress) {
      options.onProgress({ phase: 'analyze-start', total: total });
    }

    var results = new Array(total);
    var chunkSize = 100;
    var chunkStart = 0;

    function processChunk() {
      if (chunkStart >= total) {
        return Promise.resolve();
      }
      var chunkEnd = Math.min(chunkStart + chunkSize, total);
      var promises = [];
      for (var i = chunkStart; i < chunkEnd; i++) {
        promises.push(processOneForAnalysis(records[i], i, batchContext));
      }
      return Promise.all(promises).then(function (chunkResults) {
        for (var j = 0; j < chunkResults.length; j++) {
          results[chunkStart + j] = chunkResults[j];
        }
        if (options.onProgress) {
          options.onProgress({ phase: 'analyze-progress', done: chunkEnd, total: total });
        }
        chunkStart = chunkEnd;
        return processChunk();
      });
    }

    return processChunk().then(function () {
      var newRecords = [];
      var duplicateRecords = [];
      var conflictRecords = [];
      var invalidRecords = [];
      var seenInBatch = {};
      var tokenMap = {};

      for (var i = 0; i < results.length; i++) {
        var r = results[i];
        if (!r) { continue; }
        if (r.error) {
          invalidRecords.push({
            index: r.index,
            error: r.error,
            recordPreview: r.recordPreview
          });
          continue;
        }

        var envelope = buildEnvelope(
          r.normalized,
          batchId,
          importId,
          importedAt,
          sourceMeta
        );

        /* Deteksi duplikasi/konflik internal di dalam satu batch yang sama */
        if (seenInBatch[envelope.recordId]) {
          var prevInBatch = seenInBatch[envelope.recordId];
          if (prevInBatch.contentHash === envelope.contentHash) {
            duplicateRecords.push({ envelope: envelope, existing: prevInBatch });
          } else {
            conflictRecords.push({ envelope: envelope, existing: prevInBatch });
          }
          continue;
        }
        seenInBatch[envelope.recordId] = envelope;

        if (!r.existing) {
          newRecords.push(envelope);
          var tokens = tokenize(envelope.searchText);
          for (var t = 0; t < tokens.length; t++) {
            var token = tokens[t];
            if (!tokenMap[token]) { tokenMap[token] = []; }
            tokenMap[token].push({
              recordId: envelope.recordId,
              category: envelope.category,
              weight: 1
            });
          }
        } else if (r.existing.contentHash && r.existing.contentHash === envelope.contentHash) {
          duplicateRecords.push({ envelope: envelope, existing: r.existing });
        } else {
          conflictRecords.push({ envelope: envelope, existing: r.existing });
        }
      }

      var tokenNames = Object.keys(tokenMap);
      var finalTokens = {};

      if (tokenNames.length === 0) {
        return finalizeAnalysis();
      }

      var tokenPromises = [];
      for (var k = 0; k < tokenNames.length; k++) {
        tokenPromises.push(
          Database.getSearchToken(tokenNames[k]).catch(function () { return null; })
        );
      }

      return Promise.all(tokenPromises).then(function (existingTokens) {
        for (var m = 0; m < tokenNames.length; m++) {
          var name = tokenNames[m];
          var existingToken = existingTokens[m];
          if (existingToken && Array.isArray(existingToken.recordRefs)) {
            finalTokens[name] = mergeRecordRefs(existingToken.recordRefs, tokenMap[name]);
          } else {
            finalTokens[name] = tokenMap[name];
          }
        }
        return finalizeAnalysis();
      });

      function finalizeAnalysis() {
        var validCount = newRecords.length + duplicateRecords.length + conflictRecords.length;
        if (options.onProgress) {
          options.onProgress({ phase: 'analyze-done', total: total });
        }
        return {
          ok: true,
          importId: importId,
          batchId: batchId,
          primaryCategory: primaryCategory,
          sourceMeta: sourceMeta,
          importedAt: importedAt,
          totalRecords: total,
          newRecords: newRecords,
          duplicateRecords: duplicateRecords,
          conflictRecords: conflictRecords,
          invalidRecords: invalidRecords,
          searchTokens: finalTokens,
          contractCheck: contractCheck,
          summary: {
            total: total,
            valid: validCount,
            invalid: invalidRecords.length,
            new: newRecords.length,
            duplicate: duplicateRecords.length,
            conflict: conflictRecords.length
          }
        };
      }
    });
  }

  function buildStoreList(analysis) {
    var map = {};
    map[Schema.STORES.IMPORT_HISTORY] = true;
    map[Schema.STORES.SEARCH_INDEX] = true;
    map[Schema.STORES.CONFLICTS] = true;
    map[Schema.STORES.METADATA] = true;
    for (var i = 0; i < analysis.newRecords.length; i++) {
      map[Schema.getStoreForCategory(analysis.newRecords[i].category)] = true;
    }
    return Object.keys(map);
  }

  function execute(analysis, options) {
    options = options || {};

    if (!analysis || !analysis.ok) {
      return Promise.reject(new Error('Analisis tidak valid atau belum dijalankan.'));
    }

    var allowPartial = !!options.allowPartial;
    var fileName = options.fileName || '';
    var onProgress = typeof options.onProgress === 'function' ? options.onProgress : null;

    if (analysis.invalidRecords.length > 0 && !allowPartial) {
      return Promise.resolve({
        ok: false,
        status: 'rejected',
        importId: analysis.importId,
        reason: 'Impor dibatalkan: ' + analysis.invalidRecords.length + ' record tidak valid. ' +
                'Perbaiki record yang rusak, atau jalankan dengan opsi allowPartial=true untuk mengimpor record valid saja.',
        invalidRecords: analysis.invalidRecords,
        summary: {
          total: analysis.totalRecords,
          new: 0,
          duplicate: 0,
          conflict: 0,
          invalid: analysis.invalidRecords.length
        }
      });
    }

    var storeList = buildStoreList(analysis);
    var importedAt = analysis.importedAt;
    var importId = analysis.importId;

    if (onProgress) { onProgress({ phase: 'import-start', total: analysis.totalRecords }); }

    return Database.getDatabase().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx;
        try {
          tx = db.transaction(storeList, 'readwrite');
        } catch (err) {
          reject(Database.toDatabaseError(err, 'Tidak dapat membuka transaksi impor.'));
          return;
        }

        var outcome = {
          addedRecordIds: [],
          storedConflictIds: [],
          tokensWritten: 0,
          history: null
        };
        var pending = 0;
        var finalized = false;
        var resolved = false;

        function finishError(err) {
          if (resolved) { return; }
          resolved = true;
          reject(Database.toDatabaseError(err, 'Transaksi impor gagal.'));
        }

        function finishSuccess(result) {
          if (resolved) { return; }
          resolved = true;
          resolve(result);
        }

        function abort(err) {
          try { tx.abort(); } catch (_e) { /* noop */ }
          finishError(err);
        }

        function checkDone() {
          if (pending === 0 && !finalized && !resolved) {
            finalized = true;
            writeHistory();
          }
        }

        function schedule(scheduleFn, onSuccess) {
          pending++;
          var req;
          try {
            req = scheduleFn();
          } catch (err) {
            pending--;
            abort(err);
            return;
          }
          req.onsuccess = function () {
            try {
              if (onSuccess) { onSuccess(req.result); }
            } catch (e) {
              pending--;
              abort(e);
              return;
            }
            pending--;
            checkDone();
          };
          req.onerror = function (ev) {
            ev.preventDefault();
            var err = ev.target.error || new Error('Operasi database gagal.');
            pending--;
            abort(err);
          };
        }

        function writeHistory() {
          var status = analysis.invalidRecords.length > 0 ? 'partial' : 'success';
          var history = {
            importId: importId,
            fileName: fileName,
            batchId: analysis.batchId,
            category: analysis.primaryCategory || '',
            importedAt: importedAt,
            totalRecords: analysis.totalRecords,
            newRecords: outcome.addedRecordIds.length,
            duplicateRecords: analysis.duplicateRecords.length,
            conflictRecords: outcome.storedConflictIds.length,
            failedRecords: analysis.invalidRecords.length,
            status: status,
            schemaVersion: Schema.SCHEMA_VERSION,
            sourceMeta: analysis.sourceMeta || {},
            errorLog: analysis.invalidRecords.map(function (r) {
              return { index: r.index, error: r.error };
            }),
            recordIds: outcome.addedRecordIds.slice()
          };
          outcome.history = history;

          var store = tx.objectStore(Schema.STORES.IMPORT_HISTORY);
          var req;
          try {
            req = store.put(history);
          } catch (err) {
            abort(err);
            return;
          }
          req.onerror = function (ev) {
            ev.preventDefault();
            abort(ev.target.error || new Error('Gagal menyimpan riwayat impor.'));
          };
        }

        var i;
        for (i = 0; i < analysis.newRecords.length; i++) {
          (function (env) {
            var storeName;
            try {
              storeName = Schema.getStoreForCategory(env.category);
            } catch (err) {
              abort(err);
              return;
            }
            var store = tx.objectStore(storeName);
            schedule(function () { return store.add(env); }, function () {
              outcome.addedRecordIds.push(env.recordId);
            });
          })(analysis.newRecords[i]);
        }

        for (i = 0; i < analysis.conflictRecords.length; i++) {
          (function (pair) {
            var conflict = {
              conflictId: 'CONFLICT-' + importId + '-' + pair.envelope.sourceId,
              recordId: pair.envelope.recordId,
              category: pair.envelope.category,
              existingHash: (pair.existing && pair.existing.contentHash) || '',
              incomingHash: pair.envelope.contentHash,
              incomingRecord: pair.envelope.rawRecord,
              importId: importId,
              createdAt: importedAt,
              status: 'pending'
            };
            var store = tx.objectStore(Schema.STORES.CONFLICTS);
            schedule(function () { return store.put(conflict); }, function () {
              outcome.storedConflictIds.push(conflict.conflictId);
            });
          })(analysis.conflictRecords[i]);
        }

        var tokenNames = Object.keys(analysis.searchTokens || {});
        for (i = 0; i < tokenNames.length; i++) {
          (function (token) {
            var doc = {
              token: token,
              recordRefs: analysis.searchTokens[token],
              updatedAt: importedAt
            };
            var store = tx.objectStore(Schema.STORES.SEARCH_INDEX);
            schedule(function () { return store.put(doc); }, function () {
              outcome.tokensWritten++;
            });
          })(tokenNames[i]);
        }

        (function () {
          var store = tx.objectStore(Schema.STORES.METADATA);
          schedule(function () {
            return store.put({
              key: 'lastImportAt',
              value: importedAt,
              updatedAt: importedAt
            });
          });
        })();

        if (pending === 0) {
          finalized = true;
          writeHistory();
        }

        tx.oncomplete = function () {
          if (onProgress) { onProgress({ phase: 'import-done', total: analysis.totalRecords }); }
          var finalResult = {
            ok: true,
            status: outcome.history ? outcome.history.status : 'success',
            importId: importId,
            batchId: analysis.batchId,
            history: outcome.history,
            outcome: {
              addedRecordIds: outcome.addedRecordIds,
              storedConflictIds: outcome.storedConflictIds,
              tokensWritten: outcome.tokensWritten
            },
            summary: {
              total: analysis.totalRecords,
              new: outcome.addedRecordIds.length,
              duplicate: analysis.duplicateRecords.length,
              conflict: outcome.storedConflictIds.length,
              invalid: analysis.invalidRecords.length
            },
            invalidRecords: analysis.invalidRecords
          };
          if (typeof document !== 'undefined') {
            document.dispatchEvent(new CustomEvent('threeS:db-changed', {
              detail: { type: 'import', result: finalResult }
            }));
          }
          finishSuccess(finalResult);
        };

        tx.onabort = function () {
          finishError(tx.error || new Error('Transaksi dibatalkan.'));
        };

        tx.onerror = function () { /* ditangani onabort */ };
      });
    });
  }

  function previewFromText(text, options) {
    var parsed = parseText(text);
    if (!parsed.ok) {
      return Promise.resolve({
        ok: false,
        error: parsed.error,
        summary: { total: 0, valid: 0, invalid: 0, new: 0, duplicate: 0, conflict: 0 }
      });
    }
    return analyze(parsed.data, options);
  }

  function importFromText(text, options) {
    options = options || {};
    return previewFromText(text, options).then(function (analysis) {
      if (!analysis.ok) { return analysis; }
      return execute(analysis, options);
    });
  }

  function importFromFile(file, options) {
    options = options || {};
    if (!file) {
      return Promise.reject(new Error('File tidak diberikan.'));
    }
    var maxBytes = getMaxBytes();
    if (file.size > maxBytes) {
      return Promise.reject(new Error(
        'Ukuran file (' + (file.size / (1024 * 1024)).toFixed(1) + ' MB) melebihi batas maksimal (' +
        Math.round(maxBytes / (1024 * 1024)) + ' MB).'
      ));
    }
    return new Promise(function (resolve, reject) {
      var reader;
      try {
        reader = new FileReader();
      } catch (_err) {
        reject(new Error('FileReader tidak tersedia.'));
        return;
      }
      reader.onload = function () {
        var text = reader.result;
        importFromText(text, Object.assign({}, options, { fileName: file.name }))
          .then(resolve)
          .catch(reject);
      };
      reader.onerror = function () {
        reject(new Error('Gagal membaca file: ' + (file.name || '(tanpa nama)')));
      };
      try {
        reader.readAsText(file);
      } catch (err) {
        reject(new Error('Gagal memulai pembacaan file: ' + err.message));
      }
    });
  }

  function showToast(message, type) {
    if (global.ThreeS && global.ThreeS.Notifications) {
      global.ThreeS.Notifications.showToast(message, type);
      return;
    }
    console.log('[Import]', message);
  }

  function createOverlayModal(opts) {
    if (global.ThreeS && global.ThreeS.Notifications) {
      return global.ThreeS.Notifications.openModal({
        title: opts.title,
        body: opts.body,
        buttons: (opts.buttons || []).map(function (b) {
          return {
            label: b.label,
            primary: b.primary,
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
    (opts.buttons || []).forEach(function (btn) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = btn.label;
      button.className = btn.primary ? 'btn btn-primary' : 'btn btn-secondary';
      button.addEventListener('click', function () { btn.onClick(); });
      actions.appendChild(button);
    });
    modal.appendChild(actions);
    backdrop.appendChild(modal);
    document.body.appendChild(backdrop);
    return {
      el: backdrop,
      close: function () { if (backdrop.parentNode) { backdrop.parentNode.removeChild(backdrop); } }
    };
  }

  function renderSummaryRows(summary) {
    var wrap = document.createElement('div');
    var rows = [
      ['Total record', summary.total],
      ['Record baru', summary.new],
      ['Duplikat (identik)', summary.duplicate],
      ['Konflik (isi berbeda)', summary.conflict],
      ['Tidak valid', summary.invalid]
    ];
    rows.forEach(function (row) {
      var line = document.createElement('div');
      line.className = 'kv-row';
      var label = document.createElement('span');
      label.textContent = row[0];
      var val = document.createElement('strong');
      val.className = 'tabular-nums';
      val.textContent = String(row[1]);
      line.appendChild(label);
      line.appendChild(val);
      wrap.appendChild(line);
    });
    return wrap;
  }

  function init(options) {
    options = options || {};

    function resolveEl(v) {
      if (!v) { return null; }
      if (typeof v === 'string') { return document.querySelector(v); }
      return v;
    }

    var fileInput = resolveEl(options.fileInput) || document.querySelector('input[type="file"][data-import-file]');
    if (!fileInput) {
      fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '.json,application/json';
      fileInput.style.display = 'none';
      fileInput.setAttribute('data-import-file', '');
      document.body.appendChild(fileInput);
    }

    var dropzone = resolveEl(options.dropzone) || document.querySelector('[data-import-dropzone], .dropzone');
    var chooseBtn = resolveEl(options.chooseButton) || document.querySelector('[data-import-choose]');
    var pasteBtn = resolveEl(options.pasteButton) || document.querySelector('[data-import-paste]');

    [dropzone, chooseBtn, pasteBtn].forEach(function (el) {
      if (el && el.removeAttribute) { el.removeAttribute('data-coming-soon'); }
    });

    if (chooseBtn) {
      chooseBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        fileInput.click();
      });
    }

    fileInput.addEventListener('change', function () {
      var files = fileInput.files;
      if (!files || files.length === 0) { return; }
      var file = files[0];
      fileInput.value = '';
      runPreviewFromFile(file);
    });

    if (dropzone) {
      ['dragenter', 'dragover'].forEach(function (evName) {
        dropzone.addEventListener(evName, function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          dropzone.classList.add('is-dragover');
        });
      });
      ['dragleave', 'drop'].forEach(function (evName) {
        dropzone.addEventListener(evName, function (ev) {
          ev.preventDefault();
          ev.stopPropagation();
          dropzone.classList.remove('is-dragover');
        });
      });
      dropzone.addEventListener('drop', function (ev) {
        var dt = ev.dataTransfer;
        if (!dt || !dt.files || dt.files.length === 0) { return; }
        var file = dt.files[0];
        if (!/\.json$/i.test(file.name) && file.type !== 'application/json') {
          showToast('Hanya file JSON yang dapat diimpor.', 'error');
          return;
        }
        runPreviewFromFile(file);
      });
    }

    if (pasteBtn) {
      pasteBtn.addEventListener('click', function (ev) {
        ev.preventDefault();
        openPasteDialog();
      });
    }

    function openPasteDialog() {
      var wrap = document.createElement('div');
      var helper = document.createElement('p');
      helper.className = 'muted-text';
      helper.style.marginBottom = '10px';
      helper.textContent = 'Tempel JSON batch dengan format "3s-nursing-reference" (SDKI, SLKI, atau SIKI).';
      wrap.appendChild(helper);

      var textarea = document.createElement('textarea');
      textarea.placeholder = 'Tempel JSON batch di sini…';
      textarea.setAttribute('aria-label', 'Konten JSON Batch');
      textarea.style.width = '100%';
      textarea.style.minHeight = '240px';
      textarea.style.fontFamily = 'var(--font-mono)';
      textarea.style.fontSize = '13px';
      textarea.style.padding = '10px';
      textarea.style.border = '1px solid var(--border-color)';
      textarea.style.borderRadius = '8px';
      textarea.style.background = 'var(--bg-surface)';
      textarea.style.color = 'var(--text-dark)';
      textarea.style.resize = 'vertical';
      wrap.appendChild(textarea);

      var modal = createOverlayModal({
        title: 'Tempel JSON Batch',
        body: wrap,
        buttons: [
          { label: 'Batal', primary: false, onClick: function () { modal.close(); } },
          {
            label: 'Pratinjau',
            primary: true,
            onClick: function () {
              var text = textarea.value;
              if (!text.trim()) {
                showToast('Teks JSON kosong.', 'error');
                return;
              }
              modal.close();
              runPreviewFromText(text, 'paste-json');
            }
          }
        ]
      });
      setTimeout(function () { textarea.focus(); }, 50);
    }

    function runPreviewFromFile(file) {
      var maxBytes = getMaxBytes();
      if (file.size > maxBytes) {
        showToast(
          'Ukuran file terlalu besar (' + (file.size / (1024 * 1024)).toFixed(1) + ' MB). Maksimal ' +
          Math.round(maxBytes / (1024 * 1024)) + ' MB.',
          'error'
        );
        return;
      }
      showToast('Membaca file ' + file.name + '…', 'info');
      var reader = new FileReader();
      reader.onload = function () {
        runPreviewFromText(reader.result, file.name);
      };
      reader.onerror = function () {
        showToast('Gagal membaca file.', 'error');
        if (options.onError) { options.onError(new Error('FileReader failed')); }
      };
      reader.readAsText(file);
    }

    function runPreviewFromText(text, fileName) {
      previewFromText(text).then(function (analysis) {
        if (!analysis.ok) {
          var msg = analysis.error || 'JSON tidak valid.';
          if (analysis.issues && analysis.issues.length) {
            msg += ' ' + analysis.issues.join(' ');
          }
          showToast(msg, 'error');
          if (options.onError) { options.onError(analysis); }
          return;
        }
        openPreviewDialog(analysis, fileName || '');
      }).catch(function (err) {
        showToast('Pratinjau gagal: ' + (err && err.message ? err.message : String(err)), 'error');
        if (options.onError) { options.onError(err); }
      });
    }

    function openPreviewDialog(analysis, fileName) {
      var wrap = document.createElement('div');

      var info = document.createElement('p');
      info.className = 'muted-text';
      info.style.marginBottom = '10px';
      info.textContent = 'Batch: ' + analysis.batchId +
        (analysis.primaryCategory ? ' · Kategori utama: ' + analysis.primaryCategory : '') +
        (fileName ? ' · Sumber: ' + fileName : '');
      wrap.appendChild(info);

      wrap.appendChild(renderSummaryRows(analysis.summary));

      if (analysis.summary.new === 0 && analysis.summary.conflict === 0 && analysis.summary.invalid === 0) {
        var dupNote = document.createElement('div');
        dupNote.className = 'status-banner is-warning';
        dupNote.style.marginTop = '12px';
        dupNote.textContent = analysis.summary.total === 0
          ? 'File tidak berisi record.'
          : 'Semua record pada batch ini sudah tersimpan identik di database.';
        wrap.appendChild(dupNote);
      }

      if (analysis.contractCheck && analysis.contractCheck.warnings.length) {
        var warnHeader = document.createElement('p');
        warnHeader.style.margin = '12px 0 4px';
        warnHeader.style.color = 'var(--warning)';
        warnHeader.style.fontWeight = '600';
        warnHeader.textContent = 'Peringatan struktur:';
        wrap.appendChild(warnHeader);
        var warnList = document.createElement('ul');
        warnList.style.margin = '0';
        warnList.style.paddingLeft = '18px';
        analysis.contractCheck.warnings.forEach(function (w) {
          var li = document.createElement('li');
          li.textContent = w;
          warnList.appendChild(li);
        });
        wrap.appendChild(warnList);
      }

      if (analysis.invalidRecords.length > 0) {
        var errHeader = document.createElement('p');
        errHeader.style.margin = '12px 0 4px';
        errHeader.style.color = 'var(--danger)';
        errHeader.style.fontWeight = '600';
        errHeader.textContent = 'Record tidak valid (sebagian):';
        wrap.appendChild(errHeader);
        var errList = document.createElement('ul');
        errList.style.margin = '0';
        errList.style.paddingLeft = '18px';
        analysis.invalidRecords.slice(0, 10).forEach(function (r) {
          var li = document.createElement('li');
          li.textContent = '#' + (r.index + 1) + ': ' + r.error;
          errList.appendChild(li);
        });
        if (analysis.invalidRecords.length > 10) {
          var more = document.createElement('li');
          more.textContent = '… dan ' + (analysis.invalidRecords.length - 10) + ' lainnya.';
          errList.appendChild(more);
        }
        wrap.appendChild(errList);
      }

      var buttons = [
        { label: 'Tutup', primary: false, onClick: function () { modal.close(); } }
      ];

      if (analysis.summary.new > 0 || analysis.summary.conflict > 0) {
        buttons.push({
          label: analysis.summary.invalid > 0 ? 'Impor Record Valid Saja' : 'Impor Sekarang',
          primary: true,
          onClick: function () {
            var allowPartial = analysis.summary.invalid > 0;
            modal.close();
            execute(analysis, { allowPartial: allowPartial, fileName: fileName })
              .then(function (result) {
                if (!result.ok) {
                  showToast(result.reason || 'Impor ditolak.', 'error');
                  if (options.onError) { options.onError(result); }
                  return;
                }
                var msg = 'Impor selesai. Baru: ' + result.summary.new +
                          ', duplikat: ' + result.summary.duplicate +
                          ', konflik: ' + result.summary.conflict +
                          ', gagal: ' + result.summary.invalid + '.';
                showToast(msg, result.summary.invalid > 0 ? 'warning' : 'success');
                if (options.onAfterImport) { options.onAfterImport(result); }
              })
              .catch(function (err) {
                showToast('Impor gagal: ' + (err && err.message ? err.message : String(err)), 'error');
                if (options.onError) { options.onError(err); }
              });
          }
        });
      }

      var modal = createOverlayModal({
        title: 'Pratinjau Impor',
        body: wrap,
        buttons: buttons
      });
    }

    return {
      openFilePicker: function () { fileInput.click(); },
      openPasteDialog: openPasteDialog,
      importText: importFromText,
      importFile: importFromFile,
      previewFromText: previewFromText
    };
  }

  global.ThreeS = global.ThreeS || {};
  global.ThreeS.ImportJSON = {
    CONFIG: CONFIG,
    setMaxFileSizeMB: setMaxFileSizeMB,
    parseText: parseText,
    validateContract: validateContract,
    analyze: analyze,
    execute: execute,
    previewFromText: previewFromText,
    importFromText: importFromText,
    importFromFile: importFromFile,
    computeContentHash: computeContentHash,
    buildSearchText: buildSearchText,
    tokenize: tokenize,
    normalizeRecord: normalizeRecord,
    canonicalize: canonicalize,
    init: init
  };

})(typeof window !== 'undefined' ? window : this);
