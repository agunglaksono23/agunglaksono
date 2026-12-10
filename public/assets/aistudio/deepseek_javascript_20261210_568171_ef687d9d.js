/* ============================================================================
 * 3S NURSING REFERENCE — search.js
 * ----------------------------------------------------------------------------
 * Mesin pencarian global lintas SDKI, SLKI, dan SIKI.
 *
 * Kemampuan:
 *   - Live search dengan debouncing.
 *   - Pencarian kode, nama, definisi, indikator, tindakan, dan seluruh teks
 *     yang tersimpan di record (lewat field `searchText` yang dibangun importer).
 *   - Pencarian sebagian kata (substring) dan frasa (dengan tanda kutip).
 *   - Kode persis (mis. "D.0076", "L.01001", "I.01001").
 *   - Filter kategori tunggal (SDKI / SLKI / SIKI) atau semua.
 *   - Pengurutan: relevansi, kode A-Z, nama A-Z, kategori.
 *   - Pagination.
 *   - Highlight hasil (mark pada kata kunci, DOM-based, aman dari XSS).
 *   - Semua hasil berasal dari IndexedDB melalui cursor scan.
 *   - Data baru otomatis dapat ditemukan tanpa modifikasi kode.
 *
 * Ketergantungan:
 *   - js/schema.js   → ThreeS.Schema
 *   - js/database.js → ThreeS.Database
 *
 * Dimuat sebagai classic script. Ekspor via window.ThreeS.Search.
 * ========================================================================== */

