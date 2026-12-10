/* ============================================================================
 * 3S NURSING REFERENCE — siki.js
 * ----------------------------------------------------------------------------
 * Entry point halaman SIKI (Standar Intervensi Keperawatan Indonesia).
 * Wrapper tipis di atas ThreeS.RecordView.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};

  if (!ThreeS.RecordView) {
    throw new Error('[siki.js] ThreeS.RecordView tidak ditemukan. Muat js/record-view.js sebelum js/siki.js.');
  }

  var CATEGORY = 'SIKI';
  var PAGE_KEY = 'siki';
  var PAGE_SELECTOR = '#page-siki';

  var internal = {
    api: null,
    initialized: false,
    pendingDetail: null
  };

  function isPageInDom() {
    return !!(document.querySelector(PAGE_SELECTOR) ||
              document.querySelector('[data-page-section="' + PAGE_KEY + '"]'));
  }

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
      console.error('[siki.js] Gagal menginisialisasi halaman SIKI:', err);
      internal.api = null;
      internal.initialized = false;
    }
    return internal.api;
  }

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

  function applyHash() {
    var parsed = parseHash(window.location.hash);
    if (parsed.page === 'detail' && parsed.category === CATEGORY && parsed.sourceId) {
      var api = ensureInitialized();
      if (!api) {
        internal.pendingDetail = { sourceId: parsed.sourceId };
        return;
      }
      setTimeout(function () {
        api.openDetail(parsed.sourceId).catch(function (err) {
          console.warn('[siki.js] Gagal membuka detail dari hash:', err);
        });
      }, 40);
      return;
    }
    if (parsed.page === PAGE_KEY) {
      var listApi = ensureInitialized();
      if (listApi && listApi.getState().mode === 'detail') {
        listApi.closeDetail();
      }
    }
  }

  function onRecordOpen(ev) {
    var d = ev && ev.detail;
    if (!d || d.category !== CATEGORY || !d.sourceId) { return; }
    var api = ensureInitialized();
    if (!api) { return; }
    setTimeout(function () {
      api.openDetail(d.sourceId).catch(function (err) {
        console.warn('[siki.js] Gagal membuka detail dari event:', err);
      });
    }, 40);
  }

  function onDbChanged() {
    if (internal.api) {
      internal.api.refresh().catch(function () { /* noop */ });
    }
  }

  function bootstrap() {
    if (internal.initialized) { return; }
    var api = ensureInitialized();
    if (api && internal.pendingDetail) {
      var pd = internal.pendingDetail;
      internal.pendingDetail = null;
      api.openDetail(pd.sourceId).catch(function () { /* noop */ });
    }
    if (!bootstrap._listenersBound) {
      window.addEventListener('hashchange', applyHash);
      document.addEventListener('threeS:record-open', onRecordOpen);
      document.addEventListener('threeS:db-changed', onDbChanged);
      bootstrap._listenersBound = true;
    }
    applyHash();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }

  document.addEventListener('threeS:page-mounted', function (ev) {
    if (!ev || !ev.detail || ev.detail.page !== PAGE_KEY) { return; }
    bootstrap();
  });

  ThreeS.SIKI = {
    category: CATEGORY,
    pageKey: PAGE_KEY,
    ensure: ensureInitialized,
    refresh: function () {
      var api = ensureInitialized();
      return api ? api.refresh() : Promise.resolve();
    },
    openDetail: function (sourceId) {
      var api = ensureInitialized();
      return api ? api.openDetail(sourceId) : Promise.resolve();
    },
    closeDetail: function () {
      if (internal.api) { internal.api.closeDetail(); }
    },
    getState: function () {
      if (!internal.api) { return { category: CATEGORY, initialized: false }; }
      return Object.assign({ category: CATEGORY, initialized: true }, internal.api.getState());
    }
  };

})(typeof window !== 'undefined' ? window : this);
