/* ============================================================================
 * 3S NURSING REFERENCE — notifications.js
 * ----------------------------------------------------------------------------
 * Sistem toast notification dan modal konfirmasi terpusat.
 * Ekspor via window.ThreeS.Notifications.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};

  function showToast(message, type, durationMs) {
    var container = document.getElementById('toastContainer');
    if (!container) {
      if (type === 'error') { console.error('[3S]', message); }
      else { console.log('[3S]', message); }
      return;
    }

    var toast = document.createElement('div');
    toast.className = 'toast toast-' + (type || 'info');
    toast.setAttribute('role', 'status');

    var span = document.createElement('span');
    span.className = 'toast-text';
    span.textContent = String(message || '');
    toast.appendChild(span);

    container.appendChild(toast);
    requestAnimationFrame(function () {
      toast.classList.add('is-visible');
    });

    var timeout = typeof durationMs === 'number' ? durationMs : 3200;
    setTimeout(function () {
      toast.classList.remove('is-visible');
      setTimeout(function () {
        if (toast.parentNode) { toast.parentNode.removeChild(toast); }
      }, 220);
    }, timeout);
  }

  function openModal(opts) {
    opts = opts || {};
    var backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop';
    backdrop.setAttribute('role', 'dialog');
    backdrop.setAttribute('aria-modal', 'true');

    var panel = document.createElement('div');
    panel.className = 'modal-panel';

    if (opts.title) {
      var h = document.createElement('h3');
      h.className = 'modal-title';
      h.textContent = opts.title;
      panel.appendChild(h);
    }

    if (opts.body instanceof Node) {
      panel.appendChild(opts.body);
    } else if (typeof opts.message === 'string') {
      var p = document.createElement('p');
      p.className = 'detail-prose';
      p.textContent = opts.message;
      panel.appendChild(p);
    }

    var actions = document.createElement('div');
    actions.className = 'modal-actions';

    function close() {
      document.removeEventListener('keydown', onKeyDown);
      if (backdrop.parentNode) { backdrop.parentNode.removeChild(backdrop); }
    }

    function onKeyDown(ev) {
      if (ev.key === 'Escape') {
        close();
        if (typeof opts.onCancel === 'function') { opts.onCancel(); }
      }
    }

    (opts.buttons || []).forEach(function (btn) {
      var b = document.createElement('button');
      b.type = 'button';
      b.textContent = btn.label || 'OK';
      if (btn.danger) { b.className = 'btn btn-danger-outline'; }
      else if (btn.primary) { b.className = 'btn btn-primary'; }
      else { b.className = 'btn btn-secondary'; }
      b.addEventListener('click', function () {
        if (typeof btn.onClick === 'function') {
          btn.onClick(close);
        } else {
          close();
        }
      });
      actions.appendChild(b);
    });

    panel.appendChild(actions);
    backdrop.appendChild(panel);
    backdrop.addEventListener('click', function (ev) {
      if (ev.target === backdrop && opts.closeOnBackdrop !== false) {
        close();
        if (typeof opts.onCancel === 'function') { opts.onCancel(); }
      }
    });

    document.addEventListener('keydown', onKeyDown);
    document.body.appendChild(backdrop);

    return { el: backdrop, close: close };
  }

  function confirmDialog(opts) {
    opts = opts || {};
    return new Promise(function (resolve) {
      var settled = false;
      function done(val) {
        if (settled) { return; }
        settled = true;
        resolve(val);
      }

      openModal({
        title: opts.title || 'Konfirmasi',
        message: opts.message || 'Apakah Anda yakin melanjutkan tindakan ini?',
        body: opts.body,
        onCancel: function () { done(false); },
        buttons: [
          {
            label: opts.cancelLabel || 'Batal',
            primary: false,
            onClick: function (close) { close(); done(false); }
          },
          {
            label: opts.confirmLabel || 'Lanjutkan',
            primary: !opts.danger,
            danger: !!opts.danger,
            onClick: function (close) { close(); done(true); }
          }
        ]
      });
    });
  }

  ThreeS.Notifications = {
    showToast: showToast,
    toast: showToast,
    openModal: openModal,
    confirm: confirmDialog
  };

})(typeof window !== 'undefined' ? window : this);
