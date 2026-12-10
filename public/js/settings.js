/* ============================================================================
 * 3S NURSING REFERENCE — settings.js
 * ----------------------------------------------------------------------------
 * Pengaturan tampilan, batas impor, informasi PWA/penyimpanan, pemeriksaan
 * integritas database, dan reset database lokal dengan konfirmasi aman.
 *
 * Ekspor via window.ThreeS.Settings.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};
  var Utils = ThreeS.Utils;
  var Notifications = ThreeS.Notifications;
  var Schema = ThreeS.Schema;
  var Database = ThreeS.Database;

  if (!Utils || !Schema || !Database) {
    throw new Error('[settings.js] Dependensi utils.js, schema.js, atau database.js belum dimuat.');
  }

  var DEFAULTS = {
    fontSize: 'medium',
    theme: 'light',
    maxImportMB: 25
  };

  var mediaQuery = null;

  function applyFontSize(size) {
    var val = (size === 'small' || size === 'medium' || size === 'large') ? size : 'medium';
    document.body.classList.remove('font-size-small', 'font-size-medium', 'font-size-large');
    document.body.classList.add('font-size-' + val);
    try { global.localStorage.setItem('3s_font_size', val); } catch (_e) { /* noop */ }
  }

  function applyTheme(theme) {
    var mode = (theme === 'dark' || theme === 'light' || theme === 'auto') ? theme : 'light';
    var isDark = false;
    if (mode === 'dark') {
      isDark = true;
    } else if (mode === 'auto' && global.matchMedia) {
      isDark = global.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    document.documentElement.classList.toggle('theme-dark', isDark);
    try { global.localStorage.setItem('3s_theme', mode); } catch (_e) { /* noop */ }
  }

  function applyMaxImport(mb) {
    var num = Number(mb);
    if (!isFinite(num) || num <= 0) { num = DEFAULTS.maxImportMB; }
    if (ThreeS.ImportJSON && typeof ThreeS.ImportJSON.setMaxFileSizeMB === 'function') {
      ThreeS.ImportJSON.setMaxFileSizeMB(num);
    }
    global.ThreeS_MAX_IMPORT_MB = num;
  }

  function isIosDevice() {
    var ua = (navigator.userAgent || '').toLowerCase();
    return /iphone|ipad|ipod/.test(ua);
  }

  function isStandaloneMode() {
    return (global.matchMedia && global.matchMedia('(display-mode: standalone)').matches) ||
      global.navigator.standalone === true;
  }

  function openIosInstallModal() {
    if (!Notifications) { return; }
    var body = Utils.createEl('div');
    var list = Utils.createEl('ol', { className: 'detail-list' });
    [
      'Buka aplikasi ini melalui browser Safari di perangkat iPhone atau iPad.',
      'Ketuk tombol Bagikan (Share) pada bilah kontrol Safari.',
      'Pilih "Tambah ke Layar Utama" (Add to Home Screen).',
      'Ketuk "Tambah" agar 3S Nursing tersedia sebagai aplikasi layar penuh dan dapat diakses offline.'
    ].forEach(function (step) {
      list.appendChild(Utils.createEl('li', null, step));
    });
    body.appendChild(list);

    Notifications.openModal({
      title: 'Panduan Instal PWA di iOS Safari',
      body: body,
      buttons: [{ label: 'Tutup', primary: true }]
    });
  }

  function updateSystemInfo() {
    var versionsEl = document.querySelector('[data-setting-versions]');
    if (versionsEl) {
      versionsEl.textContent = 'v1.0.0 · DB v' + Schema.DB_VERSION + ' · Skema v' + Schema.SCHEMA_VERSION;
    }

    var netEl = document.querySelector('[data-setting-net-status]');
    if (netEl) {
      netEl.textContent = navigator.onLine !== false ? 'Online' : 'Offline (Bekerja dari Cache Lokal)';
    }

    var swEl = document.querySelector('[data-setting-sw-status]');
    if (swEl) {
      if (!('serviceWorker' in navigator)) {
        swEl.textContent = 'Browser tidak mendukung Service Worker';
      } else if (global.location.protocol === 'file:') {
        swEl.textContent = 'Tidak aktif di file:// (Gunakan HTTPS / localhost)';
      } else {
        navigator.serviceWorker.getRegistration().then(function (reg) {
          if (!reg) {
            swEl.textContent = 'Belum terdaftar';
          } else if (reg.waiting) {
            swEl.textContent = 'Menunggu pembaruan (siap dimuat ulang)';
          } else if (reg.active) {
            swEl.textContent = 'Aktif (' + reg.scope + ')';
          } else {
            swEl.textContent = 'Sedang menginstal…';
          }
        }).catch(function () {
          swEl.textContent = 'Tidak dapat memeriksa status';
        });
      }
    }

    var storageEl = document.querySelector('[data-setting-storage]');
    if (storageEl) {
      if (navigator.storage && typeof navigator.storage.estimate === 'function') {
        navigator.storage.estimate().then(function (est) {
          var usage = typeof est.usage === 'number' ? Utils.formatBytes(est.usage) : '—';
          var quota = typeof est.quota === 'number' ? Utils.formatBytes(est.quota) : '—';
          storageEl.textContent = usage + ' terpakai dari kuota ' + quota;
        }).catch(function () {
          storageEl.textContent = 'Estimasi tidak tersedia';
        });
      } else {
        storageEl.textContent = 'StorageManager API tidak tersedia';
      }
    }

    var iosBtn = document.querySelector('[data-ios-install-guide-btn]');
    if (iosBtn) {
      iosBtn.hidden = !(isIosDevice() && !isStandaloneMode());
    }
  }

  function renderIntegrityReport(report) {
    var container = document.querySelector('[data-integrity-report]');
    if (!container) { return; }
    Utils.clearElement(container);

    var banner = Utils.createEl('div', {
      className: 'status-banner ' + (report.ok ? (report.warnings.length ? 'is-warning' : 'is-ok') : 'is-error')
    }, report.ok
      ? ('Pemeriksaan selesai pada ' + Utils.formatDateTime(report.checkedAt) + ': Seluruh object store dan struktur record valid.')
      : ('Ditemukan ' + report.issues.length + ' masalah integritas database.')
    );
    container.appendChild(banner);

    if (report.issues && report.issues.length > 0) {
      var errUl = Utils.createEl('ul', { className: 'detail-list' });
      errUl.style.marginTop = '10px';
      report.issues.forEach(function (iss) {
        errUl.appendChild(Utils.createEl('li', null, iss));
      });
      container.appendChild(errUl);
    }

    if (report.warnings && report.warnings.length > 0) {
      var warnUl = Utils.createEl('ul', { className: 'detail-list' });
      warnUl.style.marginTop = '10px';
      report.warnings.forEach(function (w) {
        warnUl.appendChild(Utils.createEl('li', null, w));
      });
      container.appendChild(warnUl);
    }

    if (report.stores) {
      var wrap = Utils.createEl('div', { className: 'data-table-wrap' });
      wrap.style.marginTop = '12px';
      var table = Utils.createEl('table', { className: 'data-table' });
      var thead = Utils.createEl('thead');
      var hr = Utils.createEl('tr');
      hr.appendChild(Utils.createEl('th', null, 'Object Store'));
      hr.appendChild(Utils.createEl('th', { className: 'num' }, 'Jumlah Entri'));
      hr.appendChild(Utils.createEl('th', { className: 'num' }, 'Jumlah Indeks'));
      thead.appendChild(hr);
      table.appendChild(thead);

      var tbody = Utils.createEl('tbody');
      Object.keys(report.stores).forEach(function (storeName) {
        var info = report.stores[storeName];
        var tr = Utils.createEl('tr');
        tr.appendChild(Utils.createEl('td', null, storeName));
        tr.appendChild(Utils.createEl('td', { className: 'num' }, Utils.formatNumber(info.count)));
        tr.appendChild(Utils.createEl('td', { className: 'num' }, Utils.formatNumber(info.indexCount)));
        tbody.appendChild(tr);
      });
      table.appendChild(tbody);
      wrap.appendChild(table);
      container.appendChild(wrap);
    }
  }

  function handleResetDatabase() {
    if (!Notifications) { return; }

    var body = Utils.createEl('div');
    body.appendChild(Utils.createEl(
      'div',
      { className: 'status-banner is-error' },
      'TINDAKAN BERISIKO: Seluruh data SDKI, SLKI, SIKI, favorit, konflik, dan riwayat impor di browser ini akan dihapus permanen.'
    ));

    var label = Utils.createEl('label');
    label.style.display = 'flex';
    label.style.alignItems = 'center';
    label.style.gap = '8px';
    label.style.marginTop = '12px';
    var checkbox = Utils.createEl('input', { type: 'checkbox' });
    label.appendChild(checkbox);
    label.appendChild(Utils.createEl('span', null, 'Saya memahami seluruh data lokal akan dihapus dan sudah mencadangkan data penting.'));
    body.appendChild(label);

    var modal = Notifications.openModal({
      title: 'Konfirmasi Reset Database Lokal',
      body: body,
      buttons: [
        { label: 'Batal', primary: false },
        {
          label: 'Unduh Backup Dulu',
          primary: false,
          onClick: function () {
            if (ThreeS.ExportJSON) { ThreeS.ExportJSON.exportBackup(); }
          }
        },
        {
          label: 'Reset Semua Data',
          danger: true,
          onClick: function (close) {
            if (!checkbox.checked) {
              Notifications.showToast('Centang kotak konfirmasi terlebih dahulu.', 'warning');
              return;
            }
            close();
            Database.resetDatabase().then(function () {
              Notifications.showToast('Database lokal berhasil dikosongkan.', 'success');
              document.dispatchEvent(new CustomEvent('threeS:db-changed', { detail: { type: 'reset' } }));
              updateSystemInfo();
            }).catch(function (err) {
              Notifications.showToast('Gagal mereset database: ' + (err && err.message ? err.message : String(err)), 'error');
            });
          }
        }
      ]
    });
    return modal;
  }

  function init() {
    /* Paint awal cepat dari localStorage sebelum IndexedDB selesai */
    try {
      var cachedTheme = global.localStorage.getItem('3s_theme');
      var cachedSize = global.localStorage.getItem('3s_font_size');
      if (cachedTheme) { applyTheme(cachedTheme); }
      if (cachedSize) { applyFontSize(cachedSize); }
    } catch (_e) { /* noop */ }

    var fontSel = document.querySelector('[data-setting-font-size]');
    var themeSel = document.querySelector('[data-setting-theme]');
    var maxImportSel = document.querySelector('[data-setting-max-import]');
    var swCheckBtn = document.querySelector('[data-sw-check-btn]');
    var iosGuideBtn = document.querySelector('[data-ios-install-guide-btn]');
    var integrityBtn = document.querySelector('[data-integrity-check-btn]');
    var resetBtn = document.querySelector('[data-reset-db-btn]');

    if (global.matchMedia) {
      mediaQuery = global.matchMedia('(prefers-color-scheme: dark)');
      if (mediaQuery && typeof mediaQuery.addEventListener === 'function') {
        mediaQuery.addEventListener('change', function () {
          if (themeSel && themeSel.value === 'auto') {
            applyTheme('auto');
          }
        });
      }
    }

    if (fontSel) {
      fontSel.addEventListener('change', function () {
        applyFontSize(fontSel.value);
        Database.setSetting('fontSize', fontSel.value).then(function () {
          if (Notifications) { Notifications.showToast('Ukuran teks disimpan.', 'success', 1800); }
        });
      });
    }

    if (themeSel) {
      themeSel.addEventListener('change', function () {
        applyTheme(themeSel.value);
        Database.setSetting('theme', themeSel.value).then(function () {
          if (Notifications) { Notifications.showToast('Tema tampilan disimpan.', 'success', 1800); }
        });
      });
    }

    if (maxImportSel) {
      maxImportSel.addEventListener('change', function () {
        var mb = Number(maxImportSel.value) || DEFAULTS.maxImportMB;
        applyMaxImport(mb);
        Database.setSetting('maxImportMB', mb).then(function () {
          if (Notifications) { Notifications.showToast('Batas ukuran impor diatur ke ' + mb + ' MB.', 'success', 2000); }
        });
      });
    }

    if (swCheckBtn) {
      swCheckBtn.addEventListener('click', function () {
        if (!('serviceWorker' in navigator) || global.location.protocol === 'file:') {
          if (Notifications) { Notifications.showToast('Service Worker hanya aktif melalui HTTPS atau localhost.', 'warning'); }
          updateSystemInfo();
          return;
        }
        swCheckBtn.disabled = true;
        navigator.serviceWorker.getRegistration().then(function (reg) {
          if (!reg) {
            if (Notifications) { Notifications.showToast('Service Worker belum terdaftar.', 'warning'); }
            return null;
          }
          return reg.update().then(function () {
            if (reg.waiting) {
              var banner = document.querySelector('[data-sw-update-banner]');
              if (banner) { banner.hidden = false; }
              if (Notifications) { Notifications.showToast('Pembaruan PWA siap dipasang.', 'info'); }
            } else if (Notifications) {
              Notifications.showToast('Aplikasi sudah menggunakan versi terbaru.', 'success');
            }
            updateSystemInfo();
          });
        }).catch(function (err) {
          if (Notifications) {
            Notifications.showToast('Gagal memeriksa pembaruan: ' + (err && err.message ? err.message : String(err)), 'error');
          }
        }).finally(function () {
          swCheckBtn.disabled = false;
        });
      });
    }

    if (iosGuideBtn) {
      iosGuideBtn.addEventListener('click', openIosInstallModal);
    }

    if (integrityBtn) {
      integrityBtn.addEventListener('click', function () {
        integrityBtn.disabled = true;
        Database.checkIntegrity().then(function (report) {
          renderIntegrityReport(report);
          if (Notifications) {
            Notifications.showToast(
              report.ok ? 'Pemeriksaan integritas selesai: database sehat.' : 'Ditemukan masalah pada integritas database.',
              report.ok ? 'success' : 'error'
            );
          }
        }).catch(function (err) {
          if (Notifications) {
            Notifications.showToast('Pemeriksaan gagal: ' + (err && err.message ? err.message : String(err)), 'error');
          }
        }).finally(function () {
          integrityBtn.disabled = false;
        });
      });
    }

    if (resetBtn) {
      resetBtn.addEventListener('click', handleResetDatabase);
    }

    window.addEventListener('online', updateSystemInfo);
    window.addEventListener('offline', updateSystemInfo);
    document.addEventListener('threeS:db-changed', updateSystemInfo);

    updateSystemInfo();

    return Database.getAllSettings().then(function (saved) {
      var fontSize = saved.fontSize || DEFAULTS.fontSize;
      var theme = saved.theme || DEFAULTS.theme;
      var maxImportMB = saved.maxImportMB || DEFAULTS.maxImportMB;

      applyFontSize(fontSize);
      applyTheme(theme);
      applyMaxImport(maxImportMB);

      if (fontSel) { fontSel.value = fontSize; }
      if (themeSel) { themeSel.value = theme; }
      if (maxImportSel) { maxImportSel.value = String(maxImportMB); }

      updateSystemInfo();
      return saved;
    }).catch(function () {
      updateSystemInfo();
    });
  }

  ThreeS.Settings = {
    init: init,
    updateSystemInfo: updateSystemInfo,
    applyFontSize: applyFontSize,
    applyTheme: applyTheme,
    openIosInstallModal: openIosInstallModal
  };

})(typeof window !== 'undefined' ? window : this);
