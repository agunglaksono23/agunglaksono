/* ============================================================================
 * 3S NURSING REFERENCE — app.js
 * ----------------------------------------------------------------------------
 * Entry point utama aplikasi:
 *   - Membuka IndexedDB & menginisialisasi seluruh modul (Settings, Navigation,
 *     Dashboard, ImportJSON, ExportJSON, Search, SDKI, SLKI, SIKI)
 *   - Mengelola UI Kelola Data: Konflik Impor, Browser/Hapus Per Kategori, dan
 *     Riwayat Impor lengkap
 *   - Mendaftarkan Service Worker offline, banner pembaruan, dan prompt instal PWA
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};
  var Utils = ThreeS.Utils;
  var Notifications = ThreeS.Notifications;
  var Database = ThreeS.Database;

  var manageActiveCategory = 'SDKI';
  var deferredInstallPrompt = null;

  /* --------------------------------------------------------------------------
   * 1. KELOLA DATA — KONFLIK, BROWSE/HAPUS PER KATEGORI, & RIWAYAT IMPOR
   * ------------------------------------------------------------------------ */

  function renderConflictsSection() {
    var listEl = document.querySelector('[data-conflicts-list]');
    var countLabel = document.querySelector('[data-conflicts-count-label]');
    if (!listEl) { return Promise.resolve(); }

    return Database.listConflicts({ status: 'pending' }).then(function (conflicts) {
      Utils.clearElement(listEl);
      if (countLabel) {
        countLabel.textContent = Utils.formatNumber(conflicts.length) + ' konflik';
      }

      if (conflicts.length === 0) {
        listEl.appendChild(Utils.createEl(
          'p',
          { className: 'muted-text' },
          'Tidak ada konflik data tertunda. Jika batch impor baru memiliki ID sama dengan isi berbeda, konflik akan muncul di sini untuk ditinjau.'
        ));
        return;
      }

      var stack = Utils.createEl('div', { className: 'rv-list' });

      conflicts.forEach(function (c) {
        var card = Utils.createEl('article', { className: 'conflict-item' });

        var head = Utils.createEl('div', { className: 'record-card-top' });
        var title = Utils.createEl('strong', null, c.recordId + ' (' + c.category + ')');
        var time = Utils.createEl('span', { className: 'muted-text' }, Utils.formatDateTime(c.createdAt));
        head.appendChild(title);
        head.appendChild(time);
        card.appendChild(head);

        var incomingName = (c.incomingRecord && (c.incomingRecord.name || c.incomingRecord.nama)) || '(Tanpa nama)';
        card.appendChild(Utils.createEl(
          'p',
          { className: 'muted-text' },
          'Data baru: "' + incomingName + '" · Hash lama: ' + (c.existingHash || '—') + ' · Hash baru: ' + (c.incomingHash || '—')
        ));

        var actions = Utils.createEl('div', { className: 'btn-group-wrap' });

        function addResolveBtn(label, action, className) {
          var btn = Utils.createEl('button', { type: 'button', className: className }, label);
          btn.addEventListener('click', function () {
            btn.disabled = true;
            Database.resolveConflict(c.conflictId, action).then(function () {
              if (Notifications) {
                Notifications.showToast('Konflik ' + c.recordId + ' diselesaikan (' + label + ').', 'success');
              }
              document.dispatchEvent(new CustomEvent('threeS:db-changed', { detail: { type: 'conflict-resolved' } }));
            }).catch(function (err) {
              btn.disabled = false;
              if (Notifications) {
                Notifications.showToast('Gagal menyelesaikan konflik: ' + (err && err.message ? err.message : String(err)), 'error');
              }
            });
          });
          actions.appendChild(btn);
        }

        addResolveBtn('Pertahankan Lama', 'keep-old', 'btn btn-secondary btn-sm');
        addResolveBtn('Gunakan Baru', 'use-new', 'btn btn-primary btn-sm');
        addResolveBtn('Simpan Alternatif', 'save-alt', 'btn btn-secondary btn-sm');

        var inspectBtn = Utils.createEl('button', { type: 'button', className: 'btn btn-ghost btn-sm' }, 'Bandingkan JSON');
        inspectBtn.addEventListener('click', function () {
          openConflictInspectModal(c);
        });
        actions.appendChild(inspectBtn);

        card.appendChild(actions);
        stack.appendChild(card);
      });

      listEl.appendChild(stack);
    });
  }

  function openConflictInspectModal(conflict) {
    if (!Notifications) { return; }
    Database.getRecordById(conflict.recordId).then(function (existing) {
      var body = Utils.createEl('div');
      body.appendChild(Utils.createEl('h4', { className: 'detail-section-title' }, 'Data Tersimpan Saat Ini (Lama)'));
      var oldPre = Utils.createEl('pre', null, existing ? JSON.stringify(existing.rawRecord, null, 2) : '(Tidak ditemukan)');
      oldPre.style.maxHeight = '180px';
      oldPre.style.overflow = 'auto';
      oldPre.style.fontSize = '12px';
      oldPre.style.padding = '10px';
      oldPre.style.background = 'var(--bg-canvas)';
      oldPre.style.borderRadius = '6px';
      body.appendChild(oldPre);

      var newHeading = Utils.createEl('h4', { className: 'detail-section-title' }, 'Data Dari Batch Baru');
      newHeading.style.marginTop = '12px';
      body.appendChild(newHeading);
      var newPre = Utils.createEl('pre', null, JSON.stringify(conflict.incomingRecord, null, 2));
      newPre.style.maxHeight = '180px';
      newPre.style.overflow = 'auto';
      newPre.style.fontSize = '12px';
      newPre.style.padding = '10px';
      newPre.style.background = 'var(--bg-canvas)';
      newPre.style.borderRadius = '6px';
      body.appendChild(newPre);

      Notifications.openModal({
        title: 'Perbandingan Konflik ' + conflict.recordId,
        body: body,
        buttons: [{ label: 'Tutup', primary: true }]
      });
    });
  }

  function renderManageCategoryPanel() {
    var panel = document.querySelector('[data-manage-category-panel]');
    if (!panel) { return Promise.resolve(); }
    var cat = manageActiveCategory;

    return Database.getAllRecords(cat).then(function (records) {
      Utils.clearElement(panel);
      records.sort(function (a, b) {
        return String(a.code || a.sourceId || '').localeCompare(String(b.code || b.sourceId || ''));
      });

      var topRow = Utils.createEl('div', { className: 'rv-toolbar' });
      topRow.style.justifyContent = 'space-between';
      topRow.style.marginBottom = '12px';
      topRow.appendChild(Utils.createEl(
        'span',
        { className: 'muted-text tabular-nums' },
        'Kategori ' + cat + ': ' + Utils.formatNumber(records.length) + ' record tersimpan'
      ));

      var actionWrap = Utils.createEl('div', { className: 'btn-group-wrap' });
      var clearCatBtn = Utils.createEl('button', {
        type: 'button',
        className: 'btn btn-danger-outline btn-sm',
        disabled: records.length === 0
      }, 'Kosongkan ' + cat);
      clearCatBtn.addEventListener('click', function () {
        if (!Notifications) { return; }
        Notifications.confirm({
          title: 'Kosongkan Kategori ' + cat,
          message: 'Hapus seluruh ' + records.length + ' record pada kategori ' + cat + '? Data pada kategori lain tetap aman.',
          confirmLabel: 'Hapus Semua ' + cat,
          danger: true
        }).then(function (confirmed) {
          if (!confirmed) { return; }
          Database.clearCategory(cat).then(function () {
            Notifications.showToast('Kategori ' + cat + ' dikosongkan.', 'success');
            document.dispatchEvent(new CustomEvent('threeS:db-changed', { detail: { type: 'clear-category', category: cat } }));
          }).catch(function (err) {
            Notifications.showToast('Gagal mengosongkan kategori: ' + (err && err.message ? err.message : String(err)), 'error');
          });
        });
      });
      actionWrap.appendChild(clearCatBtn);
      topRow.appendChild(actionWrap);
      panel.appendChild(topRow);

      if (records.length === 0) {
        panel.appendChild(Utils.createEl('p', { className: 'muted-text' }, 'Belum ada data pada kategori ' + cat + '.'));
        return;
      }

      var wrap = Utils.createEl('div', { className: 'data-table-wrap' });
      var table = Utils.createEl('table', { className: 'data-table' });
      var thead = Utils.createEl('thead');
      var hr = Utils.createEl('tr');
      ['Kode', 'Nama', 'Batch', 'Aksi'].forEach(function (lbl) {
        hr.appendChild(Utils.createEl('th', null, lbl));
      });
      thead.appendChild(hr);
      table.appendChild(thead);

      var tbody = Utils.createEl('tbody');
      records.slice(0, 100).forEach(function (rec) {
        var tr = Utils.createEl('tr');
        tr.appendChild(Utils.createEl('td', { className: 'record-code' }, rec.code || rec.sourceId));

        var nameTd = Utils.createEl('td');
        var openBtn = Utils.createEl('button', {
          type: 'button',
          className: 'btn btn-ghost btn-sm',
          style: 'padding:0;text-align:left;font-weight:600;'
        }, rec.name || rec.sourceId);
        openBtn.addEventListener('click', function () {
          document.dispatchEvent(new CustomEvent('threeS:record-open', {
            detail: { recordId: rec.recordId, category: rec.category, sourceId: rec.sourceId }
          }));
          try {
            window.location.hash = 'detail/' + encodeURIComponent(rec.category) + '/' + encodeURIComponent(rec.sourceId);
          } catch (_e) { /* noop */ }
        });
        nameTd.appendChild(openBtn);
        tr.appendChild(nameTd);

        tr.appendChild(Utils.createEl('td', null, rec.batchId || '—'));

        var actTd = Utils.createEl('td');
        var delBtn = Utils.createEl('button', {
          type: 'button',
          className: 'btn btn-danger-outline btn-sm',
          'aria-label': 'Hapus ' + (rec.code || rec.sourceId) + ' ' + (rec.name || '')
        }, 'Hapus');
        delBtn.addEventListener('click', function () {
          if (!Notifications) { return; }
          Notifications.confirm({
            title: 'Hapus Record',
            message: 'Hapus "' + (rec.code ? rec.code + ' - ' : '') + (rec.name || rec.sourceId) + '" dari kategori ' + cat + '?',
            confirmLabel: 'Hapus',
            danger: true
          }).then(function (ok) {
            if (!ok) { return; }
            Database.deleteRecord(rec.category, rec.sourceId).then(function () {
              Notifications.showToast('Record ' + (rec.code || rec.sourceId) + ' dihapus.', 'success');
              document.dispatchEvent(new CustomEvent('threeS:db-changed', { detail: { type: 'delete-record' } }));
            }).catch(function (err) {
              Notifications.showToast('Gagal menghapus record: ' + (err && err.message ? err.message : String(err)), 'error');
            });
          });
        });
        actTd.appendChild(delBtn);
        tr.appendChild(actTd);

        tbody.appendChild(tr);
      });

      table.appendChild(tbody);
      wrap.appendChild(table);
      panel.appendChild(wrap);

      if (records.length > 100) {
        var note = Utils.createEl('p', { className: 'muted-text' }, 'Menampilkan 100 entri pertama. Gunakan halaman ' + cat + ' untuk pencarian lengkap.');
        note.style.marginTop = '10px';
        panel.appendChild(note);
      }
    });
  }

  function renderImportHistorySection() {
    var listEl = document.querySelector('[data-import-history-list]');
    var labelEl = document.querySelector('[data-history-count-label]');
    if (!listEl) { return Promise.resolve(); }

    return Database.listImportHistory({ limit: 100 }).then(function (rows) {
      Utils.clearElement(listEl);
      if (labelEl) {
        labelEl.textContent = Utils.formatNumber(rows.length) + ' sesi';
      }

      if (rows.length === 0) {
        listEl.appendChild(Utils.createEl('p', { className: 'muted-text' }, 'Belum ada riwayat impor batch JSON.'));
        return;
      }

      var wrap = Utils.createEl('div', { className: 'data-table-wrap' });
      var table = Utils.createEl('table', { className: 'data-table' });
      var thead = Utils.createEl('thead');
      var hr = Utils.createEl('tr');
      ['Batch ID', 'Sumber', 'Kategori', 'Baru', 'Duplikat', 'Konflik', 'Gagal', 'Waktu', 'Detail'].forEach(function (lbl, i) {
        hr.appendChild(Utils.createEl('th', { className: (i >= 3 && i <= 6) ? 'num' : '' }, lbl));
      });
      thead.appendChild(hr);
      table.appendChild(thead);

      var tbody = Utils.createEl('tbody');
      rows.forEach(function (h) {
        var tr = Utils.createEl('tr');
        tr.appendChild(Utils.createEl('td', null, h.batchId || h.importId));
        tr.appendChild(Utils.createEl('td', null, h.fileName || '—'));
        tr.appendChild(Utils.createEl('td', null, h.category || 'Campuran'));
        tr.appendChild(Utils.createEl('td', { className: 'num' }, Utils.formatNumber(h.newRecords || 0)));
        tr.appendChild(Utils.createEl('td', { className: 'num' }, Utils.formatNumber(h.duplicateRecords || 0)));
        tr.appendChild(Utils.createEl('td', { className: 'num' }, Utils.formatNumber(h.conflictRecords || 0)));
        tr.appendChild(Utils.createEl('td', { className: 'num' }, Utils.formatNumber(h.failedRecords || 0)));
        tr.appendChild(Utils.createEl('td', null, Utils.formatDateTime(h.importedAt)));

        var detTd = Utils.createEl('td');
        var detBtn = Utils.createEl('button', { type: 'button', className: 'btn btn-secondary btn-sm' }, 'Log');
        detBtn.addEventListener('click', function () {
          if (!Notifications) { return; }
          var body = Utils.createEl('div');
          body.appendChild(Utils.createEl('p', { className: 'muted-text' }, 'Status: ' + h.status + ' · Total: ' + h.totalRecords));
          if (h.errorLog && h.errorLog.length > 0) {
            var ul = Utils.createEl('ul', { className: 'detail-list' });
            ul.style.marginTop = '10px';
            h.errorLog.forEach(function (e) {
              ul.appendChild(Utils.createEl('li', null, '#' + (e.index + 1) + ': ' + e.error));
            });
            body.appendChild(ul);
          } else {
            body.appendChild(Utils.createEl('p', { className: 'muted-text' }, 'Tidak ada error pada sesi impor ini.'));
          }
          Notifications.openModal({
            title: 'Detail Impor ' + (h.batchId || h.importId),
            body: body,
            buttons: [{ label: 'Tutup', primary: true }]
          });
        });
        detTd.appendChild(detBtn);
        tr.appendChild(detTd);

        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);
      listEl.appendChild(wrap);
    });
  }

  function refreshManagePage() {
    return Promise.all([
      renderConflictsSection(),
      renderManageCategoryPanel(),
      renderImportHistorySection()
    ]);
  }

  function bindManageTabs() {
    var tabs = document.querySelectorAll('[data-manage-cat]');
    for (var i = 0; i < tabs.length; i++) {
      (function (tab) {
        tab.addEventListener('click', function () {
          var cat = tab.getAttribute('data-manage-cat');
          if (!cat) { return; }
          manageActiveCategory = cat;
          for (var k = 0; k < tabs.length; k++) {
            var active = tabs[k].getAttribute('data-manage-cat') === cat;
            tabs[k].classList.toggle('active', active);
            tabs[k].setAttribute('aria-selected', active ? 'true' : 'false');
          }
          renderManageCategoryPanel();
        });
      })(tabs[i]);
    }
  }

  /* --------------------------------------------------------------------------
   * 2. PWA SERVICE WORKER & INSTALASI
   * ------------------------------------------------------------------------ */

  function setupPwa() {
    var installSlot = document.querySelector('[data-pwa-install-slot]');
    var installBtn = document.querySelector('[data-pwa-install-btn]');
    var updateBanner = document.querySelector('[data-sw-update-banner]');
    var reloadBtn = document.querySelector('[data-sw-reload-btn]');

    var isStandalone = (global.matchMedia && global.matchMedia('(display-mode: standalone)').matches) ||
      global.navigator.standalone === true;

    if (installBtn) {
      installBtn.addEventListener('click', function () {
        if (deferredInstallPrompt) {
          deferredInstallPrompt.prompt();
          deferredInstallPrompt.userChoice.then(function () {
            deferredInstallPrompt = null;
            if (installSlot) { installSlot.hidden = true; }
          }).catch(function () { /* noop */ });
        } else if (ThreeS.Settings) {
          ThreeS.Settings.openIosInstallModal();
        }
      });
    }

    global.addEventListener('beforeinstallprompt', function (ev) {
      ev.preventDefault();
      deferredInstallPrompt = ev;
      if (installSlot && !isStandalone) {
        installSlot.hidden = false;
      }
    });

    global.addEventListener('appinstalled', function () {
      deferredInstallPrompt = null;
      if (installSlot) { installSlot.hidden = true; }
      if (Notifications) { Notifications.showToast('Aplikasi 3S Nursing berhasil diinstal.', 'success'); }
    });

    if (global.location.protocol === 'file:') {
      if (Notifications) {
        Notifications.showToast('Aplikasi dibuka lewat file://. Jalankan lewat HTTPS atau localhost agar mode offline PWA aktif.', 'warning', 5500);
      }
      return;
    }

    if (!('serviceWorker' in navigator)) { return; }

    var refreshing = false;
    navigator.serviceWorker.addEventListener('controllerchange', function () {
      if (refreshing) { return; }
      refreshing = true;
      global.location.reload();
    });

    navigator.serviceWorker.register('/service-worker.js').then(function (reg) {
      function showUpdateIfReady(worker) {
        if (!worker || !updateBanner) { return; }
        updateBanner.hidden = false;
        if (reloadBtn) {
          reloadBtn.onclick = function () {
            worker.postMessage({ type: 'SKIP_WAITING' });
          };
        }
      }

      if (reg.waiting) {
        showUpdateIfReady(reg.waiting);
      }

      reg.addEventListener('updatefound', function () {
        var newWorker = reg.installing;
        if (!newWorker) { return; }
        newWorker.addEventListener('statechange', function () {
          if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
            showUpdateIfReady(newWorker);
          }
        });
      });

      if (ThreeS.Dashboard) { ThreeS.Dashboard.updateSystemStatus(); }
      if (ThreeS.Settings) { ThreeS.Settings.updateSystemInfo(); }
    }).catch(function (err) {
      console.warn('[app.js] Pendaftaran Service Worker gagal:', err);
    });
  }

  /* --------------------------------------------------------------------------
   * 3. BOOTSTRAP APLIKASI
   * ------------------------------------------------------------------------ */

  function bootstrap() {
    Database.open().then(function () {
      return ThreeS.Settings ? ThreeS.Settings.init() : null;
    }).then(function () {
      var searchApi = ThreeS.Search ? ThreeS.Search.init({ pageSelector: '#page-search' }) : null;

      if (ThreeS.ImportJSON) { ThreeS.ImportJSON.init(); }
      if (ThreeS.ExportJSON) { ThreeS.ExportJSON.init(); }

      if (ThreeS.SDKI) { ThreeS.SDKI.ensure(); }
      if (ThreeS.SLKI) { ThreeS.SLKI.ensure(); }
      if (ThreeS.SIKI) { ThreeS.SIKI.ensure(); }

      if (ThreeS.Navigation) { ThreeS.Navigation.init(); }
      if (ThreeS.Dashboard) { ThreeS.Dashboard.init({ searchApi: searchApi }); }

      bindManageTabs();
      refreshManagePage();
      document.addEventListener('threeS:db-changed', refreshManagePage);

      setupPwa();
    }).catch(function (err) {
      console.error('[app.js] Inisialisasi aplikasi gagal:', err);
      if (Notifications) {
        Notifications.showToast('Database lokal gagal dibuka: ' + (err && err.message ? err.message : String(err)), 'error', 6000);
      }
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bootstrap, { once: true });
  } else {
    bootstrap();
  }

})(typeof window !== 'undefined' ? window : this);
