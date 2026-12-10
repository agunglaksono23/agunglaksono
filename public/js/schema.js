/* ============================================================================
 * 3S NURSING REFERENCE — schema.js
 * ----------------------------------------------------------------------------
 * Definisi skema IndexedDB untuk database 3S_NURSING_DATABASE.
 * Ekspor melalui window.ThreeS.Schema.
 * ========================================================================== */

(function (global) {
  'use strict';

  var DB_NAME = '3S_NURSING_DATABASE';
  var DB_VERSION = 1;
  var SCHEMA_VERSION = 1;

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

  var CATEGORY_TO_STORE = {
    SDKI: STORES.SDKI,
    SLKI: STORES.SLKI,
    SIKI: STORES.SIKI
  };

  var STORE_TO_CATEGORY = {
    'sdki_records': 'SDKI',
    'slki_records': 'SLKI',
    'siki_records': 'SIKI'
  };

  var VALID_CATEGORIES = ['SDKI', 'SLKI', 'SIKI'];

  var KEY_PATHS = {
    'sdki_records': 'recordId',
    'slki_records': 'recordId',
    'siki_records': 'recordId',
    'import_history': 'importId',
    'favorites': 'favoriteId',
    'settings': 'key',
    'metadata': 'key',
    'search_index': 'token',
    'conflicts': 'conflictId'
  };

  var RECORD_INDEXES = [
    { name: 'by_code', keyPath: 'code', unique: false, multiEntry: false },
    { name: 'by_name', keyPath: 'name', unique: false, multiEntry: false },
    { name: 'by_name_lower', keyPath: 'nameLower', unique: false, multiEntry: false },
    { name: 'by_category', keyPath: 'category', unique: false, multiEntry: false },
    { name: 'by_edition', keyPath: 'edition', unique: false, multiEntry: false },
    { name: 'by_batch', keyPath: 'batchId', unique: false, multiEntry: false },
    { name: 'by_import_group', keyPath: 'importGroupId', unique: false, multiEntry: false },
    { name: 'by_imported_at', keyPath: 'importedAt', unique: false, multiEntry: false },
    { name: 'by_content_hash', keyPath: 'contentHash', unique: false, multiEntry: false },
    { name: 'by_validation', keyPath: 'validationStatus', unique: false, multiEntry: false },
    { name: 'by_relationship_ids', keyPath: 'relationshipIds', unique: false, multiEntry: true }
  ];

  var IMPORT_HISTORY_INDEXES = [
    { name: 'by_batch', keyPath: 'batchId', unique: false, multiEntry: false },
    { name: 'by_category', keyPath: 'category', unique: false, multiEntry: false },
    { name: 'by_imported_at', keyPath: 'importedAt', unique: false, multiEntry: false },
    { name: 'by_status', keyPath: 'status', unique: false, multiEntry: false }
  ];

  var FAVORITES_INDEXES = [
    { name: 'by_category', keyPath: 'category', unique: false, multiEntry: false },
    { name: 'by_record', keyPath: 'recordId', unique: false, multiEntry: false },
    { name: 'by_created_at', keyPath: 'createdAt', unique: false, multiEntry: false }
  ];

  var CONFLICTS_INDEXES = [
    { name: 'by_record', keyPath: 'recordId', unique: false, multiEntry: false },
    { name: 'by_category', keyPath: 'category', unique: false, multiEntry: false },
    { name: 'by_status', keyPath: 'status', unique: false, multiEntry: false },
    { name: 'by_import', keyPath: 'importId', unique: false, multiEntry: false }
  ];

  var SEARCH_INDEX_INDEXES = [
    { name: 'by_updated_at', keyPath: 'updatedAt', unique: false, multiEntry: false }
  ];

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

  var MIGRATIONS = {
    1: function migrateToV1(db) {
      RECORD_STORES.forEach(function (storeName) {
        ensureStore(db, storeName, KEY_PATHS[storeName], RECORD_INDEXES);
      });
      ensureStore(db, STORES.IMPORT_HISTORY, KEY_PATHS[STORES.IMPORT_HISTORY], IMPORT_HISTORY_INDEXES);
      ensureStore(db, STORES.FAVORITES, KEY_PATHS[STORES.FAVORITES], FAVORITES_INDEXES);
      ensureStore(db, STORES.SETTINGS, KEY_PATHS[STORES.SETTINGS], []);
      ensureStore(db, STORES.METADATA, KEY_PATHS[STORES.METADATA], []);
      ensureStore(db, STORES.SEARCH_INDEX, KEY_PATHS[STORES.SEARCH_INDEX], SEARCH_INDEX_INDEXES);
      ensureStore(db, STORES.CONFLICTS, KEY_PATHS[STORES.CONFLICTS], CONFLICTS_INDEXES);
    }
  };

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

  function isValidCategory(category) {
    if (category === undefined || category === null) { return false; }
    return VALID_CATEGORIES.indexOf(String(category).toUpperCase()) !== -1;
  }

  function isValidStore(storeName) {
    return typeof storeName === 'string' && ALL_STORES.indexOf(storeName) !== -1;
  }

  function isRecordStore(storeName) {
    return RECORD_STORES.indexOf(storeName) !== -1;
  }

  function getStoreForCategory(category) {
    var normalized = String(category || '').toUpperCase();
    var store = CATEGORY_TO_STORE[normalized];
    if (!store) {
      throw new Error('Kategori tidak dikenal: ' + category);
    }
    return store;
  }

  function getCategoryForStore(storeName) {
    var category = STORE_TO_CATEGORY[storeName];
    if (!category) {
      throw new Error('Store bukan store record 3S: ' + storeName);
    }
    return category;
  }

  var STANDARD_RECORD_KEYS = [
    'id',
    'category',
    'code',
    'name',
    'content',
    'relationships',
    'sourceReference'
  ];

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

    var relationships = (record.relationships && typeof record.relationships === 'object')
      ? record.relationships
      : { sdkI: [], slki: [], siki: [] };

    var relationshipIds = [];
    ['sdkI', 'sdki', 'SDKI', 'slki', 'SLKI', 'siki', 'SIKI'].forEach(function (key) {
      var arr = relationships[key];
      if (Array.isArray(arr)) {
        arr.forEach(function (val) {
          if (val !== null && val !== undefined && String(val).length > 0 &&
              relationshipIds.indexOf(String(val)) === -1) {
            relationshipIds.push(String(val));
          }
        });
      }
    });

    var extraProperties = {};
    Object.keys(record).forEach(function (key) {
      if (STANDARD_RECORD_KEYS.indexOf(key) === -1) {
        extraProperties[key] = record[key];
      }
    });

    return {
      recordId: normalizedCategory + '::' + String(sourceId),
      category: normalizedCategory,
      sourceId: String(sourceId),
      code: (typeof record.code === 'string') ? record.code : '',
      name: nameValue,
      nameLower: nameLower,
      content: (record.content !== undefined && record.content !== null) ? record.content : {},
      relationships: relationships,
      relationshipIds: relationshipIds,
      sourceReference: (record.sourceReference && typeof record.sourceReference === 'object')
        ? record.sourceReference
        : { page: null, section: '' },
      sourceMeta: {},
      edition: '',
      batchId: '',
      importGroupId: '',
      importedAt: new Date().toISOString(),
      contentHash: '',
      validationStatus: 'valid',
      rawRecord: record,
      extraProperties: extraProperties,
      searchText: ''
    };
  }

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

  global.ThreeS = global.ThreeS || {};
  global.ThreeS.Schema = {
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
    RECORD_INDEXES: RECORD_INDEXES,
    IMPORT_HISTORY_INDEXES: IMPORT_HISTORY_INDEXES,
    FAVORITES_INDEXES: FAVORITES_INDEXES,
    CONFLICTS_INDEXES: CONFLICTS_INDEXES,
    SEARCH_INDEX_INDEXES: SEARCH_INDEX_INDEXES,
    MIGRATIONS: MIGRATIONS,
    runMigrations: runMigrations,
    isValidCategory: isValidCategory,
    isValidStore: isValidStore,
    isRecordStore: isRecordStore,
    getStoreForCategory: getStoreForCategory,
    getCategoryForStore: getCategoryForStore,
    buildRecordEnvelope: buildRecordEnvelope,
    describeSchema: describeSchema
  };

})(typeof window !== 'undefined' ? window : this);
