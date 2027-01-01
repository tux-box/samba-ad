/* Samba AD Console - frontend application */
(function () {
  'use strict';

  // -----------------------------------------------------------------------
  // Constants and helpers
  // -----------------------------------------------------------------------
  const appEl = document.getElementById('app');
  const META = {
    domain: appEl.dataset.domain,
    realm: appEl.dataset.realm,
    netbios: appEl.dataset.netbios
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));
  const view = () => document.getElementById('view');
  const actionsBar = () => document.getElementById('topActions');

  const esc = (value) => String(value === null || value === undefined ? '' : value).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[ch]));

  function debounce(fn, delay) {
    let timer = null;
    return function (...args) {
      clearTimeout(timer);
      timer = setTimeout(() => fn.apply(this, args), delay);
    };
  }

  function fmtDate(iso) {
    if (!iso) return '—';
    const date = new Date(iso);
    if (isNaN(date.getTime())) return '—';
    return date.toLocaleString();
  }

  function fmtBytes(bytes) {
    if (bytes === null || bytes === undefined) return '—';
    let value = Number(bytes);
    const units = ['B', 'KB', 'MB', 'GB', 'TB'];
    let index = 0;
    while (value >= 1024 && index < units.length - 1) { value /= 1024; index += 1; }
    return (index === 0 ? String(value) : value.toFixed(1)) + ' ' + units[index];
  }

  function domainDn() {
    return META.domain.split('.').map((part) => 'DC=' + part).join(',');
  }
  function usersDn() { return 'CN=Users,' + domainDn(); }
  function computersDn() { return 'CN=Computers,' + domainDn(); }

  function shortDn(dn) {
    if (!dn) return '';
    const parts = String(dn).split(',').map((p) => p.trim()).filter(Boolean);
    const rdns = parts.filter((p) => !/^DC=/i.test(p));
    return rdns.join(' / ') || META.domain;
  }

  function firstRdnValue(dn) {
    const first = String(dn || '').split(',')[0] || '';
    const idx = first.indexOf('=');
    return idx >= 0 ? first.slice(idx + 1) : first;
  }

  async function api(path, options = {}) {
    const opts = { method: options.method || 'GET', headers: {}, credentials: 'same-origin' };
    if (options.body !== undefined) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(options.body);
    }
    let res;
    try {
      res = await fetch('/api' + path, opts);
    } catch (err) {
      throw new Error('Cannot reach the web console backend.');
    }
    if (res.status === 401) {
      window.location.href = '/login';
      throw new Error('Your session has expired. Sign in again.');
    }
    let payload = null;
    try { payload = await res.json(); } catch (err) { payload = null; }
    if (!res.ok || !payload || payload.ok === false) {
      throw new Error((payload && payload.error) || ('Request failed (HTTP ' + res.status + ')'));
    }
    return payload.data;
  }

  // -----------------------------------------------------------------------
  // Toasts
  // -----------------------------------------------------------------------
  function toast(message, kind = 'success') {
    const root = document.getElementById('toastRoot');
    const node = document.createElement('div');
    node.className = 'toast ' + (kind === 'error' ? 'error' : 'success');
    node.innerHTML = '<span class="toast-dot"></span><span>' + esc(message) + '</span>';
    root.appendChild(node);
    const timeout = kind === 'error' ? 6500 : 3500;
    setTimeout(() => {
      node.style.opacity = '0';
      node.style.transition = 'opacity 0.25s';
      setTimeout(() => node.remove(), 260);
    }, timeout);
  }

  // -----------------------------------------------------------------------
  // Icons
  // -----------------------------------------------------------------------
  const ICONS = {
    dashboard: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>',
    groups: '<circle cx="9" cy="8" r="3.2"/><circle cx="17" cy="10" r="2.6"/><path d="M2.5 20a6.5 6.5 0 0 1 13 0"/><path d="M15.5 20a5 5 0 0 1 6-4.9"/>',
    computers: '<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>',
    ous: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
    dns: '<circle cx="12" cy="12" r="10"/><path d="M2 12h20M12 2a15 15 0 0 1 0 20M12 2a15 15 0 0 0 0 20"/>',
    gpo: '<path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z"/><path d="M14 2v6h6M8 13h8M8 17h5"/>',
    shares: '<circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.59 13.51l6.83 3.98M15.41 6.51l-6.82 3.98"/>',
    domain: '<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/>',
    system: '<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>',
    edit: '<path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 0 1 3 3L7 19l-4 1 1-4z"/>',
    trash: '<path d="M3 6h18M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>',
    link: '<path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71"/><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71"/>',
    refresh: '<path d="M23 4v6h-6M1 20v-6h6"/><path d="M3.51 9a9 9 0 0 1 14.85-3.36L23 10M1 14l4.64 4.36A9 9 0 0 0 20.49 15"/>',
    key: '<path d="M21 2l-2 2m-7.61 7.61a5.5 5.5 0 1 1-7.778 7.778 5.5 5.5 0 0 1 7.777-7.777zm0 0L15.5 7.5m0 0l3 3L22 7l-3-3m-3.5 3.5L19 4"/>'
  };

  function icon(name, cls) {
    return '<svg class="' + (cls || '') + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[name] || '') + '</svg>';
  }

  // -----------------------------------------------------------------------
  // Form field builders
  // -----------------------------------------------------------------------
  function inputField(label, name, value = '', opts = {}) {
    const type = opts.type || 'text';
    const required = opts.required ? ' required' : '';
    const placeholder = opts.placeholder ? ' placeholder="' + esc(opts.placeholder) + '"' : '';
    const autocomplete = opts.autocomplete || 'off';
    const min = opts.min !== undefined ? ' min="' + esc(opts.min) + '"' : '';
    const max = opts.max !== undefined ? ' max="' + esc(opts.max) + '"' : '';
    const step = opts.step !== undefined ? ' step="' + esc(opts.step) + '"' : '';
    const hint = opts.hint ? '<div class="hint">' + opts.hint + '</div>' : '';
    return '<div class="field"><label>' + esc(label) + (opts.required ? ' *' : '') + '</label>' +
      '<input class="input" type="' + type + '" name="' + esc(name) + '" value="' + esc(value) + '"' + placeholder +
      ' autocomplete="' + autocomplete + '"' + required + min + max + step + '>' + hint + '</div>';
  }

  function selectField(label, name, options, selected = '', opts = {}) {
    const required = opts.required ? ' required' : '';
    const html = options.map((o) => '<option value="' + esc(o.value) + '"' +
      (String(o.value) === String(selected) ? ' selected' : '') + '>' + esc(o.label) + '</option>').join('');
    const hint = opts.hint ? '<div class="hint">' + opts.hint + '</div>' : '';
    return '<div class="field"><label>' + esc(label) + (opts.required ? ' *' : '') + '</label>' +
      '<select class="select" name="' + esc(name) + '"' + required + '>' + html + '</select>' + hint + '</div>';
  }

  function textareaField(label, name, value = '') {
    return '<div class="field"><label>' + esc(label) + '</label><textarea class="textarea" name="' + esc(name) + '">' + esc(value) + '</textarea></div>';
  }

  function checkField(label, name, checked = false, hint = '') {
    return '<label class="check-field"><input type="checkbox" name="' + esc(name) + '"' + (checked ? ' checked' : '') + '>' +
      '<span><span class="check-label">' + esc(label) + '</span>' + (hint ? '<span class="hint">' + hint + '</span>' : '') + '</span></label>';
  }

  function infoItem(label, value) {
    return '<div class="info-item"><div class="label">' + esc(label) + '</div><div class="value">' + value + '</div></div>';
  }

  function tabsBar(tabs) {
    return '<div class="tabs" role="tablist">' + tabs.map((tab, index) =>
      '<button type="button" class="tab' + (index === 0 ? ' active' : '') + '" role="tab" data-tab="' + esc(tab.id) + '">' + esc(tab.label) + '</button>'
    ).join('') + '</div>';
  }

  function bindTabs(root) {
    const buttons = $$('.tab', root);
    const panels = $$('.tab-panel', root);
    buttons.forEach((btn) => btn.addEventListener('click', () => {
      buttons.forEach((other) => other.classList.toggle('active', other === btn));
      panels.forEach((panel) => { panel.hidden = panel.dataset.panel !== btn.dataset.tab; });
    }));
  }

  function logonHoursHtml(days) {
    const labels = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
    const rows = (days && days.length === 7) ? days : Array.from({ length: 7 }, () => '1'.repeat(24));
    const head = '<tr><th></th>' + Array.from({ length: 24 }, (_, hour) => '<th>' + String(hour).padStart(2, '0') + '</th>').join('') + '</tr>';
    const body = rows.map((row, day) => '<tr><th>' + labels[day] + '</th>' +
      Array.from({ length: 24 }, (_, hour) => '<td><input type="checkbox" data-logonday="' + day + '" data-logonhour="' + hour + '"' +
        (String(row).charAt(hour) === '1' ? ' checked' : '') + '></td>').join('') + '</tr>').join('');
    return '<div class="logon-hours-wrap"><table class="logon-table"><thead>' + head + '</thead><tbody>' + body +
      '</tbody></table><div class="hint" style="margin-top:6px">Hours are in UTC. The default allows every hour of every day.</div></div>';
  }

  function dateInputValue(iso) {
    if (!iso) return '';
    const text = String(iso);
    return /^\d{4}-\d{2}-\d{2}/.test(text) ? text.slice(0, 10) : '';
  }

  // -----------------------------------------------------------------------
  // Modal system
  // -----------------------------------------------------------------------
  function openModal(opts) {
    const root = document.getElementById('modalRoot');
    const overlay = document.createElement('div');
    overlay.className = 'modal-overlay';
    const wide = opts.wide ? ' modal-wide' : '';
    const narrow = opts.narrow ? ' modal-narrow' : '';
    const dangerBtn = opts.danger ? 'btn-danger' : 'btn-primary';
    overlay.innerHTML =
      '<div class="modal' + wide + narrow + '" role="dialog" aria-modal="true">' +
        '<div class="modal-head"><h2>' + esc(opts.title) + '</h2>' +
          '<button class="icon-btn modal-close" type="button" aria-label="Close">' +
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>' +
          '</button></div>' +
        '<form class="modal-form" novalidate>' +
          '<div class="modal-body">' + (opts.html || '') + '</div>' +
          '<div class="modal-error" hidden></div>' +
          (opts.hideSubmit ? '' :
            '<div class="modal-foot">' +
              '<button type="button" class="btn btn-ghost modal-cancel">' + esc(opts.cancelLabel || 'Cancel') + '</button>' +
              '<button type="submit" class="btn ' + dangerBtn + ' modal-submit">' + esc(opts.submitLabel || 'Save') + '</button>' +
            '</div>') +
        '</form>' +
      '</div>';
    root.appendChild(overlay);

    const form = $('form', overlay);
    const errorBox = $('.modal-error', overlay);
    let closed = false;

    function close() {
      if (closed) return;
      closed = true;
      document.removeEventListener('keydown', onKey);
      overlay.remove();
      if (opts.onClose) opts.onClose();
    }
    function onKey(event) { if (event.key === 'Escape') close(); }
    document.addEventListener('keydown', onKey);

    $('.modal-close', overlay).addEventListener('click', close);
    const cancelBtn = $('.modal-cancel', overlay);
    if (cancelBtn) cancelBtn.addEventListener('click', close);
    overlay.addEventListener('mousedown', (event) => { if (event.target === overlay) close(); });

    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!opts.onSubmit) return;
      errorBox.hidden = true;
      const submitBtn = $('.modal-submit', overlay);
      if (submitBtn) submitBtn.disabled = true;
      try {
        const keepOpen = await opts.onSubmit(form, modal);
        if (keepOpen !== true) close();
      } catch (err) {
        errorBox.textContent = err.message || String(err);
        errorBox.hidden = false;
      } finally {
        if (submitBtn) submitBtn.disabled = false;
      }
    });

    const modal = {
      overlay: overlay,
      form: form,
      close: close,
      setError(message) { errorBox.textContent = message; errorBox.hidden = false; }
    };
    if (opts.onOpen) opts.onOpen(modal);
    return modal;
  }

  function confirmDialog(opts) {
    return new Promise((resolve) => {
      let settled = false;
      openModal({
        title: opts.title || 'Confirm',
        html: '<p class="confirm-text">' + opts.message + '</p>',
        narrow: true,
        submitLabel: opts.confirmLabel || 'Delete',
        cancelLabel: opts.cancelLabel || 'Cancel',
        danger: opts.danger !== false,
        onSubmit: () => { settled = true; resolve(true); },
        onClose: () => { if (!settled) resolve(false); }
      });
    });
  }

  // -----------------------------------------------------------------------
  // Container (OU) helpers
  // -----------------------------------------------------------------------
  let containerCache = null;
  let containerCacheTime = 0;

  async function getContainers(force = false) {
    if (!force && containerCache && Date.now() - containerCacheTime < 10000) return containerCache;
    const data = await api('/ous');
    containerCache = data.containers;
    containerCacheTime = Date.now();
    return containerCache;
  }
  function invalidateContainers() { containerCache = null; }

  async function containerOptions(kind) {
    const containers = await getContainers();
    const root = containers[0];
    const ous = containers.slice(1);
    const options = [];
    if (kind === 'gpo') {
      options.push({ value: root.dn, label: META.domain + ' (domain root)' });
      options.push({ value: computersDn(), label: 'Computers container' });
      ous.forEach((ou) => options.push({ value: ou.dn, label: 'OU: ' + ou.name }));
      return options;
    }
    if (kind === 'computer') {
      options.push({ value: computersDn(), label: 'Computers (default container)' });
    } else if (kind === 'move') {
      options.push({ value: root.dn, label: META.domain + ' (domain root)' });
    } else {
      options.push({ value: usersDn(), label: 'Users (default container)' });
    }
    if (kind !== 'computer') options.push({ value: computersDn(), label: 'Computers container' });
    if (kind !== 'group') options.push({ value: usersDn(), label: 'Users container' });
    ous.forEach((ou) => options.push({ value: ou.dn, label: 'OU: ' + ou.name }));
    return options;
  }

  function showPageError(error) {
    view().innerHTML = '<div class="card"><div class="empty"><strong>Could not load this page</strong>' + esc(error.message || String(error)) + '</div></div>';
  }

  function readForm(form) {
    const values = {};
    Array.from(form.elements).forEach((element) => {
      if (!element.name) return;
      if (element.type === 'checkbox') values[element.name] = element.checked;
      else values[element.name] = element.value;
    });
    return values;
  }

  // -----------------------------------------------------------------------
  // Navigation & router
  // -----------------------------------------------------------------------
  const NAV_ITEMS = [
    { page: 'dashboard', label: 'Dashboard', icon: 'dashboard' },
    { page: 'users', label: 'Users', icon: 'users' },
    { page: 'groups', label: 'Groups', icon: 'groups' },
    { page: 'computers', label: 'Computers', icon: 'computers' },
    { page: 'ous', label: 'Organizational Units', icon: 'ous' },
    { page: 'dns', label: 'DNS', icon: 'dns' },
    { page: 'gpo', label: 'Group Policy', icon: 'gpo' },
    { page: 'shares', label: 'File Shares', icon: 'shares' },
    { page: 'domain', label: 'Domain Settings', icon: 'domain' },
    { page: 'system', label: 'System', icon: 'system' }
  ];

  function renderNav() {
    $('#nav').innerHTML = NAV_ITEMS.map((item) =>
      '<a class="nav-item" data-page="' + item.page + '" href="#/' + item.page + '">' + icon(item.icon) + '<span>' + esc(item.label) + '</span></a>'
    ).join('');
  }

  function markActiveNav(page) {
    $$('.nav-item').forEach((node) => node.classList.toggle('active', node.dataset.page === page));
  }

  function closeSidebar() {
    document.getElementById('sidebar').classList.remove('open');
    document.getElementById('sidebarBackdrop').classList.remove('show');
  }

  async function refreshUpdateBadge() {
    try {
      const update = await api('/system/update');
      const navItem = $('.nav-item[data-page="system"]');
      if (!navItem) return;
      let badge = $('.nav-badge', navItem);
      if (update && update.available) {
        if (!badge) {
          badge = document.createElement('span');
          badge.className = 'nav-badge';
          navItem.appendChild(badge);
        }
        badge.textContent = 'Update';
        navItem.classList.add('has-update');
        if (!sessionStorage.getItem('webUpdateNoticeShown')) {
          sessionStorage.setItem('webUpdateNoticeShown', '1');
          toast('Web console update available. Open System to install it.');
        }
      } else {
        if (badge) badge.remove();
        navItem.classList.remove('has-update');
      }
    } catch (err) { /* update status is optional */ }
  }

  function updateVersionHtml(info) {
    if (!info) return '<span class="hint">Unknown</span>';
    return '<span class="mono">' + esc(info.short || info.commit || '') + '</span> ' + esc(info.subject || '') +
      (info.date ? '<div class="cell-sub">' + esc(fmtDate(info.date)) + '</div>' : '');
  }

  function updateCardHtml(u) {
    const commits = u.commits || [];
    const blocked = !!(u.conflicts && u.conflicts.length);
    const hasUpdate = !!u.available;
    let body = '';
    if (u.error) body += '<div class="note warn">' + esc(u.error) + '</div>';
    if (hasUpdate) {
      body += '<div class="note">A web console update is available: ' + commits.length + ' commit' +
        (commits.length === 1 ? '' : 's') + ' change web console files. The Samba AD code base is not changed.</div>';
    }
    if (blocked) body += '<div class="note warn">' + esc(u.blockedReason || 'Local changes block the update.') + '</div>';
    body += '<div class="info-grid">' +
      infoItem('Installed web version', updateVersionHtml(u.current)) +
      infoItem('Latest in git', updateVersionHtml(u.latest)) +
      infoItem('Branch', esc(u.branch || '—')) +
      infoItem('Last checked', esc(u.checkedAt ? fmtDate(u.checkedAt) : 'Not checked yet')) +
      '</div>';
    if (commits.length) {
      body += '<div class="update-commits">' + commits.map((c) =>
        '<div class="update-commit"><span class="mono">' + esc(c.short) + '</span>' +
        '<span class="update-date">' + esc(fmtDate(c.date)) + '</span>' +
        '<span>' + esc(c.subject) + '</span></div>'
      ).join('') + '</div>';
    } else if (!u.error) {
      body += '<p class="hint" style="margin:12px 0 0">No new web console changes in the git repository.</p>';
    }
    if (u.lastUpdate) {
      const to = u.lastUpdate.to || {};
      body += '<p class="hint" style="margin:12px 0 0">Last update: ' + esc(fmtDate(u.lastUpdate.time)) +
        ' by ' + esc(u.lastUpdate.user || 'unknown') + ' to <span class="mono">' + esc(to.short || '') + '</span>' +
        (u.lastUpdate.backup ? ' · backup: <span class="mono">' + esc(u.lastUpdate.backup) + '</span>' : '') + '</p>';
    }
    return '<div class="card" id="updateCard">' +
      '<div class="card-head"><div><h2>Web console update</h2><div class="sub">Checks the git repository for changes in web/ and requirements.txt</div></div>' +
        '<div class="toolbar-right">' +
          '<button class="btn btn-ghost btn-sm" id="checkUpdateBtn" type="button">' + icon('refresh') + ' Check now</button>' +
          (hasUpdate ? '<button class="btn btn-primary btn-sm" id="applyUpdateBtn" type="button"' + (blocked ? ' disabled' : '') + '>Update web console</button>' : '') +
        '</div></div>' +
      '<div class="card-body">' + body + '</div>' +
    '</div>';
  }

  function waitForWebConsoleRestart() {
    toast('Web console update installed. Restarting the web console...');
    setTimeout(() => {
      const started = Date.now();
      const timer = setInterval(async () => {
        try {
          const res = await fetch('/api/system/update', { credentials: 'same-origin' });
          if (res.ok) {
            clearInterval(timer);
            window.location.reload();
            return;
          }
        } catch (err) { /* still restarting */ }
        if (Date.now() - started > 60000) {
          clearInterval(timer);
          toast('The web console did not come back in time. Refresh the page or check System logs.', 'error');
        }
      }, 2000);
    }, 5000);
  }

  const ROUTES = {
    dashboard: { title: 'Dashboard', render: renderDashboard },
    users: { title: 'Users', render: renderUsers },
    groups: { title: 'Groups', render: renderGroups },
    computers: { title: 'Computers', render: renderComputers },
    ous: { title: 'Organizational Units', render: renderOUs },
    dns: { title: 'DNS', render: renderDNS },
    gpo: { title: 'Group Policy', render: renderGPO },
    shares: { title: 'File Shares', render: renderShares },
    domain: { title: 'Domain Settings', render: renderDomain },
    system: { title: 'System', render: renderSystem }
  };

  function navigate() {
    const hash = window.location.hash.replace(/^#\/?/, '');
    const page = (hash.split('/')[0] || 'dashboard').toLowerCase();
    const route = ROUTES[page] || ROUTES.dashboard;
    markActiveNav(ROUTES[page] ? page : 'dashboard');
    document.getElementById('pageTitle').textContent = route.title;
    actionsBar().innerHTML = '';
    closeSidebar();
    refreshUpdateBadge();
    view().innerHTML = '<div class="loading"><span class="spinner"></span> Loading...</div>';
    Promise.resolve(route.render()).catch(showPageError);
  }

  // -----------------------------------------------------------------------
  // Dashboard
  // -----------------------------------------------------------------------
  function statCard(page, label, value, color, iconName) {
    return '<a class="card stat" data-page="' + page + '" href="#/' + page + '">' +
      '<span class="stat-icon ' + color + '">' + icon(iconName) + '</span>' +
      '<span><span class="stat-value">' + esc(value) + '</span><span class="stat-label" style="display:block">' + esc(label) + '</span></span>' +
      '</a>';
  }

  async function renderDashboard() {
    if (actionsBar().innerHTML.trim() === '') {
      actionsBar().innerHTML = '<button class="btn btn-ghost" id="dashRefresh">' + icon('refresh') + ' Refresh</button>';
      $('#dashRefresh').addEventListener('click', () => navigate());
    }
    const data = await api('/overview');
    let updateInfo = null;
    try { updateInfo = await api('/system/update'); } catch (err) { updateInfo = null; }
    const counts = data.counts || {};
    const levels = data.levels || {};
    const services = data.services || [];
    const fsmo = data.fsmo || [];
    const serviceLabel = (name) => name === 'samba' ? 'Samba AD DC' : (name === 'web' ? 'Web console' : name);
    view().innerHTML =
      ((updateInfo && updateInfo.available)
        ? '<div class="note">A web console update is available. <a href="#/system">Open System to install it.</a></div>'
        : '') +
      '<div class="stats-grid grid">' +
        statCard('users', 'Users', counts.users || 0, 'indigo', 'users') +
        statCard('groups', 'Groups', counts.groups || 0, 'green', 'groups') +
        statCard('computers', 'Computers', counts.computers || 0, 'blue', 'computers') +
        statCard('ous', 'Organizational Units', counts.ous || 0, 'amber', 'ous') +
        statCard('gpo', 'Group Policies', counts.gpos || 0, 'violet', 'gpo') +
      '</div>' +
      '<div class="grid two-col">' +
        '<div class="dash-stack">' +
          '<div class="card">' +
            '<div class="card-head"><div><h2>Domain</h2><div class="sub">Active Directory domain summary</div></div></div>' +
            '<div class="card-body"><div class="info-grid">' +
              infoItem('Domain name', esc(data.domain)) +
              infoItem('NetBIOS name', esc(data.netbios)) +
              infoItem('Realm', esc(data.realm)) +
              infoItem('Domain controller', esc(data.fqdn)) +
              infoItem('Forest functional level', esc(levels.forest || '—')) +
              infoItem('Domain functional level', esc(levels.domain || '—')) +
              infoItem('Samba version', esc(data.sambaVersion || '—')) +
              infoItem('DNS forwarders', esc(data.dnsForwarders || '—')) +
            '</div></div>' +
          '</div>' +
          '<div class="card">' +
            '<div class="card-head"><div><h2>Operations master roles</h2><div class="sub">FSMO role holders in this domain and forest</div></div></div>' +
            '<div class="table-wrap"><table class="table">' +
              '<thead><tr><th>Role</th><th>Role holder</th></tr></thead><tbody>' +
              (fsmo.length ? fsmo.map((role) =>
                '<tr><td class="cell-main">' + esc(role.role) + '</td><td><span class="badge badge-blue">' + esc(role.server || '—') + '</span></td></tr>'
              ).join('') : '<tr><td colspan="2" class="empty">No role information available</td></tr>') +
            '</tbody></table></div>' +
          '</div>' +
        '</div>' +
        '<div class="dash-stack">' +
          '<div class="card">' +
            '<div class="card-head"><div><h2>Services</h2><div class="sub">Supervised processes</div></div>' +
              '<button class="btn btn-ghost btn-sm" id="dashRestart">' + icon('refresh') + ' Restart Samba</button></div>' +
            '<div class="card-body">' +
              (services.length ? services.map((svc) =>
                '<div class="kv-row"><span class="k">' + esc(serviceLabel(svc.name)) +
                (svc.uptime ? ' <span class="hint">uptime ' + esc(svc.uptime) + '</span>' : '') + '</span>' +
                '<span class="v">' + (svc.state === 'RUNNING' ? '<span class="badge badge-green">Running</span>' :
                  '<span class="badge badge-red">' + esc(svc.state) + '</span>') + '</span></div>'
              ).join('') : '<div class="empty">No service information available</div>') +
            '</div>' +
          '</div>' +
          '<div class="card">' +
            '<div class="card-head"><div><h2>Backups</h2><div class="sub">Online domain backups</div></div>' +
              '<a class="btn btn-ghost btn-sm" href="#/system">Manage</a></div>' +
            '<div class="card-body">' +
              '<div class="kv-row"><span class="k">Stored backups</span><span class="v">' + esc((data.backups || {}).count || 0) + '</span></div>' +
              '<div class="kv-row"><span class="k">Latest backup</span><span class="v">' + esc(fmtDate((data.backups || {}).latest)) + '</span></div>' +
            '</div>' +
          '</div>' +
          '<div class="card card-pad">' +
            '<div class="section-title">Quick actions</div>' +
            '<div class="inline-row">' +
              '<a class="btn btn-ghost btn-sm" href="#/users">Add user</a>' +
              '<a class="btn btn-ghost btn-sm" href="#/dns">Manage DNS</a>' +
              '<a class="btn btn-ghost btn-sm" href="#/domain">Password policy</a>' +
            '</div>' +
          '</div>' +
        '</div>' +
      '</div>';

    const restartBtn = $('#dashRestart');
    if (restartBtn) {
      restartBtn.addEventListener('click', async () => {
        restartBtn.disabled = true;
        restartBtn.innerHTML = '<span class="spinner spin"></span> Restarting...';
        try {
          await api('/system/restart', { method: 'POST', body: { service: 'samba' } });
          toast('Samba restarted');
          navigate();
        } catch (err) {
          toast(err.message, 'error');
          restartBtn.disabled = false;
          restartBtn.innerHTML = icon('refresh') + ' Restart Samba';
        }
      });
    }
  }

  // -----------------------------------------------------------------------
  // Users
  // -----------------------------------------------------------------------
  let usersQuery = '';

  function userStatusBadges(user) {
    const badges = [];
    badges.push(user.enabled ? '<span class="badge badge-green">Enabled</span>' : '<span class="badge badge-red">Disabled</span>');
    if (user.locked) badges.push('<span class="badge badge-amber">Locked</span>');
    if (user.mustChangePassword && user.enabled) badges.push('<span class="badge badge-blue">Must change password</span>');
    if (user.cannotChangePassword) badges.push('<span class="badge badge-amber">Cannot change password</span>');
    return badges.join('');
  }

  function userRow(user) {
    return '<tr>' +
      '<td><div class="cell-main">' + esc(user.displayName) + (user.protected ? ' <span class="badge badge-gray">Built-in</span>' : '') + '</div>' +
        (user.description ? '<div class="cell-sub">' + esc(user.description) + '</div>' : '') + '</td>' +
      '<td><span class="mono">' + esc(user.username) + '</span></td>' +
      '<td>' + (user.email ? esc(user.email) : '<span class="hint">—</span>') + '</td>' +
      '<td><div class="badges">' + userStatusBadges(user) + '</div></td>' +
      '<td><div class="cell-dn" title="' + esc(user.ou) + '">' + esc(shortDn(user.ou)) + '</div></td>' +
      '<td class="right"><div class="actions"><button class="btn btn-ghost btn-sm" data-user-manage="' + esc(user.id) + '">Manage</button></div></td>' +
      '</tr>';
  }

  async function renderUsers() {
    actionsBar().innerHTML = '<button class="btn btn-primary" id="addUserBtn">' + icon('plus') + ' Add user</button>';
    $('#addUserBtn').addEventListener('click', () => {
      openCreateUserModal().catch((err) => toast(err.message, 'error'));
    });
    view().innerHTML =
      '<div class="page-bar">' +
        '<div class="page-bar-left"><div class="search-box">' + icon('search') +
          '<input class="input" id="userSearch" placeholder="Search users by name, username or email" value="' + esc(usersQuery) + '"></div></div>' +
        '<div class="hint" id="userCount"></div>' +
      '</div>' +
      '<div class="card"><div class="table-wrap"><table class="table">' +
        '<thead><tr><th>User</th><th>Username</th><th>Email</th><th>Status</th><th>Location</th><th class="right">Actions</th></tr></thead>' +
        '<tbody id="usersBody"><tr><td colspan="6"><div class="loading"><span class="spinner"></span> Loading...</div></td></tr></tbody>' +
      '</table></div></div>';

    const load = async () => {
      const data = await api('/users' + (usersQuery ? '?q=' + encodeURIComponent(usersQuery) : ''));
      const countEl = $('#userCount');
      if (countEl) countEl.textContent = data.total + (data.total === 1 ? ' user' : ' users');
      const body = $('#usersBody');
      if (!body) return;
      body.innerHTML = data.users.length ? data.users.map(userRow).join('') :
        '<tr><td colspan="6"><div class="empty"><strong>No users found</strong>Try a different search or add a new user.</div></td></tr>';
      $$('[data-user-manage]', body).forEach((btn) => {
        btn.addEventListener('click', () => {
          openUserModal(btn.dataset.userManage).catch((err) => toast(err.message, 'error'));
        });
      });
    };
    const onSearch = debounce((value) => {
      usersQuery = value;
      load().catch((err) => toast(err.message, 'error'));
    }, 250);
    $('#userSearch').addEventListener('input', (event) => onSearch(event.target.value));
    await load();
  }

  async function openCreateUserModal() {
    const containers = await containerOptions('user');
    const html =
      '<div class="section-title">Account</div>' +
      '<div class="field-row">' +
        inputField('Username', 'username', '', { required: true, placeholder: 'jdoe', hint: 'Up to 20 characters: letters, digits, dots, underscores, hyphens.' }) +
        inputField('Display name', 'displayName', '', { placeholder: 'John Doe', hint: 'Optional. Defaults to first and last name.' }) +
      '</div>' +
      '<div class="field-row">' + inputField('First name', 'givenName', '') + inputField('Last name', 'sn', '') + '</div>' +
      inputField('Email', 'mail', '', { type: 'email', placeholder: 'jdoe@' + META.domain }) +
      '<div class="field-row">' +
        inputField('Password', 'password', '', { type: 'password', required: true, autocomplete: 'new-password', hint: 'Minimum 7 characters. Must meet the domain password policy.' }) +
        inputField('Confirm password', 'confirm', '', { type: 'password', required: true, autocomplete: 'new-password' }) +
      '</div>' +
      selectField('Organizational unit', 'ou', containers, containers[0].value) +
      '<div class="section-title" style="margin-top:16px">Account options</div>' +
      checkField('Require password change at next sign-in', 'mustChange') +
      checkField('User cannot change password', 'cannotChange', false, 'Deny the Change Password permission to the user and Everyone, like RSAT.') +
      checkField('Password never expires', 'neverExpires') +
      checkField('Account is disabled', 'accountDisabled') +
      '<div class="section-title" style="margin-top:16px">Profile (optional)</div>' +
      '<div class="field-row">' + inputField('Job title', 'title', '') + inputField('Department', 'department', '') + '</div>' +
      '<div class="field-row">' + inputField('Telephone', 'telephoneNumber', '') + inputField('Office', 'physicalDeliveryOfficeName', '') + '</div>' +
      inputField('Description', 'description', '');
    openModal({
      title: 'Add user', html: html, wide: true, submitLabel: 'Create user',
      onSubmit: async (form) => {
        const values = readForm(form);
        if (values.password !== values.confirm) throw new Error('Passwords do not match.');
        if (values.mustChange && values.cannotChange) {
          throw new Error('A user who must change the password at next sign-in must be allowed to change it.');
        }
        await api('/users', {
          method: 'POST',
          body: {
            username: values.username, displayName: values.displayName, givenName: values.givenName,
            sn: values.sn, mail: values.mail, password: values.password, ou: values.ou,
            title: values.title, department: values.department, telephoneNumber: values.telephoneNumber,
            physicalDeliveryOfficeName: values.physicalDeliveryOfficeName, description: values.description,
            mustChange: values.mustChange, cannotChangePassword: values.cannotChange,
            passwordNeverExpires: values.neverExpires, accountDisabled: values.accountDisabled
          }
        });
        toast('User created');
        invalidateContainers();
        navigate();
      }
    });
  }

  const USER_FORM_FIELDS = [
    ['displayName', 'Display name', 'displayName'],
    ['givenName', 'First name', 'firstName'],
    ['sn', 'Last name', 'lastName'],
    ['mail', 'Email', 'email'],
    ['title', 'Job title', 'title'],
    ['department', 'Department', 'department'],
    ['company', 'Company', 'company'],
    ['telephoneNumber', 'Telephone', 'phone'],
    ['mobile', 'Mobile', 'mobile'],
    ['physicalDeliveryOfficeName', 'Office', 'office'],
    ['streetAddress', 'Street address', 'streetAddress'],
    ['l', 'City', 'city'],
    ['st', 'State / region', 'state'],
    ['postalCode', 'Postal code', 'postalCode'],
    ['homePhone', 'Home phone', 'homePhone']
  ];

  async function openUserModal(id) {
    const user = await api('/users/' + encodeURIComponent(id));
    const containers = await containerOptions('move');
    const groupItems = user.groups || [];
    const groupChips = groupItems.length
      ? groupItems.map((g) =>
          '<span class="chip' + (g.primary ? ' chip-primary' : '') + '">' + esc(g.name) +
          (g.primary
            ? ' <span class="chip-tag">Primary</span>'
            : '<button type="button" title="Remove from group" data-group-remove="' + esc(g.dn) + '">&times;</button>') +
          '</span>'
        ).join('')
      : '<span class="hint">Not a member of any group.</span>';
    const groupOptions = (user.availableGroups || []).map((g) => ({ value: g.dn, label: g.name }));
    const primaryOptions = groupItems.filter((g) => !g.primary).map((g) => ({ value: g.dn, label: g.name }));

    const userField = (name, label, key, opts = {}) => {
      const value = user[key || name];
      return inputField(label, 'f_' + name, value === undefined || value === null ? '' : value, opts);
    };
    const managerOptions = [{ value: '', label: '(No manager)' }]
      .concat((user.managers || []).map((m) => ({ value: m.dn, label: m.name + (m.username ? ' (' + m.username + ')' : '') })));
    const directReports = (user.directReports || []).length
      ? '<div class="chip-list">' + user.directReports.map((r) => '<span class="chip">' + esc(r.name) + '</span>').join('') + '</div>'
      : '<span class="hint">No direct reports.</span>';

    const tabs = [
      { id: 'general', label: 'General' },
      { id: 'address', label: 'Address' },
      { id: 'account', label: 'Account' },
      { id: 'profile', label: 'Profile' },
      { id: 'phones', label: 'Telephones' },
      { id: 'org', label: 'Organization' },
      { id: 'groups', label: 'Member Of' },
      { id: 'dialin', label: 'Dial-in' },
      { id: 'password', label: 'Password' }
    ];
    const saveProfileBtn = '<div class="inline-row" style="margin-top:12px"><button type="button" class="btn btn-primary js-save-profile">Save profile</button></div>';
    const accountErrorNote = user.cannotChangePasswordError
      ? '<div class="note warn">' + esc(user.cannotChangePasswordError) + '</div>' : '';

    let html =
      '<div class="info-grid">' +
        infoItem('Username', '<span class="mono">' + esc(user.username) + '</span>') +
        infoItem('User principal name', esc(user.upn || '—')) +
        infoItem('Account status', '<div class="badges">' + userStatusBadges(user) + '</div>') +
        infoItem('Location', '<span title="' + esc(user.ou) + '">' + esc(shortDn(user.ou)) + '</span>') +
        infoItem('Password last set', esc(fmtDate(user.passwordLastSet))) +
        infoItem('Account expires', esc(user.accountExpires ? fmtDate(user.accountExpires) : 'Never')) +
      '</div>' +
      '<hr class="divider">' +
      tabsBar(tabs) +
      '<div class="tab-panel" data-panel="general">' +
        '<div class="field-row">' +
          userField('givenName', 'First name', 'firstName') +
          userField('initials', 'Initials', 'initials') +
        '</div>' +
        '<div class="field-row">' +
          userField('sn', 'Last name', 'lastName') +
          userField('displayName', 'Display name', 'displayName', { required: true }) +
        '</div>' +
        userField('mail', 'Email', 'email', { type: 'email' }) +
        userField('description', 'Description', 'description') +
        '<div class="field-row">' +
          userField('physicalDeliveryOfficeName', 'Office', 'office') +
          userField('telephoneNumber', 'Telephone number', 'phone') +
        '</div>' +
        userField('wWWHomePage', 'Web page', 'webPage') +
        saveProfileBtn +
      '</div>' +
      '<div class="tab-panel" data-panel="address" hidden>' +
        userField('streetAddress', 'Street', 'streetAddress') +
        '<div class="field-row">' +
          userField('postOfficeBox', 'P.O. Box', 'poBox') +
          userField('l', 'City', 'city') +
        '</div>' +
        '<div class="field-row">' +
          userField('st', 'State / province', 'state') +
          userField('postalCode', 'Zip / Postal code', 'postalCode') +
        '</div>' +
        '<div class="field-row">' +
          userField('c', 'Country / region code', 'country', { placeholder: 'US' }) +
          userField('co', 'Country / region name', 'countryName') +
        '</div>' +
        saveProfileBtn +
      '</div>' +
      '<div class="tab-panel" data-panel="account" hidden>' +
        accountErrorNote +
        '<div class="field-row">' +
          userField('username', 'User logon name (pre-Windows 2000)', 'username', { required: true, hint: 'Up to 20 characters.' }) +
          userField('upn', 'User logon name', 'upn', { placeholder: user.username + '@' + META.realm }) +
        '</div>' +
        '<div class="section-title" style="margin-top:16px">Account options</div>' +
        checkField('User must change password at next logon', 'accMustChange', !!user.mustChangePassword) +
        checkField('User cannot change password', 'accCannotChange', !!user.cannotChangePassword, 'Deny the Change Password permission to the user and Everyone, like RSAT.') +
        checkField('Password never expires', 'accNeverExpires', !!user.passwordNeverExpires) +
        checkField('Store password using reversible encryption', 'accReversible', !!user.reversibleEncryption) +
        checkField('Account is disabled', 'accDisabled', !user.enabled) +
        checkField('Smart card is required for interactive logon', 'accSmartcard', !!user.smartcardRequired) +
        checkField('Account is sensitive and cannot be delegated', 'accNotDelegated', !!user.sensitiveCannotDelegate) +
        checkField('Use only Kerberos DES encryption types for this account', 'accUseDes', !!user.useDesKeyOnly) +
        checkField('This account supports Kerberos AES 128 bit encryption', 'accAes128', !!user.aes128) +
        checkField('This account supports Kerberos AES 256 bit encryption', 'accAes256', !!user.aes256) +
        checkField('Do not require Kerberos preauthentication', 'accDontReqPreauth', !!user.dontReqPreauth) +
        '<div class="section-title" style="margin-top:16px">Account expires</div>' +
        inputField('Account expires', 'accExpires', dateInputValue(user.accountExpires), { type: 'date', hint: 'Leave empty for never. The account expires at the end of this day.' }) +
        '<div class="section-title" style="margin-top:16px">Log on to</div>' +
        inputField('Computer names', 'accWorkstations', user.userWorkstations || '', { placeholder: 'PC01,PC02', hint: 'Comma-separated computer names. Leave empty to allow all computers.' }) +
        '<div class="section-title" style="margin-top:16px">Logon hours</div>' +
        logonHoursHtml(user.logonHours) +
        '<div class="inline-row" style="margin-top:12px"><button type="button" class="btn btn-primary" id="saveUserAccount">Save account settings</button></div>' +
      '</div>' +
      '<div class="tab-panel" data-panel="profile" hidden>' +
        userField('profilePath', 'Profile path', 'profilePath', { placeholder: '\\\\dc1\\profiles\\jdoe' }) +
        userField('scriptPath', 'Logon script', 'scriptPath', { placeholder: 'logon.bat' }) +
        '<div class="field-row">' +
          userField('homeDirectory', 'Home folder (local or UNC path)', 'homeDirectory', { placeholder: '\\\\dc1\\home\\jdoe' }) +
          userField('homeDrive', 'Connect drive letter', 'homeDrive', { placeholder: 'H:' }) +
        '</div>' +
        saveProfileBtn +
      '</div>' +
      '<div class="tab-panel" data-panel="phones" hidden>' +
        '<div class="field-row">' +
          userField('homePhone', 'Home', 'homePhone') +
          userField('pager', 'Pager', 'pager') +
        '</div>' +
        '<div class="field-row">' +
          userField('mobile', 'Mobile', 'mobile') +
          userField('facsimileTelephoneNumber', 'Fax', 'fax') +
        '</div>' +
        userField('ipPhone', 'IP phone', 'ipPhone') +
        textareaField('Notes', 'f_info', user.notes || '') +
        saveProfileBtn +
      '</div>' +
      '<div class="tab-panel" data-panel="org" hidden>' +
        '<div class="field-row">' +
          userField('title', 'Job title', 'title') +
          userField('department', 'Department', 'department') +
        '</div>' +
        userField('company', 'Company', 'company') +
        selectField('Manager', 'f_manager', managerOptions, user.manager || '') +
        '<div class="section-title" style="margin-top:16px">Direct reports</div>' +
        directReports +
        saveProfileBtn +
      '</div>' +
      '<div class="tab-panel" data-panel="groups" hidden>' +
        '<div class="section-title">Member of</div>' +
        '<div class="chip-list" style="margin-bottom:10px">' + groupChips + '</div>' +
        (groupOptions.length
          ? '<div class="inline-row">' +
              selectField('Add to group', 'addGroup', groupOptions, groupOptions[0].value) +
              '<button type="button" class="btn btn-ghost" id="addUserToGroup">Add to group</button>' +
            '</div>'
          : '') +
        (primaryOptions.length
          ? '<div class="inline-row" style="margin-top:14px">' +
              selectField('Set primary group', 'primaryGroup', primaryOptions, primaryOptions[0].value) +
              '<button type="button" class="btn btn-ghost" id="setPrimaryGroupBtn">Set primary group</button>' +
            '</div>'
          : '') +
        '<div class="hint" style="margin-top:10px">The primary group is stored in the user primaryGroupID attribute, as in RSAT.</div>' +
      '</div>' +
      '<div class="tab-panel" data-panel="dialin" hidden>' +
        selectField('Network Access Permission', 'dialIn', [
          { value: 'policy', label: 'Control access through NPS Network Policy' },
          { value: 'allow', label: 'Allow access' },
          { value: 'deny', label: 'Deny access' }
        ], user.dialIn || 'policy') +
        '<div class="hint" style="margin-bottom:12px">Stored in msNPAllowDialin. This console does not include an NPS/RADIUS server.</div>' +
        '<div class="inline-row"><button type="button" class="btn btn-primary" id="saveUserDialIn">Save dial-in settings</button></div>' +
      '</div>' +
      '<div class="tab-panel" data-panel="password" hidden>' +
        (user.protected
          ? '<div class="note warn">This account is protected. Change the Administrator password with the setup environment or samba-tool.</div>'
          : '<div class="field-row">' +
              inputField('New password', 'newPassword', '', { type: 'password', autocomplete: 'new-password' }) +
              inputField('Confirm password', 'newPasswordConfirm', '', { type: 'password', autocomplete: 'new-password' }) +
            '</div>' +
            checkField('Require password change at next sign-in', 'pwdMustChange') +
            '<div class="inline-row"><button type="button" class="btn btn-ghost" id="setUserPassword">' + icon('key') + ' Set password</button></div>') +
      '</div>' +
      '<hr class="divider">' +
      '<div class="section-title">Account actions</div>' +
      '<div class="inline-row">' +
        '<button type="button" class="btn ' + (user.enabled ? 'btn-danger-ghost' : 'btn-ghost') + '" id="toggleUserState">' +
          (user.enabled ? 'Disable account' : 'Enable account') + '</button>' +
        (user.locked ? '<button type="button" class="btn btn-ghost" id="unlockUser">Unlock account</button>' : '') +
      '</div>' +
      '<div style="margin-top:14px">' +
        selectField('Move to container', 'moveParent', containers, user.ou) +
        '<div class="inline-row"><button type="button" class="btn btn-ghost" id="moveUser">Move user</button>' +
        (user.protected ? '' : '<button type="button" class="btn btn-danger-ghost" id="deleteUser" style="margin-left:auto">' + icon('trash') + ' Delete user</button>') +
        '</div>' +
      '</div>';

    const modal = openModal({
      title: user.displayName, html: html, wide: true, hideSubmit: true,
      onClose: () => {}
    });
    bindTabs(modal.overlay);
    const form = modal.form;

    const reopen = () => { modal.close(); openUserModal(id).catch((err) => toast(err.message, 'error')); };
    const bind = (selector, handler) => {
      const el = $(selector, modal.overlay);
      if (el) el.addEventListener('click', async () => {
        el.disabled = true;
        try { await handler(); } catch (err) { modal.setError(err.message); } finally { if (el) el.disabled = false; }
      });
    };

    const PROFILE_FIELDS = [
      'displayName', 'givenName', 'initials', 'sn', 'mail', 'description',
      'physicalDeliveryOfficeName', 'telephoneNumber', 'wWWHomePage',
      'streetAddress', 'postOfficeBox', 'l', 'st', 'postalCode', 'c', 'co',
      'homePhone', 'pager', 'mobile', 'facsimileTelephoneNumber', 'ipPhone', 'info',
      'title', 'department', 'company', 'profilePath', 'scriptPath', 'homeDirectory', 'homeDrive'
    ];
    const saveProfile = async () => {
      const body = {};
      PROFILE_FIELDS.forEach((name) => {
        const el = form.elements['f_' + name];
        if (el) body[name] = el.value;
      });
      if (form.elements.f_manager) body.manager = form.elements.f_manager.value;
      await api('/users/' + encodeURIComponent(id), { method: 'PATCH', body: body });
      toast('Profile saved');
      reopen();
    };
    $$('.js-save-profile', modal.overlay).forEach((btn) => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try { await saveProfile(); } catch (err) { modal.setError(err.message); btn.disabled = false; }
    }));

    bind('#saveUserAccount', async () => {
      const mustChange = form.elements.accMustChange.checked;
      const cannotChange = form.elements.accCannotChange.checked;
      if (mustChange && cannotChange) {
        throw new Error('A user who must change the password at next logon must be allowed to change it.');
      }
      const days = [];
      for (let day = 0; day < 7; day += 1) {
        let row = '';
        for (let hour = 0; hour < 24; hour += 1) {
          const box = form.querySelector('input[data-logonday="' + day + '"][data-logonhour="' + hour + '"]');
          row += (box && box.checked) ? '1' : '0';
        }
        days.push(row);
      }
      const body = {
        username: form.elements.f_username.value,
        upn: form.elements.f_upn.value,
        mustChange: mustChange,
        cannotChangePassword: cannotChange,
        passwordNeverExpires: form.elements.accNeverExpires.checked,
        reversibleEncryption: form.elements.accReversible.checked,
        enabled: !form.elements.accDisabled.checked,
        smartcardRequired: form.elements.accSmartcard.checked,
        sensitiveCannotDelegate: form.elements.accNotDelegated.checked,
        useDesKeyOnly: form.elements.accUseDes.checked,
        aes128: form.elements.accAes128.checked,
        aes256: form.elements.accAes256.checked,
        dontReqPreauth: form.elements.accDontReqPreauth.checked,
        accountExpires: form.elements.accExpires.value,
        userWorkstations: form.elements.accWorkstations.value,
        logonHours: days
      };
      await api('/users/' + encodeURIComponent(id) + '/account', { method: 'POST', body: body });
      toast('Account settings saved');
      reopen();
    });

    bind('#saveUserDialIn', async () => {
      await api('/users/' + encodeURIComponent(id) + '/account', {
        method: 'POST', body: { dialIn: form.elements.dialIn.value }
      });
      toast('Dial-in settings saved');
      reopen();
    });

    bind('#setUserPassword', async () => {
      const password = form.elements.newPassword.value;
      const confirm = form.elements.newPasswordConfirm.value;
      if (password.length < 7) throw new Error('Password must be at least 7 characters.');
      if (password !== confirm) throw new Error('Passwords do not match.');
      await api('/users/' + encodeURIComponent(id) + '/password', {
        method: 'POST',
        body: { password: password, confirm: confirm, mustChange: form.elements.pwdMustChange.checked }
      });
      toast('Password updated');
      reopen();
    });

    const addGroupBtn = $('#addUserToGroup', modal.overlay);
    if (addGroupBtn) addGroupBtn.addEventListener('click', async () => {
      try {
        await api('/users/' + encodeURIComponent(id) + '/groups', {
          method: 'POST', body: { group: form.elements.addGroup.value, action: 'add' }
        });
        toast('Added to group');
        reopen();
      } catch (err) { modal.setError(err.message); }
    });

    bind('#setPrimaryGroupBtn', async () => {
      await api('/users/' + encodeURIComponent(id) + '/primary-group', {
        method: 'POST', body: { group: form.elements.primaryGroup.value }
      });
      toast('Primary group changed');
      reopen();
    });

    $$('[data-group-remove]', modal.overlay).forEach((btn) => btn.addEventListener('click', async () => {
      try {
        await api('/users/' + encodeURIComponent(id) + '/groups', {
          method: 'POST', body: { group: btn.dataset.groupRemove, action: 'remove' }
        });
        toast('Removed from group');
        reopen();
      } catch (err) { modal.setError(err.message); }
    }));

    bind('#toggleUserState', async () => {
      await api('/users/' + encodeURIComponent(id) + '/state', { method: 'POST', body: { enabled: !user.enabled } });
      toast(user.enabled ? 'Account disabled' : 'Account enabled');
      invalidateContainers();
      navigate();
      modal.close();
    });

    bind('#unlockUser', async () => {
      await api('/users/' + encodeURIComponent(id) + '/unlock', { method: 'POST', body: {} });
      toast('Account unlocked');
      reopen();
    });

    bind('#moveUser', async () => {
      const target = form.elements.moveParent.value;
      if (target.toLowerCase() === user.ou.toLowerCase()) throw new Error('Choose a different container.');
      await api('/users/' + encodeURIComponent(id) + '/move', { method: 'POST', body: { parent: target } });
      toast('User moved');
      invalidateContainers();
      navigate();
      modal.close();
    });

    const deleteBtn = $('#deleteUser', modal.overlay);
    if (deleteBtn) deleteBtn.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Delete user',
        message: 'Delete user <strong>' + esc(user.displayName) + '</strong> (<span class="mono">' + esc(user.username) + '</span>)? This cannot be undone.',
        confirmLabel: 'Delete user'
      });
      if (!confirmed) return;
      try {
        await api('/users/' + encodeURIComponent(id), { method: 'DELETE' });
        toast('User deleted');
        invalidateContainers();
        modal.close();
        navigate();
      } catch (err) { modal.setError(err.message); }
    });
  }

  // -----------------------------------------------------------------------
  // Groups
  // -----------------------------------------------------------------------
  let groupsQuery = '';

  function groupRow(group) {
    return '<tr>' +
      '<td><div class="cell-main">' + esc(group.name) + (group.protected ? ' <span class="badge badge-gray">Built-in</span>' : '') + '</div>' +
        '<div class="cell-sub">' + esc(group.displayName !== group.name ? group.displayName : (group.description || '')) + '</div></td>' +
      '<td><span class="badge badge-violet">' + esc(group.scope) + '</span> <span class="badge badge-gray">' + (group.security ? 'Security' : 'Distribution') + '</span></td>' +
      '<td>' + esc(group.memberCount) + '</td>' +
      '<td><div class="cell-dn" title="' + esc(group.ou) + '">' + esc(shortDn(group.ou)) + '</div></td>' +
      '<td class="right"><div class="actions">' +
        '<button class="btn btn-ghost btn-sm" data-group-manage="' + esc(group.id) + '">Manage</button>' +
        (group.protected ? '' : '<button class="btn btn-danger-ghost btn-sm" data-group-delete="' + esc(group.id) + '" data-group-name="' + esc(group.name) + '">Delete</button>') +
      '</div></td></tr>';
  }

  async function renderGroups() {
    actionsBar().innerHTML = '<button class="btn btn-primary" id="addGroupBtn">' + icon('plus') + ' Add group</button>';
    $('#addGroupBtn').addEventListener('click', () => {
      openCreateGroupModal().catch((err) => toast(err.message, 'error'));
    });
    view().innerHTML =
      '<div class="page-bar">' +
        '<div class="page-bar-left"><div class="search-box">' + icon('search') +
          '<input class="input" id="groupSearch" placeholder="Search groups by name or description" value="' + esc(groupsQuery) + '"></div></div>' +
        '<div class="hint" id="groupCount"></div>' +
      '</div>' +
      '<div class="card"><div class="table-wrap"><table class="table">' +
        '<thead><tr><th>Group</th><th>Type</th><th>Members</th><th>Location</th><th class="right">Actions</th></tr></thead>' +
        '<tbody id="groupsBody"><tr><td colspan="5"><div class="loading"><span class="spinner"></span> Loading...</div></td></tr></tbody>' +
      '</table></div></div>';

    const load = async () => {
      const data = await api('/groups' + (groupsQuery ? '?q=' + encodeURIComponent(groupsQuery) : ''));
      const countEl = $('#groupCount');
      if (countEl) countEl.textContent = data.total + (data.total === 1 ? ' group' : ' groups');
      const body = $('#groupsBody');
      if (!body) return;
      body.innerHTML = data.groups.length ? data.groups.map(groupRow).join('') :
        '<tr><td colspan="5"><div class="empty"><strong>No groups found</strong>Try a different search or add a new group.</div></td></tr>';
      $$('[data-group-manage]', body).forEach((btn) => btn.addEventListener('click', () => {
        openGroupModal(btn.dataset.groupManage).catch((err) => toast(err.message, 'error'));
      }));
      $$('[data-group-delete]', body).forEach((btn) => btn.addEventListener('click', async () => {
        const confirmed = await confirmDialog({
          title: 'Delete group',
          message: 'Delete group <strong>' + esc(btn.dataset.groupName) + '</strong>? Group memberships are removed with it.',
          confirmLabel: 'Delete group'
        });
        if (!confirmed) return;
        try {
          await api('/groups/' + encodeURIComponent(btn.dataset.groupDelete), { method: 'DELETE' });
          toast('Group deleted');
          load().catch((err) => toast(err.message, 'error'));
        } catch (err) { toast(err.message, 'error'); }
      }));
    };
    const onSearch = debounce((value) => {
      groupsQuery = value;
      load().catch((err) => toast(err.message, 'error'));
    }, 250);
    $('#groupSearch').addEventListener('input', (event) => onSearch(event.target.value));
    await load();
  }

  async function openCreateGroupModal() {
    const containers = await containerOptions('group');
    const html =
      inputField('Group name', 'name', '', { required: true, placeholder: 'Helpdesk', hint: 'Used as the group logon name. Up to 64 characters.' }) +
      '<div class="field-row">' +
        selectField('Group scope', 'scope', [
          { value: 'Global', label: 'Global' },
          { value: 'Domain Local', label: 'Domain Local' },
          { value: 'Universal', label: 'Universal' }
        ], 'Global') +
        selectField('Group type', 'category', [
          { value: 'security', label: 'Security' },
          { value: 'distribution', label: 'Distribution' }
        ], 'security') +
      '</div>' +
      selectField('Organizational unit', 'ou', containers, containers[0].value) +
      inputField('Display name', 'displayName', '', { hint: 'Optional. Defaults to the group name.' }) +
      inputField('Description', 'description', '') +
      inputField('Email', 'mail', '', { type: 'email' }) +
      inputField('Notes', 'notes', '');
    openModal({
      title: 'Add group', html: html, submitLabel: 'Create group',
      onSubmit: async (form) => {
        const values = readForm(form);
        await api('/groups', {
          method: 'POST',
          body: {
            name: values.name, scope: values.scope, security: values.category === 'security',
            ou: values.ou, displayName: values.displayName, description: values.description,
            mail: values.mail, notes: values.notes
          }
        });
        toast('Group created');
        invalidateContainers();
        navigate();
      }
    });
  }

  async function openGroupModal(id) {
    const group = await api('/groups/' + encodeURIComponent(id));
    const [usersData, computersData, groupsData] = await Promise.all([api('/users'), api('/computers'), api('/groups')]);
    const memberDns = new Set(group.members.map((m) => m.dn.toLowerCase()));
    const candidates = [];
    usersData.users.forEach((u) => {
      if (!memberDns.has(u.dn.toLowerCase())) candidates.push({ value: u.dn, label: 'User: ' + u.displayName + ' (' + u.username + ')' });
    });
    computersData.computers.forEach((c) => {
      if (!memberDns.has(c.dn.toLowerCase())) candidates.push({ value: c.dn, label: 'Computer: ' + c.name });
    });
    groupsData.groups.forEach((g) => {
      if (!memberDns.has(g.dn.toLowerCase()) && g.dn.toLowerCase() !== group.dn.toLowerCase()) candidates.push({ value: g.dn, label: 'Group: ' + g.name });
    });

    const membersHtml = group.members.length
      ? '<div class="table-wrap"><table class="table"><tbody>' + group.members.map((m) =>
          '<tr><td><span class="cell-main">' + esc(m.name) + '</span>' +
            (m.username ? ' <span class="hint mono">' + esc(m.username) + '</span>' : '') + '</td>' +
          '<td><span class="badge ' + (m.type === 'user' ? 'badge-blue' : (m.type === 'computer' ? 'badge-amber' : 'badge-violet')) + '">' + esc(m.type) + '</span></td>' +
          '<td class="right"><button type="button" class="btn btn-danger-ghost btn-sm" data-member-remove="' + esc(m.dn) + '">Remove</button></td></tr>'
        ).join('') + '</tbody></table></div>'
      : '<div class="empty" style="padding:18px">This group has no members.</div>';

    const managerOptions = [{ value: '', label: '(None)' }]
      .concat(usersData.users.map((u) => ({ value: u.dn, label: 'User: ' + u.displayName + ' (' + u.username + ')' })))
      .concat(groupsData.groups.filter((g) => g.dn.toLowerCase() !== group.dn.toLowerCase()).map((g) => ({ value: g.dn, label: 'Group: ' + g.name })))
      .concat(computersData.computers.map((c) => ({ value: c.dn, label: 'Computer: ' + c.name })));
    const memberOf = group.memberOf || [];
    const memberOfDns = new Set(memberOf.map((g) => g.dn.toLowerCase()));
    const parentCandidates = groupsData.groups
      .filter((g) => g.dn.toLowerCase() !== group.dn.toLowerCase() && !memberOfDns.has(g.dn.toLowerCase()))
      .map((g) => ({ value: g.id, label: g.name }));
    const memberOfHtml = memberOf.length
      ? '<div class="chip-list">' + memberOf.map((g) =>
          '<span class="chip">' + esc(g.name) +
          '<button type="button" title="Remove from parent group" data-parent-remove="' + esc(g.id) + '">&times;</button></span>'
        ).join('') + '</div>'
      : '<span class="hint">This group is not a member of another group.</span>';

    const html =
      '<div class="info-grid">' +
        infoItem('Group name', esc(group.displayName)) +
        infoItem('Logon name', '<span class="mono">' + esc(group.name) + '</span>') +
        infoItem('Scope', esc(group.scope)) +
        infoItem('Type', group.security ? 'Security' : 'Distribution') +
        infoItem('Location', esc(shortDn(group.ou))) +
        infoItem('Members', esc(group.memberCount)) +
      '</div>' +
      '<hr class="divider">' +
      '<div class="section-title">Details</div>' +
      '<div class="field-row">' + inputField('Display name', 'displayName', group.displayName) + inputField('Email', 'mail', group.mail || '', { type: 'email' }) + '</div>' +
      inputField('Description', 'description', group.description || '') +
      inputField('Notes', 'notes', group.notes || '') +
      selectField('Managed by', 'managedBy', managerOptions, group.managedBy || '') +
      '<div class="inline-row" style="margin-top:12px"><button type="button" class="btn btn-primary" id="saveGroupDetails">Save details</button></div>' +
      '<hr class="divider">' +
      '<div class="section-title">Members</div>' +
      membersHtml +
      (candidates.length
        ? '<div class="inline-row" style="margin-top:12px">' +
            selectField('Add member', 'newMember', candidates, candidates[0].value) +
            '<button type="button" class="btn btn-ghost" id="addMemberBtn">Add member</button>' +
          '</div>'
        : '<div class="hint" style="margin-top:10px">No objects are available to add.</div>') +
      '<hr class="divider">' +
      '<div class="section-title">Member Of</div>' +
      '<div style="margin-bottom:10px">' + memberOfHtml + '</div>' +
      (parentCandidates.length
        ? '<div class="inline-row">' +
            selectField('Add to group', 'newParent', parentCandidates, parentCandidates[0].value) +
            '<button type="button" class="btn btn-ghost" id="addParentBtn">Add to group</button>' +
          '</div>'
        : '<div class="hint" style="margin-top:10px">No other groups are available.</div>') +
      (group.protected ? '' :
        '<hr class="divider"><div style="display:flex;justify-content:flex-end">' +
        '<button type="button" class="btn btn-danger-ghost" id="deleteGroupBtn">' + icon('trash') + ' Delete group</button></div>');

    const modal = openModal({ title: 'Group: ' + group.displayName, html: html, wide: true, hideSubmit: true });
    const form = modal.form;
    const reopen = () => { modal.close(); openGroupModal(id).catch((err) => toast(err.message, 'error')); };

    const saveBtn = $('#saveGroupDetails', modal.overlay);
    saveBtn.addEventListener('click', async () => {
      saveBtn.disabled = true;
      try {
        await api('/groups/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: {
            displayName: form.elements.displayName.value,
            mail: form.elements.mail.value,
            description: form.elements.description.value,
            notes: form.elements.notes.value,
            managedBy: form.elements.managedBy.value
          }
        });
        toast('Group details saved');
        reopen();
      } catch (err) { modal.setError(err.message); } finally { saveBtn.disabled = false; }
    });

    const addParentBtn = $('#addParentBtn', modal.overlay);
    if (addParentBtn) addParentBtn.addEventListener('click', async () => {
      try {
        await api('/groups/' + encodeURIComponent(form.elements.newParent.value) + '/members', {
          method: 'POST', body: { member: group.dn, action: 'add' }
        });
        toast('Added to parent group');
        reopen();
      } catch (err) { modal.setError(err.message); }
    });

    $$('[data-parent-remove]', modal.overlay).forEach((btn) => btn.addEventListener('click', async () => {
      try {
        await api('/groups/' + encodeURIComponent(btn.dataset.parentRemove) + '/members', {
          method: 'POST', body: { member: group.dn, action: 'remove' }
        });
        toast('Removed from parent group');
        reopen();
      } catch (err) { modal.setError(err.message); }
    }));

    const addBtn = $('#addMemberBtn', modal.overlay);
    if (addBtn) addBtn.addEventListener('click', async () => {
      addBtn.disabled = true;
      try {
        await api('/groups/' + encodeURIComponent(id) + '/members', {
          method: 'POST', body: { member: form.elements.newMember.value, action: 'add' }
        });
        toast('Member added');
        reopen();
      } catch (err) { modal.setError(err.message); addBtn.disabled = false; }
    });

    $$('[data-member-remove]', modal.overlay).forEach((btn) => btn.addEventListener('click', async () => {
      try {
        await api('/groups/' + encodeURIComponent(id) + '/members', {
          method: 'POST', body: { member: btn.dataset.memberRemove, action: 'remove' }
        });
        toast('Member removed');
        reopen();
      } catch (err) { modal.setError(err.message); }
    }));

    const deleteBtn = $('#deleteGroupBtn', modal.overlay);
    if (deleteBtn) deleteBtn.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Delete group',
        message: 'Delete group <strong>' + esc(group.displayName) + '</strong>? This cannot be undone.',
        confirmLabel: 'Delete group'
      });
      if (!confirmed) return;
      try {
        await api('/groups/' + encodeURIComponent(id), { method: 'DELETE' });
        toast('Group deleted');
        modal.close();
        navigate();
      } catch (err) { modal.setError(err.message); }
    });
  }

  // -----------------------------------------------------------------------
  // Computers
  // -----------------------------------------------------------------------
  let computersQuery = '';

  function computerRow(computer) {
    return '<tr>' +
      '<td><div class="cell-main">' + esc(computer.name) + '</div><div class="cell-sub mono">' + esc(computer.sam) + '</div></td>' +
      '<td>' + (computer.dnsHostName ? '<span class="mono">' + esc(computer.dnsHostName) + '</span>' : '<span class="hint">—</span>') + '</td>' +
      '<td>' + (computer.os ? esc(computer.os) + (computer.osVersion ? '<div class="cell-sub">' + esc(computer.osVersion) + '</div>' : '') : '<span class="hint">—</span>') + '</td>' +
      '<td>' + (computer.enabled ? '<span class="badge badge-green">Enabled</span>' : '<span class="badge badge-red">Disabled</span>') + '</td>' +
      '<td><div class="cell-dn" title="' + esc(computer.ou) + '">' + esc(shortDn(computer.ou)) + '</div></td>' +
      '<td class="right"><div class="actions">' +
        '<button class="btn btn-ghost btn-sm" data-computer-manage="' + esc(computer.id) + '">Manage</button>' +
      '</div></td></tr>';
  }

  async function renderComputers() {
    actionsBar().innerHTML = '<button class="btn btn-primary" id="addComputerBtn">' + icon('plus') + ' Prestage computer</button>';
    $('#addComputerBtn').addEventListener('click', () => {
      openCreateComputerModal().catch((err) => toast(err.message, 'error'));
    });
    view().innerHTML =
      '<div class="page-bar">' +
        '<div class="page-bar-left"><div class="search-box">' + icon('search') +
          '<input class="input" id="computerSearch" placeholder="Search computers by name, DNS name or description" value="' + esc(computersQuery) + '"></div></div>' +
        '<div class="hint" id="computerCount"></div>' +
      '</div>' +
      '<div class="card"><div class="table-wrap"><table class="table">' +
        '<thead><tr><th>Computer</th><th>DNS name</th><th>Operating system</th><th>Status</th><th>Location</th><th class="right">Actions</th></tr></thead>' +
        '<tbody id="computersBody"><tr><td colspan="6"><div class="loading"><span class="spinner"></span> Loading...</div></td></tr></tbody>' +
      '</table></div></div>';

    const load = async () => {
      const data = await api('/computers' + (computersQuery ? '?q=' + encodeURIComponent(computersQuery) : ''));
      const countEl = $('#computerCount');
      if (countEl) countEl.textContent = data.total + (data.total === 1 ? ' computer' : ' computers');
      const body = $('#computersBody');
      if (!body) return;
      body.innerHTML = data.computers.length ? data.computers.map(computerRow).join('') :
        '<tr><td colspan="6"><div class="empty"><strong>No computers found</strong>Computers appear here after they join the domain, or prestage one.</div></td></tr>';
      $$('[data-computer-manage]', body).forEach((btn) => btn.addEventListener('click', () => {
        openComputerModal(btn.dataset.computerManage).catch((err) => toast(err.message, 'error'));
      }));
    };
    const onSearch = debounce((value) => {
      computersQuery = value;
      load().catch((err) => toast(err.message, 'error'));
    }, 250);
    $('#computerSearch').addEventListener('input', (event) => onSearch(event.target.value));
    await load();
  }

  async function openCreateComputerModal() {
    const containers = await containerOptions('computer');
    const html =
      '<div class="note">Use prestaging to create the computer account before the machine joins the domain.</div>' +
      inputField('Computer name', 'name', '', { required: true, placeholder: 'PC-001', hint: 'NetBIOS name, up to 15 characters (the $ suffix is added automatically).' }) +
      selectField('Organizational unit', 'ou', containers, containers[0].value) +
      inputField('Description', 'description', '') +
      inputField('Location', 'location', '') +
      '<div class="field-row">' +
        inputField('Operating system', 'operatingSystem', '', { placeholder: 'Windows 11 Pro' }) +
        inputField('Operating system version', 'operatingSystemVersion', '', { placeholder: '10.0.22631' }) +
      '</div>';
    openModal({
      title: 'Prestage computer', html: html, submitLabel: 'Create computer',
      onSubmit: async (form) => {
        const values = readForm(form);
        await api('/computers', {
          method: 'POST',
          body: {
            name: values.name, ou: values.ou, description: values.description, location: values.location,
            operatingSystem: values.operatingSystem, operatingSystemVersion: values.operatingSystemVersion
          }
        });
        toast('Computer account created');
        invalidateContainers();
        navigate();
      }
    });
  }

  async function openComputerModal(id) {
    const computer = await api('/computers/' + encodeURIComponent(id));
    const containers = await containerOptions('move');
    const [usersData, groupsData, computersData] = await Promise.all([api('/users'), api('/groups'), api('/computers')]);
    const managerOptions = [{ value: '', label: '(None)' }]
      .concat(usersData.users.map((u) => ({ value: u.dn, label: 'User: ' + u.displayName + ' (' + u.username + ')' })))
      .concat(groupsData.groups.map((g) => ({ value: g.dn, label: 'Group: ' + g.name })))
      .concat(computersData.computers.filter((c) => c.dn.toLowerCase() !== computer.dn.toLowerCase()).map((c) => ({ value: c.dn, label: 'Computer: ' + c.name })));
    const groupChips = (computer.groups || []).length
      ? computer.groups.map((g) =>
          '<span class="chip">' + esc(g.name) +
          '<button type="button" title="Remove from group" data-computer-group-remove="' + esc(g.dn) + '">&times;</button></span>'
        ).join('')
      : '<span class="hint">Not a member of any group.</span>';
    const groupOptions = (computer.availableGroups || []).map((g) => ({ value: g.dn, label: g.name }));
    const tabs = [
      { id: 'general', label: 'General' },
      { id: 'os', label: 'Operating System' },
      { id: 'memberof', label: 'Member Of' },
      { id: 'delegation', label: 'Delegation' }
    ];
    const saveBtn = '<div class="inline-row" style="margin-top:12px"><button type="button" class="btn btn-primary js-save-computer">Save details</button></div>';
    const html =
      '<div class="info-grid">' +
        infoItem('Computer name', esc(computer.name)) +
        infoItem('SAM account name', '<span class="mono">' + esc(computer.sam) + '</span>') +
        infoItem('DNS host name', esc(computer.dnsHostName || '—')) +
        infoItem('Status', computer.enabled ? '<span class="badge badge-green">Enabled</span>' : '<span class="badge badge-red">Disabled</span>') +
        infoItem('Operating system', esc(computer.os ? computer.os + (computer.osVersion ? ' (' + computer.osVersion + ')' : '') : '—')) +
        infoItem('Created', esc(fmtDate(computer.whenCreated))) +
      '</div>' +
      '<hr class="divider">' +
      tabsBar(tabs) +
      '<div class="tab-panel" data-panel="general">' +
        '<div class="field-row">' + inputField('Description', 'description', computer.description || '') + inputField('Location', 'location', computer.location || '') + '</div>' +
        selectField('Managed by', 'managedBy', managerOptions, computer.managedBy || '') +
        saveBtn +
      '</div>' +
      '<div class="tab-panel" data-panel="os" hidden>' +
        '<div class="note">These fields are usually filled in by the computer when it joins. You can edit them here.</div>' +
        '<div class="field-row">' +
          inputField('Operating system', 'operatingSystem', computer.os || '') +
          inputField('Operating system version', 'operatingSystemVersion', computer.osVersion || '') +
        '</div>' +
        saveBtn +
      '</div>' +
      '<div class="tab-panel" data-panel="memberof" hidden>' +
        '<div class="section-title">Member of</div>' +
        '<div class="chip-list" style="margin-bottom:10px">' + groupChips + '</div>' +
        (groupOptions.length
          ? '<div class="inline-row">' +
              selectField('Add to group', 'addGroup', groupOptions, groupOptions[0].value) +
              '<button type="button" class="btn btn-ghost" id="addComputerGroupBtn">Add to group</button>' +
            '</div>'
          : '') +
      '</div>' +
      '<div class="tab-panel" data-panel="delegation" hidden>' +
        checkField('Trust this computer for delegation to any service (Kerberos only)', 'trustedForDelegation', !!computer.trustedForDelegation) +
        checkField('Account is sensitive and cannot be delegated', 'sensitiveCannotDelegate', !!computer.sensitiveCannotDelegate) +
        '<div class="inline-row"><button type="button" class="btn btn-primary" id="saveComputerDelegation">Save delegation</button></div>' +
      '</div>' +
      '<hr class="divider">' +
      '<div class="section-title">Actions</div>' +
      '<div class="inline-row">' +
        '<button type="button" class="btn ' + (computer.enabled ? 'btn-danger-ghost' : 'btn-ghost') + '" id="toggleComputerState">' +
          (computer.enabled ? 'Disable account' : 'Enable account') + '</button>' +
      '</div>' +
      '<div style="margin-top:14px">' +
        selectField('Move to container', 'moveParent', containers, computer.ou) +
        '<div class="inline-row"><button type="button" class="btn btn-ghost" id="moveComputerBtn">Move computer</button>' +
        '<button type="button" class="btn btn-danger-ghost" id="deleteComputerBtn" style="margin-left:auto">' + icon('trash') + ' Delete computer</button></div>' +
      '</div>';
    const modal = openModal({ title: 'Computer: ' + computer.name, html: html, wide: true, hideSubmit: true });
    bindTabs(modal.overlay);
    const form = modal.form;
    const reopen = () => { modal.close(); navigate(); openComputerModal(id).catch((err) => toast(err.message, 'error')); };

    const saveComputer = async () => {
      await api('/computers/' + encodeURIComponent(id), {
        method: 'PATCH',
        body: {
          description: form.elements.description.value,
          location: form.elements.location.value,
          operatingSystem: form.elements.operatingSystem.value,
          operatingSystemVersion: form.elements.operatingSystemVersion.value,
          managedBy: form.elements.managedBy.value
        }
      });
    };
    $$('.js-save-computer', modal.overlay).forEach((btn) => btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await saveComputer();
        toast('Computer updated');
        reopen();
      } catch (err) { modal.setError(err.message); btn.disabled = false; }
    }));

    const saveDelegationBtn = $('#saveComputerDelegation', modal.overlay);
    if (saveDelegationBtn) saveDelegationBtn.addEventListener('click', async () => {
      saveDelegationBtn.disabled = true;
      try {
        await api('/computers/' + encodeURIComponent(id), {
          method: 'PATCH',
          body: {
            trustedForDelegation: form.elements.trustedForDelegation.checked,
            sensitiveCannotDelegate: form.elements.sensitiveCannotDelegate.checked
          }
        });
        toast('Delegation settings saved');
        reopen();
      } catch (err) { modal.setError(err.message); saveDelegationBtn.disabled = false; }
    });

    const addGroupBtn = $('#addComputerGroupBtn', modal.overlay);
    if (addGroupBtn) addGroupBtn.addEventListener('click', async () => {
      try {
        await api('/computers/' + encodeURIComponent(id) + '/groups', {
          method: 'POST', body: { group: form.elements.addGroup.value, action: 'add' }
        });
        toast('Added to group');
        reopen();
      } catch (err) { modal.setError(err.message); }
    });

    $$('[data-computer-group-remove]', modal.overlay).forEach((btn) => btn.addEventListener('click', async () => {
      try {
        await api('/computers/' + encodeURIComponent(id) + '/groups', {
          method: 'POST', body: { group: btn.dataset.computerGroupRemove, action: 'remove' }
        });
        toast('Removed from group');
        reopen();
      } catch (err) { modal.setError(err.message); }
    }));

    const toggleBtn = $('#toggleComputerState', modal.overlay);
    toggleBtn.addEventListener('click', async () => {
      toggleBtn.disabled = true;
      try {
        await api('/computers/' + encodeURIComponent(id) + '/state', { method: 'POST', body: { enabled: !computer.enabled } });
        toast(computer.enabled ? 'Computer disabled' : 'Computer enabled');
        modal.close();
        navigate();
      } catch (err) { modal.setError(err.message); toggleBtn.disabled = false; }
    });

    const moveBtn = $('#moveComputerBtn', modal.overlay);
    moveBtn.addEventListener('click', async () => {
      moveBtn.disabled = true;
      const target = form.elements.moveParent.value;
      try {
        if (target.toLowerCase() === computer.ou.toLowerCase()) throw new Error('Choose a different container.');
        await api('/computers/' + encodeURIComponent(id) + '/move', { method: 'POST', body: { parent: target } });
        toast('Computer moved');
        invalidateContainers();
        modal.close();
        navigate();
      } catch (err) { modal.setError(err.message); moveBtn.disabled = false; }
    });

    const deleteBtn = $('#deleteComputerBtn', modal.overlay);
    deleteBtn.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Delete computer',
        message: 'Delete computer account <strong>' + esc(computer.name) + '</strong>? This cannot be undone.',
        confirmLabel: 'Delete computer'
      });
      if (!confirmed) return;
      try {
        await api('/computers/' + encodeURIComponent(id), { method: 'DELETE' });
        toast('Computer deleted');
        invalidateContainers();
        modal.close();
        navigate();
      } catch (err) { modal.setError(err.message); }
    });
  }

  // -----------------------------------------------------------------------
  // Organizational units
  // -----------------------------------------------------------------------
  let ouCache = [];
  let ouRootDn = '';

  function ouNodeHtml(ou, childrenMap) {
    const children = childrenMap[ou.dn.toLowerCase()] || [];
    const hasChildren = children.length > 0;
    const actions = ou.protected ? '' :
      '<button class="icon-btn" type="button" title="Add sub-OU" data-ou-add="' + esc(ou.dn) + '">' + icon('plus') + '</button>' +
      '<button class="icon-btn" type="button" title="Edit OU" data-ou-edit="' + esc(ou.id) + '">' + icon('edit') + '</button>' +
      '<button class="icon-btn danger" type="button" title="Delete OU" data-ou-delete="' + esc(ou.id) + '">' + icon('trash') + '</button>';
    return '<div class="ou-node">' +
      '<div class="ou-node-row">' +
        '<button class="ou-toggle' + (hasChildren ? ' open' : ' leaf') + '" type="button" data-ou-toggle="' + esc(ou.dn) + '" aria-label="Expand">&#9656;</button>' +
        '<svg class="ou-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></svg>' +
        '<span class="ou-name">' + esc(ou.name) + '</span>' +
        (ou.description ? '<span class="ou-desc">' + esc(ou.description) + '</span>' : '') +
        '<span class="ou-count" title="Direct child objects">' + esc(ou.count || 0) + '</span>' +
        '<span class="ou-actions">' + actions + '</span>' +
      '</div>' +
      (hasChildren ? '<div class="ou-children">' + children.map((child) => ouNodeHtml(child, childrenMap)).join('') + '</div>' : '') +
      '</div>';
  }

  async function renderOUs() {
    actionsBar().innerHTML = '<button class="btn btn-primary" id="addOuBtn">' + icon('plus') + ' New OU</button>';
    $('#addOuBtn').addEventListener('click', () => {
      openOuModal(null, null).catch((err) => toast(err.message, 'error'));
    });
    const data = await api('/ous');
    invalidateContainers();
    const containers = data.containers;
    ouRootDn = containers[0].dn;
    ouCache = containers.slice(1);

    const childrenMap = {};
    ouCache.forEach((ou) => {
      const key = (ou.parent || '').toLowerCase();
      if (!childrenMap[key]) childrenMap[key] = [];
      childrenMap[key].push(ou);
    });
    const topLevel = childrenMap[ouRootDn.toLowerCase()] || [];

    view().innerHTML =
      '<p class="page-desc">Organizational units group users, groups and computers. Click an OU to expand it. Objects are stored under the selected OU.</p>' +
      '<div class="card">' +
        '<div class="ou-root-label">' +
          '<svg class="ou-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z"/></svg>' +
          '<span>' + esc(META.domain) + '</span><span class="hint" style="font-weight:400">domain root</span>' +
        '</div>' +
        '<div class="ou-tree">' +
          (topLevel.length ? topLevel.map((ou) => ouNodeHtml(ou, childrenMap)).join('') :
            '<div class="empty"><strong>No organizational units yet</strong>Create an OU to organize your directory.</div>') +
        '</div>' +
      '</div>';

    const findOu = (id) => ouCache.find((ou) => ou.id === id);
    $$('[data-ou-toggle]', view()).forEach((btn) => btn.addEventListener('click', () => {
      const children = btn.closest('.ou-node').querySelector(':scope > .ou-children');
      if (!children) return;
      const collapsed = children.style.display === 'none';
      children.style.display = collapsed ? '' : 'none';
      btn.classList.toggle('open', collapsed);
    }));
    $$('[data-ou-add]', view()).forEach((btn) => btn.addEventListener('click', () => {
      openOuModal(null, btn.dataset.ouAdd).catch((err) => toast(err.message, 'error'));
    }));
    $$('[data-ou-edit]', view()).forEach((btn) => btn.addEventListener('click', () => {
      const ou = findOu(btn.dataset.ouEdit);
      if (ou) openOuModal(ou, null).catch((err) => toast(err.message, 'error'));
    }));
    $$('[data-ou-delete]', view()).forEach((btn) => btn.addEventListener('click', async () => {
      const ou = findOu(btn.dataset.ouDelete);
      if (!ou) return;
      const confirmed = await confirmDialog({
        title: 'Delete OU',
        message: 'Delete organizational unit <strong>' + esc(ou.name) + '</strong>? The OU must be empty.',
        confirmLabel: 'Delete OU'
      });
      if (!confirmed) return;
      try {
        await api('/ous/' + encodeURIComponent(ou.id), { method: 'DELETE' });
        toast('Organizational unit deleted');
        invalidateContainers();
        navigate();
      } catch (err) { toast(err.message, 'error'); }
    }));
  }

  async function openOuModal(ou, presetParent) {
    const containers = await getContainers(true);
    const root = containers[0];
    const ous = containers.slice(1);
    const parentOptions = [{ value: root.dn, label: META.domain + ' (domain root)' }]
      .concat(ous.map((item) => ({ value: item.dn, label: 'OU: ' + item.name })));

    if (ou) {
      // Edit/rename/move an existing OU.
      const currentParent = ou.parent || root.dn;
      const parentChoices = parentOptions.filter((option) => option.value.toLowerCase() !== ou.dn.toLowerCase());
      const html =
        '<div class="field-row">' +
          inputField('OU name', 'name', ou.name, { required: true }) +
          selectField('Parent container', 'parent', parentChoices, currentParent) +
        '</div>' +
        inputField('Description', 'description', ou.description || '');
      openModal({
        title: 'Edit OU: ' + ou.name, html: html, submitLabel: 'Save OU',
        onSubmit: async (form) => {
          const values = readForm(form);
          await api('/ous/' + encodeURIComponent(ou.id), { method: 'PATCH', body: { description: values.description } });
          const nameChanged = values.name.trim().toLowerCase() !== ou.name.toLowerCase();
          const parentChanged = values.parent.toLowerCase() !== currentParent.toLowerCase();
          if (nameChanged || parentChanged) {
            await api('/ous/' + encodeURIComponent(ou.id) + '/move', {
              method: 'POST', body: { name: values.name.trim(), parent: values.parent }
            });
          }
          toast('Organizational unit saved');
          invalidateContainers();
          navigate();
        }
      });
      return;
    }

    const html =
      '<div class="field-row">' +
        inputField('OU name', 'name', '', { required: true, placeholder: 'Sales' }) +
        selectField('Parent container', 'parent', parentOptions, presetParent || root.dn) +
      '</div>' +
      inputField('Description', 'description', '');
    openModal({
      title: 'New organizational unit', html: html, submitLabel: 'Create OU',
      onSubmit: async (form) => {
        const values = readForm(form);
        await api('/ous', { method: 'POST', body: { name: values.name, parent: values.parent, description: values.description } });
        toast('Organizational unit created');
        invalidateContainers();
        navigate();
      }
    });
  }

  // -----------------------------------------------------------------------
  // DNS
  // -----------------------------------------------------------------------
  const DNS_TYPE_HINTS = {
    A: 'IPv4 address, for example 10.0.0.25',
    AAAA: 'IPv6 address, for example fd00::25',
    CNAME: 'Target host name, for example dc1.' + META.domain,
    MX: 'Mail server and preference: mail.' + META.domain + ' 10',
    TXT: 'Text value. Spaces are allowed; quotes are added automatically.',
    SRV: 'Target, port, priority, weight: dc1.' + META.domain + ' 389 1 2',
    PTR: 'Target host name, for example dc1.' + META.domain,
    NS: 'Name server, for example dc1.' + META.domain
  };

  let dnsZone = null;

  function isAdZone(zone) {
    const lower = String(zone || '').toLowerCase();
    return lower === META.domain || lower === '_msdcs.' + META.domain;
  }

  async function renderDNS() {
    const zonesData = await api('/dns/zones');
    const zones = zonesData.zones;
    if (!dnsZone || zones.indexOf(dnsZone) === -1) {
      dnsZone = zones.indexOf(META.domain) !== -1 ? META.domain : (zones[0] || null);
    }

    actionsBar().innerHTML =
      '<button class="btn btn-ghost" id="newZoneBtn">' + icon('plus') + ' New zone</button>' +
      (dnsZone ? '<button class="btn btn-primary" id="addRecordBtn">' + icon('plus') + ' Add record</button>' : '');
    $('#newZoneBtn').addEventListener('click', () => {
      openNewZoneModal().catch((err) => toast(err.message, 'error'));
    });
    if (dnsZone) {
      $('#addRecordBtn').addEventListener('click', () => {
        openAddRecordModal().catch((err) => toast(err.message, 'error'));
      });
    }

    view().innerHTML =
      '<div class="dns-layout">' +
        '<div class="card">' +
          '<div class="card-head"><div><h2>DNS zones</h2><div class="sub">' + zones.length + ' zones</div></div></div>' +
          '<div class="zone-list">' +
            (zones.length ? zones.map((zone) =>
              '<button type="button" class="zone-item' + (zone === dnsZone ? ' active' : '') + '" data-zone="' + esc(zone) + '">' +
                '<span class="zone-name" title="' + esc(zone) + '">' + esc(zone) + '</span>' +
                (isAdZone(zone) ? '<span class="zone-tag">AD</span>' : '') +
              '</button>'
            ).join('') : '<div class="empty">No DNS zones</div>') +
          '</div>' +
        '</div>' +
        '<div class="dash-stack">' +
          '<div class="card">' +
            '<div class="fwd-row">' +
              '<div class="field"><label>DNS forwarders</label>' +
                '<input class="input" id="forwardersInput" placeholder="1.1.1.1, 8.8.8.8" value="' + esc(zonesData.forwarders || '') + '">' +
                '<div class="hint">Upstream servers used for names outside the AD domain, separated by spaces or commas. Saving restarts Samba.</div></div>' +
              '<button class="btn btn-ghost" id="saveForwardersBtn">Save forwarders</button>' +
            '</div>' +
          '</div>' +
          '<div class="card">' +
            '<div class="card-head"><div><h2>' + (dnsZone ? esc(dnsZone) : 'Records') + '</h2>' +
              '<div class="sub">' + (dnsZone ? (isAdZone(dnsZone) ? 'Active Directory integrated zone' : 'Standard zone') : 'Select a zone') + '</div></div>' +
              (dnsZone && !isAdZone(dnsZone) ? '<button class="btn btn-danger-ghost btn-sm" id="deleteZoneBtn">' + icon('trash') + ' Delete zone</button>' : '') +
            '</div>' +
            '<div class="table-wrap"><table class="table">' +
              '<thead><tr><th>Name</th><th>Type</th><th>Value</th><th>TTL</th><th class="right">Actions</th></tr></thead>' +
              '<tbody id="dnsRecordsBody"><tr><td colspan="5"><div class="loading"><span class="spinner"></span> Loading records...</div></td></tr></tbody>' +
            '</table></div>' +
          '</div>' +
        '</div>' +
      '</div>';

    $$('[data-zone]', view()).forEach((btn) => btn.addEventListener('click', () => {
      dnsZone = btn.dataset.zone;
      renderDNS().catch((err) => toast(err.message, 'error'));
    }));

    $('#saveForwardersBtn').addEventListener('click', async () => {
      const btn = $('#saveForwardersBtn');
      btn.disabled = true;
      btn.textContent = 'Saving...';
      try {
        await api('/dns/forwarders', { method: 'PUT', body: { forwarders: $('#forwardersInput').value } });
        toast('DNS forwarders saved; Samba restarted');
        renderDNS().catch((err) => toast(err.message, 'error'));
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Save forwarders';
      }
    });

    const deleteZoneBtn = $('#deleteZoneBtn');
    if (deleteZoneBtn) deleteZoneBtn.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Delete DNS zone',
        message: 'Delete zone <strong>' + esc(dnsZone) + '</strong> and all of its records?',
        confirmLabel: 'Delete zone'
      });
      if (!confirmed) return;
      try {
        await api('/dns/zones/' + encodeURIComponent(dnsZone), { method: 'DELETE' });
        toast('Zone deleted');
        dnsZone = null;
        navigate();
      } catch (err) { toast(err.message, 'error'); }
    });

    if (!dnsZone) return;
    const recordsData = await api('/dns/records?zone=' + encodeURIComponent(dnsZone));
    const body = $('#dnsRecordsBody');
    if (!body) return;
    const records = recordsData.records;
    body.innerHTML = records.length ? records.map((record) => {
      const deletable = record.type !== 'SOA';
      return '<tr>' +
        '<td><span class="mono">' + esc(record.name === '@' ? '@ (zone root)' : record.name) + '</span></td>' +
        '<td><span class="badge badge-blue">' + esc(record.type) + '</span></td>' +
        '<td><span class="mono" style="word-break:break-all">' + esc(record.value) + '</span></td>' +
        '<td>' + esc(record.ttl) + '</td>' +
        '<td class="right"><div class="actions">' +
          (deletable ? '<button class="btn btn-danger-ghost btn-sm" data-record-delete="1" data-name="' + esc(record.name) +
            '" data-type="' + esc(record.type) + '" data-value="' + esc(record.value) + '">Delete</button>' :
            '<span class="hint">Managed</span>') +
        '</div></td></tr>';
    }).join('') : '<tr><td colspan="5"><div class="empty">This zone has no records.</div></td></tr>';

    $$('[data-record-delete]', body).forEach((btn) => btn.addEventListener('click', async () => {
      const record = { zone: dnsZone, name: btn.dataset.name, type: btn.dataset.type, value: btn.dataset.value };
      const confirmed = await confirmDialog({
        title: 'Delete DNS record',
        message: 'Delete <strong>' + esc(record.type) + '</strong> record <span class="mono">' + esc(record.name) + '</span> with value <span class="mono">' + esc(record.value) + '</span>?',
        confirmLabel: 'Delete record'
      });
      if (!confirmed) return;
      try {
        await api('/dns/records', { method: 'DELETE', body: record });
        toast('DNS record deleted');
        renderDNS().catch((err) => toast(err.message, 'error'));
      } catch (err) { toast(err.message, 'error'); }
    }));
  }

  async function openNewZoneModal() {
    const html = inputField('Zone name', 'name', '', {
      required: true, placeholder: 'lab.' + META.domain,
      hint: 'A new AD-integrated primary zone is created. The domain zones are managed automatically.'
    });
    openModal({
      title: 'New DNS zone', html: html, submitLabel: 'Create zone',
      onSubmit: async (form) => {
        const values = readForm(form);
        await api('/dns/zones', { method: 'POST', body: { name: values.name } });
        dnsZone = values.name.trim().toLowerCase().replace(/\.$/, '');
        toast('Zone created');
        renderDNS().catch((err) => toast(err.message, 'error'));
      }
    });
  }

  async function openAddRecordModal() {
    const typeOptions = ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'SRV', 'PTR', 'NS'].map((type) => ({ value: type, label: type }));
    const html =
      '<div class="note">Zone: <strong>' + esc(dnsZone) + '</strong>. Record names are relative to the zone. Use <span class="mono">@</span> for the zone root.</div>' +
      inputField('Record name', 'name', '', { required: true, placeholder: 'www or @' }) +
      '<div class="field-row">' +
        selectField('Record type', 'type', typeOptions, 'A') +
        '<div class="field"><label>Value</label>' +
          '<input class="input" name="value" required value="" placeholder="">' +
          '<div class="hint" id="dnsValueHint">' + esc(DNS_TYPE_HINTS.A) + '</div></div>' +
      '</div>';
    openModal({
      title: 'Add DNS record', html: html, submitLabel: 'Add record',
      onOpen: (modal) => {
        const typeSelect = modal.form.elements.type;
        const hintEl = $('#dnsValueHint', modal.overlay);
        const valueInput = modal.form.elements.value;
        typeSelect.addEventListener('change', () => {
          hintEl.textContent = DNS_TYPE_HINTS[typeSelect.value] || '';
          valueInput.placeholder = typeSelect.value === 'A' ? '10.0.0.25' : '';
        });
      },
      onSubmit: async (form) => {
        const values = readForm(form);
        await api('/dns/records', {
          method: 'POST', body: { zone: dnsZone, name: values.name.trim(), type: values.type, value: values.value.trim() }
        });
        toast('DNS record added');
        renderDNS().catch((err) => toast(err.message, 'error'));
      }
    });
  }

  // -----------------------------------------------------------------------
  // Group Policy Objects
  // -----------------------------------------------------------------------
  async function renderGPO() {
    actionsBar().innerHTML = '<button class="btn btn-primary" id="newGpoBtn">' + icon('plus') + ' New GPO</button>';
    $('#newGpoBtn').addEventListener('click', () => openNewGpoModal());
    const data = await api('/gpo');
    const gpos = data.gpos;
    const containers = data.containers;

    view().innerHTML =
      '<div class="note">This console creates, links, unlinks and deletes Group Policy Objects. To edit policy settings inside a GPO, open the Group Policy Management console (RSAT) and connect to this domain controller.</div>' +
      '<div class="card"><div class="table-wrap"><table class="table">' +
        '<thead><tr><th>Policy</th><th>GUID</th><th>Linked to</th><th>Version</th><th class="right">Actions</th></tr></thead>' +
        '<tbody id="gpoBody">' +
        (gpos.length ? gpos.map((gpo) =>
          '<tr>' +
            '<td><div class="cell-main">' + esc(gpo.name) + (gpo.protected ? ' <span class="badge badge-gray">Default</span>' : '') + '</div></td>' +
            '<td><span class="mono">' + esc(gpo.guid) + '</span></td>' +
            '<td>' + (gpo.links.length
              ? '<div class="link-chip-list">' + gpo.links.map((link) =>
                  '<span class="link-chip"><span class="badge badge-gray" title="' + esc(link.container) + '">' + esc(shortDn(link.container)) + '</span>' +
                  '<span class="hint">' + esc(link.label) + '</span>' +
                  '<button type="button" title="Unlink" data-gpo-unlink="' + esc(gpo.id) + '" data-container="' + esc(link.container) + '" data-gpo-name="' + esc(gpo.name) + '">&times;</button></span>'
                ).join('') + '</div>'
              : '<span class="hint">Not linked</span>') + '</td>' +
            '<td>' + esc(gpo.version) + '</td>' +
            '<td class="right"><div class="actions">' +
              '<button class="btn btn-ghost btn-sm" data-gpo-link="' + esc(gpo.id) + '" data-gpo-name="' + esc(gpo.name) + '">Link</button>' +
              (gpo.protected ? '' : '<button class="btn btn-danger-ghost btn-sm" data-gpo-delete="' + esc(gpo.id) + '" data-gpo-name="' + esc(gpo.name) + '">Delete</button>') +
            '</div></td>' +
          '</tr>'
        ).join('') : '<tr><td colspan="5"><div class="empty">No Group Policy Objects found.</div></td></tr>') +
        '</tbody></table></div></div>';

    $$('[data-gpo-link]', view()).forEach((btn) => btn.addEventListener('click', () => {
      openGpoLinkModal(btn.dataset.gpoLink, btn.dataset.gpoName, containers);
    }));
    $$('[data-gpo-unlink]', view()).forEach((btn) => btn.addEventListener('click', async () => {
      try {
        await api('/gpo/' + encodeURIComponent(btn.dataset.gpoUnlink) + '/unlink', {
          method: 'POST', body: { container: btn.dataset.container }
        });
        toast('GPO unlinked from ' + shortDn(btn.dataset.container));
        renderGPO().catch((err) => toast(err.message, 'error'));
      } catch (err) { toast(err.message, 'error'); }
    }));
    $$('[data-gpo-delete]', view()).forEach((btn) => btn.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Delete GPO',
        message: 'Delete Group Policy Object <strong>' + esc(btn.dataset.gpoName) + '</strong>? It is removed from all linked containers.',
        confirmLabel: 'Delete GPO'
      });
      if (!confirmed) return;
      try {
        await api('/gpo/' + encodeURIComponent(btn.dataset.gpoDelete), { method: 'DELETE' });
        toast('GPO deleted');
        renderGPO().catch((err) => toast(err.message, 'error'));
      } catch (err) { toast(err.message, 'error'); }
    }));
  }

  function openNewGpoModal() {
    const html = inputField('Policy name', 'name', '', { required: true, placeholder: 'Workstation Security Policy', hint: 'A new empty GPO is created in the Group Policy container.' });
    openModal({
      title: 'New Group Policy Object', html: html, submitLabel: 'Create GPO',
      onSubmit: async (form) => {
        const values = readForm(form);
        await api('/gpo', { method: 'POST', body: { name: values.name } });
        toast('GPO created');
        renderGPO().catch((err) => toast(err.message, 'error'));
      }
    });
  }

  function openGpoLinkModal(gpoId, gpoName, containers) {
    const options = containers.map((c) => ({ value: c.dn, label: c.label }));
    const html =
      '<div class="note">Link <strong>' + esc(gpoName) + '</strong> to a domain, OU or the Computers container.</div>' +
      selectField('Container', 'container', options, options[0].value) +
      checkField('Enforced', 'enforce', false, 'This link overrides settings from parent containers.') +
      checkField('Link disabled', 'disabled', false, 'The GPO stays linked but is not applied.');
    openModal({
      title: 'Link GPO', html: html, submitLabel: 'Link GPO',
      onSubmit: async (form) => {
        const values = readForm(form);
        await api('/gpo/' + encodeURIComponent(gpoId) + '/link', {
          method: 'POST', body: { container: values.container, enforce: values.enforce, disabled: values.disabled }
        });
        toast('GPO linked');
        renderGPO().catch((err) => toast(err.message, 'error'));
      }
    });
  }

  // -----------------------------------------------------------------------
  // File shares
  // -----------------------------------------------------------------------
  async function renderShares() {
    actionsBar().innerHTML = '<button class="btn btn-primary" id="addShareBtn">' + icon('plus') + ' Add share</button>';
    $('#addShareBtn').addEventListener('click', () => openShareModal(null));
    const data = await api('/shares');
    const shares = data.shares;

    view().innerHTML =
      '<p class="page-desc">SMB shares are defined in <span class="mono">smb.conf</span> and reloaded without a restart. Share directories live on the host (default <span class="mono">/srv/samba/shares</span>). Access is controlled by the share permissions and the AD accounts or groups listed here.</p>' +
      '<div class="card"><div class="table-wrap"><table class="table">' +
        '<thead><tr><th>Share</th><th>Path</th><th>Access</th><th>Allowed users</th><th class="right">Actions</th></tr></thead>' +
        '<tbody>' +
        (shares.length ? shares.map((share) =>
          '<tr>' +
            '<td><div class="cell-main">' + esc(share.name) + (share.system ? ' <span class="badge badge-gray">System</span>' : '') + '</div>' +
              (share.comment ? '<div class="cell-sub">' + esc(share.comment) + '</div>' : '') + '</td>' +
            '<td><span class="mono">' + esc(share.path) + '</span></td>' +
            '<td>' + (share.readOnly ? '<span class="badge badge-gray">Read only</span>' : '<span class="badge badge-green">Read / write</span>') + '</td>' +
            '<td>' + (share.validUsers ? '<span class="mono">' + esc(share.validUsers) + '</span>' : '<span class="hint">All authenticated users</span>') + '</td>' +
            '<td class="right"><div class="actions">' +
              (share.system ? '<span class="hint">Managed by Samba</span>' :
                '<button class="btn btn-ghost btn-sm" data-share-edit="' + esc(share.name) + '">Edit</button>' +
                '<button class="btn btn-danger-ghost btn-sm" data-share-delete="' + esc(share.name) + '">Delete</button>') +
            '</div></td></tr>'
        ).join('') : '<tr><td colspan="5"><div class="empty">No shares defined.</div></td></tr>') +
        '</tbody></table></div></div>';

    $$('[data-share-edit]', view()).forEach((btn) => btn.addEventListener('click', () => {
      const share = shares.find((item) => item.name.toLowerCase() === btn.dataset.shareEdit.toLowerCase());
      if (share) openShareModal(share);
    }));
    $$('[data-share-delete]', view()).forEach((btn) => btn.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Delete share',
        message: 'Remove share <strong>' + esc(btn.dataset.shareDelete) + '</strong> from smb.conf? Files in the share directory are kept.',
        confirmLabel: 'Delete share'
      });
      if (!confirmed) return;
      try {
        await api('/shares/' + encodeURIComponent(btn.dataset.shareDelete), { method: 'DELETE' });
        toast('Share removed');
        renderShares().catch((err) => toast(err.message, 'error'));
      } catch (err) { toast(err.message, 'error'); }
    }));
  }

  function openShareModal(share) {
    const editing = !!share;
    const html =
      (editing ? '' :
        inputField('Share name', 'name', '', { required: true, placeholder: 'projects', hint: 'Visible in \\\\' + META.fqdn + '\\sharename.' })) +
      inputField('Directory path', 'path', editing ? share.path : '/srv/samba/shares/', {
        required: true, hint: 'Absolute path on the host. The directory is created if it does not exist.'
      }) +
      inputField('Comment', 'comment', editing ? share.comment : '', { placeholder: 'Project files' }) +
      checkField('Read only', 'readOnly', editing ? share.readOnly : false) +
      checkField('Browseable', 'browseable', editing ? share.browseable : true) +
      inputField('Allowed users / groups', 'validUsers', editing ? share.validUsers : '', {
        hint: 'Optional. Comma-separated AD users or @groups, for example Administrator, @\'Domain Admins\'. Leave empty for all authenticated users.'
      }) +
      inputField('Write list', 'writeList', editing ? share.writeList : '', {
        hint: 'Optional. Users or groups that can write when the share is read-only.'
      }) +
      checkField('Allow guest access', 'guestOk', editing ? share.guestOk : false);
    openModal({
      title: editing ? 'Edit share: ' + share.name : 'Add share',
      html: html, submitLabel: editing ? 'Save share' : 'Create share',
      onSubmit: async (form) => {
        const values = readForm(form);
        const body = {
          path: values.path, comment: values.comment, readOnly: values.readOnly,
          browseable: values.browseable, validUsers: values.validUsers,
          writeList: values.writeList, guestOk: values.guestOk
        };
        if (editing) {
          await api('/shares/' + encodeURIComponent(share.name), { method: 'PUT', body: body });
          toast('Share saved');
        } else {
          body.name = values.name;
          await api('/shares', { method: 'POST', body: body });
          toast('Share created');
        }
        renderShares().catch((err) => toast(err.message, 'error'));
      }
    });
  }

  // -----------------------------------------------------------------------
  // Domain settings
  // -----------------------------------------------------------------------
  async function renderDomain() {
    const [overview, policy] = await Promise.all([api('/overview'), api('/domain/password-policy')]);
    const levels = overview.levels || {};
    view().innerHTML =
      '<div class="dash-stack">' +
        '<div class="card">' +
          '<div class="card-head"><div><h2>Domain information</h2><div class="sub">Identity and functional levels</div></div></div>' +
          '<div class="card-body"><div class="info-grid">' +
            infoItem('Domain name', esc(overview.domain)) +
            infoItem('NetBIOS name', esc(overview.netbios)) +
            infoItem('Realm (Kerberos)', esc(overview.realm)) +
            infoItem('Base DN', '<span class="mono">' + esc(overview.baseDn) + '</span>') +
            infoItem('Domain controller', esc(overview.fqdn)) +
            infoItem('Samba version', esc(overview.sambaVersion || '—')) +
            infoItem('Forest functional level', esc(levels.forest || '—')) +
            infoItem('Domain functional level', esc(levels.domain || '—')) +
          '</div></div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="card-head"><div><h2>Password policy</h2><div class="sub">Default domain password and lockout rules</div></div></div>' +
          '<div class="card-body">' +
            '<form id="policyForm">' +
              '<div class="field-row" style="margin-bottom:12px">' +
                inputField('Minimum password length', 'minLength', policy.minLength, { type: 'number', min: 0, max: 255, hint: 'Characters. Default is 7.' }) +
                inputField('Password history length', 'historyLength', policy.historyLength, { type: 'number', min: 0, max: 1024, hint: 'Number of previous passwords remembered.' }) +
              '</div>' +
              '<div class="field-row" style="margin-bottom:12px">' +
                inputField('Minimum password age (days)', 'minAgeDays', policy.minAgeDays, { type: 'number', min: 0, step: '0.5', hint: '0 allows immediate password changes.' }) +
                inputField('Maximum password age (days)', 'maxAgeDays', policy.maxAgeDays, { type: 'number', min: 0, step: '1', hint: '0 means passwords never expire.' }) +
              '</div>' +
              '<div class="field-row" style="margin-bottom:12px">' +
                inputField('Account lockout threshold', 'lockoutThreshold', policy.lockoutThreshold, { type: 'number', min: 0, max: 1000, hint: 'Failed sign-in attempts before lockout. 0 = never lock out.' }) +
                inputField('Account lockout duration (minutes)', 'lockoutDurationMinutes', policy.lockoutDurationMinutes, { type: 'number', min: 0, step: '1', hint: 'How long an account stays locked.' }) +
              '</div>' +
              '<div class="field-row" style="margin-bottom:12px">' +
                inputField('Reset lockout counter after (minutes)', 'observationMinutes', policy.observationMinutes, { type: 'number', min: 0, step: '1', hint: 'Time window for counting failed attempts.' }) +
                '<div></div>' +
              '</div>' +
              checkField('Password must meet complexity requirements', 'complexity', policy.complexity, 'At least three of: uppercase, lowercase, digits, symbols.') +
              checkField('Store passwords using reversible encryption', 'storePlaintext', policy.storePlaintext, 'Not recommended. Equivalent to storing plaintext passwords.') +
              '<div class="inline-row" style="margin-top:14px">' +
                '<button type="submit" class="btn btn-primary" id="savePolicyBtn">Save password policy</button>' +
              '</div>' +
            '</form>' +
          '</div>' +
        '</div>' +
      '</div>';

    $('#policyForm').addEventListener('submit', async (event) => {
      event.preventDefault();
      const btn = $('#savePolicyBtn');
      btn.disabled = true;
      try {
        const values = readForm(event.target);
        await api('/domain/password-policy', {
          method: 'PUT',
          body: {
            minLength: Number(values.minLength), historyLength: Number(values.historyLength),
            minAgeDays: Number(values.minAgeDays), maxAgeDays: Number(values.maxAgeDays),
            lockoutThreshold: Number(values.lockoutThreshold),
            lockoutDurationMinutes: Number(values.lockoutDurationMinutes),
            observationMinutes: Number(values.observationMinutes),
            complexity: values.complexity, storePlaintext: values.storePlaintext
          }
        });
        toast('Password policy saved');
        navigate();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
      }
    });
  }

  // -----------------------------------------------------------------------
  // System: services, backups, logs
  // -----------------------------------------------------------------------
  let logSource = 'samba';
  let logLines = '200';

  async function renderSystem() {
    const [data, updateInfo] = await Promise.all([api('/system/status'), api('/system/update')]);
    const services = data.services || [];
    const backups = data.backups || [];
    const serviceLabel = (name) => name === 'samba' ? 'Samba AD DC' : (name === 'web' ? 'Web console' : name);

    view().innerHTML =
      '<div class="dash-stack">' +
        updateCardHtml(updateInfo) +
        '<div class="card">' +
          '<div class="card-head"><div><h2>Services</h2><div class="sub">Processes supervised on this host</div></div>' +
            '<div class="toolbar-right"><button class="btn btn-ghost btn-sm" id="refreshSystemBtn">' + icon('refresh') + ' Refresh</button>' +
            '<button class="btn btn-ghost btn-sm" id="restartSambaBtn">Restart Samba</button></div></div>' +
          '<div class="table-wrap"><table class="table">' +
            '<thead><tr><th>Service</th><th>State</th><th>PID</th><th>Uptime</th></tr></thead><tbody>' +
            (services.length ? services.map((svc) =>
              '<tr><td class="cell-main">' + esc(serviceLabel(svc.name)) + '</td>' +
              '<td>' + (svc.state === 'RUNNING' ? '<span class="badge badge-green">Running</span>' : '<span class="badge badge-red">' + esc(svc.state) + '</span>') + '</td>' +
              '<td>' + esc(svc.pid || '—') + '</td><td>' + esc(svc.uptime || '—') + '</td></tr>'
            ).join('') : '<tr><td colspan="4"><div class="empty">No service information available</div></td></tr>') +
          '</tbody></table></div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="card-head"><div><h2>Backups</h2><div class="sub">Online domain backups (LDAP data, sysvol, registry) stored in the samba-backups volume</div></div>' +
            '<button class="btn btn-primary btn-sm" id="createBackupBtn">' + icon('plus') + ' Backup now</button></div>' +
          '<div class="table-wrap"><table class="table">' +
            '<thead><tr><th>Backup</th><th>Created</th><th>Size</th><th>Archive</th><th class="right">Actions</th></tr></thead><tbody>' +
            (backups.length ? backups.map((backup) =>
              '<tr><td><span class="cell-main mono">' + esc(backup.name) + '</span></td>' +
              '<td>' + esc(fmtDate(backup.modified)) + '</td><td>' + esc(fmtBytes(backup.size)) + '</td>' +
              '<td><span class="mono">' + esc(backup.archive || '—') + '</span></td>' +
              '<td class="right"><div class="actions"><button class="btn btn-danger-ghost btn-sm" data-backup-delete="' + esc(backup.name) + '">Delete</button></div></td></tr>'
            ).join('') : '<tr><td colspan="5"><div class="empty"><strong>No backups yet</strong>Create a backup or wait for the scheduled automatic backup.</div></td></tr>') +
          '</tbody></table></div>' +
        '</div>' +
        '<div class="card">' +
          '<div class="card-head"><div><h2>Logs</h2><div class="sub">Recent output from supervised processes</div></div>' +
            '<div class="toolbar-right">' +
              '<select class="select" id="logSourceSelect" style="width:auto">' +
                ['samba', 'web', 'backup'].map((source) => '<option value="' + source + '"' + (source === logSource ? ' selected' : '') + '>' +
                  (source === 'samba' ? 'Samba AD DC' : (source === 'web' ? 'Web console' : 'Backup scheduler')) + '</option>').join('') +
              '</select>' +
              '<select class="select" id="logLinesSelect" style="width:auto">' +
                ['100', '200', '500', '1000'].map((n) => '<option value="' + n + '"' + (n === logLines ? ' selected' : '') + '>' + n + ' lines</option>').join('') +
              '</select>' +
              '<button class="btn btn-ghost btn-sm" id="refreshLogsBtn">' + icon('refresh') + ' Refresh</button>' +
            '</div></div>' +
          '<div class="card-body"><pre class="log-box" id="logBox">Loading log...</pre></div>' +
        '</div>' +
      '</div>';

    $('#refreshSystemBtn').addEventListener('click', () => navigate());

    const checkUpdateBtn = $('#checkUpdateBtn');
    if (checkUpdateBtn) checkUpdateBtn.addEventListener('click', async () => {
      checkUpdateBtn.disabled = true;
      checkUpdateBtn.innerHTML = '<span class="spinner spin"></span> Checking...';
      try {
        await api('/system/update/check', { method: 'POST', body: {} });
        toast('Update check complete');
        refreshUpdateBadge();
        navigate();
      } catch (err) {
        toast(err.message, 'error');
        checkUpdateBtn.disabled = false;
        checkUpdateBtn.innerHTML = icon('refresh') + ' Check now';
      }
    });

    const applyUpdateBtn = $('#applyUpdateBtn');
    if (applyUpdateBtn) applyUpdateBtn.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Update web console',
        message: 'Install the latest web console files from the git repository?<br><br>Only <span class="mono">web/</span> and <span class="mono">requirements.txt</span> change. The Samba AD code and domain data are not touched. The web console restarts; Samba keeps running.',
        confirmLabel: 'Update web console',
        danger: false
      });
      if (!confirmed) return;
      applyUpdateBtn.disabled = true;
      applyUpdateBtn.innerHTML = '<span class="spinner spin"></span> Updating...';
      try {
        const result = await api('/system/update/apply', { method: 'POST', body: {} });
        if (result.restarting) {
          waitForWebConsoleRestart();
        } else {
          toast('Web console files updated. Restart the web console service to load them.');
          refreshUpdateBadge();
          navigate();
        }
      } catch (err) {
        toast(err.message, 'error');
        applyUpdateBtn.disabled = false;
        applyUpdateBtn.innerHTML = 'Update web console';
      }
    });

    $('#restartSambaBtn').addEventListener('click', async () => {
      const btn = $('#restartSambaBtn');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner spin"></span> Restarting...';
      try {
        await api('/system/restart', { method: 'POST', body: { service: 'samba' } });
        toast('Samba restarted');
        navigate();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.textContent = 'Restart Samba';
      }
    });

    $('#createBackupBtn').addEventListener('click', async () => {
      const btn = $('#createBackupBtn');
      btn.disabled = true;
      btn.innerHTML = '<span class="spinner spin"></span> Creating backup...';
      try {
        await api('/backups', { method: 'POST', body: {} });
        toast('Backup created');
        navigate();
      } catch (err) {
        toast(err.message, 'error');
        btn.disabled = false;
        btn.innerHTML = icon('plus') + ' Backup now';
      }
    });

    $$('[data-backup-delete]', view()).forEach((btn) => btn.addEventListener('click', async () => {
      const confirmed = await confirmDialog({
        title: 'Delete backup',
        message: 'Delete backup <strong class="mono">' + esc(btn.dataset.backupDelete) + '</strong>? This cannot be undone.',
        confirmLabel: 'Delete backup'
      });
      if (!confirmed) return;
      try {
        await api('/backups/' + encodeURIComponent(btn.dataset.backupDelete), { method: 'DELETE' });
        toast('Backup deleted');
        navigate();
      } catch (err) { toast(err.message, 'error'); }
    }));

    const loadLogs = async () => {
      const box = $('#logBox');
      if (!box) return;
      box.textContent = 'Loading log...';
      try {
        const logData = await api('/system/logs?source=' + encodeURIComponent(logSource) + '&lines=' + encodeURIComponent(logLines));
        box.textContent = logData.lines && logData.lines.trim() ? logData.lines : 'No log output in this source yet.';
        box.scrollTop = box.scrollHeight;
      } catch (err) {
        box.textContent = 'Could not load logs: ' + err.message;
      }
    };
    $('#logSourceSelect').addEventListener('change', (event) => { logSource = event.target.value; loadLogs(); });
    $('#logLinesSelect').addEventListener('change', (event) => { logLines = event.target.value; loadLogs(); });
    $('#refreshLogsBtn').addEventListener('click', loadLogs);
    await loadLogs();

    if (updateInfo && !updateInfo.checkedAt) {
      api('/system/update/check', { method: 'POST', body: {} })
        .then(() => {
          refreshUpdateBadge();
          if (window.location.hash === '#/system') navigate();
        })
        .catch(() => {});
    }
  }

  // -----------------------------------------------------------------------
  // Bootstrap
  // -----------------------------------------------------------------------
  renderNav();
  refreshUpdateBadge();
  setInterval(refreshUpdateBadge, 120000);
  window.addEventListener('hashchange', navigate);

  $('#logoutBtn').addEventListener('click', async () => {
    try { await api('/logout', { method: 'POST', body: {} }); } catch (err) { /* ignore */ }
    window.location.href = '/login';
  });

  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebarBackdrop');
  document.getElementById('menuBtn').addEventListener('click', () => {
    sidebar.classList.add('open');
    backdrop.classList.add('show');
  });
  backdrop.addEventListener('click', closeSidebar);

  navigate();
})();
