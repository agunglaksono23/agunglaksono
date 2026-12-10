/* ============================================================================
 * 3S NURSING REFERENCE — schema.js
 * ----------------------------------------------------------------------------
 * Definisi skema IndexedDB untuk database 3S_NURSING_DATABASE.
 *
 * Tanggung jawab file ini:
 *   - Konstanta nama database, versi database, versi skema.
 *   - Daftar object store beserta primary key.
 *   - Daftar indeks per object store.
 *   - Registry migrasi versi database (dijalankan di onupgradeneeded).
 *   - Helper validasi kategori dan pemetaan kategori ↔ store.
 *   - Helper pembentuk envelope record internal (rawRecord tetap utuh).
 *
 * File ini TIDAK membuka koneksi database. Semua operasi I/O IndexedDB
 * dilakukan oleh database.js. Semua fungsi di sini bersifat deklaratif
 * atau murni (pure) dan tidak menyentuh jaringan maupun LocalStorage.
 *
 * Dimuat sebagai classic script (bukan ES module) agar kompatibel dengan
 * index.html yang ada. Ekspor melalui window.ThreeS.Schema.
 * ========================================================================== */

(function (global) {
  'use strict';

  /* --------------------------------------------------------------------------
   * 1. IDENTITAS DATABASE
   * ------------------------------------------------------------------------ */

  var DB_NAME = '3S_NURSING_DATABASE';
  var DB_VERSION = 1;       // versi skema IndexedDB fisik
  var SCHEMA_VERSION = 1;   // versi kontrak data JSON yang didukung

  /* --------------------------------------------------------------------------
   * 2. NAMA OBJECT STORE
   * ------------------------------------------------------------------------ */

  var STORES = {
    SDKI: 'sdki_records',
    SLKI: 'slki_records',
    SIKI: 'siki_records',
    IMPORT_HISTORY: 'import_history',
    FAVORITES: 'favorites',
    SETTINGS: 'settings',
    METADATA: 'metadata',
    SEARCH_INDEX: 'search_index',
    CONFLICTS: 'conflicts'
  };

  var RECORD_STORES = [STORES.SDKI, STORES.SLKI, STORES.SIKI];

  var ALL_STORES = [
    STORES.SDKI,
    STORES.SLKI,
    STORES.SIKI,
    STORES.IMPORT_HISTORY,
    STORES.FAVORITES,
    STORES.SETTINGS,
    STORES.METADATA,
    STORES.SEARCH_INDEX,
    STORES.CONFLICTS
  ];

  /* Pemetaan kategori logis → store fisik */
  var CATEGORY_TO_STORE = {
    SDKI: STORES.SDKI,
    SLKI: STORES.SLKI,
    SIKI: STORES.SIKI
  };

  /* Pemetaan balik store → kategori */
  var STORE_TO_CATEGORY = {
    'sdki_records': 'SDKI',
    'slki_records': 'SLKI',
    'siki_records': 'SIKI'
  };

  var VALID_CATEGORIES = ['SDKI', 'SLKI', 'SIKI'];

  /* --------------------------------------------------------------------------
   * 3. PRIMARY KEY PER OBJECT STORE
   * ------------------------------------------------------------------------ */

  var KEY_PATHS = {
    'sdki_records':   'recordId',
    'slki_records':   'recordId',
    'siki_records':   'recordId',
    'import_history': 'importId',
    'favorites':      'favoriteId',
    'settings':       'key',
    'metadata':       'key',
    'search_index':   'token',
    'conflicts':      'conflictId'
  };

  /* --------------------------------------------------------------------------
   * 4. DEFINISI INDEKS
   * ------------------------------------------------------------------------ */

  /* Indeks untuk ketiga store record (SDKI/SLKI/SIKI).
     Semua non-unique karena aplikasi menangani duplikasi lewat hash
     dan deteksi konflik di lapisan impor, bukan di level index. */
  var RECORD_INDEXES = [
    { name: 'by_code',            keyPath: 'code',            unique: false, multiEntry: false },
    { name: 'by_name',            keyPath: 'name',            unique: false, multiEntry: false },
    { name: 'by_name_lower',      keyPath: 'nameLower',       unique: false, multiEntry: false },
    { name: 'by_category',        keyPath: 'category',        unique: false, multiEntry: false },
    { name: 'by_edition',         keyPath: 'edition',         unique: false, multiEntry: false },
    { name: 'by_batch',           keyPath: 'batchId',         unique: false, multiEntry: false },
    { name: 'by_import_group',    keyPath: 'importGroupId',   unique: false, multiEntry: false },
    { name: 'by_imported_at',     keyPath: 'importedAt',      unique: false, multiEntry: false },
    { name: 'by_content_hash',    keyPath: 'contentHash',     unique: false, multiEntry: false },
    { name: 'by_validation',      keyPath: 'validationStatus',unique: false, multiEntry: false },
    { name: 'by_relationship_ids',keyPath: 'relationshipIds', unique: false, multiEntry: true  }
  ];

  var IMPORT_HISTORY_INDEXES = [
    { name: 'by_batch',       keyPath: 'batchId',       unique: false, multiEntry: false },
    { name: 'by_category',    keyPath: 'category',      unique: false, multiEntry: false },
    { name: 'by_imported_at', keyPath: 'importedAt',    unique: false, multiEntry: false },
    { name: 'by_status',      keyPath: 'status',        unique: false, multiEntry: false }
  ];

  var FAVORITES_INDEXES = [
    { name: 'by_category',    keyPath: 'category',      unique: false, multiEntry: false },
    { name: 'by_record',      keyPath: 'recordId',      unique: false, multiEntry: false },
    { name: 'by_created_at',  keyPath: 'createdAt',     unique: false, multiEntry: false }
  ];

  var CONFLICTS_INDEXES = [
    { name: 'by_record',      keyPath: 'recordId',      unique: false, multiEntry: false },
    { name: 'by_category',    keyPath: 'category',      unique: false, multiEntry: false },
    { name: 'by_status',      keyPath: 'status',        unique: false, multiEntry: false },
    { name: 'by_import',      keyPath: 'importId',      unique: false, multiEntry: false }
  ];

  var SEARCH_INDEX_INDEXES = [
    { name: 'by_updated_at',  keyPath: 'updatedAt',     unique: false, multiEntry: false }
  ];

  /* --------------------------------------------------------------------------
   * 5. HELPER INTERNAL: membuat object store + indeks dengan aman
   * ------------------------------------------------------------------------ */

  /**
   * Buat object store jika belum ada, lalu pasang semua indeksnya.
   * Fungsi ini tidak pernah menghapus store yang sudah ada, sehingga
   * aman dipanggil dari migrasi bertahap.
   *
   * @param {IDBDatabase} db
   * @param {string} storeName
   * @param {string} keyPath
   * @param {Array<{name:string,keyPath:string,unique:boolean,multiEntry?:boolean}>} indexDefs
   * @returns {IDBObjectStore|null} store bila baru dibuat, null bila sudah ada
   */
  function ensureStore(db, storeName, keyPath, indexDefs) {
    if (db.objectStoreNames.contains(storeName)) {
      return null;
    }
    var store = db.createObjectStore(storeName, { keyPath: keyPath });
    (indexDefs || []).forEach(function (def) {
      var opts = { unique: !!def.unique };
      if (def.multiEntry) { opts.multiEntry = true; }
      store.createIndex(def.name, def.keyPath, opts);
    });
    return store;
  }

  /* --------------------------------------------------------------------------
   * 6. REGISTRY MIGRASI
   * ----------------------------------------------------------------------------
   * Setiap entri MIGRATIONS[n] bertanggung jawab membawa database dari
   * versi (n-1) ke versi n. Hanya dipanggil di dalam onupgradeneeded.
   * Aturan: JANGAN PERNAH menghapus object store atau data di dalamnya.
   * ========================================================================== */

  var MIGRATIONS = {

    /* Versi 1 — fondasi awal. Membuat seluruh object store dan indeks. */
    1: function migrateToV1(db, transaction) {
      /* Store record per kategori */
      RECORD_STORES.forEach(function (storeName) {
        ensureStore(db, storeName, KEY_PATHS[storeName], RECORD_INDEXES);
      });

      /* Riwayat impor */
      ensureStore(
        db,
        STORES.IMPORT_HISTORY,
        KEY_PATHS[STORES.IMPORT_HISTORY],
        IMPORT_HISTORY_INDEXES
      );

      /* Favorit */
      ensureStore(
        db,
        STORES.FAVORITES,
        KEY_PATHS[STORES.FAVORITES],
        FAVORITES_INDEXES
      );

      /* Pengaturan (key-value) */
      ensureStore(
        db,
        STORES.SETTINGS,
        KEY_PATHS[STORES.SETTINGS],
        []
      );

      /* Metadata (key-value) */
      ensureStore(
        db,
        STORES.METADATA,
        KEY_PATHS[STORES.METADATA],
        []
      );

      /* Indeks pencarian */
      ensureStore(
        db,
        STORES.SEARCH_INDEX,
        KEY_PATHS[STORES.SEARCH_INDEX],
        SEARCH_INDEX_INDEXES
      );

      /* Konflik impor */
      ensureStore(
        db,
        STORES.CONFLICTS,
        KEY_PATHS[STORES.CONFLICTS],
        CONFLICTS_INDEXES
      );
    }

    /* Versi 2 dan seterusnya ditambahkan pada tahap pengembangan berikutnya.
       Contoh pola:
       2: function migrateToV2(db, transaction) {
         var store = transaction.objectStore(STORES.SDKI);
         if (!store.indexNames.contains('by_something')) {
           store.createIndex('by_something', 'something', { unique: false });
         }
       }
    */
  };

  /**
   * Jalankan seluruh migrasi dari oldVersion menuju newVersion secara berurutan.
   * Jika satu langkah hilang dari registry, operasi dibatalkan dengan error
   * yang jelas — lebih baik gagal terang-terangan daripada data tidak konsisten.
   *
   * @param {IDBDatabase} db
   * @param {number} oldVersion
   * @param {number} newVersion
   * @param {IDBTransaction} transaction
   */
  function runMigrations(db, oldVersion, newVersion, transaction) {
    var start = (oldVersion || 0) + 1;
    var end = newVersion || DB_VERSION;
    for (var v = start; v <= end; v++) {
      var migration = MIGRATIONS[v];
      if (typeof migration !== 'function') {
        throw new Error(
          'Migrasi database ke versi ' + v + ' tidak didefinisikan. ' +
          'Periksa registry MIGRATIONS pada schema.js.'
        );
      }
      migration(db, transaction);
    }
  }

  /* --------------------------------------------------------------------------
   * 7. VALIDASI KATEGORI & STORE
   * ------------------------------------------------------------------------ */

  /**
   * Cek apakah string adalah kategori 3S yang dikenal (case-insensitive).
   * @param {*} category
   * @returns {boolean}
   */
  function isValidCategory(category) {
    if (category === undefined || category === null) { return false; }
    return VALID_CATEGORIES.indexOf(String(category).toUpperCase()) !== -1;
  }

  /**
   * Cek apakah string adalah nama object store yang terdaftar.
   * @param {*} storeName
   * @returns {boolean}
   */
  function isValidStore(storeName) {
    return typeof storeName === 'string' && ALL_STORES.indexOf(storeName) !== -1;
  }

  /**
   * Cek apakah object store menyimpan record 3S (SDKI/SLKI/SIKI).
   * @param {string} storeName
   * @returns {boolean}
   */
  function isRecordStore(storeName) {
    return RECORD_STORES.indexOf(storeName) !== -1;
  }

  /**
   * Konversi kategori ke nama store. Melempar error untuk kategori tak dikenal
   * agar pemanggil tidak pernah diam-diam menulis ke store yang salah.
   * @param {string} category
   * @returns {string}
   */
  function getStoreForCategory(category) {
    var normalized = String(category || '').toUpperCase();
    var store = CATEGORY_TO_STORE[normalized];
    if (!store) {
      throw new Error('Kategori tidak dikenal: ' + category);
    }
    return store;
  }

  /**
   * Kebalikan dari getStoreForCategory.
   * @param {string} storeName
   * @returns {string}
   */
  function getCategoryForStore(storeName) {
    var category = STORE_TO_CATEGORY[storeName];
    if (!category) {
      throw new Error('Store bukan store record 3S: ' + storeName);
    }
    return category;
  }

  /* --------------------------------------------------------------------------
   * 8. PEMBENTUK ENVELOPE RECORD INTERNAL
   * ----------------------------------------------------------------------------
   * KONTRAK DATA:
   *   - `rawRecord` menyimpan objek record ASLI dari JSON sumber apa adanya.
   *   - `content` disimpan apa adanya (bisa string/objek/array).
   *   - `extraProperties` menampung semua properti di luar field standar
   *     agar tidak ada atribut sumber yang hilang.
   *   - Field lain (nameLower, relationshipIds, dst.) hanya untuk indeks.
   *
   * Fungsi ini TIDAK menghitung contentHash atau searchText karena itu
   * memerlukan kanonikalisasi yang menjadi tanggung jawab lapisan impor.
   * ========================================================================== */

  var STANDARD_RECORD_KEYS = [
    'id',
    'category',
    'code',
    'name',
    'content',
    'relationships',
    'sourceReference'
  ];

  /**
   * Bangun envelope internal dari record JSON sumber.
   *
   * @param {string} category  Salah satu: 'SDKI' | 'SLKI' | 'SIKI'
   * @param {object} record    Record mentah dari JSON sumber
   * @returns {object} Envelope siap disimpan
   * @throws {Error} Jika kategori tidak valid, record bukan objek, atau
   *                 properti `id` tidak ada / kosong
   */
  function buildRecordEnvelope(category, record) {
    if (!isValidCategory(category)) {
      throw new Error('Kategori tidak valid untuk record: ' + category);
    }
    if (!record || typeof record !== 'object' || Array.isArray(record)) {
      throw new Error('Record harus berupa objek JSON.');
    }
    var sourceId = record.id;
    if (sourceId === undefined || sourceId === null || String(sourceId).trim() === '') {
      throw new Error('Record wajib memiliki properti "id" yang tidak kosong.');
    }

    var normalizedCategory = String(category).toUpperCase();
    var nameValue = (typeof record.name === 'string') ? record.name : '';
    var nameLower = nameValue.toLowerCase();

    /* Normalisasi relationships, tanpa mengubah isi asli di rawRecord */
    var relationships = (record.relationships && typeof record.relationships === 'object')
      ? record.relationships
      : { sdkI: [], slki: [], siki: [] };

    /* Kumpulkan semua ID relasi (string) untuk indeks multiEntry */
    var relationshipIds = [];
    ['sdkI', 'slki', 'siki'].forEach(function (key) {
      var arr = relationships[key];
      if (Array.isArray(arr)) {
        arr.forEach(function (val) {
          if (val !== null && val !== undefined && String(val).length > 0) {
            relationshipIds.push(String(val));
          }
        });
      }
    });

    /* Simpan semua properti yang tidak termasuk field standar apa adanya */
    var extraProperties = {};
    Object.keys(record).forEach(function (key) {
      if (STANDARD_RECORD_KEYS.indexOf(key) === -1) {
        extraProperties[key] = record[key];
      }
    });

    return {
      recordId:         normalizedCategory + '::' + String(sourceId),
      category:         normalizedCategory,
      sourceId:         String(sourceId),
      code:             (typeof record.code === 'string') ? record.code : '',
      name:             nameValue,
      nameLower:        nameLower,
      content:          (record.content !== undefined && record.content !== null)
                          ? record.content
                          : {},
      relationships:    relationships,
      relationshipIds:  relationshipIds,
      sourceReference:  (record.sourceReference && typeof record.sourceReference === 'object')
                          ? record.sourceReference
                          : { page: null, section: '' },
      sourceMeta:       {},
      edition:          '',
      batchId:          '',
      importGroupId:    '',
      importedAt:       new Date().toISOString(),
      contentHash:      '',
      validationStatus: 'valid',
      rawRecord:        record,
      extraProperties:  extraProperties,
      searchText:       ''
    };
  }

  /* --------------------------------------------------------------------------
   * 9. DESKRIPSI SKEMA (untuk halaman Pengaturan / integritas)
   * ------------------------------------------------------------------------ */

  /**
   * Kembalikan representasi skema saat ini sebagai objek serializable.
   * Berguna untuk ditampilkan di halaman Pengaturan dan dipakai oleh
   * pemeriksaan integritas di database.js.
   *
   * @returns {object}
   */
  function describeSchema() {
    return {
      dbName: DB_NAME,
      dbVersion: DB_VERSION,
      schemaVersion: SCHEMA_VERSION,
      stores: ALL_STORES.map(function (name) {
        return {
          name: name,
          keyPath: KEY_PATHS[name],
          isRecordStore: isRecordStore(name),
          category: STORE_TO_CATEGORY[name] || null
        };
      })
    };
  }

  /* --------------------------------------------------------------------------
   * 10. EKSPOR KE GLOBAL
   * ------------------------------------------------------------------------ */

  global.ThreeS = global.ThreeS || {};
  global.ThreeS.Schema = {
    /* Konstanta */
    DB_NAME: DB_NAME,
    DB_VERSION: DB_VERSION,
    SCHEMA_VERSION: SCHEMA_VERSION,
    STORES: STORES,
    RECORD_STORES: RECORD_STORES,
    ALL_STORES: ALL_STORES,
    VALID_CATEGORIES: VALID_CATEGORIES,
    CATEGORY_TO_STORE: CATEGORY_TO_STORE,
    STORE_TO_CATEGORY: STORE_TO_CATEGORY,
    KEY_PATHS: KEY_PATHS,

    /* Definisi indeks */
    RECORD_INDEXES: RECORD_INDEXES,
    IMPORT_HISTORY_INDEXES: IMPORT_HISTORY_INDEXES,
    FAVORITES_INDEXES: FAVORITES_INDEXES,
    CONFLICTS_INDEXES: CONFLICTS_INDEXES,
    SEARCH_INDEX_INDEXES: SEARCH_INDEX_INDEXES,

    /* Migrasi */
    MIGRATIONS: MIGRATIONS,
    runMigrations: runMigrations,

    /* Validasi & pemetaan */
    isValidCategory: isValidCategory,
    isValidStore: isValidStore,
    isRecordStore: isRecordStore,
    getStoreForCategory: getStoreForCategory,
    getCategoryForStore: getCategoryForStore,

    /* Envelope & deskripsi */
    buildRecordEnvelope: buildRecordEnvelope,
    describeSchema: describeSchema
  };

})(typeof window !== 'undefined' ? window : this);