/* ============================================================================
 * 3S NURSING REFERENCE — sdki.js
 * ----------------------------------------------------------------------------
 * Entry point halaman SDKI (Standar Diagnosis Keperawatan Indonesia).
 *
 * File ini adalah wrapper tipis di atas ThreeS.RecordView. Semua logika
 * render daftar, pencarian, filter, detail, favorit, salin, navigasi, relasi,
 * dan auto-refresh setelah impor ada di js/record-view.js.
 *
 * Tanggung jawab file ini HANYA:
 *   - Menunggu DOM siap, lalu memanggil RecordView.init({ category: 'SDKI' }).
 *   - Menyinkronkan halaman dengan hash URL:
 *       #sdki                     → buka halaman SDKI (daftar)
 *       #detail/SDKI/<sourceId>   → buka detail record tertentu
 *   - Menangani klik tautan navigasi ke halaman SDKI agar DOM siap.
 *   - Menyediakan API publik ThreeS.SDKI untuk modul lain.
 *
 * Ketergantungan:
 *   - js/schema.js
 *   - js/database.js
 *   - js/record-view.js  → ThreeS.RecordView
 *
 * Dimuat sebagai classic script. Ekspor via window.ThreeS.SDKI.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};

  if (!ThreeS.RecordView) {
    throw new Error(
      '[sdki.js] ThreeS.RecordView tidak ditemukan. Muat js/record-view.js sebelum js/sdki.js.'
    );
  }

  /* --------------------------------------------------------------------------
   * 1. STATE INTERNAL
   * ------------------------------------------------------------------------ */

  var CATEGORY = 'SDKI';
  var PAGE_KEY = 'sdki';
  var PAGE_SELECTOR = '#page-sdki';

  var internal = {
    api: null,            // public API dari RecordView
    initialized: false,
    pendingDetail: null   // { sourceId } dari hash yang belum sempat diproses
  };

  /* --------------------------------------------------------------------------
   * 2. DOM READINESS
   * ------------------------------------------------------------------------ */

  function isPageInDom() {
    return !!(document.querySelector(PAGE_SELECTOR) ||
              document.querySelector('[data-page-section="' + PAGE_KEY + '"]'));
  }

  function waitForPage(callback) {
    if (isPageInDom()) {
      callback();
      return;
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', function () {
        if (isPageInDom()) {
          callback();
        } else {
          /* DOM siap tetapi halaman tidak ada — kemungkinan index.html belum
             memuat section SDKI. Beri peringatan sekali, jangan crash. */
          console.warn('[sdki.js] Section #page-sdki tidak ditemukan di DOM.');
        }
      }, { once: true });
    } else {
      console.warn('[sdki.js] Section #page-sdki tidak ditemukan saat init.');
    }
  }

  /* --------------------------------------------------------------------------
   * 3. INIT RECORD VIEW
   * ------------------------------------------------------------------------ */

  function ensureInitialized() {
    if (internal.initialized && internal.api) {
      return internal.api;
    }
    if (!isPageInDom()) {
      return null;
    }

    try {
      internal.api = ThreeS.RecordView.init({
        category: CATEGORY,
        pageSelector: PAGE_SELECTOR
      });
      internal.initialized = !!internal.api;
    } catch (err) {
      console.error('[sdki.js] Gagal menginisialisasi halaman SDKI:', err);
      internal.api = null;
      internal.initialized = false;
    }

    return internal.api;
  }

  /* --------------------------------------------------------------------------
   * 4. HASH ROUTING
   * ------------------------------------------------------------------------ */

  /**
   * Parse hash `#detail/SDKI/<sourceId>` (URL-decoded).
   * @param {string} hash
   * @returns {{page: string, category?: string, sourceId?: string}}
   */
  function parseHash(hash) {
    var raw = String(hash || '').replace(/^#/, '');
    if (!raw) { return { page: '' }; }

    var parts = raw.split('/');
    var head = parts[0] || '';

    if (head === 'detail' && parts.length >= 3) {
      return {
        page: 'detail',
        category: (parts[1] || '').toUpperCase(),
        sourceId: decodeURIComponent(parts.slice(2).join('/'))
      };
    }
    return { page: head };
  }

  /**
   * Proses hash aktif. Jika mengarah ke SDKI, buka halaman/record sesuai.
   */
  function applyHash() {
    var parsed = parseHash(window.location.hash);

    if (parsed.page === 'detail' && parsed.category === CATEGORY && parsed.sourceId) {
      var api = ensureInitialized();
      if (!api) {
        internal.pendingDetail = { sourceId: parsed.sourceId };
        return;
      }
      /* Beri jeda kecil agar navigasi halaman sempat tampil sebelum detail. */
      setTimeout(function () {
        api.openDetail(parsed.sourceId).catch(function (err) {
          console.warn('[sdki.js] Gagal membuka detail dari hash:', err);
        });
      }, 60);
      return;
    }

    /* Hash `#sdki` atau hash lain: pastikan instance sudah siap. */
    if (parsed.page === PAGE_KEY) {
      ensureInitialized();
    }
  }

  /* --------------------------------------------------------------------------
   * 5. HANDLER EVENT
   * ------------------------------------------------------------------------ */

  function onHashChange() {
    applyHash();
  }

  function onRecordOpen(ev) {
    var d = ev && ev.detail;
    if (!d || d.category !== CATEGORY) { return; }
    var api = ensureInitialized();
    if (!api || !d.sourceId) { return; }
    /* Delay kecil agar section terlihat dulu (menghindari flicker). */
    setTimeout(function () {
      api.openDetail(d.sourceId).catch(function (err) {
        console.warn('[sdki.js] Gagal membuka detail dari event:', err);
      });
    }, 60);
  }

  function onDbChanged() {
    var api = internal.api;
    if (!api) { return; }
    /* Reload akan dipanggil ulang oleh record-view sendiri melalui polling,
       tetapi kita percepat respons jika event tersedia. */
    try { api.refresh(); } catch (_ignored) { /* noop */ }
  }

  /* --------------------------------------------------------------------------
   * 6. BOOTSTRAP
   * ------------------------------------------------------------------------ */

  function bootstrap() {
    if (internal.initialized) { return; }

    var api = ensureInitialized();
    if (!api) {
      /* Halaman belum ada; siapkan listener agar init bisa terjadi saat DOM
         berikutnya tersedia (mis. SPA-style navigation). */
      waitForPage(function () {
        ensureInitialized();
        if (internal.pendingDetail && internal.api) {
          var p = internal.pendingDetail;
          internal.pendingDetail = null;
          internal.api.openDetail(p.sourceId).catch(function () { /* noop */ });
        }
      });
    } else if (internal.pendingDetail) {
      var pd = internal.pendingDetail;
      internal.pendingDetail = null;
      api.openDetail(pd.sourceId).catch(function () { /* noop */ });
    }

    /* Listener global (dipasang sekali). */
    if (!bootstrap._listenersBound) {
      window.addEventListener('hashchange', onHashChange);
      document.addEventListener('threeS:record-open', onRecordOpen);
      document.addEventListener('threeS:db-changed', onDbChanged);
      bootstrap._listenersBound = true;
    }

    applyHash();
  }

  /* --------------------------------------------------------------------------
   * 7. JALANKAN BOOTSTRAP
   * ------------------------------------------------------------------------ */

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }

  /* Jika index.html memuat section SDKI secara dinamis (mis. oleh app.js),
     listener `threeS:page-mounted` dapat memicu init ulang. */
  document.addEventListener('threeS:page-mounted', function (ev) {
    if (!ev || !ev.detail || ev.detail.page !== PAGE_KEY) { return; }
    bootstrap();
  });

  /* --------------------------------------------------------------------------
   * 8. EKSPOR API
   * ------------------------------------------------------------------------ */

  ThreeS.SDKI = {
    category: CATEGORY,
    pageKey: PAGE_KEY,

    /**
     * Pastikan halaman SDKI sudah diinisialisasi. Aman dipanggil berulang.
     * @returns {object|null} public API RecordView untuk SDKI, atau null.
     */
    ensure: function () { return ensureInitialized(); },

    /**
     * Muat ulang daftar dari database.
     * @returns {Promise<void>|undefined}
     */
    refresh: function () {
      var api = ensureInitialized();
      return api ? api.refresh() : Promise.resolve();
    },

    /**
     * Buka detail record berdasarkan sourceId (mis. "D.0076").
     * @param {string} sourceId
     * @returns {Promise<void>|undefined}
     */
    openDetail: function (sourceId) {
      var api = ensureInitialized();
      return api ? api.openDetail(sourceId) : Promise.resolve();
    },

    /**
     * Kembali dari detail ke daftar.
     */
    closeDetail: function () {
      var api = internal.api;
      if (api) { api.closeDetail(); }
    },

    /**
     * Snapshot state untuk diagnosa.
     * @returns {object}
     */
    getState: function () {
      if (!internal.api) {
        return { category: CATEGORY, initialized: false };
      }
      return Object.assign(
        { category: CATEGORY, initialized: true },
        internal.api.getState()
      );
    }
  };

})(typeof window !== 'undefined' ? window : this);