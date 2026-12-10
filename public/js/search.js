/* ============================================================================
 * 3S NURSING REFERENCE — search.js
 * ----------------------------------------------------------------------------
 * Mesin pencarian global lintas SDKI, SLKI, dan SIKI.
 * Ekspor via window.ThreeS.Search.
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

  function normalizeText(s) {
    if (s === null || s === undefined) { return ''; }
    return String(s).toLowerCase().replace(/\s+/g, ' ').trim();
  }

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

  function getSearchText(record) {
    if (record && typeof record.searchText === 'string' && record.searchText.length > 0) {
      return record.searchText;
    }
    return extractStringsFromRaw(record && record.rawRecord ? record.rawRecord : record);
  }

  function parseQuery(input) {
    var raw = String(input || '').trim();
    var tokens = [];
    var phrases = [];
    var codes = [];

    if (!raw) {
      return { raw: '', tokens: tokens, phrases: phrases, codes: codes };
    }

    var remainder = raw.replace(/"([^"]+)"/g, function (_m, phrase) {
      var p = normalizeText(phrase);
      if (p) { phrases.push(p); }
      return ' ';
    });

    remainder = remainder.replace(/\b([A-Za-z])\.(\d{3,})\b/g, function (m) {
      var c = m.toUpperCase();
      codes.push(c);
      return ' ';
    });

    var rest = normalizeText(remainder);
    if (rest) {
      var parts = rest.split(/\s+/);
      for (var i = 0; i < parts.length; i++) {
        if (parts[i].length > 0) { tokens.push(parts[i]); }
      }
    }

    return { raw: raw, tokens: tokens, phrases: phrases, codes: codes };
  }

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

    if (nameLower && fullQuery) {
      if (nameLower === fullQuery) { score += 800; }
      else if (nameLower.indexOf(fullQuery) === 0) { score += 400; }
      else if (nameLower.indexOf(fullQuery) !== -1) { score += 200; }
    }

    return { score: score };
  }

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
      arr.sort(function (a, b) {
        if (b.score !== a.score) { return b.score - a.score; }
        return String(a.code || '').localeCompare(String(b.code || ''));
      });
    }
  }

  function searchRecords(queryStr, options) {
    options = options || {};
    var query = parseQuery(queryStr);
    var runId = ++state.currentRunId;

    var pageSize = (typeof options.pageSize === 'number' && options.pageSize > 0)
      ? options.pageSize : CONFIG.PAGE_SIZE;
    var sort = options.sort || 'relevance';
    var page = (typeof options.page === 'number' && options.page > 0) ? options.page : 1;
    var maxResults = (typeof options.maxResults === 'number' && options.maxResults > 0)
      ? options.maxResults : CONFIG.MAX_RESULTS;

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

    function shouldStop() {
      return runId !== state.currentRunId || collected.length >= maxResults;
    }

    function scanCategory(category) {
      var storeName;
      try {
        storeName = Schema.getStoreForCategory(category);
      } catch (_err) {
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
            try { m = matchRecord(record, query); }
            catch (_e) { m = null; }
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

  function clearEl(el) {
    if (!el) { return; }
    while (el.firstChild) { el.removeChild(el.firstChild); }
  }

  function renderEmpty(container, title, desc) {
    clearEl(container);
    var card = document.createElement('div');
    card.className = 'empty-state';
    var h = document.createElement('h3');
    h.textContent = title;
    card.appendChild(h);
    var d = document.createElement('p');
    d.textContent = desc;
    card.appendChild(d);
    container.appendChild(card);
  }

  function renderLoading(container) {
    clearEl(container);
    var p = document.createElement('p');
    p.className = 'muted-text';
    p.style.textAlign = 'center';
    p.style.padding = '24px';
    p.textContent = 'Mencari di database lokal…';
    container.appendChild(p);
  }

  function renderError(container, msg) {
    clearEl(container);
    var card = document.createElement('div');
    card.className = 'status-banner is-error';
    card.textContent = 'Pencarian gagal: ' + msg;
    container.appendChild(card);
  }

  function renderResultCard(r, query) {
    var card = document.createElement('article');
    card.className = 'record-card';
    card.setAttribute('role', 'listitem');

    var top = document.createElement('div');
    top.className = 'record-card-top';

    var meta = document.createElement('div');
    meta.className = 'record-meta-line';

    var catLabel = document.createElement('strong');
    catLabel.textContent = r.category || '?';
    meta.appendChild(catLabel);

    if (r.code) {
      var sep = document.createElement('span');
      sep.setAttribute('aria-hidden', 'true');
      sep.textContent = '·';
      meta.appendChild(sep);

      var codeEl = document.createElement('span');
      codeEl.className = 'record-code';
      highlightInto(codeEl, r.code, query);
      meta.appendChild(codeEl);
    }

    top.appendChild(meta);
    card.appendChild(top);

    var titleBtn = document.createElement('button');
    titleBtn.type = 'button';
    titleBtn.className = 'record-title-btn';
    highlightInto(titleBtn, r.name || '(Tanpa nama)', query);
    titleBtn.addEventListener('click', function () {
      var sourceId = String(r.recordId || '').split('::')[1] || '';
      document.dispatchEvent(new CustomEvent('threeS:record-open', {
        detail: {
          recordId: r.recordId,
          category: r.category,
          sourceId: sourceId
        }
      }));
      if (r.category && sourceId) {
        try {
          window.location.hash = 'detail/' + encodeURIComponent(r.category) +
                                 '/' + encodeURIComponent(sourceId);
        } catch (_ignored) { /* noop */ }
      }
    });
    card.appendChild(titleBtn);

    if (r.snippet && r.snippet.text) {
      var snippet = document.createElement('p');
      snippet.className = 'record-excerpt';
      if (r.snippet.path) {
        var pathLabel = document.createElement('span');
        pathLabel.style.fontWeight = '600';
        pathLabel.style.marginRight = '6px';
        pathLabel.textContent = '[' + r.snippet.path + ']';
        snippet.appendChild(pathLabel);
      }
      var snippetBody = document.createElement('span');
      highlightInto(snippetBody, r.snippet.text, query);
      snippet.appendChild(snippetBody);
      card.appendChild(snippet);
    }

    return card;
  }

  function renderPagination(result, goToPage) {
    var wrap = document.createElement('div');
    wrap.className = 'btn-group-wrap';
    wrap.style.justifyContent = 'center';
    wrap.style.marginTop = '16px';
    wrap.style.paddingTop = '12px';
    wrap.style.borderTop = '1px solid var(--border-color)';

    function makeBtn(label, disabled, onClick) {
      var b = document.createElement('button');
      b.type = 'button';
      b.className = 'btn btn-secondary btn-sm';
      b.textContent = label;
      b.disabled = !!disabled;
      if (!disabled) { b.addEventListener('click', onClick); }
      return b;
    }

    wrap.appendChild(makeBtn('«', result.page <= 1, function () { goToPage(1); }));
    wrap.appendChild(makeBtn('‹', result.page <= 1, function () { goToPage(result.page - 1); }));

    var info = document.createElement('span');
    info.className = 'muted-text tabular-nums';
    info.style.padding = '6px 10px';
    info.textContent = 'Halaman ' + result.page + ' dari ' + result.totalPages;
    wrap.appendChild(info);

    wrap.appendChild(makeBtn('›', result.page >= result.totalPages, function () { goToPage(result.page + 1); }));
    wrap.appendChild(makeBtn('»', result.page >= result.totalPages, function () { goToPage(result.totalPages); }));

    return wrap;
  }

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

    var header = document.createElement('div');
    header.style.display = 'flex';
    header.style.flexWrap = 'wrap';
    header.style.gap = '8px';
    header.style.justifyContent = 'space-between';
    header.style.alignItems = 'center';
    header.style.paddingBottom = '12px';
    header.style.borderBottom = '1px solid var(--border-color)';

    var countEl = document.createElement('span');
    countEl.className = 'muted-text tabular-nums';
    countEl.textContent = result.total + ' hasil' +
      (result.totalPages > 1 ? ' · halaman ' + result.page + ' dari ' + result.totalPages : '');
    header.appendChild(countEl);

    var sortWrap = document.createElement('label');
    sortWrap.style.display = 'flex';
    sortWrap.style.alignItems = 'center';
    sortWrap.style.gap = '6px';
    sortWrap.className = 'muted-text';

    var sortLabel = document.createElement('span');
    sortLabel.textContent = 'Urutkan:';
    sortWrap.appendChild(sortLabel);

    var select = document.createElement('select');
    select.className = 'filter-select';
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

    var list = document.createElement('div');
    list.setAttribute('role', 'list');
    list.className = 'rv-list';
    list.style.marginTop = '12px';

    for (var k = 0; k < result.results.length; k++) {
      list.appendChild(renderResultCard(result.results[k], result.query));
    }
    container.appendChild(list);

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
      container.appendChild(renderPagination(result, goToPage));
    }
  }

  function init(options) {
    options = options || {};
    var pageSelector = options.pageSelector || '#page-search';
    var page = document.querySelector(pageSelector) || document.querySelector('[data-page-section="search"]');

    if (!page) {
      if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', function () { init(options); }, { once: true });
      }
      return null;
    }

    var input = page.querySelector('input[type="search"]') || page.querySelector('.search-input');
    if (!input) { return null; }

    var tabs = page.querySelectorAll('.filter-tab');
    var container = page.querySelector('[data-search-results]');
    if (!container) {
      container = document.createElement('div');
      container.setAttribute('data-search-results', '');
      page.appendChild(container);
    }

    var currentCategory = '';
    var debounceTimer = null;

    function setActiveTab(cat) {
      currentCategory = cat;
      for (var t = 0; t < tabs.length; t++) {
        var label = (tabs[t].textContent || '').trim().toUpperCase();
        var isActive = (cat === '' && label === 'SEMUA') || (cat !== '' && label === cat);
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
          'Mulai pencarian global',
          'Ketik kata kunci untuk mencari di seluruh database SDKI, SLKI, dan SIKI. Gunakan tanda kutip untuk frasa persis dan format kode seperti D.0076.'
        );
        return;
      }
      renderLoading(container);
      rerun(queryStr, { page: 1 }).then(function (result) {
        if (!result || result.superseded) { return; }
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

    document.addEventListener('threeS:db-changed', function () {
      if (input.value && input.value.trim()) {
        triggerSearchImmediate();
      }
    });

    if (!input.value) {
      renderEmpty(
        container,
        'Mulai pencarian global',
        'Ketik kata kunci untuk mencari di seluruh database SDKI, SLKI, dan SIKI. Gunakan tanda kutip untuk frasa persis dan format kode seperti D.0076.'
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

  global.ThreeS = global.ThreeS || {};
  global.ThreeS.Search = {
    CONFIG: CONFIG,
    init: init,
    searchRecords: searchRecords,
    parseQuery: parseQuery,
    matchRecord: matchRecord,
    buildSnippet: buildSnippet,
    highlightInto: highlightInto,
    normalizeText: normalizeText,
    getSearchText: getSearchText,
    getState: function () {
      return {
        currentRunId: state.currentRunId,
        currentSort: state.currentSort,
        bound: state.bound
      };
    }
  };

})(typeof window !== 'undefined' ? window : this);
