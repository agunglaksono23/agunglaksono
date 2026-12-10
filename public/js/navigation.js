/* ============================================================================
 * 3S NURSING REFERENCE — navigation.js
 * ----------------------------------------------------------------------------
 * Mengatur navigasi antar halaman SPA, hash routing (#sdki, #detail/SDKI/...),
 * drawer navigasi mobile responsif, serta judul/subjudul header.
 *
 * Ekspor via window.ThreeS.Navigation.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};

  var PAGES = {
    dashboard: {
      title: 'Dashboard',
      subtitle: 'Ringkasan database referensi keperawatan 3S lokal'
    },
    sdki: {
      title: 'Database SDKI',
      subtitle: 'Standar Diagnosis Keperawatan Indonesia — data lokal sesuai sumber impor'
    },
    slki: {
      title: 'Database SLKI',
      subtitle: 'Standar Luaran Keperawatan Indonesia — data lokal sesuai sumber impor'
    },
    siki: {
      title: 'Database SIKI',
      subtitle: 'Standar Intervensi Keperawatan Indonesia — data lokal sesuai sumber impor'
    },
    search: {
      title: 'Pencarian Global',
      subtitle: 'Cari kode, nama, definisi, indikator, dan tindakan lintas SDKI, SLKI, dan SIKI'
    },
    manage: {
      title: 'Kelola Data',
      subtitle: 'Submit JSON bertahap, tinjau konflik, riwayat impor, backup & restore'
    },
    settings: {
      title: 'Pengaturan',
      subtitle: 'Tampilan keterbacaan, status PWA offline, pemeriksaan integritas, dan pemeliharaan'
    }
  };

  var activePage = 'dashboard';

  function closeMobileDrawer() {
    var sidebar = document.getElementById('appSidebar');
    var backdrop = document.querySelector('[data-sidebar-backdrop]');
    var toggle = document.querySelector('[data-mobile-menu-toggle]');
    if (sidebar) { sidebar.classList.remove('is-open'); }
    if (backdrop) { backdrop.hidden = true; }
    if (toggle) { toggle.setAttribute('aria-expanded', 'false'); }
  }

  function openMobileDrawer() {
    var sidebar = document.getElementById('appSidebar');
    var backdrop = document.querySelector('[data-sidebar-backdrop]');
    var toggle = document.querySelector('[data-mobile-menu-toggle]');
    if (sidebar) { sidebar.classList.add('is-open'); }
    if (backdrop) { backdrop.hidden = false; }
    if (toggle) { toggle.setAttribute('aria-expanded', 'true'); }
  }

  function navigateTo(pageKey, opts) {
    opts = opts || {};
    var key = PAGES[pageKey] ? pageKey : 'dashboard';
    activePage = key;

    var sections = document.querySelectorAll('[data-page-section]');
    for (var i = 0; i < sections.length; i++) {
      var sec = sections[i];
      var match = sec.getAttribute('data-page-section') === key;
      sec.hidden = !match;
      sec.classList.toggle('is-active', match);
    }

    var links = document.querySelectorAll('[data-nav-page]');
    for (var j = 0; j < links.length; j++) {
      var link = links[j];
      var isCurrent = link.getAttribute('data-nav-page') === key;
      link.classList.toggle('active', isCurrent);
      if (isCurrent) { link.setAttribute('aria-current', 'page'); }
      else { link.removeAttribute('aria-current'); }
    }

    var meta = PAGES[key];
    var titleEl = document.getElementById('topbarPageTitle');
    var subEl = document.getElementById('topbarPageSubtitle');
    if (titleEl) { titleEl.textContent = meta.title; }
    if (subEl) { subEl.textContent = meta.subtitle; }

    if (opts.updateHash !== false) {
      var targetHash = '#' + key;
      if (global.location.hash !== targetHash) {
        try { global.location.hash = targetHash; } catch (_e) { /* noop */ }
      }
    }

    closeMobileDrawer();

    document.dispatchEvent(new CustomEvent('threeS:page-mounted', { detail: { page: key } }));

    if (key === 'search' && ThreeS.Search && typeof ThreeS.Search.getState === 'function') {
      var input = document.getElementById('globalSearchInput');
      if (input && opts.focusSearch) {
        setTimeout(function () { try { input.focus(); } catch (_e) { /* noop */ } }, 40);
      }
    }
  }

  function syncFromHash() {
    var raw = String(global.location.hash || '').replace(/^#/, '');
    if (!raw) {
      navigateTo('dashboard', { updateHash: false });
      return;
    }
    var parts = raw.split('/');
    var head = (parts[0] || '').toLowerCase();

    if (head === 'detail' && parts.length >= 3) {
      var cat = (parts[1] || '').toLowerCase();
      if (cat === 'sdki' || cat === 'slki' || cat === 'siki') {
        navigateTo(cat, { updateHash: false });
        return;
      }
    }

    if (PAGES[head]) {
      navigateTo(head, { updateHash: false });
    } else {
      navigateTo('dashboard', { updateHash: false });
    }
  }

  function init() {
    var navLinks = document.querySelectorAll('[data-nav-page]');
    for (var i = 0; i < navLinks.length; i++) {
      (function (el) {
        el.addEventListener('click', function (ev) {
          ev.preventDefault();
          var target = el.getAttribute('data-nav-page');
          navigateTo(target);
        });
      })(navLinks[i]);
    }

    var gotoBtns = document.querySelectorAll('[data-goto-page]');
    for (var j = 0; j < gotoBtns.length; j++) {
      (function (btn) {
        btn.addEventListener('click', function (ev) {
          ev.preventDefault();
          navigateTo(btn.getAttribute('data-goto-page'));
        });
      })(gotoBtns[j]);
    }

    var importShortcut = document.querySelector('[data-topbar-import-shortcut]');
    if (importShortcut) {
      importShortcut.addEventListener('click', function () {
        navigateTo('manage');
      });
    }

    var menuToggle = document.querySelector('[data-mobile-menu-toggle]');
    var menuClose = document.querySelector('[data-mobile-menu-close]');
    var backdrop = document.querySelector('[data-sidebar-backdrop]');

    if (menuToggle) { menuToggle.addEventListener('click', openMobileDrawer); }
    if (menuClose) { menuClose.addEventListener('click', closeMobileDrawer); }
    if (backdrop) { backdrop.addEventListener('click', closeMobileDrawer); }

    document.addEventListener('keydown', function (ev) {
      if (ev.key === 'Escape') {
        closeMobileDrawer();
      }
    });

    document.addEventListener('threeS:navigate', function (ev) {
      var d = ev && ev.detail;
      if (d && d.page) {
        navigateTo(d.page, { focusSearch: d.page === 'search' });
      }
    });

    document.addEventListener('threeS:record-open', function (ev) {
      var d = ev && ev.detail;
      if (d && d.category) {
        var catPage = String(d.category).toLowerCase();
        if (PAGES[catPage]) {
          navigateTo(catPage, { updateHash: false });
        }
      }
    });

    global.addEventListener('hashchange', syncFromHash);
    syncFromHash();
  }

  ThreeS.Navigation = {
    init: init,
    navigateTo: navigateTo,
    openMobileDrawer: openMobileDrawer,
    closeMobileDrawer: closeMobileDrawer,
    getActivePage: function () { return activePage; }
  };

})(typeof window !== 'undefined' ? window : this);
