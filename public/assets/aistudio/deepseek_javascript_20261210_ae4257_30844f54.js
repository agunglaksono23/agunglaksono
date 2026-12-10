/* ============================================================================
 * 3S NURSING REFERENCE — export-json.js
 * ----------------------------------------------------------------------------
 * Sistem ekspor, backup, dan restore database.
 *
 * Kemampuan:
 *   - Ekspor seluruh record (semua kategori) dalam kontrak batch yang
 *     kompatibel dengan import-json.js → round-trip aman.
 *   - Ekspor per kategori (SDKI / SLKI / SIKI) → round-trip aman.
 *   - Ekspor backup lengkap: record + favorit + riwayat impor + settings +
 *     metadata + konflik pending.
 *   - Nama file otomatis dengan tanggal ekspor.
 *   - Restore dengan validasi struktur sebelum menyentuh database.
 *   - Restore dua mode:
 *       • MERGE (default, aman): hanya menambahkan record baru; duplikat
 *         dan konflik dilaporkan tanpa menimpa data lama.
 *       • REPLACE (eksplisit): menghapus data lama SETELAH membuat
 *         auto-backup unduhan terlebih dahulu. Wajib konfirmasi.
 *   - Deteksi duplikasi berdasarkan recordId + contentHash.
 *   - Semua operasi tulis memakai transaksi IndexedDB.
 *   - Tidak ada dependensi CDN / API eksternal.
 *   - Tidak menyentuh localStorage.
 *
 * Ketergantungan:
 *   - js/schema.js   → ThreeS.Schema
 *   - js/database.js → ThreeS.Database
 *
 * Dimuat sebagai classic script. Ekspor via window.ThreeS.ExportJSON.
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

  /* ==========================================================================
   * 1. KONFIGURASI
   * ======================================================================== */

  var CONFIG = {
    EXPORT_FORMAT_BATCH: '3s-nursing-reference',
    EXPORT_FORMAT_BACKUP: '3s-nursing-reference-backup',
    EXPORT_FORMAT_EXPORT: '3s-nursing-reference-export',
    SCHEMA_VERSION: 1,
    APP_VERSION: '1.0.0',
    PAGE_SIZE: 500
  };

  var CATEGORIES = ['SDKI', 'SLKI', 'SIKI'];

  /* ==========================================================================
   * 2. UTILITAS
   * ======================================================================== */

  /**
   * Timestamp ISO 8601 tanpa karakter yang tidak aman untuk nama file.
   * @param {Date} [d]
   * @returns {string} contoh: 2026-02-14T09-31-05
   */
  function timestampForFilename(d) {
    var date = d || new Date();
    var iso = date.toISOString();               // 2026-02-14T09:31:05.123Z
    return iso.replace(/[:]/g, '-').replace(/\..+$/, '');
  }

  /**
   * Sanitasi string agar aman sebagai bagian nama file.
   * @param {string} s
   * @returns {string}
   */
  function sanitizeFilenamePart(s) {
    return String(s || '')
      .replace(/[\\/:*?"<>|\s]+/g, '-')
      .replace(/-+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 80);
  }

  function safeString(v) {
    if (v === null || v === undefined) { return ''; }
    return String(v);
  }

  function showToast(message, type) {
    var container = document.getElementById('toastContainer');
    if (!container) {
      if (type === 'error') { console.error('[ExportJSON]', message); }
      else { console.log('[ExportJSON]', message); }
      return;
    }
    var toast = document.createElement('div');
    toast.className = 'toast toast-' + (type || 'info');
    toast.setAttribute('role', 'status');
    var span = document.createElement('span');
    span.className = 'toast-text';
    span.textContent = message;
    toast.appendChild(span);
    container.appendChild(toast);
    requestAnimationFrame(function () { toast.classList.add('is-visible'); });
    setTimeout(function () {
      toast.classList.remove('is-visible');
      setTimeout(function () {
        if (toast.parentNode) { toast.parentNode.removeChild(toast); }
      }, 300);
    }, 3200);
  }

  /**
   * Trigger unduhan file dari string JSON.
   * Menggunakan Blob + objectURL, lepas objectURL setelah selesai.
   * @param {string} jsonString
   * @param {string} filename
   */
  function triggerDownload(jsonString, filename) {
    var blob;
    try {
      blob = new Blob([jsonString], { type: 'application/json;charset=utf-8' });
    } catch (err) {
      throw new Error('Gagal membuat Blob: ' + err.message);
    }
    var url;
    try {
      url = URL.createObjectURL(blob);
    } catch (err) {
      throw new Error('Gagal membuat object URL: ' + err.message);
    }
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

  /**
   * Baca file sebagai teks (promise).
   * @param {File} file
   * @returns {Promise<string>}
   */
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

  /* ==========================================================================
   * 3. PENGUMPUL DATA
   * ======================================================================== */

  /**
   * Ambil seluruh record di semua kategori.
   * @param {(phase:string, data:object)=>void} [onProgress]
   * @returns {Promise<{SDKI: object[], SLKI: object[], SIKI: object[]}>}
   */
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

  /**
   * Ambil record satu kategori.
   * @param {string} category
   * @returns {Promise<object[]>}
   */
  function gatherCategoryRecords(category) {
    if (Schema.VALID_CATEGORIES.indexOf(String(category || '').toUpperCase()) === -1) {
      return Promise.reject(new Error('Kategori tidak valid: ' + category));
    }
    return Database.getAllRecords(String(category).toUpperCase());
  }

  function gatherFavorites() {
    return Database.listFavorites({});
  }

  function gatherImportHistory() {
    return Database.getAll(Schema.STORES.IMPORT_HISTORY);
  }

  function gatherSettings() {
    return Database.getAll(Schema.STORES.SETTINGS);
  }

  function gatherMetadata() {
    return Database.getAll(Schema.STORES.METADATA);
  }

  function gatherConflicts() {
    return Database.getAll(Schema.STORES.CONFLICTS);
  }

  /* ==========================================================================
   * 4. BENTUK PAYLOAD EKSPOR
   * ======================================================================== */

  /**
   * Bentuk payload batch yang KOMPATIBEL dengan import-json.js.
   * Hanya berisi rawRecord asli (tanpa envelope field) sehingga round-trip
   * menghasilkan konten yang sama persis saat diimpor kembali.
   *
   * @param {string[]} categories
   * @param {{onProgress?: Function}} [opts]
   * @returns {Promise<object>}
   */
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
            /* Pastikan id & category ada di payload (kontrak importer) */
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

  /**
   * Bentuk backup lengkap. Berisi envelope record lengkap (termasuk
   * favorites, history, metadata, settings, conflicts). Direkomendasikan
   * untuk cadangan periodik.
   *
   * @param {{includeConflicts?:boolean, includeImportHistory?:boolean, onProgress?:Function}} [opts]
   * @returns {Promise<object>}
   */
  function buildBackup(opts) {
    opts = opts || {};
    var includeConflicts = opts.includeConflicts !== false;
    var includeImportHistory = opts.includeImportHistory !== false;
    var onProgress = opts.onProgress;

    return gatherAllRecords(onProgress).then(function (records) {
      return Promise.all([
        gatherFavorites(),
        includeImportHistory ? gatherImportHistory() : Promise.resolve([]),
        gatherSettings(),
        gatherMetadata(),
        includeConflicts ? gatherConflicts() : Promise.resolve([])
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

  /* ==========================================================================
   * 5. API EKSPOR (DOWNLOAD)
   * ======================================================================== */

  /**
   * Ekspor seluruh record (semua kategori) sebagai file batch JSON.
   * File dapat diimpor kembali lewat import-json.js tanpa kehilangan data.
   *
   * @param {{onProgress?:Function, autoDownload?:boolean}} [opts]
   * @returns {Promise<object>} payload
   */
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

  /**
   * Ekspor satu kategori.
   * @param {'SDKI'|'SLKI'|'SIKI'} category
   * @param {{onProgress?:Function, autoDownload?:boolean}} [opts]
   * @returns {Promise<object>}
   */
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

  /**
   * Ekspor backup lengkap.
   * @param {{onProgress?:Function, autoDownload?:boolean}} [opts]
   * @returns {Promise<object>}
   */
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

  /* ==========================================================================
   * 6. VALIDASI FILE RESTORE
   * ======================================================================== */

  /**
   * Parse & validasi file backup/export. Tidak menyentuh database.
   * @param {string} text
   * @returns {Promise<{
   *   ok: boolean,
   *   error?: string,
   *   kind?: 'batch'|'backup',
   *   payload?: object,
   *   issues: string[],
   *   warnings: string[]
   * }>}
   */
  function parseAndValidate(text) {
    var issues = [];
    var warnings = [];

    if (typeof text !== 'string' || text.trim() === '') {
      return Promise.resolve({
        ok: false,
        error: 'Input kosong.',
        issues: ['Input kosong.'],
        warnings: []
      });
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
      issues.push('Format file tidak dikenali. Field "format" harus "' +
                  CONFIG.EXPORT_FORMAT_BACKUP + '" atau "' +
                  CONFIG.EXPORT_FORMAT_BATCH + '".');
      return Promise.resolve({ ok: false, error: issues[0], issues: issues, warnings: warnings });
    }

    if (kind === 'batch') {
      if (!Array.isArray(obj.records)) {
        issues.push('Field "records" wajib berupa array.');
      } else {
        var categoriesPresent = {};
        for (var i = 0; i < obj.records.length; i++) {
          var r = obj.records[i];
          if (!r || typeof r !== 'object' || Array.isArray(r)) {
            issues.push('Record #' + (i + 1) + ' bukan objek.');
            break;
          }
          var cat = r.category ||
                    (obj.batch && obj.batch.category ? obj.batch.category : '');
          cat = String(cat || '').toUpperCase();
          if (Schema.VALID_CATEGORIES.indexOf(cat) === -1) {
            issues.push('Record #' + (i + 1) + ' tidak memiliki kategori valid (' +
                        (cat || 'kosong') + ').');
            break;
          }
          categoriesPresent[cat] = true;
        }
        if (issues.length === 0) {
          warnings.push('Batch akan diimpor sebagai record baru; record lama tidak dihapus.');
        }
      }
    } else {
      /* backup */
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
        warnings.push('schemaVersion backup (' + obj.schemaVersion +
                      ') berbeda dari skema saat ini (' + CONFIG.SCHEMA_VERSION +
                      '). Data akan diproses sebisanya.');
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

  /* ==========================================================================
   * 7. ANALISIS RESTORE (PRATINJAU)
   * ======================================================================== */

  /**
   * Analisis payload backup/batch: hitung record baru, duplikat, konflik.
   * Tidak menulis ke database.
   *
   * @param {object} payload  Objek backup atau batch yang sudah divalidasi
   * @param {'batch'|'backup'} kind
   * @returns {Promise<object>}
   */
  function analyzeRestorePayload(payload, kind) {
    var candidates = [];  /* { category, raw, sourceId } */

    if (kind === 'batch') {
      (payload.records || []).forEach(function (raw) {
        var cat = String(raw.category ||
                    (payload.batch && payload.batch.category) || '').toUpperCase();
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

    /* Cek keberadaan di DB */
    var newRecords = [];
    var duplicateRecords = [];
    var conflictRecords = [];
    var invalidRecords = [];
    var seenInFile = {};  /* recordId → hash di file, cegah duplikat dalam file */

    var chain = Promise.resolve();
    candidates.forEach(function (cand) {
      chain = chain.then(function () {
        if (Schema.VALID_CATEGORIES.indexOf(cand.category) === -1) {
          invalidRecords.push({ reason: 'Kategori tidak valid', candidate: cand });
          return;
        }
        var recordId = cand.category + '::' + cand.sourceId;
        /* Hash sederhana: gabungkan JSON string stabilized */
        var hash;
        try {
          hash = hashRecord(cand.raw);
        } catch (err) {
          invalidRecords.push({ reason: 'Hash gagal: ' + err.message, candidate: cand });
          return;
        }
        if (seenInFile[recordId] === hash) {
          duplicateRecords.push({ recordId: recordId, sourceId: cand.sourceId,
                                  category: cand.category, existingIn: 'file' });
          return;
        }
        seenInFile[recordId] = hash;

        return Database.getRecord(cand.category, cand.sourceId).then(function (existing) {
          if (!existing) {
            newRecords.push({ category: cand.category, raw: cand.raw,
                              sourceId: cand.sourceId, hash: hash });
          } else if (existing.contentHash === hash) {
            duplicateRecords.push({ recordId: recordId, sourceId: cand.sourceId,
                                    category: cand.category, existingIn: 'db' });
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

  /**
   * Hash cepat & deterministik untuk deteksi duplikasi internal.
   * Konsisten dengan cara import-json.js menghitung hash (cyrb53 atas
   * JSON canonical).
   * @param {object} obj
   * @returns {string}
   */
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

  /* ==========================================================================
   * 8. EKSEKUSI RESTORE
   * ======================================================================== */

  /**
   * Tambahkan satu record ke transaksi. Internal helper.
   * @param {IDBTransaction} tx
   * @param {string} category
   * @param {object} raw
   * @param {string} hash
   * @param {string} importGroupId
   * @param {string} importedAt
   * @returns {IDBRequest}
   */
  function scheduleAddRecord(tx, category, raw, hash, importGroupId, importedAt) {
    var envelope = Schema.buildRecordEnvelope(category, raw);
    envelope.contentHash = hash;
    envelope.importGroupId = importGroupId;
    envelope.importedAt = importedAt;
    envelope.searchText = buildSearchText(raw);
    envelope.batchId = 'RESTORE-BATCH';
    envelope.validationStatus = 'valid';
    var store = tx.objectStore(Schema.getStoreForCategory(category));
    return store.add(envelope);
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

  /**
   * Restore MERGE (aman): tambah record baru, simpan konflik, duplikat
   * diabaikan. Favorit/settings/metadata/history digabungkan berdasarkan
   * key (tidak menimpa data yang ada kecuali metadata dasar).
   *
   * @param {object} analysis  Hasil analyzeRestorePayload
   * @param {{onProgress?:Function}} [opts]
   * @returns {Promise<object>}
   */
  function executeMergeRestore(analysis, opts) {
    opts = opts || {};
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
    if (analysis.kind === 'backup' && analysis.ancillary &&
        analysis.ancillary.importHistory > 0) {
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
        var finalized = false;
        var resolved = false;

        function abort(err) {
          try { tx.abort(); } catch (_) { /* noop */ }
          if (resolved) { return; }
          resolved = true;
          reject(Database.toDatabaseError(err, 'Restore gagal.'));
        }
        function checkDone() {
          if (pending === 0 && !finalized && !resolved) {
            finalized = true;
            /* Tidak ada tulisan tambahan; oncomplete akan resolve. */
          }
        }
        function schedule(req, onSuccess) {
          pending++;
          req.onsuccess = function () {
            try { if (onSuccess) { onSuccess(req.result); } }
            catch (e) { pending--; abort(e); return; }
            pending--;
            checkDone();
          };
          req.onerror = function (ev) {
            ev.preventDefault();
            pending--;
            abort(ev.target.error || new Error('Operasi DB gagal.'));
          };
        }

        /* 1. Record baru */
        analysis.newRecords.forEach(function (item) {
          var req;
          try {
            req = scheduleAddRecord(tx, item.category, item.raw, item.hash, importGroupId, importedAt);
          } catch (err) { abort(err); return; }
          schedule(req, function () {
            addedIds.push(item.category + '::' + item.sourceId);
          });
        });

        /* 2. Konflik → simpan sebagai pending */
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
          var req;
          try { req = tx.objectStore(Schema.STORES.CONFLICTS).put(conflict); }
          catch (err) { abort(err); return; }
          schedule(req, function () { storedConflictIds.push(conflict.conflictId); });
        });

        /* 3. Favorit (merge; key sama → tidak menimpa created_at lama) */
        if (analysis.kind === 'backup' && Array.isArray(analysis.payload.favorites)) {
          analysis.payload.favorites.forEach(function (fav) {
            if (!fav || !fav.favoriteId) { return; }
            var store = tx.objectStore(Schema.STORES.FAVORITES);
            var get = store.get(fav.favoriteId);
            pending++;
            get.onsuccess = function () {
              pending--;
              if (!get.result) {
                try {
                  var put = store.put(fav);
                  pending++;
                  put.onsuccess = function () { pending--; checkDone(); };
                  put.onerror = function (ev) { ev.preventDefault(); pending--; abort(ev.target.error); };
                } catch (err) { abort(err); }
              }
              checkDone();
            };
            get.onerror = function (ev) { ev.preventDefault(); pending--; abort(ev.target.error); };
          });
        }

        /* 4. Settings (merge; key sama → tidak menimpa) */
        if (analysis.kind === 'backup' && Array.isArray(analysis.payload.settings)) {
          analysis.payload.settings.forEach(function (row) {
            if (!row || !row.key) { return; }
            var store = tx.objectStore(Schema.STORES.SETTINGS);
            var get = store.get(row.key);
            pending++;
            get.onsuccess = function () {
              pending--;
              if (!get.result) {
                try {
                  var put = store.put(row);
                  pending++;
                  put.onsuccess = function () { pending--; checkDone(); };
                  put.onerror = function (ev) { ev.preventDefault(); pending--; abort(ev.target.error); };
                } catch (err) { abort(err); }
              }
              checkDone();
            };
            get.onerror = function (ev) { ev.preventDefault(); pending--; abort(ev.target.error); };
          });
        }

        /* 5. Import history (hanya jika ada) */
        if (analysis.kind === 'backup' && Array.isArray(analysis.payload.importHistory)) {
          analysis.payload.importHistory.forEach(function (row) {
            if (!row || !row.importId) { return; }
            var store = tx.objectStore(Schema.STORES.IMPORT_HISTORY);
            var get = store.get(row.importId);
            pending++;
            get.onsuccess = function () {
              pending--;
              if (!get.result) {
                try {
                  var put = store.put(row);
                  pending++;
                  put.onsuccess = function () { pending--; checkDone(); };
                  put.onerror = function (ev) { ev.preventDefault(); pending--; abort(ev.target.error); };
                } catch (err) { abort(err); }
              }
              checkDone();
            };
            get.onerror = function (ev) { ev.preventDefault(); pending--; abort(ev.target.error); };
          });
        }

        /* 6. Metadata dasar: lastRestoreAt */
        (function () {
          try {
            var mreq = tx.objectStore(Schema.STORES.METADATA).put({
              key: 'lastRestoreAt',
              value: importedAt,
              updatedAt: importedAt
            });
            schedule(mreq);
          } catch (err) { abort(err); }
        })();

        if (pending === 0) { finalized = true; }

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
        tx.onerror = function () { /* ditangani onabort */ };
      });
    });
  }

  /**
   * Restore REPLACE (destruktif): menghapus seluruh record + favorit +
   * riwayat impor SEBELUM memuat backup. Wajib konfirmasi eksplisit
   * dari pemanggil.
   *
   * @param {object} analysis
   * @param {{onProgress?:Function}} [opts]
   * @returns {Promise<object>}
   */
  function executeReplaceRestore(analysis, opts) {
    opts = opts || {};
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

        var pending = 0;
        var resolved = false;

        function abort(err) {
          try { tx.abort(); } catch (_) { /* noop */ }
          if (resolved) { return; }
          resolved = true;
          reject(Database.toDatabaseError(err, 'Replace restore gagal.'));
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

        /* Kosongkan store record dan turunannya */
        ['SDKI', 'SLKI', 'SIKI'].forEach(function (cat) {
          try {
            var req = tx.objectStore(Schema.getStoreForCategory(cat)).clear();
            schedule(req);
          } catch (err) { abort(err); }
        });
        [Schema.STORES.FAVORITES, Schema.STORES.IMPORT_HISTORY,
         Schema.STORES.CONFLICTS, Schema.STORES.SEARCH_INDEX].forEach(function (name) {
          try { schedule(tx.objectStore(name).clear()); }
          catch (err) { abort(err); }
        });

        /* Muat ulang dari payload */
        ['SDKI', 'SLKI', 'SIKI'].forEach(function (cat) {
          var arr = (analysis.payload.records && analysis.payload.records[cat]) || [];
          arr.forEach(function (envelope) {
            var raw = (envelope && envelope.rawRecord) ? envelope.rawRecord : envelope;
            if (!raw || typeof raw !== 'object') { return; }
            var sid = raw.id || raw.kode || (envelope && envelope.sourceId);
            if (!sid) { return; }
            var hash;
            try { hash = hashRecord(raw); } catch (err) { abort(err); return; }
            var req;
            try {
              req = scheduleAddRecord(tx, cat, raw, hash, importGroupId, importedAt);
            } catch (err) { abort(err); return; }
            schedule(req, function () { addedIds.push(cat + '::' + String(sid)); });
          });
        });

        /* Favorit */
        if (Array.isArray(analysis.payload.favorites)) {
          analysis.payload.favorites.forEach(function (fav) {
            if (!fav || !fav.favoriteId) { return; }
            try { schedule(tx.objectStore(Schema.STORES.FAVORITES).put(fav)); }
            catch (err) { abort(err); }
          });
        }

        /* Settings */
        if (Array.isArray(analysis.payload.settings)) {
          analysis.payload.settings.forEach(function (row) {
            if (!row || !row.key) { return; }
            try { schedule(tx.objectStore(Schema.STORES.SETTINGS).put(row)); }
            catch (err) { abort(err); }
          });
        }

        /* Import history */
        if (Array.isArray(analysis.payload.importHistory)) {
          analysis.payload.importHistory.forEach(function (row) {
            if (!row || !row.importId) { return; }
            try { schedule(tx.objectStore(Schema.STORES.IMPORT_HISTORY).put(row)); }
            catch (err) { abort(err); }
          });
        }

        /* Metadata: tambahkan lastRestoreAt tanpa menghapus metadata lama */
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
        tx.onerror = function () { /* onabort */ };
      });
    });
  }

  /* ==========================================================================
   * 9. API TINGKAT TINGGI UNTUK UI
   * ======================================================================== */

  /**
   * Baca file, validasi, dan analisis. Tidak menulis ke database.
   * @param {File} file
   * @returns {Promise<object>}
   */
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

  /**
   * Eksekusi restore dari file. Mode MERGE secara default.
   * Untuk mode REPLACE, pemanggil harus meneruskan { mode: 'replace', confirmReplace: true }
   * dan sebaiknya sudah menampilkan konfirmasi kepada pengguna.
   *
   * @param {File} file
   * @param {{mode?:'merge'|'replace', confirmReplace?:boolean, onProgress?:Function}} [opts]
   * @returns {Promise<object>}
   */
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
      if (analysis.summary.new === 0 && analysis.summary.conflict === 0 &&
          (mode === 'merge')) {
        return {
          ok: true,
          status: 'no-change',
          message: 'Tidak ada record baru atau konflik; database tidak diubah.',
          analysis: analysis
        };
      }
      return (mode === 'replace'
        ? executeReplaceRestore(analysis, opts)
        : executeMergeRestore(analysis, opts)
      ).then(function (res) {
        res.analysis = analysis;
        return res;
      });
    }).catch(function (err) {
      return { ok: false, error: (err && err.message) ? err.message : String(err) };
    });
  }

  /* ==========================================================================
   * 10. UI INIT
   * ======================================================================== */

  function createModal(opts) {
    var backdrop = document.createElement('div');
    backdrop.style.position = 'fixed';
    backdrop.style.inset = '0';
    backdrop.style.background = 'rgba(7,27,54,0.55)';
    backdrop.style.display = 'flex';
    backdrop.style.alignItems = 'center';
    backdrop.style.justifyContent = 'center';
    backdrop.style.zIndex = '9999';
    backdrop.style.padding = '16px';

    var modal = document.createElement('div');
    modal.style.background = '#fff';
    modal.style.borderRadius = '14px';
    modal.style.maxWidth = '720px';
    modal.style.width = '100%';
    modal.style.maxHeight = '85vh';
    modal.style.overflow = 'auto';
    modal.style.boxShadow = '0 20px 50px rgba(0,0,0,0.3)';
    modal.style.padding = '20px';

    var title = document.createElement('h3');
    title.style.margin = '0 0 12px';
    title.style.fontSize = '18px';
    title.style.color = '#071B36';
    title.textContent = opts.title || '';
    modal.appendChild(title);

    if (opts.body) { modal.appendChild(opts.body); }

    var actions = document.createElement('div');
    actions.style.display = 'flex';
    actions.style.justifyContent = 'flex-end';
    actions.style.gap = '8px';
    actions.style.marginTop = '16px';
    (opts.buttons || []).forEach(function (b) {
      var button = document.createElement('button');
      button.type = 'button';
      button.textContent = b.label;
      button.style.padding = '8px 14px';
      button.style.borderRadius = '8px';
      button.style.border = '1px solid #DBE5F0';
      button.style.background = b.primary ? '#123C69' : '#fff';
      button.style.color = b.primary ? '#fff' : '#172B4D';
      button.style.cursor = 'pointer';
      button.style.fontWeight = '600';
      if (b.danger) {
        button.style.background = '#B91C1C';
        button.style.color = '#fff';
        button.style.borderColor = '#B91C1C';
      }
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
      line.style.display = 'flex';
      line.style.justifyContent = 'space-between';
      line.style.padding = '6px 0';
      line.style.borderBottom = '1px solid #eef3f9';
      var l = document.createElement('span');
      l.textContent = r[0];
      l.style.color = '#172B4D';
      var v = document.createElement('strong');
      v.textContent = String(r[1]);
      v.style.color = '#123C69';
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
        showToast('File ini adalah batch ekspor. Gunakan menu Impor JSON untuk memuatnya.', 'warning');
        return;
      }

      var body = document.createElement('div');
      var info = document.createElement('p');
      info.style.margin = '0 0 10px';
      info.style.color = '#64748B';
      info.style.fontSize = '13px';
      info.textContent = 'Backup diekspor: ' +
        (analysis.payload.exportedAt || '(tidak ada informasi)');
      body.appendChild(info);
      body.appendChild(renderSummaryRows(analysis.summary));

      if (analysis.ancillary) {
        var anc = document.createElement('div');
        anc.style.marginTop = '10px';
        anc.style.fontSize = '13px';
        anc.style.color = '#64748B';
        anc.textContent = 'Favorit: ' + analysis.ancillary.favorites +
          ' · Riwayat impor: ' + analysis.ancillary.importHistory +
          ' · Settings: ' + analysis.ancillary.settings +
          ' · Metadata: ' + analysis.ancillary.metadata;
        body.appendChild(anc);
      }

      var note = document.createElement('p');
      note.style.marginTop = '12px';
      note.style.fontSize = '13px';
      note.style.color = '#0F766E';
      note.textContent = 'Mode merge akan menambahkan record baru tanpa menyentuh data lama. ' +
                         'Duplikat dan konflik dilaporkan.';
      body.appendChild(note);

      var modal = createModal({
        title: 'Restore Backup',
        body: body,
        buttons: [
          { label: 'Batal', primary: false, onClick: function () { modal.close(); } },
          {
            label: 'Restore (Merge)',
            primary: true,
            onClick: function () {
              modal.close();
              showToast('Restore merge dijalankan…', 'info');
              restoreFromFile(file, { mode: 'merge' })
                .then(function (result) {
                  if (result.ok) {
                    showToast('Restore selesai: +' + (result.summary.added || 0) +
                              ' record baru, ' + (result.summary.conflictsPending || 0) +
                              ' konflik.', 'success');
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
    /* Konfirmasi destruktif, dengan peringatan otomatis backup */
    var body = document.createElement('div');
    var warn = document.createElement('p');
    warn.style.margin = '0 0 10px';
    warn.style.padding = '10px';
    warn.style.background = '#FEF2F2';
    warn.style.border = '1px solid #FECACA';
    warn.style.borderRadius = '8px';
    warn.style.color = '#991B1B';
    warn.style.fontSize = '14px';
    warn.textContent = 'PERHATIAN: Mode replace akan MENGHAPUS seluruh record, ' +
                       'favorit, dan riwayat impor saat ini sebelum memuat backup. ' +
                       'Aplikasi akan membuat backup otomatis yang diunduh sebagai ' +
                       'pengaman. Lanjutkan hanya jika Anda yakin.';
    body.appendChild(warn);

    var check = document.createElement('label');
    check.style.display = 'flex';
    check.style.alignItems = 'center';
    check.style.gap = '8px';
    check.style.marginTop = '10px';
    check.style.fontSize = '14px';
    check.style.color = '#172B4D';
    var cb = document.createElement('input');
    cb.type = 'checkbox';
    check.appendChild(cb);
    var span = document.createElement('span');
    span.textContent = 'Saya mengerti dan telah menyiapkan backup manual.';
    check.appendChild(span);
    body.appendChild(check);

    var modal = createModal({
      title: 'Restore Replace (Destruktif)',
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
            /* 1. Auto-backup unduhan */
            showToast('Membuat auto-backup…', 'info');
            exportBackup({ autoDownload: true }).then(function () {
              /* 2. Jalankan replace */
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
  }

  /**
   * Pasang penangan UI ke halaman Kelola Data yang sudah ada.
   * Mencari tombol "Ekspor Database" dan "Restore Database" dengan
   * `data-coming-soon`, kemudian menggantinya dengan handler fungsional.
   *
   * @param {{ pageSelector?: string, fileInput?: (string|Element) }} [opts]
   * @returns {object} API
   */
  function init(opts) {
    opts = opts || {};
    var pageSelector = opts.pageSelector || '#page-manage';
    var page = document.querySelector(pageSelector) ||
               document.querySelector('[data-page-section="manage"]');
    if (!page) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { init(opts); }, { once: true });
      } else {
        console.warn('[export-json.js] Halaman Kelola Data tidak ditemukan; init() dilewati.');
      }
      return null;
    }

    /* Siapkan file input tersembunyi untuk restore */
    var restoreInput = document.querySelector('input[type="file"][data-restore-file]');
    if (!restoreInput) {
      restoreInput = document.createElement('input');
      restoreInput.type = 'file';
      restoreInput.accept = '.json,application/json';
      restoreInput.style.display = 'none';
      restoreInput.setAttribute('data-restore-file', '');
      document.body.appendChild(restoreInput);
    }

    restoreInput.addEventListener('change', function () {
      var files = restoreInput.files;
      if (!files || files.length === 0) { return; }
      var f = files[0];
      restoreInput.value = '';
      /* Cek apakah shift key ditekan? Tidak — selalu mode merge via dialog.
         Mode replace tersedia via tombol khusus. */
      openRestoreDialog(f);
    });

    /* Cari tombol ekspor/restore yang ada. */
    var allButtons = page.querySelectorAll('button, a.btn');
    var exportBtn = null;
    var restoreBtn = null;
    var sdkiExportBtn = null;
    var slkiExportBtn = null;
    var sikiExportBtn = null;

    for (var i = 0; i < allButtons.length; i++) {
      var b = allButtons[i];
      var txt = (b.textContent || '').trim().toLowerCase();
      if (/ekspor.*database|backup.*database/.test(txt) && !exportBtn) { exportBtn = b; }
      else if (/restore.*database|pulihkan/.test(txt) && !restoreBtn) { restoreBtn = b; }
      else if (/ekspor.*sdki/.test(txt) && !sdkiExportBtn) { sdkiExportBtn = b; }
      else if (/ekspor.*slki/.test(txt) && !slkiExportBtn) { slkiExportBtn = b; }
      else if (/ekspor.*siki/.test(txt) && !sikiExportBtn) { sikiExportBtn = b; }
    }

    function wireExport(btn, handler) {
      if (!btn) { return; }
      btn.removeAttribute('data-coming-soon');
      /* Hapus handler lama (tidak ada, tapi aman) */
      var clone = btn.cloneNode(true);
      btn.parentNode.replaceChild(clone, btn);
      clone.addEventListener('click', function (ev) {
        ev.preventDefault();
        handler(clone);
      });
      return clone;
    }

    exportBtn = wireExport(exportBtn, function (btn) {
      btn.disabled = true;
      exportBackup().then(function () { btn.disabled = false; })
        .catch(function () { btn.disabled = false; });
    });

    if (restoreBtn) {
      restoreBtn = wireExport(restoreBtn, function () {
        restoreInput.click();
      });
    }

    /* Tombol ekspor per kategori — dibuat otomatis bila tidak ada */
    if (!sdkiExportBtn || !slkiExportBtn || !sikiExportBtn) {
      var backupCard = exportBtn ? exportBtn.closest('.card') : null;
      if (backupCard) {
        var container = document.createElement('div');
        container.style.display = 'flex';
        container.style.flexWrap = 'wrap';
        container.style.gap = '6px';
        container.style.marginTop = '8px';

        ['SDKI', 'SLKI', 'SIKI'].forEach(function (cat) {
          var b = document.createElement('button');
          b.type = 'button';
          b.className = 'btn btn-secondary btn-sm';
          b.textContent = 'Ekspor ' + cat;
          b.style.padding = '6px 10px';
          b.style.fontSize = '12px';
          b.addEventListener('click', function (ev) {
            ev.preventDefault();
            b.disabled = true;
            exportCategory(cat).then(function () { b.disabled = false; })
              .catch(function () { b.disabled = false; });
          });
          container.appendChild(b);
        });
        backupCard.querySelector('.card-body').appendChild(container);
      }
    }

    return {
      exportAll: exportAll,
      exportBackup: exportBackup,
      exportCategory: exportCategory,
      restoreFromFile: restoreFromFile,
      prepareRestoreFromFile: prepareRestoreFromFile
    };
  }

  /* ==========================================================================
   * 11. EKSPOR
   * ======================================================================== */

  ThreeS.ExportJSON = {
    CONFIG: CONFIG,

    /* Bangun payload (tanpa unduh) */
    buildBatchExport: buildBatchExport,
    buildBackup: buildBackup,

    /* Ekspor + unduhan */
    exportAll: exportAll,
    exportCategory: exportCategory,
    exportBackup: exportBackup,

    /* Validasi & analisis (tanpa sentuh DB) */
    parseAndValidate: parseAndValidate,
    analyzeRestorePayload: analyzeRestorePayload,
    prepareRestoreFromFile: prepareRestoreFromFile,

    /* Eksekusi */
    executeMergeRestore: executeMergeRestore,
    executeReplaceRestore: executeReplaceRestore,
    restoreFromFile: restoreFromFile,

    /* UI */
    init: init
  };

})(typeof window !== 'undefined' ? window : this);