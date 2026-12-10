/* ============================================================================
 * 3S NURSING REFERENCE — utils.js
 * ----------------------------------------------------------------------------
 * Helper utilitas murni & manipulasi DOM yang aman (zero innerHTML untuk data).
 * Ekspor via window.ThreeS.Utils.
 * ========================================================================== */

(function (global) {
  'use strict';

  var ThreeS = global.ThreeS = global.ThreeS || {};

  function clearElement(el) {
    if (!el) { return; }
    while (el.firstChild) {
      el.removeChild(el.firstChild);
    }
  }

  function createEl(tag, attrs, text) {
    var el = document.createElement(tag);
    if (attrs && typeof attrs === 'object') {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === undefined || v === null) { return; }
        if (k === 'className') {
          el.className = String(v);
        } else if (k === 'hidden') {
          el.hidden = !!v;
        } else if (k === 'disabled') {
          el.disabled = !!v;
        } else {
          el.setAttribute(k, String(v));
        }
      });
    }
    if (text !== undefined && text !== null) {
      el.textContent = String(text);
    }
    return el;
  }

  function formatDateTime(iso) {
    if (!iso) { return '—'; }
    try {
      var d = new Date(iso);
      if (isNaN(d.getTime())) { return String(iso); }
      return d.toLocaleString('id-ID', {
        year: 'numeric',
        month: 'short',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch (_e) {
      return String(iso);
    }
  }

  function formatBytes(bytes) {
    if (typeof bytes !== 'number' || !isFinite(bytes) || bytes < 0) {
      return 'Tidak diketahui';
    }
    if (bytes < 1024) { return bytes + ' B'; }
    if (bytes < 1024 * 1024) { return (bytes / 1024).toFixed(1) + ' KB'; }
    if (bytes < 1024 * 1024 * 1024) { return (bytes / (1024 * 1024)).toFixed(2) + ' MB'; }
    return (bytes / (1024 * 1024 * 1024)).toFixed(2) + ' GB';
  }

  function formatNumber(n) {
    var num = Number(n || 0);
    if (!isFinite(num)) { return '0'; }
    try {
      return num.toLocaleString('id-ID');
    } catch (_e) {
      return String(num);
    }
  }

  function copyText(text) {
    var str = String(text || '');
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(str).catch(function () {
        return fallbackCopyText(str);
      });
    }
    return fallbackCopyText(str);
  }

  function fallbackCopyText(str) {
    return new Promise(function (resolve, reject) {
      try {
        var ta = document.createElement('textarea');
        ta.value = str;
        ta.setAttribute('readonly', '');
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        var ok = document.execCommand('copy');
        document.body.removeChild(ta);
        if (ok) { resolve(); }
        else { reject(new Error('Gagal menyalin ke clipboard.')); }
      } catch (err) {
        reject(err);
      }
    });
  }

  function debounce(fn, delayMs) {
    var timer = null;
    return function () {
      var args = arguments;
      var ctx = this;
      if (timer) { clearTimeout(timer); }
      timer = setTimeout(function () {
        timer = null;
        fn.apply(ctx, args);
      }, delayMs || 200);
    };
  }

  /**
   * Ubah objek atau nilai bersarang menjadi representasi teks yang mempertahankan
   * seluruh isi dan urutan sumber untuk fitur "Salin Teks".
   */
  function serializeValueToPlainText(val, indent) {
    indent = indent || 0;
    var pad = new Array(indent + 1).join('  ');
    if (val === null || val === undefined) { return ''; }
    if (typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
      return pad + String(val);
    }
    if (Array.isArray(val)) {
      return val.map(function (item, idx) {
        if (item !== null && typeof item === 'object') {
          return pad + (idx + 1) + '.\n' + serializeValueToPlainText(item, indent + 1);
        }
        return pad + '- ' + String(item);
      }).join('\n');
    }
    if (typeof val === 'object') {
      return Object.keys(val).map(function (key) {
        var child = val[key];
        if (child === null || child === undefined || child === '') {
          return '';
        }
        if (typeof child === 'object') {
          return pad + key + ':\n' + serializeValueToPlainText(child, indent + 1);
        }
        return pad + key + ': ' + String(child);
      }).filter(Boolean).join('\n');
    }
    return pad + String(val);
  }

  ThreeS.Utils = {
    clearElement: clearElement,
    createEl: createEl,
    formatDateTime: formatDateTime,
    formatBytes: formatBytes,
    formatNumber: formatNumber,
    copyText: copyText,
    debounce: debounce,
    serializeValueToPlainText: serializeValueToPlainText
  };

})(typeof window !== 'undefined' ? window : this);
