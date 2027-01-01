'use strict';
/* Websites view: card grid with actions, create, edit, SSL, toggle, delete */
window.SitesView = (() => {
  const BACKENDS = ['nginx', 'apache', 'openlitespeed', 'node'];
  const NO_PHP = ['node'];

  async function load(root, me) {
    const [{ sites }, { backends, ports }, php, usersData, fieldsData] = await Promise.all([
      api.get('/sites'),
      api.get('/sites/backends'),
      api.get('/php').catch(() => ({ versions: [], ols: [] })),
      me.role === 'admin' ? api.get('/users') : Promise.resolve({ users: [] }),
      api.get('/sites/phpini/fields').catch(() => ({ fields: [] }))
    ]);
    const users = usersData.users;
    const iniFields = fieldsData.fields;
    const fpmVersions = php.versions || [];
    const olsVersions = php.ols || [];

    const phpOptions = (backend) => {
      if (NO_PHP.includes(backend)) return [];
      return (backend === 'openlitespeed' ? olsVersions : fpmVersions)
        .filter((x) => (backend === 'openlitespeed' ? true : x.fpmInstalled !== false));
    };

    root.innerHTML = '';

    // Header bar with actions
    const header = ui.el('div', { class: 'sites-header' },
      ui.el('div', { class: 'sites-title' },
        ui.el('h2', {}, 'Websites'),
        ui.el('span', { class: 'sites-count' }, `${sites.length} site${sites.length !== 1 ? 's' : ''}`)
      ),
      ui.el('div', { class: 'toolbar' },
        ui.el('button', { class: 'btn btn-primary', onclick: () => createModal(root, me, backends, ports, users, phpOptions) }, '+ Add Website')
      )
    );
    root.appendChild(header);

    if (!backends.nginx && !backends.apache && !backends.openlitespeed) {
      root.appendChild(ui.el('div', { class: 'banner' },
        'No web server detected. Install nginx, apache2 and/or openlitespeed to host websites.'));
      return;
    }

    if (!sites.length) {
      root.appendChild(ui.el('div', { class: 'card empty' },
        ui.el('div', { class: 'empty-icon' }, '🌐'),
        ui.el('p', {}, 'No websites yet'),
        ui.el('p', { class: 'text-dim' }, 'Click "+ Add Website" to create your first site.')
      ));
      return;
    }

    // Card grid
    const grid = ui.el('div', { class: 'sites-grid' });
    for (const s of sites) {
      grid.appendChild(siteCard(root, me, s, backends, ports, phpOptions, users, iniFields));
    }
    root.appendChild(grid);
  }

  function siteCard(root, me, s, backends, ports, phpOptions, users, iniFields) {
    const card = ui.el('div', { class: 'site-card' });

    // Domain bar
    const domainBar = ui.el('div', { class: 'site-domain-bar' },
      ui.el('a', { href: `http://${s.domain}`, target: '_blank', rel: 'noopener', class: 'site-domain' }, s.domain),
      ui.el('a', { href: `http://${s.domain}`, target: '_blank', rel: 'noopener', class: 'site-open', title: 'Open site' }, '↗')
    );

    // Status row
    const statusDot = ui.el('span', { class: 'dot ' + (s.enabled === false ? 'idle' : 'ok') });
    const statusText = s.enabled === false ? 'disabled' : 'active';
    const statusBadges = ui.el('div', { class: 'site-badges' },
      ui.badge(s.backend, s.backend === 'nginx' ? 'green' : s.backend === 'apache' ? 'yellow' : s.backend === 'node' ? 'gray' : 'blue'),
      s.ssl ? ui.badge('SSL', 'green') : null,
      s.enabled === false ? ui.badge('off', 'red') : null,
      s.phpVersion ? ui.badge('PHP ' + s.phpVersion, 'green') : null
    );

    // Disk & Traffic stats
    const diskMb = s.diskMb || 0;
    const trafficMb = s.trafficMb || 0;
    const statsRow = ui.el('div', { class: 'site-stats' },
      ui.el('span', { title: 'Disk space used' }, '💾 ' + (diskMb >= 1024 ? (diskMb / 1024).toFixed(1) + ' GB' : diskMb + ' MB')),
      ui.el('span', { title: 'Traffic this month' }, '📊 ' + (trafficMb >= 1024 ? (trafficMb / 1024).toFixed(1) + ' GB' : trafficMb + ' MB'))
    );

    // PHP switcher (inline)
    const phpSel = ui.el('select', { class: 'site-php-select' });
    phpSel.appendChild(ui.el('option', { value: '' }, 'static'));
    const opts = phpOptions(s.backend);
    for (const v of opts) phpSel.appendChild(ui.el('option', { value: v.version }, v.version));
    if (s.phpVersion && !opts.some((v) => v.version === s.phpVersion)) {
      phpSel.appendChild(ui.el('option', { value: s.phpVersion }, `${s.phpVersion} (not installed)`));
    }
    phpSel.value = s.phpVersion || '';
    phpSel.onchange = async () => {
      try {
        await api.put(`/sites/${s.id}`, { phpVersion: phpSel.value || null });
        ui.toast(`PHP updated for ${s.domain}`);
        load(root, me);
      } catch (e) { ui.toast(e.message, true); }
    };

    // Action buttons
    const actions = ui.el('div', { class: 'site-actions' },
      ui.el('button', { class: 'btn btn-sm', onclick: () => editModal(root, me, s, backends, ports, phpOptions, users) }, '⚙️'),
      ui.el('button', { class: 'btn btn-sm', onclick: () => {
        location.hash = '#/files?path=' + encodeURIComponent((s.docroot || '') + '/public');
      }, title: 'Files' }, '📂'),
      ui.el('button', { class: 'btn btn-sm', onclick: () => folderModal(root, me, s), title: 'Folder' }, '🗂'),
      ui.el('button', { class: 'btn btn-sm', onclick: () => logsModal(root, me, s), title: 'Logs & traffic' }, '📜'),
      ui.el('button', { class: 'btn btn-sm', onclick: () => accessModal(root, me, s), title: 'Access & URLs' }, '🔐'),
      ui.el('button', { class: 'btn btn-sm', onclick: () => stagingModal(root, me, s), title: 'Staging & migration' }, '🧪'),
      ui.el('button', { class: 'btn btn-sm', onclick: () => dnsModal(root, me, s), title: 'DNS' }, '🧭'),
      ui.el('button', { class: 'btn btn-sm', onclick: () => wpModal(root, me, s), title: 'WordPress' }, '🛰'),
      ui.el('button', { class: 'btn btn-sm', onclick: async () => {
        try {
          const r = await api.post(`/sites/${s.id}/ssl`);
          ui.modal({ title: `SSL for ${s.domain}`, body: ui.el('pre', { class: 'pre-log' }, r.output || (r.ok ? 'Certificate issued.' : 'Failed')) });
          load(root, me);
        } catch (e) { ui.toast(e.message, true); }
      }, title: 'SSL' }, '🔒'),
      ui.el('button', { class: 'btn btn-sm', onclick: () => phpIniModal(root, me, s, iniFields), title: 'PHP Settings' }, '⚙️PHP'),
      ui.el('button', { class: 'btn btn-sm', onclick: async () => {
        try { await api.post(`/sites/${s.id}/toggle`); load(root, me); }
        catch (e) { ui.toast(e.message, true); }
      }, title: s.enabled === false ? 'Enable' : 'Disable' }, s.enabled === false ? '▶' : '⏸'),
      ui.el('button', { class: 'btn btn-sm btn-danger', onclick: async () => {
        if (!(await ui.confirmBox(`Delete ${s.domain}?`, { okText: 'Delete' }))) return;
        try { await api.del(`/sites/${s.id}`); ui.toast(`Deleted ${s.domain}`); load(root, me); }
        catch (e) { ui.toast(e.message, true); }
      }, title: 'Delete' }, '🗑️')
    );

    card.appendChild(domainBar);
    card.appendChild(ui.el('div', { class: 'site-status' },
      ui.el('div', { class: 'site-status-left' }, statusDot, statusText, statusBadges),
      ui.el('div', { class: 'site-php' }, phpSel)
    ));
    card.appendChild(statsRow);
    card.appendChild(actions);

    // Owner (admin only)
    if (me.role === 'admin' && s.owner) {
      card.appendChild(ui.el('div', { class: 'site-owner' }, '👤 ' + s.owner));
    }

    return card;
  }

  /* ------------------------------------------------------------------ */
  /* Folder modal - change document root                                */
  /* ------------------------------------------------------------------ */
  function folderModal(root, me, s) {
    const body = ui.el('div', {});
    const docrootIn = ui.el('input', { type: 'text', value: s.docroot || '', placeholder: '/var/www/' + s.domain });
    body.appendChild(ui.el('label', {}, 'Document Root', docrootIn));
    body.appendChild(ui.el('p', { class: 'text-dim' }, 'Full path to the website files. Changes take effect immediately.'));

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const save = ui.el('button', { class: 'btn btn-primary' }, 'Save');
    actions.append(cancel, save);
    body.appendChild(actions);

    const m = ui.modal({ title: `Folder: ${s.domain}`, body });
    cancel.onclick = m.close;
    save.onclick = async () => {
      save.disabled = true;
      try {
        await api.put(`/sites/${s.id}/docroot`, { docroot: docrootIn.value.trim() });
        m.close();
        ui.toast('Document root updated');
        load(root, me);
      } catch (e) { ui.toast(e.message, true); save.disabled = false; }
    };
  }

  /* ------------------------------------------------------------------ */
  /* DNS modal - show DNS records / manage zone                        */
  /* ------------------------------------------------------------------ */
  async function checkMailRelayStatus(domain) {
    try {
      const r = await api.get('/sites/' + encodeURIComponent(domain));
      const site = r.site;
      // Check if this site is configured to relay through VPS2
      // (simplified check - in production, this would verify the actual relay configuration)
      const isRelaying = site.phpIni && Object.keys(site.phpIni).length > 0; // placeholder
      return { enabled: isRelaying, domain };
    } catch (e) {
      return { enabled: false, domain };
    }
  }

  /* ------------------------------------------------------------------ */
  /* SSL/403 Fix Tool - check and fix SSL certificates and 403 issues */
  /* ------------------------------------------------------------------ */
  async function fixSslIssues(siteId) {
    ui.toast('Fixing SSL/403 issues...', false);
    try {
      const r = await api.post(`/sites/${siteId}/fix-ssl`, {});
      ui.toast('SSL/403 issues fixed!', true);
      return { ok: true, message: r.message || 'Issues resolved' };
    } catch (e) {
      ui.toast(e.message, true);
      return { ok: false, error: e.message };
    }
  }

  /* Staging & migration: clone this site (files + databases + URL swap)
   * to a new domain, or run a search-replace across its content. The
   * clone is deliberately two calls - create the target through the
   * normal POST / (limits, backends, vhost: the tested path), then fill
   * it - and a failed fill deletes the empty target again, so a broken
   * clone never leaves a half-site in the list. */
  function stagingModal(root, me, s) {
    let tab = 'clone';
    let dbList = null;
    const body = ui.el('div', {});
    const tabs = ui.el('div', { class: 'tabs', style: 'margin-bottom:12px' });
    const panel = ui.el('div', {});
    body.append(tabs, panel);
    const m = ui.modal({ title: `Staging · ${s.domain}`, body, wide: true });

    const slug = s.domain.toLowerCase().replace(/[^a-z0-9]+/gi, '_');
    const ownsDb = (d) => d.siteId === s.id || String(d.name || '').includes(slug);
    const DOMAIN_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,}$/;

    async function render() {
      tabs.textContent = '';
      for (const [id, label] of [['clone', '🧪 Clone to staging'], ['replace', '🔍 Search & replace']]) {
        const b = ui.el('button', { class: 'tab-btn' + (tab === id ? ' on' : ''), type: 'button', role: 'tab' }, label);
        b.onclick = () => { tab = id; render(); };
        tabs.appendChild(b);
      }
      panel.innerHTML = '';
      panel.appendChild(ui.el('div', { class: 'text-dim' }, 'Loading…'));
      try {
        if (tab === 'clone') await renderClone();
        else await renderReplace();
      } catch (e) {
        panel.innerHTML = '';
        panel.appendChild(ui.el('div', { class: 'banner' }, e.message));
      }
    }

    async function renderClone() {
      if (dbList === null) {
        try {
          const r = await api.get('/databases');
          dbList = (r.databases || []).filter(ownsDb);
        } catch { dbList = []; }
      }
      panel.innerHTML = '';
      const targetIn = ui.el('input', { type: 'text', placeholder: `staging.${s.domain}` });
      const repIn = ui.el('input', { type: 'checkbox' });
      repIn.checked = true;
      const boxes = ui.el('div', { style: 'margin-top:4px' });
      const checks = [];
      if (!dbList.length) {
        boxes.appendChild(ui.el('div', { class: 'text-dim', style: 'font-size:12.5px' },
          'No databases are linked to this site - the clone copies files only.'));
      }
      for (const d of dbList) {
        const c = ui.el('input', { type: 'checkbox' });
        c.checked = true;
        c.dataset.name = d.name;
        checks.push(c);
        boxes.appendChild(ui.el('label', { style: 'display:flex;gap:8px;align-items:center;cursor:pointer;margin-top:4px' },
          c, ui.el('span', { class: 'mono', style: 'font-size:12.5px' }, d.name)));
      }
      const go = ui.el('button', { class: 'btn btn-primary', style: 'margin-top:14px' }, '🧪 Clone this site');
      const status = ui.el('div', { style: 'margin-top:10px' });

      panel.append(
        ui.el('label', {}, 'New domain (the staging site)', targetIn),
        ui.el('div', { class: 'text-dim', style: 'font-size:12.5px;margin-top:6px' },
          'Point the new domain at this server first (an A record to the server IP), or create its DNS zone here and set the nameservers.'),
        ui.el('div', { style: 'margin-top:12px' },
          ui.el('h3', { style: 'margin:0 0 4px' }, 'Databases to copy'), boxes),
        ui.el('label', { style: 'display:flex;gap:8px;align-items:center;margin-top:12px;cursor:pointer' },
          repIn, `Replace "${s.domain}" with the new domain inside the copied content`),
        go, status);

      go.onclick = async () => {
        const target = targetIn.value.trim().toLowerCase();
        if (!DOMAIN_RE.test(target)) { ui.toast('Enter a valid domain name', true); return; }
        if (target === s.domain) { ui.toast('That is this site - pick a different domain', true); return; }
        go.disabled = true;
        status.innerHTML = '';
        status.appendChild(ui.el('div', { class: 'text-dim' }, `Creating ${target}…`));
        try {
          const created = await api.post('/sites', { domain: target, backend: s.backend, phpVersion: s.phpVersion, www: s.www });
          const newId = (created.site || {}).id;
          if (!newId) throw new Error('The new site was created but its id is missing');
          try {
            const picked = checks.filter((c) => c.checked).map((c) => c.dataset.name);
            const r = await api.post(`/sites/${newId}/clone-from`, {
              from: s.id, databases: picked, replace: repIn.checked
            });
            m.close();
            const skipped = (r.skipped || []).length;
            ui.toast(`Cloned to ${target}`
              + (r.replacedVia === 'wp-cli' ? ' · URLs swapped by wp-cli' : '')
              + (skipped ? ` · ${skipped} item(s) skipped` : ''));
            load(root, me);
          } catch (e) {
            /* the target is a half-filled shell - remove it so the list stays honest */
            await api.del(`/sites/${newId}`).catch(() => {});
            status.innerHTML = '';
            status.appendChild(ui.el('div', { class: 'banner' }, e.message));
            ui.toast(e.message, true);
          }
        } catch (e) {
          status.innerHTML = '';
          status.appendChild(ui.el('div', { class: 'banner' }, e.message));
          ui.toast(e.message, true);
        } finally {
          go.disabled = false;
        }
      };
    }

    async function renderReplace() {
      panel.innerHTML = '';
      const fromIn = ui.el('input', { type: 'text', value: s.domain });
      const toIn = ui.el('input', { type: 'text', placeholder: 'the new domain or URL' });
      const go = ui.el('button', { class: 'btn btn-primary', style: 'margin-top:12px' }, '🔍 Replace');
      const out = ui.el('div', { style: 'margin-top:10px' });
      panel.append(
        ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin:0' },
          'Swaps a value through every text column of this site’s databases and its config files (wp-config, .env). '
          + 'Back the site up first if the content matters.'),
        ui.el('label', { style: 'margin-top:10px' }, 'Find', fromIn),
        ui.el('label', {}, 'Replace with', toIn),
        go, out);
      go.onclick = async () => {
        go.disabled = true;
        out.innerHTML = '';
        out.appendChild(ui.el('div', { class: 'text-dim' }, 'Working…'));
        try {
          const r = await api.post(`/sites/${s.id}/search-replace`, {
            from: fromIn.value.trim(), to: toIn.value.trim()
          });
          out.innerHTML = '';
          for (const row of r.results) {
            out.appendChild(ui.el('div', { style: 'font-size:12.5px;margin-top:3px' },
              row.error
                ? `⚠ ${row.database}: ${row.error}`
                : `✓ ${row.database}: ${row.replaced} row(s) updated`));
          }
          if (r.patchedFiles && r.patchedFiles.length) {
            out.appendChild(ui.el('div', { class: 'text-dim', style: 'font-size:12.5px;margin-top:6px' },
              `config files updated: ${r.patchedFiles.join(', ')}`));
          }
          ui.toast('Search & replace done');
        } catch (e) {
          out.innerHTML = '';
          out.appendChild(ui.el('div', { class: 'banner' }, e.message));
        }
        go.disabled = false;
      };
    }

    render();
  }

  /* Access & URL rules: everything the panel writes into the vhost -
   * maintenance, password protection, HSTS, IP policy and redirects.
   * The server validates the shape (these strings become nginx config),
   * rewrites the vhost and tests it, rolling back on rejection. */
  function accessModal(root, me, s) {
    const cur = s.access || {};
    const body = ui.el('div', {});

    const maintIn = ui.el('input', { type: 'checkbox' });
    maintIn.checked = !!cur.maintenance;
    const msgIn = ui.el('textarea', { rows: '2', placeholder: 'Shown to visitors while the site is down (optional)' });
    msgIn.value = cur.maintenanceMessage || '';
    msgIn.style.width = '100%';

    const authIn = ui.el('input', { type: 'checkbox' });
    authIn.checked = !!cur.basicAuth;
    const userIn = ui.el('input', { type: 'text', placeholder: 'username' });
    userIn.value = cur.authUser || '';
    const passIn = ui.el('input', { type: 'password', placeholder: cur.basicAuth ? '(password kept — type to change)' : 'password (min 8 chars)' });

    const hstsIn = ui.el('input', { type: 'checkbox' });
    hstsIn.checked = !!cur.hsts;

    const ipMode = ui.el('select', {},
      ui.el('option', { value: 'off' }, 'No IP rule'),
      ui.el('option', { value: 'deny' }, 'Block these addresses'),
      ui.el('option', { value: 'allow' }, 'Only these addresses'));
    ipMode.value = cur.ipMode || 'off';
    const ipsIn = ui.el('textarea', { rows: '3', placeholder: 'One per line, e.g. 203.0.113.7 or 10.0.0.0/8' });
    ipsIn.value = (cur.ips || []).join('\n');
    ipsIn.style.width = '100%';

    const reds = (cur.redirects || []).map((r) => ({ ...r }));
    const redBox = ui.el('div', {});
    const renderReds = () => {
      redBox.textContent = '';
      reds.forEach((r, i) => {
        const fromIn = ui.el('input', { type: 'text', placeholder: '/old-page or /old/', value: r.from || '' });
        const toIn = ui.el('input', { type: 'text', placeholder: 'https://new.example/ or /new', value: r.to || '' });
        const codeSel = ui.el('select', {});
        for (const c of [301, 302, 307, 308]) codeSel.appendChild(ui.el('option', { value: String(c) }, String(c)));
        codeSel.value = String(r.code || 301);
        fromIn.style.flex = '1';
        toIn.style.flex = '1';
        fromIn.oninput = () => { r.from = fromIn.value; };
        toIn.oninput = () => { r.to = toIn.value; };
        codeSel.onchange = () => { r.code = Number(codeSel.value); };
        const del = ui.el('button', { class: 'btn btn-sm btn-danger' }, '✕');
        del.onclick = () => { reds.splice(i, 1); renderReds(); };
        redBox.appendChild(ui.el('div', { class: 'toolbar', style: 'gap:6px;margin-top:6px' }, fromIn, toIn, codeSel, del));
      });
      if (!reds.length) redBox.appendChild(ui.el('div', { class: 'text-dim', style: 'font-size:12.5px' }, 'No custom redirects.'));
    };
    renderReds();
    const addRed = ui.el('button', { class: 'btn btn-sm', style: 'margin-top:8px' }, '+ Add redirect');
    addRed.onclick = () => { reds.push({ from: '', to: '', code: 301 }); renderReds(); };

    const section = (title, ...kids) => ui.el('div',
      { style: 'margin-top:16px;padding-top:12px;border-top:1px solid var(--border)' },
      ui.el('h3', { style: 'margin:0 0 8px' }, title), ...kids);
    const check = (input, label) => ui.el('label', { style: 'display:flex;gap:8px;align-items:center;cursor:pointer' }, input, label);

    body.appendChild(section('🚧 Maintenance mode',
      check(maintIn, 'Show a maintenance page instead of the site'),
      msgIn));
    body.appendChild(section('🔐 Password protection',
      check(authIn, 'Require a username and password'),
      ui.el('div', { class: 'toolbar', style: 'gap:8px;margin-top:8px' }, userIn, passIn)));
    body.appendChild(section('🔒 HTTPS',
      check(hstsIn, 'HSTS — tell browsers to use HTTPS for a year (needs the SSL certificate)')));
    body.appendChild(section('🌍 IP rules',
      ipMode, ipsIn));
    body.appendChild(section('↪ Redirects', redBox, addRed));
    userIn.style.flex = '1';
    passIn.style.flex = '1';

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const save = ui.el('button', { class: 'btn btn-primary' }, 'Save');
    actions.append(cancel, save);
    body.appendChild(actions);
    const m = ui.modal({ title: `Access & URLs · ${s.domain}`, body, wide: true });
    cancel.onclick = m.close;
    save.onclick = async () => {
      save.disabled = true;
      try {
        await api.post(`/sites/${s.id}/access`, {
          maintenance: maintIn.checked,
          maintenanceMessage: msgIn.value.trim(),
          basicAuth: authIn.checked,
          authUser: userIn.value.trim(),
          authPassword: passIn.value,
          hsts: hstsIn.checked,
          ipMode: ipMode.value,
          ips: ipsIn.value.split('\n').map((x) => x.trim()).filter(Boolean),
          redirects: reds.map((r) => ({
            from: (r.from || '').trim(),
            to: (r.to || '').trim(),
            code: Number(r.code) || 301
          }))
        });
        m.close();
        ui.toast('Access rules saved');
        load(root, me);
      } catch (e) {
        ui.toast(e.message, true);
        save.disabled = false;
      }
    };
  }

  /* Logs & traffic for one site: the access log parsed (with the status
   * and path filters a person actually reaches for), the error log raw,
   * and a daily roll-up - three views of "what is this site doing". */
  function logsModal(root, me, site) {
    let tab = 'traffic';
    const state = { lines: 200, q: '' };
    const body = ui.el('div', {});
    const tabs = ui.el('div', { class: 'tabs', style: 'margin-bottom:12px' });
    const panel = ui.el('div', {});
    body.append(tabs, panel);
    ui.modal({ title: `Logs · ${site.domain}`, body, wide: true });

    const bytesTxt = (n) => (n >= 1073741824
      ? `${(n / 1073741824).toFixed(1)} GB`
      : n >= 1048576
        ? `${(n / 1048576).toFixed(1)} MB`
        : `${Math.round(n / 1024)} KB`);
    const statusBadge = (code) => ui.badge(
      String(code),
      String(code).startsWith('2') ? 'green' : String(code).startsWith('3') || String(code).startsWith('4') ? 'yellow' : 'red'
    );
    const chips = (summary) => ui.el('div', { class: 'toolbar', style: 'gap:8px;flex-wrap:wrap' },
      ui.badge(`${summary.total.toLocaleString()} requests`, 'blue'),
      ui.badge(`${bytesTxt(summary.bytes)} served`, 'green'),
      ...Object.entries(summary.statuses)
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([code, n]) => ui.badge(`${code} × ${n}`, String(code).startsWith('2') ? 'green' : String(code).startsWith('4') ? 'yellow' : 'red')));

    async function render() {
      tabs.textContent = '';
      for (const [id, label] of [['traffic', '📊 Traffic'], ['uptime', '📈 Uptime'], ['access', '📋 Access log'], ['error', '⚠️ Error log']]) {
        const b = ui.el('button', { class: 'tab-btn' + (tab === id ? ' on' : ''), type: 'button', role: 'tab' }, label);
        b.onclick = () => { tab = id; render(); };
        tabs.appendChild(b);
      }
      panel.innerHTML = '';
      panel.appendChild(ui.el('div', { class: 'text-dim' }, 'Loading…'));
      try {
        if (tab === 'traffic') await renderTraffic();
        else if (tab === 'uptime') await renderUptime();
        else if (tab === 'access') await renderAccess();
        else await renderError();
      } catch (e) {
        panel.innerHTML = '';
        panel.appendChild(ui.el('div', { class: 'banner' }, e.message));
      }
    }

    async function renderTraffic() {
      const t = await api.get(`/sites/${site.id}/traffic?days=30`);
      panel.innerHTML = '';
      if (t.note) { panel.appendChild(ui.el('div', { class: 'text-dim' }, t.note)); return; }
      panel.appendChild(ui.el('div', { class: 'toolbar', style: 'gap:8px;flex-wrap:wrap' },
        ui.badge(`${t.total.toLocaleString()} requests · last ${t.days} days`, 'blue'),
        ui.badge(`${bytesTxt(t.bytes)} served`, 'green'),
        ...Object.entries(t.statuses).sort((a, b) => b[1] - a[1]).slice(0, 6)
          .map(([code, n]) => ui.badge(`${code} × ${n}`, String(code).startsWith('2') ? 'green' : String(code).startsWith('4') ? 'yellow' : 'red'))));
      const maxReq = Math.max(1, ...t.daily.map((d) => d.requests));
      const rows = t.daily.map((d) => ui.el('tr', {},
        ui.el('td', { class: 'mono' }, d.date),
        ui.el('td', {},
          ui.el('div', { style: 'display:flex;gap:8px;align-items:center' },
            ui.el('span', { style: 'min-width:66px;display:inline-block' }, d.requests.toLocaleString()),
            ui.el('div', {
              style: `height:7px;border-radius:4px;background:var(--accent);max-width:150px;`
                + `width:${Math.max(2, Math.round((d.requests / maxReq) * 100))}%`
            }))),
        ui.el('td', {}, d.errors
          ? ui.badge(String(d.errors), 'red')
          : ui.el('span', { class: 'text-dim' }, '0')),
        ui.el('td', {}, bytesTxt(d.bytes))));
      panel.appendChild(ui.el('div', { class: 'table-wrap', style: 'margin-top:12px' },
        ui.el('table', {},
          ui.el('thead', {}, ui.el('tr', {},
            ui.el('th', {}, 'Day'), ui.el('th', {}, 'Requests'), ui.el('th', {}, 'Errors'), ui.el('th', {}, 'Bytes'))),
          ui.el('tbody', {}, ...(rows.length ? rows : [ui.el('tr', {}, ui.el('td', { colspan: '4', class: 'text-dim' }, 'No requests in this window.'))])))));
      if (t.topPaths.length) {
        panel.appendChild(ui.el('h3', { style: 'margin-top:14px' }, 'Busiest paths'));
        for (const p of t.topPaths) {
          panel.appendChild(ui.el('div', { class: 'mono', style: 'font-size:12px;padding:2px 0;word-break:break-all' },
            ui.el('span', { class: 'text-dim' }, `${p.count}× `), p.path));
        }
      }
    }

    async function renderUptime() {
      const u = await api.get(`/sites/${site.id}/uptime?days=7`);
      panel.innerHTML = '';
      if (!u.checks) {
        panel.appendChild(ui.el('div', { class: 'text-dim', style: 'margin-top:10px' },
          'No checks recorded yet - the prober runs every 5 minutes, so history starts now.'));
        return;
      }
      const pctColor = u.uptimePct >= 99.9 ? 'green' : u.uptimePct >= 99 ? 'yellow' : 'red';
      panel.appendChild(ui.el('div', { class: 'toolbar', style: 'gap:8px;flex-wrap:wrap' },
        ui.badge(`${u.uptimePct}% uptime · last ${u.days} days`, pctColor),
        ui.badge(`${u.checks.toLocaleString()} checks`, 'blue'),
        ui.badge('every ~5 min', 'gray'),
        ui.badge(`${u.retentionDays} days kept`, 'gray')));
      const rows = u.daily.map((d) => ui.el('tr', {},
        ui.el('td', { class: 'mono' }, d.date),
        ui.el('td', {},
          ui.el('div', {
            style: `height:8px;border-radius:4px;min-width:120px;background:`
              + `${d.uptimePct >= 99.9 ? 'var(--accent)' : d.uptimePct >= 99 ? 'var(--warn)' : 'var(--danger)'};`
              + `width:${Math.max(d.uptimePct, 1)}%`
          })),
        ui.el('td', {}, `${d.uptimePct}%`),
        ui.el('td', {}, String(d.checks)),
        ui.el('td', {}, d.errors ? ui.badge(String(d.errors), 'red') : ui.el('span', { class: 'text-dim' }, '0')),
        ui.el('td', { class: 'text-dim' }, d.avgMs ? `${d.avgMs} ms` : '—')));
      panel.appendChild(ui.el('div', { class: 'table-wrap', style: 'margin-top:12px' },
        ui.el('table', {},
          ui.el('thead', {}, ui.el('tr', {},
            ui.el('th', {}, 'Day'), ui.el('th', {}, ''), ui.el('th', {}, 'Uptime'),
            ui.el('th', {}, 'Checks'), ui.el('th', {}, 'Failures'), ui.el('th', {}, 'Avg response'))),
          ui.el('tbody', {}, ...rows))));
      if (u.outages.length) {
        panel.appendChild(ui.el('h3', { style: 'margin-top:14px' }, 'Recent failures'));
        for (const o of u.outages.slice(0, 10)) {
          panel.appendChild(ui.el('div', { style: 'font-size:12.5px;padding:2px 0' },
            ui.badge(o.status, 'red'), ' ',
            ui.el('span', { class: 'text-dim' }, new Date(o.at).toLocaleString()),
            o.code ? ui.el('span', { class: 'text-dim' }, ` · HTTP ${o.code}`) : null,
            o.ms ? ui.el('span', { class: 'text-dim' }, ` · ${o.ms} ms`) : null));
        }
      }
    }

    async function renderAccess() {
      const l = await api.get(`/sites/${site.id}/logs?kind=access&lines=${state.lines}&q=${encodeURIComponent(state.q)}`);
      panel.innerHTML = '';
      const linesSel = ui.el('select', {});
      for (const n of [100, 200, 500, 1000]) linesSel.appendChild(ui.el('option', { value: String(n) }, `${n} lines`));
      linesSel.value = String(state.lines);
      const qIn = ui.el('input', { type: 'text', placeholder: 'filter: path, IP or status…' });
      qIn.value = state.q;
      qIn.style.flex = '1';
      const go = ui.el('button', { class: 'btn btn-primary btn-sm' }, '↻ Apply');
      linesSel.onchange = () => { state.lines = Number(linesSel.value); render(); };
      go.onclick = () => { state.q = qIn.value.trim(); render(); };
      qIn.onkeydown = (e) => { if (e.key === 'Enter') { state.q = qIn.value.trim(); render(); } };
      panel.appendChild(ui.el('div', { class: 'toolbar', style: 'gap:8px' }, linesSel, qIn, go));
      if (l.note) { panel.appendChild(ui.el('div', { class: 'text-dim', style: 'margin-top:10px' }, l.note)); return; }
      panel.appendChild(ui.el('div', { style: 'margin-top:10px' }, chips(l.summary)));
      const rows = l.lines.map((e) => ui.el('tr', {},
        ui.el('td', { class: 'text-dim', style: 'white-space:nowrap;font-size:11.5px' }, e.time),
        ui.el('td', {}, statusBadge(e.status)),
        ui.el('td', { class: 'mono', style: 'font-size:11.5px' }, e.method),
        ui.el('td', { class: 'mono', style: 'word-break:break-all;font-size:11.5px' }, e.path.length > 140 ? `${e.path.slice(0, 140)}…` : e.path),
        ui.el('td', { class: 'mono', style: 'font-size:11px;white-space:nowrap' }, e.ip)));
      panel.appendChild(ui.el('div', { class: 'table-wrap', style: 'margin-top:10px' },
        ui.el('table', {},
          ui.el('thead', {}, ui.el('tr', {},
            ui.el('th', {}, 'Time'), ui.el('th', {}, 'Status'), ui.el('th', {}, 'Method'), ui.el('th', {}, 'Path'), ui.el('th', {}, 'IP'))),
          ui.el('tbody', {}, ...(rows.length ? rows : [ui.el('tr', {}, ui.el('td', { colspan: '5', class: 'text-dim' }, state.q ? `Nothing matches "${state.q}".` : 'No log lines.'))])))));
    }

    async function renderError() {
      const l = await api.get(`/sites/${site.id}/logs?kind=error&lines=${state.lines}`);
      panel.innerHTML = '';
      if (!l.lines.length) { panel.appendChild(ui.el('div', { class: 'text-dim', style: 'margin-top:10px' }, 'No errors logged - this is a good sign.')); return; }
      panel.appendChild(ui.el('div', { class: 'text-dim', style: 'margin-top:10px' }, `Last ${l.lines.length} lines from ${l.source}:`));
      panel.appendChild(ui.el('div', {
        class: 'mono',
        style: 'font-size:11.5px;white-space:pre-wrap;word-break:break-all;max-height:360px;overflow:auto;margin-top:8px;background:rgba(0,0,0,.25);padding:10px;border-radius:8px'
      }, l.lines.join('\n')));
    }

    render();
  }

  async function dnsModal(root, me, s) {
    const body = ui.el('div', {});
    // DNS content lives in its own container so it can be cleared/rebuild
    // without touching the tool sections above it.
    const dnsContent = ui.el('div', { style: 'margin-top:16px' },
      ui.el('span', { class: 'spinner' }), ' Loading DNS...');

    // SSL/403 Fix Tool section (always visible)
    body.appendChild(ui.el('div', { style: 'margin-bottom:12px; padding:12px; background:var(--bg-elev); border-radius:6px; border-left:4px solid var(--accent)' },
      ui.el('div', { style: 'font-weight:600; margin-bottom:8px; color:var(--accent)' }, '🔧 SSL/403 Fix Tool'),
      ui.el('div', { style: 'font-size:13px; color:var(--text-dim); margin-bottom:8px' }, 'Check and fix common SSL certificate and 403 access issues'),
      ui.el('div', { id: 'ssl-status', style: 'margin-top:8px; font-size:12px' }, 'Ready'),
      ui.el('button', { class: 'btn btn-sm btn-primary', style: 'margin-top:8px', onclick: async () => {
        const st = body.querySelector('#ssl-status');
        st.textContent = '🔄 Fixing...';
        st.style.color = 'var(--accent)';
        const r = await fixSslIssues(s.id);
        st.textContent = r.ok ? '✅ ' + r.message : '❌ ' + r.error;
        st.style.color = r.ok ? 'var(--accent)' : 'var(--danger)';
      } }, '🔧 Fix SSL/403')
    ));

    body.appendChild(dnsContent);
    const m = ui.modal({ title: `DNS: ${s.domain}`, body, wide: true });

    try {
      const zonesData = await api.get('/dns/zones');
      const zones = zonesData.zones || [];
      const serverIp = zonesData.serverIp;
      const zone = zones.find(z => z.domain === s.domain || s.domain.endsWith('.' + z.domain));

      if (!zone) {
        dnsContent.innerHTML = '';
        dnsContent.appendChild(ui.el('p', {}, 'No DNS zone found for this domain.'));
        dnsContent.appendChild(ui.el('p', { class: 'text-dim' }, 'Add a DNS zone in the DNS section to manage records.'));
        return;
      }

      dnsContent.innerHTML = '';
      dnsContent.appendChild(ui.el('h4', {}, `Zone: ${zone.domain}`));
      const nsRecords = (zone.records || []).filter(r => r.type === 'NS').map(r => r.value).join(', ');
      dnsContent.appendChild(ui.el('p', { class: 'text-dim' }, `NS records: ${nsRecords || 'ns1.' + zone.domain}`));

      const recs = ui.el('table', { class: 'table' },
        ui.el('thead', {}, ui.el('tr', {},
          ui.el('th', {}, 'Type'), ui.el('th', {}, 'Name'), ui.el('th', {}, 'Value'), ui.el('th', {}, 'TTL')
        )),
        ui.el('tbody', {})
      );
      const tbody = recs.querySelector('tbody');

      const records = [
        { type: 'A', name: '@', value: serverIp || 'YOUR_SERVER_IP', ttl: 3600 },
        { type: 'A', name: 'www', value: serverIp || 'YOUR_SERVER_IP', ttl: 3600 },
        { type: 'CNAME', name: 'mail', value: 'mail.' + zone.domain, ttl: 3600 },
        { type: 'CNAME', name: 'smtp', value: 'mail.' + zone.domain, ttl: 3600 },
        { type: 'CNAME', name: 'pop', value: 'mail.' + zone.domain, ttl: 3600 },
        { type: 'CNAME', name: 'imap', value: 'mail.' + zone.domain, ttl: 3600 },
        { type: 'TXT', name: '@', value: 'v=spf1 a mx ~all', ttl: 3600 },
      ];

      for (const r of records) {
        tbody.appendChild(ui.el('tr', {},
          ui.el('td', { class: 'badge' }, r.type),
          ui.el('td', {}, r.name),
          ui.el('td', { style: 'word-break:break-all' }, r.value),
          ui.el('td', {}, r.ttl.toString())
        ));
      }
      dnsContent.appendChild(recs);

    } catch (e) {
      dnsContent.innerHTML = '';
      dnsContent.appendChild(ui.el('p', { style: 'color:var(--danger)' }, e.message));
    }
  }

  /* ------------------------------------------------------------------ */
  /* WordPress modal - status, install, manage                          */
  /* ------------------------------------------------------------------ */
  async function wpModal(root, me, s) {
    const loading = ui.el('div', { style: 'text-align:center;padding:20px' }, ui.el('span', { class: 'spinner' }), ' Checking WordPress...');
    const body = ui.el('div', {}, loading);

    const m = ui.modal({ title: `WordPress: ${s.domain}`, body, wide: true });

    try {
      const wp = await api.get(`/wordpress/${s.id}/status`);

      body.innerHTML = '';
      if (!wp.installed) {
        body.appendChild(ui.el('p', {}, 'WordPress is not installed on this site.'));
        const installBtn = ui.el('button', { class: 'btn btn-primary' }, 'Install WordPress');
        installBtn.onclick = async () => {
          installBtn.disabled = true;
          installBtn.textContent = 'Installing...';
          try {
            const r = await api.post(`/wordpress/${s.id}/install`, {});
            ui.toast(r.ok ? 'WordPress installed!' : 'Install failed: ' + r.error);
            load(root, me);
            m.close();
          } catch (e) { ui.toast(e.message, true); installBtn.disabled = false; }
        };
        body.appendChild(installBtn);
        return;
      }

      body.appendChild(ui.el('h4', {}, `WordPress ${wp.version}`));
      body.appendChild(ui.el('div', { class: 'site-badges', style: 'margin-bottom:16px' },
        ui.badge(wp.siteTitle || 'Untitled', 'blue'),
        ui.badge(wp.phpVersion || 'PHP ?', 'green'),
        wp.updateAvailable ? ui.badge('Update available', 'yellow') : ui.badge('Up to date', 'green')
      ));

      const actionsRow = ui.el('div', { style: 'display:flex;gap:8px;flex-wrap:wrap;margin-bottom:20px' });

      actionsRow.appendChild(ui.el('button', { class: 'btn btn-sm', onclick: async () => {
        try {
          await api.post(`/wordpress/${s.id}/cache`, { action: 'clear' });
          ui.toast('Cache cleared');
        } catch (e) { ui.toast(e.message, true); }
      }}, '🧹 Clear cache'));

      if (wp.updateAvailable) {
        const updateBtn = ui.el('button', { class: 'btn btn-sm btn-primary' }, 'Update core');
        updateBtn.onclick = async () => {
          updateBtn.disabled = true; updateBtn.textContent = 'Updating...';
          try {
            await api.post(`/wordpress/${s.id}/core-update`, {});
            ui.toast('WordPress updated');
            load(root, me);
            m.close();
          } catch (e) { ui.toast(e.message, true); updateBtn.disabled = false; }
        };
        actionsRow.appendChild(updateBtn);
      }

      body.appendChild(actionsRow);

      if (wp.health) {
        const healthEl = ui.el('div', { class: 'card' },
          ui.el('h4', {}, 'Site Health'),
          ui.el('div', { class: 'site-badges' },
            ui.badge(`Health score: ${wp.health.score}/100`, wp.health.score >= 80 ? 'green' : wp.health.score >= 50 ? 'yellow' : 'red')
          )
        );
        body.appendChild(healthEl);
      }

    } catch (e) {
      body.innerHTML = '';
      body.appendChild(ui.el('p', { style: 'color:var(--danger)' }, e.message));
    }
  }

  async function phpIniModal(root, me, s, iniFields) {
    const fields = iniFields || [];
    if (!fields.length) {
      try {
        const f = await api.get('/sites/phpini/fields');
        fields = f.fields || [];
      } catch (e) { ui.toast(e.message, true); return; }
    }
    if (!fields.length) return ui.toast('PHP ini fields unavailable', true);

    const body = ui.el('div', {});
    const inputs = {};
    let currentGroup = null;
    let groupWrap = null;
    for (const f of fields) {
      if (f.group && f.group !== currentGroup) {
        currentGroup = f.group;
        groupWrap = ui.el('div', { style: 'margin-top:14px' });
        groupWrap.appendChild(ui.el('div', { style: 'font-weight:600;color:var(--accent);margin-bottom:8px;font-size:13px' }, f.group));
        body.appendChild(groupWrap);
      }
      if (!groupWrap) {
        groupWrap = ui.el('div', { style: 'margin-top:14px' });
        body.appendChild(groupWrap);
      }
      let input;
      if (f.type === 'bool') {
        input = ui.el('select', {});
        input.appendChild(ui.el('option', { value: '' }, 'default'));
        input.appendChild(ui.el('option', { value: '1' }, 'On'));
        input.appendChild(ui.el('option', { value: '0' }, 'Off'));
      } else if (f.type === 'select') {
        input = ui.el('select', {});
        for (const [v, lbl] of Object.entries(f.options || {})) {
          input.appendChild(ui.el('option', { value: v }, lbl));
        }
      } else {
        input = ui.el('input', { type: f.type === 'number' ? 'number' : 'text', placeholder: f.placeholder || '' });
      }
      inputs[f.key] = input;
      const lbl = ui.el('label', {}, f.label, input);
      if (f.hint) lbl.appendChild(ui.el('span', { class: 'text-dim', style: 'display:block;font-size:12px;margin-top:2px' }, f.hint));
      groupWrap.appendChild(lbl);
    }

    const preview = ui.el('pre', { class: 'pre-log', style: 'margin-top:6px;max-height:130px' });
    const renderPreview = () => {
      const lines = Object.entries(inputs)
        .map(([k, el]) => [k, el.value.trim()])
        .filter(([, v]) => v !== '')
        .map(([k, v]) => `${k} = ${v}`);
      preview.textContent = lines.length ? lines.join('\n') : '# no overrides - PHP defaults apply';
    };
    body.addEventListener('input', renderPreview);
    body.addEventListener('change', renderPreview);
    body.appendChild(ui.el('div', { style: 'font-weight:600;color:var(--accent);margin-top:14px;font-size:13px' }, 'Preview (writes on save)'));
    body.appendChild(preview);

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const clear = ui.el('button', { class: 'btn' }, 'Clear all');
    const save = ui.el('button', { class: 'btn btn-primary' }, 'Save PHP settings');
    save.disabled = true;
    actions.append(cancel, clear, save);
    body.appendChild(actions);

    const m = ui.modal({ title: `PHP Settings: ${s.domain}`, body, wide: true });
    cancel.onclick = m.close;
    clear.onclick = () => {
      for (const el of Object.values(inputs)) el.value = '';
      renderPreview();
    };

    // Load current values from site.phpIni
    const v = s.phpIni || {};
    for (const [k, el] of Object.entries(inputs)) {
      const val = v[k] || '';
      if (el.tagName === 'SELECT' && val && ![...el.options].some((o) => o.value === val)) {
        el.appendChild(ui.el('option', { value: val }, `${val} (current)`));
      }
      el.value = val;
    }
    save.disabled = false;
    renderPreview();

    save.onclick = async () => {
      const settings = {};
      for (const [k, el] of Object.entries(inputs)) settings[k] = el.value.trim();
      save.disabled = true;
      try {
        const r = await api.post(`/sites/${s.id}/phpini`, { settings });
        m.close();
        ui.toast('PHP settings saved');
        load(root, me);
      } catch (e) {
        ui.toast(e.message, true);
        save.disabled = false;
      }
    };
  }

  function createModal(root, me, backends, ports, users, phpOptions) {
    const body = ui.el('div', {});
    body.appendChild(ui.el('label', {}, 'Domain name',
      ui.el('input', { type: 'text', id: 'site-domain', placeholder: 'example.com' })));

    const backendSel = ui.el('select', { id: 'site-backend' });
    for (const b of BACKENDS) {
      const opt = ui.el('option', { value: b }, `${b}${backends[b] ? '' : ' (not installed)'}`);
      if (!backends[b]) opt.disabled = true;
      backendSel.appendChild(opt);
    }
    body.appendChild(ui.el('label', {}, 'Served by', backendSel));

    const hint = ui.el('p', { class: 'text-dim', style: 'margin-top:-8px' });
    const updateHint = () => {
      const b = backendSel.value;
      hint.textContent = b === 'nginx' ? 'Nginx serves this site directly on port 80/443.'
        : b === 'node' ? `Nginx proxies to the app's own port ${ports[b]}.`
        : `${b} serves the site on internal port ${ports[b]}; Nginx proxies port 80/443 to it.`;
    };
    backendSel.onchange = updateHint;
    updateHint();
    body.appendChild(hint);

    const phpSel = ui.el('select', { id: 'site-php' }, ui.el('option', { value: '' }, 'None (static site)'));
    const fillPhp = () => {
      phpSel.replaceChildren(ui.el('option', { value: '' }, 'None (static site)'));
      for (const v of phpOptions(backendSel.value)) phpSel.appendChild(ui.el('option', { value: v.version }, `PHP ${v.version}`));
    };
    fillPhp();
    backendSel.addEventListener('change', fillPhp);
    body.appendChild(ui.el('label', {}, 'PHP version', phpSel));

    const wwwChk = ui.el('input', { type: 'checkbox', id: 'site-www', checked: '' });
    body.appendChild(ui.el('label', { class: 'checkbox-label' }, wwwChk, 'Also create www.<domain> alias'));

    const docrootIn = ui.el('input', { type: 'text', id: 'site-docroot', placeholder: 'leave blank for default folder' });
    body.appendChild(ui.el('label', {}, 'Document root folder (optional)', docrootIn));

    if (me.role === 'admin' && users && users.length) {
      const ownerSel = ui.el('select', { id: 'site-owner' });
      for (const u of users) ownerSel.appendChild(ui.el('option', { value: u.id }, `${u.username} (${u.role})`));
      ownerSel.value = me.id;
      body.appendChild(ui.el('label', {}, 'Owner', ownerSel));
    }

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const create = ui.el('button', { class: 'btn btn-primary' }, 'Create website');
    actions.append(cancel, create);
    body.appendChild(actions);

    const m = ui.modal({ title: 'Add Website', body });
    cancel.onclick = m.close;
    create.onclick = async () => {
      create.disabled = true;
      try {
        const r = await api.post('/sites', {
          domain: document.getElementById('site-domain').value,
          backend: backendSel.value,
          phpVersion: phpSel.value || null,
          www: wwwChk.checked,
          docroot: docrootIn.value.trim() || undefined,
          ownerId: document.getElementById('site-owner') ? document.getElementById('site-owner').value : undefined
        });
        m.close();
        ui.toast(`Website ${r.site.domain} created`);
        load(root, me);
      } catch (e) { ui.toast(e.message, true); create.disabled = false; }
    };
  }

  function editModal(root, me, s, backends, ports, phpOptions, users) {
    const body = ui.el('div', {});
    body.appendChild(ui.el('label', {}, 'Domain', ui.el('input', { type: 'text', value: s.domain, readonly: '' })));

    const backendSel = ui.el('select', { id: 'site-backend-edit' });
    for (const b of BACKENDS) {
      const isCurrent = b === s.backend;
      const opt = ui.el('option', { value: b }, `${b}${backends[b] || isCurrent ? '' : ' (not installed)'}`);
      if (!backends[b] && !isCurrent) opt.disabled = true;
      backendSel.appendChild(opt);
    }
    backendSel.value = s.backend;
    body.appendChild(ui.el('label', {}, 'Served by', backendSel));

    const phpSel = ui.el('select', { id: 'site-php-edit' }, ui.el('option', { value: '' }, 'None (static site)'));
    const fillPhp = () => {
      phpSel.replaceChildren(ui.el('option', { value: '' }, 'None (static site)'));
      const opts = phpOptions(backendSel.value);
      for (const v of opts) phpSel.appendChild(ui.el('option', { value: v.version }, `PHP ${v.version}`));
      if (s.phpVersion && !opts.some((v) => v.version === s.phpVersion)) {
        phpSel.appendChild(ui.el('option', { value: s.phpVersion }, `PHP ${s.phpVersion} (not installed)`));
      }
      phpSel.value = s.phpVersion || '';
    };
    fillPhp();
    backendSel.addEventListener('change', fillPhp);
    body.appendChild(ui.el('label', {}, 'PHP version', phpSel));

    const wwwChk = ui.el('input', { type: 'checkbox', id: 'site-www-edit' });
    wwwChk.checked = !!s.www;
    body.appendChild(ui.el('label', { class: 'checkbox-label' }, wwwChk, 'Also serve www.<domain>'));

    if (me.role === 'admin' && users && users.length) {
      const ownerSel = ui.el('select', { id: 'site-owner-edit' });
      for (const u of users) ownerSel.appendChild(ui.el('option', { value: u.id }, `${u.username} (${u.role})`));
      ownerSel.value = s.ownerId || me.id;
      body.appendChild(ui.el('label', {}, 'Owner', ownerSel));
    }

    body.appendChild(ui.el('p', { class: 'text-dim' }, `Docroot: ${s.docroot}${s.owner ? ` · Owner: ${s.owner}` : ''}`));

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const save = ui.el('button', { class: 'btn btn-primary' }, 'Save');
    actions.append(cancel, save);
    body.appendChild(actions);

    const m = ui.modal({ title: `Edit ${s.domain}`, body });
    cancel.onclick = m.close;
    save.onclick = async () => {
      save.disabled = true;
      try {
        await api.put(`/sites/${s.id}`, {
          backend: backendSel.value,
          phpVersion: phpSel.value || null,
          www: wwwChk.checked,
          ownerId: document.getElementById('site-owner-edit') ? document.getElementById('site-owner-edit').value : undefined
        });
        m.close();
        ui.toast('Saved');
        load(root, me);
      } catch (e) { ui.toast(e.message, true); save.disabled = false; }
    };
  }

  return { render: (root, me) => load(root, me) };
})();