(function (global) {
  'use strict';

  var Schema = global.ThreeS && global.ThreeS.Schema;
  var Database = global.ThreeS && global.ThreeS.Database;

  if (!Schema) {
    throw new Error('[search.js] ThreeS.Schema tidak ditemukan. Muat js/schema.js terlebih dahulu.');
  }
  if (!Database) {
    throw new Error('[search.js] ThreeS.Database tidak ditemukan. Muat js/database.js terlebih dahulu.');
  }

  /* ==========================================================================
   * 1. KONFIGURASI & STATE
   * ======================================================================== */

  var CONFIG = {
    DEBOUNCE_MS: 250,
    PAGE_SIZE: 20,
    MAX_RESULTS: 5000,
    SNIPPET_MAX_LEN: 220,
    SNIPPET_LEAD: 60
  };

  var state = {
    currentRunId: 0,
    currentSort: 'relevance',
    bound: false,
    boundPageEl: null
  };

  /* ==========================================================================
   * 2. UTILITAS TEKS
   * ======================================================================== */

  /**
   * Normalisasi teks untuk pencocokan: lowercase, collapse whitespace, trim.
   * TIDAK menghapus diakritik — data asli tetap dipertahankan saat render.
   * @param {*} s
   * @returns {string}
   */
  function normalizeText(s) {
    if (s === null || s === undefined) { return ''; }
    return String(s)
      .toLowerCase()
      .replace(/\s+/g, ' ')
      .trim();
  }

  /**
   * Ambil teks pencarian dari record. Utamakan `searchText` yang sudah
   * dihitung importer; fallback ke ekstraksi rawRecord bila tidak ada.
   * @param {object} record
   * @returns {string}
   */
  function getSearchText(record) {
    if (record && typeof record.searchText === 'string' && record.searchText.length > 0) {
      return record.searchText;
    }
    return extractStringsFromRaw(record && record.rawRecord ? record.rawRecord : record);
  }

  /**
   * Ekstraksi semua nilai string dari struktur JSON (rekursif) sebagai
   * fallback bila searchText tidak tersedia. Tidak mengubah data.
   * @param {*} obj
   * @returns {string}
   */
  function extractStringsFromRaw(obj) {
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
        var ks = Object.keys(v);
        for (var j = 0; j < ks.length; j++) { walk(v[ks[j]]); }
      }
    }
    walk(obj);
    return parts.join(' \n ');
  }

  /* ==========================================================================
   * 3. PARSING QUERY
   * ======================================================================== */

  /**
   * Parse string pencarian menjadi struktur query.
   *
   * Sintaks:
   *   - "frasa persis"    → frasa utuh (harus muncul persis sebagai substring)
   *   - D.0076 / L.01001  → kode (dideteksi otomatis via regex)
   *   - kata lain         → token (AND, substring case-insensitive)
   *
   * @param {string} input
   * @returns {{
   *   raw: string,
   *   tokens: string[],
   *   phrases: string[],
   *   codes: string[]
   * }}
   */
  function parseQuery(input) {
    var raw = String(input || '').trim();
    var tokens = [];
    var phrases = [];
    var codes = [];

    if (!raw) {
      return { raw: '', tokens: tokens, phrases: phrases, codes: codes };
    }

    /* 1. Ekstrak frasa dalam tanda kutip */
    var remainder = raw.replace(/"([^"]+)"/g, function (_m, phrase) {
      var p = normalizeText(phrase);
      if (p) { phrases.push(p); }
      return ' ';
    });

    /* 2. Ekstrak kode (huruf titik 3+ digit, opsional prefix) */
    remainder = remainder.replace(/\b([A-Za-z])\.(\d{3,})\b/g, function (m) {
      var c = m.toUpperCase();
      codes.push(c);
      return ' ';
    });

    /* 3. Sisa token */
    var rest = normalizeText(remainder);
    if (rest) {
      var parts = rest.split(/\s+/);
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].length > 0) { tokens.push(parts[i]); }
      }
    }

    return { raw: raw, tokens: tokens, phrases: phrases, codes: codes };
  }

  /* ==========================================================================
   * 4. PENCOCOKAN & SKOR
   * ======================================================================== */

  /**
   * Uji record terhadap query dan hitung skor.
   *
   * Aturan:
   *   - Jika ada `codes`   : minimal satu kode harus cocok (exact atau substring).
   *   - Jika ada `phrases` : SEMUA frasa harus muncul di searchText.
   *   - Jika ada `tokens`  : SEMUA token harus muncul sebagai substring.
   *
   * Skor (semakin tinggi semakin relevan):
   *   - Kode exact            : +800
   *   - Kode substring        : +400
   *   - Setiap frasa cocok    : +200 (+150 bila juga ada di nama)
   *   - Setiap token cocok    : +10  (+30 bila juga ada di nama)
   *   - Nama = query mentah   : +800
   *   - Nama awali query      : +400
   *   - Nama memuat query     : +200
   *
   * @param {object} record envelope record
   * @param {object} query hasil parseQuery
   * @returns {{score:number}|null}
   */
  function matchRecord(record, query) {
    if (!record || !query) { return null; }

    var hasCriteria = query.codes.length > 0 ||
                      query.tokens.length > 0 ||
                      query.phrases.length > 0;
    if (!hasCriteria) { return null; }

    var searchText = normalizeText(getSearchText(record));
    var nameLower = normalizeText(record.name);
    var codeUpper = String(record.code || '').toUpperCase();
    var fullQuery = normalizeText(query.raw);

    var score = 0;
    var matched = false;

    /* Kode */
    if (query.codes.length > 0) {
      var codeMatch = false;
      var exactCode = false;
      for (var ci = 0; ci < query.codes.length; ci++) {
        var c = query.codes[ci];
        if (codeUpper === c) { exactCode = true; codeMatch = true; break; }
        if (codeUpper.indexOf(c) !== -1) { codeMatch = true; }
      }
      if (!codeMatch) { return null; }
      score += exactCode ? 800 : 400;
      matched = true;
    }

    /* Frasa (semua harus cocok) */
    if (query.phrases.length > 0) {
      for (var pi = 0; pi < query.phrases.length; pi++) {
        if (searchText.indexOf(query.phrases[pi]) === -1) {
          return null;
        }
      }
      score += 200;
      for (var pi2 = 0; pi2 < query.phrases.length; pi2++) {
        if (nameLower && nameLower.indexOf(query.phrases[pi2]) !== -1) {
          score += 150;
          break;
        }
      }
      matched = true;
    }

    /* Token (semua harus cocok sebagai substring) */
    if (query.tokens.length > 0) {
      for (var ti = 0; ti < query.tokens.length; ti++) {
        var tok = query.tokens[ti];
        if (searchText.indexOf(tok) === -1) {
          return null;
        }
        score += 10;
        if (nameLower && nameLower.indexOf(tok) !== -1) {
          score += 30;
        }
      }
      matched = true;
    }

    if (!matched) { return null; }

    /* Boost nama */
    if (nameLower && fullQuery) {
      if (nameLower === fullQuery) { score += 800; }
      else if (nameLower.indexOf(fullQuery) === 0) { score += 400; }
      else if (nameLower.indexOf(fullQuery) !== -1) { score += 200; }
    }

    return { score: score };
  }

  /* ==========================================================================
   * 5. SNIPPET & HASIL
   * ======================================================================== */

  /**
   * Cari cuplikan kontekstual pertama dari rawRecord yang memuat salah
   * satu term query. Mengembalikan { path, text } atau null.
   * @param {object} record
   * @param {object} query
   * @returns {{path:string, text:string}|null}
   */
  function buildSnippet(record, query) {
    var raw = record && record.rawRecord ? record.rawRecord : record;
    if (!raw) { return null; }

    var terms = [];
    for (var ti = 0; ti < query.tokens.length; ti++) { terms.push(query.tokens[ti]); }
    for (var pi = 0; pi < query.phrases.length; pi++) { terms.push(query.phrases[pi]); }
    if (terms.length === 0) { return null; }

    var found = null;

    function matches(s) {
      var n = normalizeText(s);
      for (var i = 0; i < terms.length; i++) {
        if (n.indexOf(terms[i]) !== -1) { return true; }
      }
      return false;
    }

    function walk(obj, path) {
      if (found) { return; }
      if (obj === null || obj === undefined) { return; }
      var t = typeof obj;
      if (t === 'string') {
        if (obj.length > 0 && matches(obj)) {
          found = { path: path, text: obj };
        }
        return;
      }
      if (t !== 'object') { return; }
      if (Array.isArray(obj)) {
        for (var i = 0; i < obj.length && !found; i++) {
          walk(obj[i], path + '[' + i + ']');
        }
        return;
      }
      var ks = Object.keys(obj);
      for (var k = 0; k < ks.length && !found; k++) {
        walk(obj[ks[k]], path ? path + '.' + ks[k] : ks[k]);
      }
    }

    walk(raw, '');
    if (!found) { return null; }

    var displayPath = found.path.replace(/\[\d+\]/g, '');
    var text = found.text;
    var maxLen = CONFIG.SNIPPET_MAX_LEN;

    if (text.length > maxLen) {
      var norm = normalizeText(text);
      var firstIdx = -1;
      for (var j = 0; j < terms.length; j++) {
        var idx = norm.indexOf(terms[j]);
        if (idx !== -1 && (firstIdx === -1 || idx < firstIdx)) {
          firstIdx = idx;
        }
      }
      if (firstIdx > CONFIG.SNIPPET_LEAD) {
        var start = firstIdx - CONFIG.SNIPPET_LEAD;
        text = '…' + text.slice(start, start + maxLen) + '…';
      } else {
        text = text.slice(0, maxLen) + '…';
      }
    }

    return { path: displayPath, text: text };
  }

  /**
   * Bangun objek hasil terpadu untuk satu record yang cocok.
   * @param {object} record
   * @param {object} query
   * @param {{score:number}} match
   * @returns {object}
   */
  function buildResult(record, query, match) {
    return {
      recordId: record.recordId,
      category: record.category,
      code: record.code || '',
      name: record.name || '',
      score: match.score,
      snippet: buildSnippet(record, query),
      importedAt: record.importedAt || ''
    };
  }

  /**
   * Urutkan hasil in-place.
   * @param {Array<object>} arr
   * @param {string} sort
   */
  function sortResults(arr, sort) {
    if (sort === 'code') {
      arr.sort(function (a, b) {
        return String(a.code || '').localeCompare(String(b.code || ''));
      });
    } else if (sort === 'name') {
      arr.sort(function (a, b) {
        return String(a.name || '').localeCompare(String(b.name || ''));
      });
    } else if (sort === 'category') {
      arr.sort(function (a, b) {
        var c = String(a.category || '').localeCompare(String(b.category || ''));
        if (c !== 0) { return c; }
        return String(a.code || '').localeCompare(String(b.code || ''));
      });
    } else {
      /* relevance */
      arr.sort(function (a, b) {
        if (b.score !== a.score) { return b.score - a.score; }
        return String(a.code || '').localeCompare(String(b.code || ''));
      });
    }
  }

  /* ==========================================================================
   * 6. SEARCH RECORDS (CORE)
   * ======================================================================== */

  /**
   * Jalankan pencarian terhadap IndexedDB.
   *
   * @param {string} queryStr
   * @param {{
   *   category?: ''|'SDKI'|'SLKI'|'SIKI',
   *   sort?: 'relevance'|'code'|'name'|'category',
   *   page?: number,
   *   pageSize?: number,
   *   maxResults?: number
   * }} [options]
   * @returns {Promise<{
   *   superseded?: boolean,
   *   query: object,
   *   results: Array<object>,
   *   total: number,
   *   page: number,
   *   pageSize: number,
   *   totalPages: number,
   *   sort: string,
   *   categories: string[]
   * }>}
   */
  function searchRecords(queryStr, options) {
    options = options || {};
    var query = parseQuery(queryStr);
    var runId = ++state.currentRunId;

    var pageSize = (typeof options.pageSize === 'number' && options.pageSize > 0)
      ? options.pageSize
      : CONFIG.PAGE_SIZE;
    var sort = options.sort || 'relevance';
    var page = (typeof options.page === 'number' && options.page > 0) ? options.page : 1;
    var maxResults = (typeof options.maxResults === 'number' && options.maxResults > 0)
      ? options.maxResults
      : CONFIG.MAX_RESULTS;

    var categories;
    if (options.category && Schema.isValidCategory(options.category)) {
      categories = [String(options.category).toUpperCase()];
    } else {
      categories = ['SDKI', 'SLKI', 'SIKI'];
    }

    if (!query.raw) {
      return Promise.resolve({
        query: query,
        results: [],
        total: 0,
        page: 1,
        pageSize: pageSize,
        totalPages: 0,
        sort: sort,
        categories: categories
      });
    }

    var collected = [];
    var stopped = false;

    function shouldStop() {
      return stopped || runId !== state.currentRunId || collected.length >= maxResults;
    }

    function scanCategory(category) {
      var storeName;
      try {
        storeName = Schema.getStoreForCategory(category);
      } catch (err) {
        return Promise.resolve();
      }

      return Database.runReadTransaction(storeName, function (tx) {
        return new Promise(function (resolve, reject) {
          var store = tx.objectStore(storeName);
          var req = store.openCursor();
          req.onsuccess = function () {
            if (shouldStop()) { resolve(); return; }
            var cursor = req.result;
            if (!cursor) { resolve(); return; }
            var record = cursor.value;
            var m;
            try {
              m = matchRecord(record, query);
            } catch (_e) {
              m = null;
            }
            if (m) {
              collected.push(buildResult(record, query, m));
            }
            try { cursor.continue(); }
            catch (_err) { resolve(); }
          };
          req.onerror = function () {
            reject(Database.toDatabaseError(req.error, 'Pemindaian pencarian gagal.'));
          };
        });
      });
    }

    var chain = Promise.resolve();
    categories.forEach(function (cat) {
      chain = chain.then(function () {
        if (shouldStop()) { return; }
        return scanCategory(cat);
      });
    });

    return chain.then(function () {
      if (runId !== state.currentRunId) {
        return { superseded: true, query: query };
      }

      sortResults(collected, sort);

      var total = collected.length;
      var totalPages = total > 0 ? Math.ceil(total / pageSize) : 0;
      if (page > totalPages && totalPages > 0) { page = totalPages; }
      var start = (page - 1) * pageSize;
      var pageResults = collected.slice(start, start + pageSize);

      return {
        query: query,
        results: pageResults,
        total: total,
        page: page,
        pageSize: pageSize,
        totalPages: totalPages,
        sort: sort,
        categories: categories
      };
    });
  }

  /* ==========================================================================
   * 7. HIGHLIGHT (DOM-BASED, AMAN)
   * ======================================================================== */

  /**
   * Tulis ke elemen dengan highlight pada term query.
   * Menggunakan DOM API (textContent + <mark>) agar aman dari XSS.
   *
   * @param {HTMLElement} el
   * @param {string} text
   * @param {object} query
   */
  function highlightInto(el, text, query) {
    if (!el) { return; }
    el.textContent = '';
    if (text === null || text === undefined) { return; }
    var str = String(text);

    if (!query) { el.textContent = str; return; }

    var terms = [];
    for (var ti = 0; ti < query.tokens.length; ti++) {
      if (query.tokens[ti]) { terms.push(query.tokens[ti].toLowerCase()); }
    }
    for (var pi = 0; pi < query.phrases.length; pi++) {
      if (query.phrases[pi]) { terms.push(query.phrases[pi].toLowerCase()); }
    }
    for (var ci = 0; ci < query.codes.length; ci++) {
      if (query.codes[ci]) { terms.push(query.codes[ci].toLowerCase()); }
    }
    if (terms.length === 0) { el.textContent = str; return; }

    var lower = str.toLowerCase();
    var ranges = [];
    for (var t = 0; t < terms.length; t++) {
      var term = terms[t];
      if (!term) { continue; }
      var idx = 0;
      while (idx <= lower.length - term.length) {
        var pos = lower.indexOf(term, idx);
        if (pos === -1) { break; }
        ranges.push([pos, pos + term.length]);
        idx = pos + term.length;
      }
    }

    if (ranges.length === 0) { el.textContent = str; return; }

    ranges.sort(function (a, b) { return a[0] - b[0]; });
    var merged = [];
    for (var i = 0; i < ranges.length; i++) {
      var r = ranges[i];
      if (merged.length === 0) { merged.push([r[0], r[1]]); continue; }
      var last = merged[merged.length - 1];
      if (r[0] <= last[1]) {
        last[1] = Math.max(last[1], r[1]);
      } else {
        merged.push([r[0], r[1]]);
      }
    }

    var cursor = 0;
    for (var m = 0; m < merged.length; m++) {
      var s = merged[m][0];
      var e = merged[m][1];
      if (s > cursor) {
        el.appendChild(document.createTextNode(str.slice(cursor, s)));
      }
      var mark = document.createElement('mark');
      mark.textContent = str.slice(s, e);
      el.appendChild(mark);
      cursor = e;
    }
    if (cursor < str.length) {
      el.appendChild(document.createTextNode(str.slice(cursor)));
    }
  }

  /* ==========================================================================
   * 8. RENDER UI
   * ======================================================================== */

  function clearEl(el) {
    if (!el) { return; }
    while (el.firstChild) { el.removeChild(el.firstChild); }
  }

  function renderEmpty(container, title, desc) {
    clearEl(container);
    var card = document.createElement('div');
    card.style.textAlign = 'center';
    card.style.padding = '40px 20px';

    var h = document.createElement('p');
    h.style.margin = '0 0 8px';
    h.style.fontSize = '16px';
    h.style.fontWeight = '600';
    h.style.color = '#172B4D';
    h.textContent = title;
    card.appendChild(h);

    var d = document.createElement('p');
    d.style.margin = '0';
    d.style.fontSize = '14px';
    d.style.color = '#64748B';
    d.textContent = desc;
    card.appendChild(d);

    container.appendChild(card);
  }

  function renderLoading(container) {
    clearEl(container);
    var card = document.createElement('div');
    card.style.padding = '28px';
    card.style.textAlign = 'center';
    card.style.color = '#64748B';
    card.style.fontSize = '14px';
    card.textContent = 'Mencari…';
    container.appendChild(card);
  }

  function renderError(container, msg) {
    clearEl(container);
    var card = document.createElement('div');
    card.style.padding = '18px 20px';
    card.style.borderRadius = '10px';
    card.style.background = '#FEF2F2';
    card.style.border = '1px solid #FECACA';
    card.style.color = '#991B1B';
    card.style.fontSize = '14px';
    card.textContent = 'Pencarian gagal: ' + msg;
    container.appendChild(card);
  }

  /**
   * Kartu hasil per record.
   * @param {object} r
   * @param {object} query
   * @param {string} sort
   * @returns {HTMLElement}
   */
  function renderResultCard(r, query, sort) {
    var card = document.createElement('div');
    card.className = 'search-result-card';
    card.setAttribute('role', 'listitem');
    card.style.padding = '12px 14px';
    card.style.borderRadius = '10px';
    card.style.border = '1px solid #DBE5F0';
    card.style.background = '#FFFFFF';
    card.style.cursor = 'pointer';
    card.style.transition = 'background 0.15s ease, border-color 0.15s ease';

    card.addEventListener('mouseenter', function () {
      card.style.background = '#F3F7FC';
      card.style.borderColor = '#2685C7';
    });
    card.addEventListener('mouseleave', function () {
      card.style.background = '#FFFFFF';
      card.style.borderColor = '#DBE5F0';
    });

    card.addEventListener('click', function () {
      var sourceId = String(r.recordId || '').split('::')[1] || '';
      document.dispatchEvent(new CustomEvent('threeS:record-open', {
        detail: {
          recordId: r.recordId,
          category: r.category,
          sourceId: sourceId
        }
      }));
      /* Hash navigasi untuk bookmarkability; routing detail ditangani tahap berikut. */
      if (r.category && sourceId) {
        try {
          window.location.hash = 'detail/' + encodeURIComponent(r.category) +
                                 '/' + encodeURIComponent(sourceId);
        } catch (_ignored) { /* noop */ }
      }
    });

    /* Baris atas: badge kategori + kode */
    var top = document.createElement('div');
    top.style.display = 'flex';
    top.style.alignItems = 'center';
    top.style.gap = '8px';
    top.style.marginBottom = '4px';

    var badge = document.createElement('span');
    badge.textContent = r.category || '?';
    badge.style.fontSize = '11px';
    badge.style.fontWeight = '700';
    badge.style.padding = '2px 8px';
    badge.style.borderRadius = '4px';
    badge.style.color = '#FFFFFF';
    badge.style.letterSpacing = '0.4px';
    if (r.category === 'SDKI') { badge.style.background = '#123C69'; }
    else if (r.category === 'SLKI') { badge.style.background = '#1B5A8E'; }
    else { badge.style.background = '#2685C7'; }
    top.appendChild(badge);

    if (r.code) {
      var codeEl = document.createElement('span');
      codeEl.style.fontSize = '12px';
      codeEl.style.color = '#64748B';
      codeEl.style.fontFamily = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace';
      highlightInto(codeEl, r.code, query);
      top.appendChild(codeEl);
    }

    if (r.score >= 800 && sort === 'relevance') {
      var rankBadge = document.createElement('span');
      rankBadge.textContent = '★';
      rankBadge.title = 'Relevansi tinggi';
      rankBadge.style.marginLeft = 'auto';
      rankBadge.style.color = '#F59E0B';
      rankBadge.style.fontSize = '13px';
      top.appendChild(rankBadge);
    }

    card.appendChild(top);

    /* Judul */
    var title = document.createElement('h4');
    title.style.margin = '0 0 6px';
    title.style.fontSize = '15px';
    title.style.fontWeight = '600';
    title.style.color = '#172B4D';
    title.style.lineHeight = '1.35';
    highlightInto(title, r.name || '(Tanpa nama)', query);
    card.appendChild(title);

    /* Cuplikan */
    if (r.snippet && r.snippet.text) {
      var snippet = document.createElement('p');
      snippet.style.margin = '0';
      snippet.style.fontSize = '13px';
      snippet.style.color = '#172B4D';
      snippet.style.lineHeight = '1.5';

      if (r.snippet.path) {
        var pathLabel = document.createElement('span');
        pathLabel.style.fontSize = '11px';
        pathLabel.style.color = '#64748B';
        pathLabel.style.textTransform = 'uppercase';
        pathLabel.style.fontWeight = '600';
        pathLabel.style.letterSpacing = '0.3px';
        pathLabel.style.marginRight = '6px';
        pathLabel.textContent = '[' + r.snippet.path + '] ';
        snippet.appendChild(pathLabel);
      }

      highlightInto(snippet, r.snippet.text, query);
      card.appendChild(snippet);
    }

    return card;
  }

  /**
   * Kontrol pagination.
   * @param {HTMLElement} container
   * @param {object} result
   * @param {HTMLElement} pageEl
   * @param {Function} goToPage  menerima nomor halaman
   * @returns {HTMLElement}
   */
  function renderPagination(container, result, pageEl, goToPage) {
    var wrap = document.createElement('div');
    wrap.style.display = 'flex';
    wrap.style.flexWrap = 'wrap';
    wrap.style.justifyContent = 'center';
    wrap.style.alignItems = 'center';
    wrap.style.gap = '6px';
    wrap.style.marginTop = '16px';
    wrap.style.paddingTop = '12px';
    wrap.style.borderTop = '1px solid #DBE5F0';

    function makeBtn(label, disabled, onClick) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.disabled = !!disabled;
      b.style.padding = '6px 12px';
      b.style.border = '1px solid #DBE5F0';
      b.style.borderRadius = '6px';
      b.style.fontSize = '13px';
      b.style.fontWeight = '500';
      b.style.cursor = disabled ? 'not-allowed' : 'pointer';
      b.style.background = disabled ? '#F3F7FC' : '#FFFFFF';
      b.style.color = disabled ? '#94A3B8' : '#172B4D';
      if (!disabled) {
        b.addEventListener('click', onClick);
      }
      return b;
    }

    wrap.appendChild(makeBtn('«', result.page <= 1, function () { goToPage(1); }));
    wrap.appendChild(makeBtn('‹', result.page <= 1, function () { goToPage(result.page - 1); }));

    var info = document.createElement('span');
    info.textContent = 'Halaman ' + result.page + ' dari ' + result.totalPages;
    info.style.padding = '6px 10px';
    info.style.fontSize = '13px';
    info.style.color = '#64748B';
    wrap.appendChild(info);

    wrap.appendChild(makeBtn('›', result.page >= result.totalPages, function () { goToPage(result.page + 1); }));
    wrap.appendChild(makeBtn('»', result.page >= result.totalPages, function () { goToPage(result.totalPages); }));

    return wrap;
  }

  /**
   * Render hasil pencarian lengkap ke container.
   * @param {HTMLElement} container
   * @param {object} result
   * @param {HTMLElement} pageEl
   * @param {Function} rerun  (queryStr, opts) => Promise<result>
   */
  function renderResults(container, result, pageEl, rerun) {
    clearEl(container);

    if (!result || result.total === 0) {
      renderEmpty(
        container,
        'Tidak ada hasil',
        'Tidak ditemukan record yang cocok dengan "' + (result && result.query ? result.query.raw : '') + '".'
      );
      return;
    }

    /* Header hasil: jumlah + sort */
    var header = document.createElement('div');
    header.style.display = 'flex';
    header.style.flexWrap = 'wrap';
    header.style.gap = '8px';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'center';
    header.style.padding = '4px 0 12px';
    header.style.borderBottom = '1px solid #DBE5F0';

    var countEl = document.createElement('span');
    countEl.style.color = '#64748B';
    countEl.style.fontSize = '14px';
    countEl.textContent = result.total + ' hasil' +
      (result.totalPages > 1 ? ' · halaman ' + result.page + ' dari ' + result.totalPages : '');
    header.appendChild(countEl);

    var sortWrap = document.createElement('label');
    sortWrap.style.display = 'flex';
    sortWrap.style.alignItems = 'center';
    sortWrap.style.gap = '6px';
    sortWrap.style.fontSize = '13px';
    sortWrap.style.color = '#64748B';

    var sortLabel = document.createElement('span');
    sortLabel.textContent = 'Urutkan:';
    sortWrap.appendChild(sortLabel);

    var select = document.createElement('select');
    select.className = 'filter-select';
    select.style.padding = '5px 8px';
    select.style.fontSize = '13px';
    var sortOptions = [
      ['relevance', 'Relevansi'],
      ['code', 'Kode A-Z'],
      ['name', 'Nama A-Z'],
      ['category', 'Kategori']
    ];
    for (var i = 0; i < sortOptions.length; i++) {
      var opt = document.createElement('option');
      opt.value = sortOptions[i][0];
      opt.textContent = sortOptions[i][1];
      if (sortOptions[i][0] === result.sort) { opt.selected = true; }
      select.appendChild(opt);
    }
    select.addEventListener('change', function () {
      state.currentSort = select.value;
      rerun(result.query.raw, {
        category: result.categories.length === 1 ? result.categories[0] : '',
        page: 1,
        sort: state.currentSort
      }).then(function (r2) {
        if (r2 && !r2.superseded) { renderResults(container, r2, pageEl, rerun); }
      });
    });
    sortWrap.appendChild(select);
    header.appendChild(sortWrap);

    container.appendChild(header);

    /* Daftar hasil */
    var list = document.createElement('div');
    list.setAttribute('role', 'list');
    list.style.display = 'flex';
    list.style.flexDirection = 'column';
    list.style.gap = '8px';
    list.style.marginTop = '12px';

    for (var k = 0; k < result.results.length; k++) {
      list.appendChild(renderResultCard(result.results[k], result.query, result.sort));
    }
    container.appendChild(list);

    /* Pagination */
    if (result.totalPages > 1) {
      var goToPage = function (p) {
        rerun(result.query.raw, {
          category: result.categories.length === 1 ? result.categories[0] : '',
          page: p,
          sort: state.currentSort
        }).then(function (r3) {
          if (r3 && !r3.superseded) { renderResults(container, r3, pageEl, rerun); }
        });
      };
      container.appendChild(renderPagination(container, result, pageEl, goToPage));
    }
  }

  /* ==========================================================================
   * 9. UI INIT
   * ======================================================================== */

  /**
   * Pasang mesin pencarian ke halaman `#page-search` yang sudah ada.
   * Melepas atribut `data-coming-soon`, menyiapkan container hasil,
   * dan menyambungkan live search + filter tab.
   *
   * @param {{ pageSelector?: string }} [options]
   * @returns {null|{ focus: Function, setQuery: Function, search: Function }}
   */
  function init(options) {
    options = options || {};
    var pageSelector = options.pageSelector || '#page-search';
    var page = document.querySelector(pageSelector) ||
               document.querySelector('[data-page-section="search"]');

    if (!page) {
      /* DOM belum siap — coba lagi setelah DOMContentLoaded. */
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { init(options); }, { once: true });
      } else {
        console.warn('[search.js] Halaman pencarian tidak ditemukan; init() dilewati.');
      }
      return null;
    }

    var input = page.querySelector('input[type="search"]') ||
                page.querySelector('.search-input');
    if (!input) {
      console.warn('[search.js] Input pencarian tidak ditemukan; init() dilewati.');
      return null;
    }

    input.removeAttribute('data-coming-soon');

    var tabs = page.querySelectorAll('.filter-tab');
    for (var i = 0; i < tabs.length; i++) {
      tabs[i].removeAttribute('data-coming-soon');
    }

    /* Container hasil: pakai yang ada atau buat baru. */
    var container = page.querySelector('[data-search-results]');
    if (!container) {
      container = document.createElement('div');
      container.setAttribute('data-search-results', '');
      container.style.marginTop = '12px';

      /* Sembunyikan empty state card lama agar tidak duplikatif. */
      var cards = page.querySelectorAll('.card');
      for (var c = 0; c < cards.length; c++) {
        if (cards[c].classList.contains('search-panel')) { continue; }
        if (cards[c].querySelector('.empty-state')) {
          cards[c].hidden = true;
          cards[c].setAttribute('data-search-original-empty', '');
        }
      }
      page.appendChild(container);
    }

    var currentCategory = '';
    var debounceTimer = null;

    function setActiveTab(cat) {
      currentCategory = cat;
      for (var t = 0; t < tabs.length; t++) {
        var label = (tabs[t].textContent || '').trim().toUpperCase();
        var isActive =
          (cat === '' && label === 'SEMUA') ||
          (cat !== '' && label === cat);
        tabs[t].classList.toggle('active', isActive);
        tabs[t].setAttribute('aria-selected', isActive ? 'true' : 'false');
      }
    }

    function rerun(queryStr, opts) {
      var o = opts || {};
      var cat = (o.category !== undefined) ? o.category : currentCategory;
      return searchRecords(queryStr, {
        category: cat,
        sort: o.sort || state.currentSort,
        page: o.page || 1
      });
    }

    function runUI(queryStr) {
      if (!queryStr || !queryStr.trim()) {
        renderEmpty(
          container,
          'Mulai pencarian',
          'Ketik kata kunci untuk mencari di seluruh database. Gunakan tanda kutip untuk frasa persis dan format kode seperti D.0076 untuk pencarian kode.'
        );
        return;
      }
      renderLoading(container);
      var runId = state.currentRunId; /* snapshot untuk cegah race */
      rerun(queryStr, { page: 1 }).then(function (result) {
        if (!result || result.superseded) { return; }
        if (state.currentRunId !== runId + 1 && state.currentRunId !== runId) {
          /* Jika runId berubah lagi, hasil ini mungkin sudah basi; tetap render
             karena searchRecords sendiri sudah memberi flag superseded. */
        }
        renderResults(container, result, page, rerun);
      }).catch(function (err) {
        renderError(container, err && err.message ? err.message : String(err));
      });
    }

    function triggerSearchImmediate() {
      if (debounceTimer) { clearTimeout(debounceTimer); debounceTimer = null; }
      runUI(input.value);
    }

    function triggerSearchDebounced() {
      if (debounceTimer) { clearTimeout(debounceTimer); }
      debounceTimer = setTimeout(function () {
        debounceTimer = null;
        runUI(input.value);
      }, CONFIG.DEBOUNCE_MS);
    }

    input.addEventListener('input', triggerSearchDebounced);
    input.addEventListener('keydown', function (ev) {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        triggerSearchImmediate();
      }
    });

    for (var t2 = 0; t2 < tabs.length; t2++) {
      (function (tabEl) {
        tabEl.addEventListener('click', function (ev) {
          ev.preventDefault();
          var label = (tabEl.textContent || '').trim().toUpperCase();
          if (label === 'SEMUA') { setActiveTab(''); }
          else if (label === 'SDKI' || label === 'SLKI' || label === 'SIKI') { setActiveTab(label); }
          else { setActiveTab(''); }
          triggerSearchImmediate();
        });
      })(tabs[t2]);
    }

    /* Fokus ke input saat halaman pencarian aktif (via hash atau navigasi). */
    function focusIfSearchPage() {
      var hash = (window.location.hash || '').replace('#', '');
      if (hash === 'search') {
        setTimeout(function () {
          try { input.focus(); } catch (_e) { /* noop */ }
        }, 80);
      }
    }
    window.addEventListener('hashchange', focusIfSearchPage);
    focusIfSearchPage();

    /* Render empty state awal agar tidak kosong. */
    if (!input.value) {
      renderEmpty(
        container,
        'Mulai pencarian',
        'Ketik kata kunci untuk mencari di seluruh database. Gunakan tanda kutip untuk frasa persis dan format kode seperti D.0076 untuk pencarian kode.'
      );
    } else {
      runUI(input.value);
    }

    state.bound = true;
    state.boundPageEl = page;

    return {
      focus: function () { try { input.focus(); } catch (_e) { /* noop */ } },
      setQuery: function (q) { input.value = String(q || ''); triggerSearchImmediate(); },
      search: function (q, opts) { return searchRecords(q, opts); },
      rerun: function () { triggerSearchImmediate(); }
    };
  }

  /* ==========================================================================
   * 10. EKSPOR
   * ======================================================================== */

  global.ThreeS = global.ThreeS || {};
  global.ThreeS.Search = {
    /* Konfigurasi */
    CONFIG: CONFIG,

    /* API utama */
    init: init,
    searchRecords: searchRecords,

    /* Utilitas */
    parseQuery: parseQuery,
    matchRecord: matchRecord,
    buildSnippet: buildSnippet,
    highlightInto: highlightInto,
    normalizeText: normalizeText,
    getSearchText: getSearchText,

    /* State (read-only untuk diagnosa) */
    getState: function () {
      return {
        currentRunId: state.currentRunId,
        currentSort: state.currentSort,
        bound: state.bound
      };
    }
  };

})(typeof window !== 'undefined' ? window : this);