/* ============================================================================
 * 3S NURSING REFERENCE — record-view.js
 * ----------------------------------------------------------------------------
 * Mesin tampilan daftar & detail untuk kategori SDKI, SLKI, dan SIKI.
 * Menjamin Zero-Mutation atas data sumber: seluruh teks, urutan, angka,
 * dan properti tambahan dirender persis menggunakan DOM API aman (textContent).
 *
 * Ketergantungan:
 *   - js/utils.js     -> ThreeS.Utils
 *   - js/notifications.js -> ThreeS.Notifications
 *   - js/schema.js    -> ThreeS.Schema
 *   - js/database.js  -> ThreeS.Database
 *
 * Ekspor via window.ThreeS.RecordView.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};
  var Utils = ThreeS.Utils;
  var Notifications = ThreeS.Notifications;
  var Schema = ThreeS.Schema;
  var Database = ThreeS.Database;

  if (!Schema || !Database || !Utils) {
    throw new Error('[record-view.js] Dependensi utils.js, schema.js, atau database.js belum dimuat.');
  }

  var CATEGORY_LABELS = {
    SDKI: 'Diagnosis Keperawatan (SDKI)',
    SLKI: 'Luaran Keperawatan (SLKI)',
    SIKI: 'Intervensi Keperawatan (SIKI)'
  };

  var DYNAMIC_FILTER_KEYS = [
    { key: 'kategori', label: 'Kategori' },
    { key: 'subkategori', label: 'Subkategori' },
    { key: 'edition', label: 'Edisi' },
    { key: 'jenis', label: 'Jenis' },
    { key: 'batchId', label: 'Batch' }
  ];

  function extractAttrValue(rec, key) {
    if (!rec) { return ''; }
    if (key === 'edition' || key === 'batchId') {
      return rec[key] ? String(rec[key]).trim() : '';
    }
    var raw = rec.rawRecord || {};
    var v = raw[key];
    if (v === undefined && rec.extraProperties) {
      v = rec.extraProperties[key];
    }
    if (v === undefined && raw.content && typeof raw.content === 'object') {
      v = raw.content[key];
    }
    if (typeof v === 'string' || typeof v === 'number') {
      return String(v).trim();
    }
    return '';
  }

  function extractExcerpt(rec) {
    var content = rec && rec.rawRecord && rec.rawRecord.content !== undefined
      ? rec.rawRecord.content
      : (rec ? rec.content : null);

    var found = '';
    function walk(val) {
      if (found) { return; }
      if (typeof val === 'string') {
        var trimmed = val.trim();
        if (trimmed) { found = trimmed; }
        return;
      }
      if (Array.isArray(val)) {
        for (var i = 0; i < val.length && !found; i++) { walk(val[i]); }
        return;
      }
      if (val && typeof val === 'object') {
        var keys = Object.keys(val);
        for (var j = 0; j < keys.length && !found; j++) { walk(val[keys[j]]); }
      }
    }
    walk(content);
    if (!found) { return ''; }
    return found.length > 180 ? found.slice(0, 180) + '…' : found;
  }

  function collectRelationships(rec) {
    var rel = (rec && rec.relationships && typeof rec.relationships === 'object')
      ? rec.relationships
      : ((rec && rec.rawRecord && rec.rawRecord.relationships) || {});

    function pick(keys) {
      var seen = {};
      var out = [];
      keys.forEach(function (k) {
        var arr = rel[k];
        if (!Array.isArray(arr)) { return; }
        arr.forEach(function (id) {
          var s = id !== null && id !== undefined ? String(id).trim() : '';
          if (s && !seen[s]) {
            seen[s] = true;
            out.push(s);
          }
        });
      });
      return out;
    }

    return {
      SDKI: pick(['sdkI', 'sdki', 'SDKI']),
      SLKI: pick(['slki', 'SLKI']),
      SIKI: pick(['siki', 'SIKI'])
    };
  }

  function renderVerbatimValue(container, val, depth) {
    depth = depth || 0;
    if (val === null || val === undefined || val === '') {
      var empty = Utils.createEl('p', { className: 'muted-text' }, 'Belum tersedia pada data sumber.');
      container.appendChild(empty);
      return;
    }

    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      var p = Utils.createEl('p', { className: 'detail-prose' }, String(val));
      container.appendChild(p);
      return;
    }

    if (Array.isArray(val)) {
      if (val.length === 0) {
        container.appendChild(Utils.createEl('p', { className: 'muted-text' }, 'Tidak ada entri.'));
        return;
      }
      var allPrimitives = val.every(function (item) {
        return item === null || item === undefined || typeof item !== 'object';
      });
      if (allPrimitives) {
        var ul = Utils.createEl('ul', { className: 'detail-list' });
        val.forEach(function (item) {
          if (item === null || item === undefined) { return; }
          ul.appendChild(Utils.createEl('li', null, String(item)));
        });
        container.appendChild(ul);
        return;
      }

      var ol = Utils.createEl('ol', { className: 'detail-list' });
      val.forEach(function (item) {
        var li = Utils.createEl('li');
        renderVerbatimValue(li, item, depth + 1);
        ol.appendChild(li);
      });
      container.appendChild(ol);
      return;
    }

    if (typeof val === 'object') {
      var keys = Object.keys(val);
      if (keys.length === 0) {
        container.appendChild(Utils.createEl('p', { className: 'muted-text' }, 'Tidak ada rincian.'));
        return;
      }
      var wrapper = depth > 0
        ? Utils.createEl('div', { className: 'detail-nested-group' })
        : container;

      keys.forEach(function (key) {
        var sec = Utils.createEl('div', { className: depth === 0 ? 'detail-section' : '' });
        if (depth > 0) { sec.style.marginBottom = '10px'; }
        var heading = Utils.createEl(
          depth === 0 ? 'h3' : 'h4',
          { className: 'detail-section-title' },
          key
        );
        sec.appendChild(heading);
        renderVerbatimValue(sec, val[key], depth + 1);
        wrapper.appendChild(sec);
      });

      if (depth > 0) {
        container.appendChild(wrapper);
      }
    }
  }

  function buildCopyPayloadText(record) {
    var raw = record.rawRecord || {};
    var lines = [
      '[' + record.category + '] ' + (record.code ? record.code + ' - ' : '') + (record.name || record.sourceId)
    ];
    if (record.sourceId) {
      lines.push('ID Sumber: ' + record.sourceId);
    }
    lines.push('');

    if (raw.content !== undefined && raw.content !== null) {
      lines.push(Utils.serializeValueToPlainText(raw.content, 0));
    }
    if (record.extraProperties && Object.keys(record.extraProperties).length > 0) {
      lines.push('');
      lines.push('Atribut Tambahan:');
      lines.push(Utils.serializeValueToPlainText(record.extraProperties, 0));
    }
    if (raw.sourceReference && Object.keys(raw.sourceReference).length > 0) {
      lines.push('');
      lines.push('Referensi Sumber:');
      lines.push(Utils.serializeValueToPlainText(raw.sourceReference, 0));
    }
    return lines.filter(function (l) { return l !== undefined && l !== null; }).join('\n');
  }

  function init(options) {
    options = options || {};
    var category = String(options.category || '').toUpperCase();
    if (!Schema.isValidCategory(category)) {
      throw new Error('[record-view.js] Kategori tidak valid: ' + options.category);
    }

    var pageSelector = options.pageSelector || ('#page-' + category.toLowerCase());
    var pageEl = document.querySelector(pageSelector) ||
                 document.querySelector('[data-page-section="' + category.toLowerCase() + '"]');
    if (!pageEl) { return null; }

    var root = pageEl.querySelector('[data-record-view-root="' + category + '"]');
    if (!root) {
      root = Utils.createEl('div', { 'data-record-view-root': category });
      pageEl.appendChild(root);
    }

    var state = {
      category: category,
      records: [],
      filtered: [],
      favorites: {},
      search: '',
      filters: {},
      onlyFavorites: false,
      sortBy: 'code',
      page: 1,
      pageSize: 20,
      mode: 'list',
      detailSourceId: null,
      loading: false,
      error: null
    };

    var searchInputEl = null;

    function loadData() {
      state.loading = true;
      state.error = null;
      return Promise.all([
        Database.getAllRecords(category),
        Database.listFavorites({ category: category })
      ]).then(function (res) {
        state.records = res[0] || [];
        var favMap = {};
        (res[1] || []).forEach(function (f) {
          if (f && f.recordId) { favMap[f.recordId] = true; }
        });
        state.favorites = favMap;
        state.loading = false;
        applyFiltersAndSort();
      }).catch(function (err) {
        state.loading = false;
        state.error = err && err.message ? err.message : String(err);
      });
    }

    function applyFiltersAndSort() {
      var q = state.search.trim().toLowerCase();
      var list = state.records.filter(function (rec) {
        if (!rec) { return false; }
        if (state.onlyFavorites && !state.favorites[rec.recordId]) {
          return false;
        }
        var filterKeys = Object.keys(state.filters);
        for (var i = 0; i < filterKeys.length; i++) {
          var fk = filterKeys[i];
          var expected = state.filters[fk];
          if (expected && extractAttrValue(rec, fk) !== expected) {
            return false;
          }
        }
        if (q) {
          var code = String(rec.code || '').toLowerCase();
          var name = String(rec.name || '').toLowerCase();
          var text = String(rec.searchText || '').toLowerCase();
          if (code.indexOf(q) === -1 && name.indexOf(q) === -1 && text.indexOf(q) === -1) {
            return false;
          }
        }
        return true;
      });

      list.sort(function (a, b) {
        if (state.sortBy === 'name') {
          return String(a.name || '').localeCompare(String(b.name || ''));
        }
        if (state.sortBy === 'recent') {
          return String(b.importedAt || '').localeCompare(String(a.importedAt || ''));
        }
        var codeCmp = String(a.code || a.sourceId || '').localeCompare(String(b.code || b.sourceId || ''));
        if (codeCmp !== 0) { return codeCmp; }
        return String(a.name || '').localeCompare(String(b.name || ''));
      });

      state.filtered = list;
      var totalPages = Math.max(1, Math.ceil(list.length / state.pageSize));
      if (state.page > totalPages) { state.page = totalPages; }
    }

    function navigateToManage() {
      document.dispatchEvent(new CustomEvent('threeS:navigate', { detail: { page: 'manage' } }));
    }

    function openRecordDetail(sourceId) {
      state.mode = 'detail';
      state.detailSourceId = String(sourceId);
      try {
        var targetHash = 'detail/' + encodeURIComponent(category) + '/' + encodeURIComponent(state.detailSourceId);
        if (window.location.hash !== '#' + targetHash) {
          window.location.hash = targetHash;
        }
      } catch (_e) { /* noop */ }
      return renderDetail();
    }

    function closeRecordDetail() {
      state.mode = 'list';
      state.detailSourceId = null;
      try {
        var catHash = '#' + category.toLowerCase();
        if (window.location.hash.indexOf('#detail/') === 0) {
          window.location.hash = catHash;
        }
      } catch (_e) { /* noop */ }
      render();
    }

    function renderDynamicFilters(toolbarControls) {
      var renderedCount = 0;
      DYNAMIC_FILTER_KEYS.forEach(function (spec) {
        if (renderedCount >= 3) { return; }
        var seen = {};
        var values = [];
        state.records.forEach(function (rec) {
          var v = extractAttrValue(rec, spec.key);
          if (v && !seen[v]) {
            seen[v] = true;
            values.push(v);
          }
        });
        if (values.length < 2) { return; }
        values.sort();

        var sel = Utils.createEl('select', {
          className: 'filter-select',
          'aria-label': 'Filter ' + spec.label + ' ' + category
        });
        sel.appendChild(Utils.createEl('option', { value: '' }, 'Semua ' + spec.label));
        values.forEach(function (val) {
          var opt = Utils.createEl('option', { value: val }, val);
          if (state.filters[spec.key] === val) { opt.selected = true; }
          sel.appendChild(opt);
        });
        sel.addEventListener('change', function () {
          if (sel.value) { state.filters[spec.key] = sel.value; }
          else { delete state.filters[spec.key]; }
          state.page = 1;
          applyFiltersAndSort();
          renderListOnly();
        });
        toolbarControls.appendChild(sel);
        renderedCount++;
      });
    }

    var listBodyContainer = null;

    function renderListOnly() {
      if (!listBodyContainer) {
        render();
        return;
      }
      Utils.clearElement(listBodyContainer);

      if (state.error) {
        listBodyContainer.appendChild(
          Utils.createEl('div', { className: 'status-banner is-error' }, 'Gagal memuat data ' + category + ': ' + state.error)
        );
        return;
      }

      if (state.records.length === 0) {
        var emptyCard = Utils.createEl('div', { className: 'empty-state' });
        emptyCard.appendChild(Utils.createEl('h3', null, 'Belum ada data ' + category));
        emptyCard.appendChild(Utils.createEl(
          'p',
          null,
          'Database lokal untuk ' + CATEGORY_LABELS[category] + ' masih kosong. Submit atau impor file JSON batch pada menu Kelola Data.'
        ));
        var cta = Utils.createEl('button', { type: 'button', className: 'btn btn-primary' }, 'Impor Batch JSON');
        cta.addEventListener('click', navigateToManage);
        emptyCard.appendChild(cta);
        listBodyContainer.appendChild(emptyCard);
        return;
      }

      if (state.filtered.length === 0) {
        var noMatch = Utils.createEl('div', { className: 'empty-state' });
        noMatch.appendChild(Utils.createEl('h3', null, 'Tidak ada entri yang cocok'));
        noMatch.appendChild(Utils.createEl('p', null, 'Ubah kata kunci pencarian atau reset filter untuk melihat seluruh data.'));
        var resetBtn = Utils.createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm' }, 'Reset Filter');
        resetBtn.addEventListener('click', function () {
          state.search = '';
          state.filters = {};
          state.onlyFavorites = false;
          state.page = 1;
          if (searchInputEl) { searchInputEl.value = ''; }
          applyFiltersAndSort();
          render();
        });
        noMatch.appendChild(resetBtn);
        listBodyContainer.appendChild(noMatch);
        return;
      }

      var total = state.filtered.length;
      var totalPages = Math.max(1, Math.ceil(total / state.pageSize));
      var start = (state.page - 1) * state.pageSize;
      var pageItems = state.filtered.slice(start, start + state.pageSize);

      var summaryRow = Utils.createEl('div', { className: 'rv-toolbar' });
      summaryRow.style.justifyContent = 'space-between';
      summaryRow.style.marginBottom = '10px';
      summaryRow.appendChild(Utils.createEl(
        'span',
        { className: 'muted-text tabular-nums' },
        'Menampilkan ' + Utils.formatNumber(pageItems.length) + ' dari ' + Utils.formatNumber(total) + ' entri ' + category +
          (totalPages > 1 ? ' · Halaman ' + state.page + ' / ' + totalPages : '')
      ));
      listBodyContainer.appendChild(summaryRow);

      var listEl = Utils.createEl('div', { className: 'rv-list', role: 'list' });

      pageItems.forEach(function (rec) {
        var card = Utils.createEl('article', { className: 'record-card', role: 'listitem' });

        var top = Utils.createEl('div', { className: 'record-card-top' });
        var metaLine = Utils.createEl('div', { className: 'record-meta-line' });
        metaLine.appendChild(Utils.createEl('strong', null, rec.category));

        if (rec.code) {
          metaLine.appendChild(Utils.createEl('span', { 'aria-hidden': 'true' }, '·'));
          metaLine.appendChild(Utils.createEl('span', { className: 'record-code' }, rec.code));
        }

        var katVal = extractAttrValue(rec, 'kategori');
        if (katVal) {
          metaLine.appendChild(Utils.createEl('span', { 'aria-hidden': 'true' }, '·'));
          metaLine.appendChild(Utils.createEl('span', null, katVal));
        }
        top.appendChild(metaLine);

        var isFav = !!state.favorites[rec.recordId];
        var favBtn = Utils.createEl('button', {
          type: 'button',
          className: 'fav-toggle-btn' + (isFav ? ' is-favorite' : ''),
          'aria-pressed': isFav ? 'true' : 'false',
          'aria-label': (isFav ? 'Hapus favorit ' : 'Tandai favorit ') + (rec.code || rec.sourceId) + ' ' + (rec.name || '')
        }, isFav ? '★ Favorit' : '☆ Favorit');

        favBtn.addEventListener('click', function () {
          favBtn.disabled = true;
          Database.toggleFavorite(rec).then(function (nowFav) {
            if (nowFav) { state.favorites[rec.recordId] = true; }
            else { delete state.favorites[rec.recordId]; }
            favBtn.classList.toggle('is-favorite', !!nowFav);
            favBtn.setAttribute('aria-pressed', nowFav ? 'true' : 'false');
            favBtn.textContent = nowFav ? '★ Favorit' : '☆ Favorit';
            if (Notifications) {
              Notifications.showToast(nowFav ? 'Ditambahkan ke favorit.' : 'Dihapus dari favorit.', 'info', 2000);
            }
            document.dispatchEvent(new CustomEvent('threeS:db-changed', { detail: { type: 'favorite' } }));
          }).catch(function (err) {
            if (Notifications) {
              Notifications.showToast('Gagal memperbarui favorit: ' + (err && err.message ? err.message : String(err)), 'error');
            }
          }).finally(function () {
            favBtn.disabled = false;
          });
        });
        top.appendChild(favBtn);
        card.appendChild(top);

        var titleBtn = Utils.createEl('button', {
          type: 'button',
          className: 'record-title-btn'
        }, rec.name || rec.sourceId || '(Tanpa nama)');
        titleBtn.addEventListener('click', function () {
          openRecordDetail(rec.sourceId);
        });
        card.appendChild(titleBtn);

        var excerpt = extractExcerpt(rec);
        if (excerpt) {
          card.appendChild(Utils.createEl('p', { className: 'record-excerpt' }, excerpt));
        }

        listEl.appendChild(card);
      });

      listBodyContainer.appendChild(listEl);

      if (totalPages > 1) {
        var pager = Utils.createEl('div', { className: 'btn-group-wrap' });
        pager.style.justifyContent = 'center';
        pager.style.marginTop = '16px';
        pager.style.paddingTop = '12px';
        pager.style.borderTop = '1px solid var(--border-color)';

        function addPageBtn(label, targetPage, disabled) {
          var b = Utils.createEl('button', {
            type: 'button',
            className: 'btn btn-secondary btn-sm',
            disabled: !!disabled
          }, label);
          if (!disabled) {
            b.addEventListener('click', function () {
              state.page = targetPage;
              renderListOnly();
            });
          }
          pager.appendChild(b);
        }

        addPageBtn('«', 1, state.page <= 1);
        addPageBtn('‹', state.page - 1, state.page <= 1);
        var info = Utils.createEl('span', { className: 'muted-text tabular-nums' }, 'Halaman ' + state.page + ' dari ' + totalPages);
        info.style.padding = '6px 10px';
        pager.appendChild(info);
        addPageBtn('›', state.page + 1, state.page >= totalPages);
        addPageBtn('»', totalPages, state.page >= totalPages);

        listBodyContainer.appendChild(pager);
      }
    }

    function renderDetail() {
      Utils.clearElement(root);
      var sourceId = state.detailSourceId;

      return Database.getRecord(category, sourceId).then(function (rec) {
        if (!rec) {
          var card = Utils.createEl('div', { className: 'card' });
          var body = Utils.createEl('div', { className: 'card-body' });
          var empty = Utils.createEl('div', { className: 'empty-state' });
          empty.appendChild(Utils.createEl('h3', null, 'Data belum diimpor'));
          empty.appendChild(Utils.createEl(
            'p',
            null,
            'Record ' + category + ' dengan ID "' + sourceId + '" belum tersedia di database lokal.'
          ));
          var backBtn = Utils.createEl('button', { type: 'button', className: 'btn btn-primary btn-sm' }, 'Kembali ke Daftar ' + category);
          backBtn.addEventListener('click', closeRecordDetail);
          empty.appendChild(backBtn);
          body.appendChild(empty);
          card.appendChild(body);
          root.appendChild(card);
          return;
        }

        var orderedList = state.filtered.length > 0 ? state.filtered : state.records;
        var currentIndex = -1;
        for (var i = 0; i < orderedList.length; i++) {
          if (orderedList[i].sourceId === rec.sourceId) {
            currentIndex = i;
            break;
          }
        }
        var prevRec = currentIndex > 0 ? orderedList[currentIndex - 1] : null;
        var nextRec = (currentIndex >= 0 && currentIndex < orderedList.length - 1) ? orderedList[currentIndex + 1] : null;

        var topCard = Utils.createEl('section', { className: 'card' });
        var topBody = Utils.createEl('div', { className: 'card-body detail-topbar' });

        var leftBtns = Utils.createEl('div', { className: 'btn-group-wrap' });
        var back = Utils.createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm' }, '← Kembali ke Daftar');
        back.addEventListener('click', closeRecordDetail);
        leftBtns.appendChild(back);

        var prevBtn = Utils.createEl('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          disabled: !prevRec
        }, '‹ Sebelumnya');
        if (prevRec) {
          prevBtn.addEventListener('click', function () { openRecordDetail(prevRec.sourceId); });
        }
        leftBtns.appendChild(prevBtn);

        var nextBtn = Utils.createEl('button', {
          type: 'button',
          className: 'btn btn-secondary btn-sm',
          disabled: !nextRec
        }, 'Berikutnya ›');
        if (nextRec) {
          nextBtn.addEventListener('click', function () { openRecordDetail(nextRec.sourceId); });
        }
        leftBtns.appendChild(nextBtn);
        topBody.appendChild(leftBtns);

        var rightBtns = Utils.createEl('div', { className: 'btn-group-wrap' });
        var isFav = !!state.favorites[rec.recordId];
        var favBtn = Utils.createEl('button', {
          type: 'button',
          className: 'fav-toggle-btn' + (isFav ? ' is-favorite' : ''),
          'aria-pressed': isFav ? 'true' : 'false'
        }, isFav ? '★ Favorit' : '☆ Favorit');
        favBtn.addEventListener('click', function () {
          Database.toggleFavorite(rec).then(function (nowFav) {
            if (nowFav) { state.favorites[rec.recordId] = true; }
            else { delete state.favorites[rec.recordId]; }
            favBtn.classList.toggle('is-favorite', !!nowFav);
            favBtn.setAttribute('aria-pressed', nowFav ? 'true' : 'false');
            favBtn.textContent = nowFav ? '★ Favorit' : '☆ Favorit';
            document.dispatchEvent(new CustomEvent('threeS:db-changed', { detail: { type: 'favorite' } }));
          });
        });
        rightBtns.appendChild(favBtn);

        var copyBtn = Utils.createEl('button', { type: 'button', className: 'btn btn-primary btn-sm' }, 'Salin Teks');
        copyBtn.addEventListener('click', function () {
          Utils.copyText(buildCopyPayloadText(rec)).then(function () {
            if (Notifications) { Notifications.showToast('Konten disalin ke clipboard.', 'success', 2200); }
          }).catch(function (err) {
            if (Notifications) { Notifications.showToast('Gagal menyalin: ' + (err && err.message ? err.message : String(err)), 'error'); }
          });
        });
        rightBtns.appendChild(copyBtn);
        topBody.appendChild(rightBtns);

        topCard.appendChild(topBody);
        root.appendChild(topCard);

        var detailCard = Utils.createEl('article', { className: 'card' });
        detailCard.style.marginTop = '14px';
        var detailBody = Utils.createEl('div', { className: 'card-body' });

        var headerBlock = Utils.createEl('header', { className: 'detail-header-block' });
        var meta = Utils.createEl('div', { className: 'record-meta-line' });
        meta.appendChild(Utils.createEl('strong', null, rec.category));
        if (rec.code) {
          meta.appendChild(Utils.createEl('span', { 'aria-hidden': 'true' }, '·'));
          meta.appendChild(Utils.createEl('span', { className: 'record-code' }, rec.code));
        }
        if (rec.sourceId && rec.sourceId !== rec.code) {
          meta.appendChild(Utils.createEl('span', { 'aria-hidden': 'true' }, '·'));
          meta.appendChild(Utils.createEl('span', null, 'ID: ' + rec.sourceId));
        }
        if (rec.batchId) {
          meta.appendChild(Utils.createEl('span', { 'aria-hidden': 'true' }, '·'));
          meta.appendChild(Utils.createEl('span', null, 'Batch: ' + rec.batchId));
        }
        headerBlock.appendChild(meta);
        headerBlock.appendChild(Utils.createEl('h2', { className: 'detail-title' }, rec.name || rec.sourceId));
        detailBody.appendChild(headerBlock);

        var rawContent = (rec.rawRecord && rec.rawRecord.content !== undefined)
          ? rec.rawRecord.content
          : rec.content;
        renderVerbatimValue(detailBody, rawContent, 0);

        if (rec.extraProperties && Object.keys(rec.extraProperties).length > 0) {
          var extraSec = Utils.createEl('div', { className: 'detail-section' });
          extraSec.appendChild(Utils.createEl('h3', { className: 'detail-section-title' }, 'Atribut Sumber Tambahan'));
          renderVerbatimValue(extraSec, rec.extraProperties, 1);
          detailBody.appendChild(extraSec);
        }

        /* Sumber Referensi */
        var srcSec = Utils.createEl('div', { className: 'detail-section' });
        srcSec.appendChild(Utils.createEl('h3', { className: 'detail-section-title' }, 'Referensi & Metadata Impor'));
        var refObj = (rec.rawRecord && rec.rawRecord.sourceReference) || rec.sourceReference || {};
        var metaObj = Object.assign({}, rec.sourceMeta || {}, refObj);
        var metaKeys = Object.keys(metaObj).filter(function (k) {
          return metaObj[k] !== null && metaObj[k] !== undefined && metaObj[k] !== '';
        });
        if (metaKeys.length > 0) {
          var kv = Utils.createEl('dl', { className: 'kv-list' });
          metaKeys.forEach(function (k) {
            var row = Utils.createEl('div', { className: 'kv-row' });
            row.appendChild(Utils.createEl('dt', null, k));
            row.appendChild(Utils.createEl('dd', null, String(metaObj[k])));
            kv.appendChild(row);
          });
          srcSec.appendChild(kv);
        } else {
          srcSec.appendChild(Utils.createEl('p', { className: 'muted-text' }, 'Metadata halaman/edisi belum disertakan pada sumber JSON.'));
        }
        detailBody.appendChild(srcSec);

        /* Relasi Lintas 3S */
        var relSec = Utils.createEl('div', { className: 'detail-section' });
        relSec.appendChild(Utils.createEl('h3', { className: 'detail-section-title' }, 'Relasi Lintas 3S (Berdasarkan Data Sumber)'));
        var rels = collectRelationships(rec);
        var hasAnyRel = rels.SDKI.length > 0 || rels.SLKI.length > 0 || rels.SIKI.length > 0;
        if (!hasAnyRel) {
          relSec.appendChild(Utils.createEl('p', { className: 'muted-text' }, 'Relasi belum diimpor untuk entri ini.'));
        } else {
          var relGrid = Utils.createEl('div', { className: 'relation-grid' });
          ['SDKI', 'SLKI', 'SIKI'].forEach(function (targetCat) {
            var ids = rels[targetCat];
            if (!ids || ids.length === 0) { return; }

            var group = Utils.createEl('div');
            group.appendChild(Utils.createEl('h4', { className: 'relation-group-title' }, targetCat + ' Terkait'));
            var btnList = Utils.createEl('div', { className: 'relation-btn-list' });

            ids.forEach(function (refId) {
              var btn = Utils.createEl('button', {
                type: 'button',
                className: 'relation-link-btn',
                disabled: true
              });
              btn.appendChild(Utils.createEl('strong', null, targetCat + ' · ' + refId));
              btn.appendChild(Utils.createEl('span', { className: 'muted-text' }, 'Memeriksa database lokal…'));
              btnList.appendChild(btn);

              Database.getRecord(targetCat, refId).then(function (targetRec) {
                Utils.clearElement(btn);
                if (targetRec) {
                  btn.disabled = false;
                  btn.appendChild(Utils.createEl('strong', null, targetCat + (targetRec.code ? ' · ' + targetRec.code : ' · ' + refId)));
                  btn.appendChild(Utils.createEl('span', null, targetRec.name || targetRec.sourceId));
                  btn.addEventListener('click', function () {
                    document.dispatchEvent(new CustomEvent('threeS:record-open', {
                      detail: {
                        recordId: targetRec.recordId,
                        category: targetCat,
                        sourceId: targetRec.sourceId
                      }
                    }));
                    try {
                      window.location.hash = 'detail/' + encodeURIComponent(targetCat) + '/' + encodeURIComponent(targetRec.sourceId);
                    } catch (_e) { /* noop */ }
                  });
                } else {
                  btn.disabled = true;
                  btn.appendChild(Utils.createEl('strong', null, targetCat + ' · ' + refId));
                  btn.appendChild(Utils.createEl('span', { className: 'muted-text' }, 'Belum diimpor di database lokal'));
                }
              }).catch(function () {
                /* noop */
              });
            });

            group.appendChild(btnList);
            relGrid.appendChild(group);
          });
          relSec.appendChild(relGrid);
        }
        detailBody.appendChild(relSec);

        detailCard.appendChild(detailBody);
        root.appendChild(detailCard);
      });
    }

    function render() {
      if (state.mode === 'detail' && state.detailSourceId) {
        return renderDetail();
      }

      Utils.clearElement(root);

      var filterCard = Utils.createEl('section', { className: 'card' });
      var filterBody = Utils.createEl('div', { className: 'card-body' });

      var toolbar = Utils.createEl('div', { className: 'rv-toolbar' });

      var searchBox = Utils.createEl('div', { className: 'rv-search-box search-input-wrap' });
      var iconWrap = Utils.createEl('span', { className: 'search-input-icon', 'aria-hidden': 'true' }, '🔎');
      iconWrap.style.fontSize = '14px';
      var inputId = 'rvSearch-' + category.toLowerCase();
      var label = Utils.createEl('label', { className: 'sr-only', for: inputId }, 'Cari di database ' + category);
      var input = Utils.createEl('input', {
        id: inputId,
        type: 'search',
        className: 'search-input',
        placeholder: 'Cari kode, nama, atau isi ' + category + '…',
        autocomplete: 'off'
      });
      input.value = state.search;
      searchInputEl = input;

      var debouncedFilter = Utils.debounce(function () {
        state.search = input.value;
        state.page = 1;
        applyFiltersAndSort();
        renderListOnly();
      }, 180);

      input.addEventListener('input', debouncedFilter);
      searchBox.appendChild(label);
      searchBox.appendChild(iconWrap);
      searchBox.appendChild(input);
      toolbar.appendChild(searchBox);

      var controls = Utils.createEl('div', { className: 'rv-controls' });

      renderDynamicFilters(controls);

      var favFilterBtn = Utils.createEl('button', {
        type: 'button',
        className: 'btn btn-sm ' + (state.onlyFavorites ? 'btn-primary' : 'btn-secondary'),
        'aria-pressed': state.onlyFavorites ? 'true' : 'false'
      }, state.onlyFavorites ? '★ Hanya Favorit' : '☆ Favorit');
      favFilterBtn.addEventListener('click', function () {
        state.onlyFavorites = !state.onlyFavorites;
        state.page = 1;
        applyFiltersAndSort();
        render();
      });
      controls.appendChild(favFilterBtn);

      var sortSelect = Utils.createEl('select', {
        className: 'filter-select',
        'aria-label': 'Urutkan daftar ' + category
      });
      [
        ['code', 'Urut: Kode A-Z'],
        ['name', 'Urut: Nama A-Z'],
        ['recent', 'Urut: Terbaru Diimpor']
      ].forEach(function (pair) {
        var opt = Utils.createEl('option', { value: pair[0] }, pair[1]);
        if (state.sortBy === pair[0]) { opt.selected = true; }
        sortSelect.appendChild(opt);
      });
      sortSelect.addEventListener('change', function () {
        state.sortBy = sortSelect.value;
        state.page = 1;
        applyFiltersAndSort();
        renderListOnly();
      });
      controls.appendChild(sortSelect);

      toolbar.appendChild(controls);
      filterBody.appendChild(toolbar);
      filterCard.appendChild(filterBody);
      root.appendChild(filterCard);

      var listCard = Utils.createEl('section', { className: 'card' });
      listCard.style.marginTop = '14px';
      listBodyContainer = Utils.createEl('div', { className: 'card-body' });
      listCard.appendChild(listBodyContainer);
      root.appendChild(listCard);

      renderListOnly();
      return Promise.resolve();
    }

    function refresh() {
      return loadData().then(function () {
        return render();
      });
    }

    refresh();

    return {
      refresh: refresh,
      openDetail: openRecordDetail,
      closeDetail: closeRecordDetail,
      getState: function () {
        return {
          category: state.category,
          total: state.records.length,
          filtered: state.filtered.length,
          mode: state.mode,
          detailSourceId: state.detailSourceId
        };
      }
    };
  }

  ThreeS.RecordView = {
    init: init
  };

})(typeof window !== 'undefined' ? window : this);
