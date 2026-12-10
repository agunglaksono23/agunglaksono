/* ============================================================================
 * 3S NURSING REFERENCE — dashboard.js
 * ----------------------------------------------------------------------------
 * Menampilkan statistik dinamis langsung dari IndexedDB, aktivitas impor
 * terbaru, status sistem & penyimpanan offline, serta pencarian cepat global.
 *
 * Ekspor via window.ThreeS.Dashboard.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};
  var Utils = ThreeS.Utils;
  var Database = ThreeS.Database;

  if (!Utils || !Database) {
    throw new Error('[dashboard.js] Dependensi utils.js atau database.js belum dimuat.');
  }

  function setText(selector, text) {
    var els = document.querySelectorAll(selector);
    for (var i = 0; i < els.length; i++) {
      els[i].textContent = String(text);
    }
  }

  function updateSystemStatus() {
    var online = navigator.onLine !== false;
    setText('[data-dash-net-status]', online ? 'Online' : 'Offline (Lokal)');
    setText('[data-status-network]', online ? 'Online' : 'Offline');

    var dbReady = Database.isReady();
    setText('[data-dash-db-status]', dbReady ? 'Terhubung (IndexedDB)' : 'Menyiapkan…');
    setText('[data-status-db]', dbReady ? 'Siap' : 'Menyiapkan…');

    var swStatusEl = document.querySelector('[data-dash-sw-status]');
    if (swStatusEl) {
      if (!('serviceWorker' in navigator)) {
        swStatusEl.textContent = 'Tidak didukung browser';
      } else if (window.location.protocol === 'file:') {
        swStatusEl.textContent = 'Nonaktif pada file:// (butuh HTTPS/localhost)';
      } else {
        navigator.serviceWorker.getRegistration().then(function (reg) {
          if (reg && reg.active) {
            swStatusEl.textContent = 'Aktif (Cache Offline Siap)';
            setText('[data-topbar-status]', online ? 'Offline-Ready' : 'Mode Offline');
          } else {
            swStatusEl.textContent = 'Mendaftar…';
          }
        }).catch(function () {
          swStatusEl.textContent = 'Belum terdaftar';
        });
      }
    }

    var storageEl = document.querySelector('[data-dash-storage-usage]');
    if (storageEl) {
      if (navigator.storage && typeof navigator.storage.estimate === 'function') {
        navigator.storage.estimate().then(function (est) {
          var usage = typeof est.usage === 'number' ? Utils.formatBytes(est.usage) : '—';
          var quota = typeof est.quota === 'number' ? Utils.formatBytes(est.quota) : '—';
          storageEl.textContent = usage + ' / ' + quota;
        }).catch(function () {
          storageEl.textContent = 'Tidak tersedia';
        });
      } else {
        storageEl.textContent = 'Browser tidak menyediakan estimasi';
      }
    }
  }

  function renderRecentImports(imports) {
    var container = document.querySelector('[data-dashboard-imports]');
    if (!container) { return; }
    Utils.clearElement(container);

    if (!imports || imports.length === 0) {
      var empty = Utils.createEl('div', { className: 'empty-state' });
      empty.style.padding = '18px 8px';
      empty.appendChild(Utils.createEl('h3', null, 'Belum ada aktivitas impor'));
      empty.appendChild(Utils.createEl(
        'p',
        null,
        'Submit batch JSON pada menu Kelola Data untuk mulai mengisi database SDKI, SLKI, dan SIKI.'
      ));
      var btn = Utils.createEl('button', { type: 'button', className: 'btn btn-primary btn-sm' }, 'Buka Kelola Data');
      btn.addEventListener('click', function () {
        document.dispatchEvent(new CustomEvent('threeS:navigate', { detail: { page: 'manage' } }));
      });
      empty.appendChild(btn);
      container.appendChild(empty);
      return;
    }

    var wrap = Utils.createEl('div', { className: 'data-table-wrap' });
    var table = Utils.createEl('table', { className: 'data-table' });
    var thead = Utils.createEl('thead');
    var hr = Utils.createEl('tr');
    ['Batch', 'Kategori', 'Baru', 'Konflik', 'Waktu'].forEach(function (label, idx) {
      hr.appendChild(Utils.createEl('th', { className: (idx === 2 || idx === 3) ? 'num' : '' }, label));
    });
    thead.appendChild(hr);
    table.appendChild(thead);

    var tbody = Utils.createEl('tbody');
    imports.forEach(function (item) {
      var tr = Utils.createEl('tr');
      tr.appendChild(Utils.createEl('td', null, item.batchId || item.importId || '—'));
      tr.appendChild(Utils.createEl('td', null, item.category || 'Campuran'));
      tr.appendChild(Utils.createEl('td', { className: 'num' }, Utils.formatNumber(item.newRecords || 0)));
      tr.appendChild(Utils.createEl('td', { className: 'num' }, Utils.formatNumber(item.conflictRecords || 0)));
      tr.appendChild(Utils.createEl('td', null, Utils.formatDateTime(item.importedAt)));
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    wrap.appendChild(table);
    container.appendChild(wrap);
  }

  function refresh() {
    updateSystemStatus();
    return Database.getStats().then(function (stats) {
      setText('[data-stat="total"]', Utils.formatNumber(stats.total));
      setText('[data-stat="sdki"]', Utils.formatNumber(stats.counts.SDKI));
      setText('[data-stat="slki"]', Utils.formatNumber(stats.counts.SLKI));
      setText('[data-stat="siki"]', Utils.formatNumber(stats.counts.SIKI));
      setText('[data-stat="recent-added"]', Utils.formatNumber(stats.recentAdded));
      setText('[data-stat="batches"]', Utils.formatNumber(stats.importBatches));
      setText('[data-stat="favorites"]', Utils.formatNumber(stats.favoritesCount));
      setText('[data-stat="conflicts"]', Utils.formatNumber(stats.pendingConflicts));

      setText('[data-nav-count="SDKI"]', Utils.formatNumber(stats.counts.SDKI));
      setText('[data-nav-count="SLKI"]', Utils.formatNumber(stats.counts.SLKI));
      setText('[data-nav-count="SIKI"]', Utils.formatNumber(stats.counts.SIKI));

      var navConf = document.querySelector('[data-nav-conflicts]');
      if (navConf) {
        navConf.textContent = Utils.formatNumber(stats.pendingConflicts);
        navConf.hidden = stats.pendingConflicts <= 0;
      }

      renderRecentImports(stats.recentImports);
      updateSystemStatus();
      return stats;
    }).catch(function (err) {
      console.warn('[dashboard.js] Gagal memuat statistik:', err);
    });
  }

  function init(options) {
    options = options || {};
    var quickForm = document.querySelector('[data-dashboard-quick-search]');
    var quickInput = document.getElementById('dashboardQuickSearchInput');

    if (quickForm && quickInput) {
      quickForm.addEventListener('submit', function (ev) {
        ev.preventDefault();
        var q = quickInput.value.trim();
        document.dispatchEvent(new CustomEvent('threeS:navigate', { detail: { page: 'search' } }));
        if (options.searchApi && typeof options.searchApi.setQuery === 'function') {
          options.searchApi.setQuery(q);
          if (typeof options.searchApi.focus === 'function') {
            options.searchApi.focus();
          }
        } else {
          var globalInput = document.getElementById('globalSearchInput');
          if (globalInput) {
            globalInput.value = q;
            globalInput.dispatchEvent(new Event('input', { bubbles: true }));
          }
        }
      });
    }

    document.addEventListener('threeS:db-changed', refresh);
    window.addEventListener('online', updateSystemStatus);
    window.addEventListener('offline', updateSystemStatus);

    return refresh();
  }

  ThreeS.Dashboard = {
    init: init,
    refresh: refresh,
    updateSystemStatus: updateSystemStatus
  };

})(typeof window !== 'undefined' ? window : this);
