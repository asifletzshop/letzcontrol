'use strict';
/* Backup & Restore: make archives of the panel, the websites and the
 * databases, and put them where you choose - this server's disk, an FTP
 * server, or both in one run - then bring any of them back from either
 * place.
 *
 * One job drives every long operation (create, restore, push, pull), shown in
 * the same log card the Updates page uses, so the page never has to guess at
 * progress it cannot see. */
window.BackupView = (() => {
  let pollTimer = null;
  let rootRef = null;
  let meRef = null;

  const SCOPES = [
    { id: 'full', label: 'Everything', desc: 'Panel configuration and data, every website’s files, and every MySQL database.' },
    { id: 'panel', label: 'Panel only', desc: 'config.json and data/ — accounts, plans, websites, mailboxes, DNS zones, settings. Not website files or database contents.' },
    { id: 'sites', label: 'Website files only', desc: 'Every website document root — files and folders only.' },
    { id: 'databases', label: 'Databases only', desc: 'SQL dumps of every database the panel manages.' }
  ];

  const scopeLabel = (id) => (SCOPES.find((s) => s.id === id) || {}).label || id;

  /* -------------------------------- job -------------------------------- */

  function jobCard(job) {
    if (!job || (!job.running && !job.log)) return null;
    const card = ui.el('div', { class: 'card' });
    card.appendChild(ui.el('h3', {}, job.running ? 'Working…' : job.ok ? 'Finished ✓' : 'Failed'));
    const head = job.running
      ? (job.current || 'running')
      : job.ok ? 'Done.' : (job.error || 'finished with an error');
    card.appendChild(ui.el('p', { class: 'text-dim', style: 'margin-top:-4px' }, head));

    if (job.total > 0) {
      const pct = Math.min(100, Math.round((job.done / job.total) * 100));
      const fill = ui.el('div', { style: `height:6px;border-radius:3px;background:var(--accent,#4a9eff);width:${pct}%;transition:width .3s` });
      card.appendChild(ui.el('div', { style: 'height:6px;border-radius:3px;background:var(--border,#2a2f3a);margin:6px 0;overflow:hidden' }, fill));
      card.appendChild(ui.el('div', { class: 'text-dim', style: 'font-size:12px' }, `${pct}% — ${ui.fmtBytes(job.done)} of ${ui.fmtBytes(job.total)}`));
    }

    if (job.log) {
      card.appendChild(ui.el('pre', { class: 'pre-log', style: 'max-height:300px;margin-top:8px' }, job.log));
    }
    return card;
  }

  function startPoll() {
    clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      try {
        const s = await api.get('/backup');
        if (!s.job.running) {
          clearInterval(pollTimer);
          pollTimer = null;
          if (rootRef) render(rootRef, meRef);
          return;
        }
        /* Update the card in place - a full re-render every 1.5s would make
         * the log impossible to select and the page flicker. */
        const cards = rootRef ? rootRef.querySelectorAll('.card') : [];
        for (const c of cards) {
          const h = c.querySelector('h3');
          if (h && h.textContent === 'Working…') {
            const fresh = jobCard(s.job);
            if (fresh) c.replaceWith(fresh);
            break;
          }
        }
      } catch {
        clearInterval(pollTimer);
        pollTimer = null;
      }
    }, 1500);
  }

  function afterJobStarted() {
    if (rootRef) render(rootRef, meRef);
    startPoll();
  }

  /* ------------------------------ actions ------------------------------ */

  function openNewModal(state) {
    const body = ui.el('div', {});
    let scope = 'full';

    body.appendChild(ui.el('p', { class: 'text-dim', style: 'margin-top:0' },
      'One archive containing whatever you pick, written as a single .tar.gz. Restore it from this disk or from the FTP server at any time.'));

    body.appendChild(ui.el('h3', { style: 'margin-bottom:2px' }, 'What to include'));
    for (const s of SCOPES) {
      const radio = ui.el('input', { type: 'radio', name: 'bk-scope', id: `bk-scope-${s.id}` });
      radio.checked = s.id === scope;
      radio.onchange = () => { scope = s.id; };
      body.appendChild(ui.el('label', {
        for: `bk-scope-${s.id}`,
        style: 'display:flex;gap:8px;align-items:flex-start;padding:6px 0;cursor:pointer;font-weight:400'
      },
      radio,
      ui.el('span', {},
        ui.el('strong', {}, s.label),
        ui.el('div', { class: 'text-dim', style: 'font-size:12px;font-weight:400' }, s.desc))));
    }

    body.appendChild(ui.el('h3', { style: 'margin-bottom:2px;margin-top:10px' }, 'Where to put it'));
    const cbLocal = ui.el('input', { type: 'checkbox', id: 'bk-dest-local' });
    cbLocal.checked = true;
    const cbFtp = ui.el('input', { type: 'checkbox', id: 'bk-dest-ftp' });
    const ftpOn = !!(state.ftp && state.ftp.configured);
    cbFtp.checked = ftpOn;
    cbFtp.disabled = !ftpOn;
    body.appendChild(ui.el('label', { for: 'bk-dest-local', style: 'display:flex;gap:8px;align-items:center;padding:4px 0;cursor:pointer;font-weight:400' },
      cbLocal, ui.el('span', {}, `Local disk — ${state.localDir}`)));
    body.appendChild(ui.el('label', { for: 'bk-dest-ftp', style: 'display:flex;gap:8px;align-items:center;padding:4px 0;cursor:pointer;font-weight:400' },
      cbFtp,
      ui.el('span', {},
        ftpOn ? `FTP — ${state.ftp.host}:${state.ftp.port}${state.ftp.dir && state.ftp.dir !== '/' ? state.ftp.dir : ''}`
          : 'FTP — not configured yet (save an FTP destination below first)')));
    body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:12px;margin-bottom:0' },
      'Tick one or both. With both ticked the file stays here and a copy goes to the FTP server.'));

    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const go = ui.el('button', { class: 'btn btn-primary' }, 'Start backup');
    body.appendChild(ui.el('div', { class: 'modal-actions' }, cancel, go));
    const m = ui.modal({ title: 'New backup', body });
    cancel.onclick = () => m.close();
    go.onclick = async () => {
      const dest = { local: cbLocal.checked, ftp: cbFtp.checked };
      if (!dest.local && !dest.ftp) { ui.toast('Pick at least one destination', true); return; }
      go.disabled = true;
      go.textContent = 'Starting…';
      try {
        await api.post('/backup/run', { scope, dest });
        m.close();
        ui.toast(`${scopeLabel(scope)} backup started`);
        afterJobStarted();
      } catch (e) {
        ui.toast(e.message, true);
        go.disabled = false;
        go.textContent = 'Start backup';
      }
    };
  }

  async function restore(source, name) {
    const ok = await ui.confirmBox(
      `Restore ${name}${source === 'ftp' ? ' from the FTP server' : ''}?\n\n`
      + 'Whatever the backup contains replaces what is on this server: panel '
      + 'configuration and data, website files and databases. The current '
      + 'config.json and db.json are copied aside first, and the previous '
      + 'website files are renamed to <folder>.pre-restore-… instead of being '
      + 'deleted, so nothing is thrown away.\n\n'
      + 'When a panel restore finishes the panel restarts — this page will '
      + 'disconnect and you will have to log in again.',
      { okText: 'Restore this backup', danger: true });
    if (!ok) return;
    try {
      await api.post('/backup/restore', { source, name });
      ui.toast('Restore started');
      afterJobStarted();
    } catch (e) {
      ui.toast(e.message, true);
    }
  }

  async function remove(source, name) {
    const ok = await ui.confirmBox(
      `Delete ${name}${source === 'ftp' ? ' from the FTP server' : ' from this server'}?\n\nThis cannot be undone.`,
      { okText: 'Delete', danger: true });
    if (!ok) return;
    try {
      await api.del(`/backup/file?source=${source}&name=${encodeURIComponent(name)}`);
      ui.toast('Deleted');
      if (rootRef) render(rootRef, meRef);
    } catch (e) {
      ui.toast(e.message, true);
    }
  }

  async function transfer(action, name) {
    try {
      await api.post(`/backup/${action}`, { name });
      ui.toast(action === 'push' ? 'Uploading to FTP…' : 'Downloading from FTP…');
      afterJobStarted();
    } catch (e) {
      ui.toast(e.message, true);
    }
  }

  /* ------------------------------- cards ------------------------------- */

  function destCard(s) {
    const card = ui.el('div', { class: 'card' });
    card.appendChild(ui.el('h3', {}, 'Destinations'));
    card.appendChild(ui.el('p', { class: 'text-dim', style: 'margin-top:-4px' },
      'Backups are kept here and can be pushed to (and restored from) an FTP server. Both can be used together.'));

    const grid = ui.el('div', { style: 'display:flex;gap:24px;flex-wrap:wrap' });

    /* --- local --- */
    const local = ui.el('div', { style: 'flex:1;min-width:260px' });
    local.appendChild(ui.el('h4', {}, '💾 Local disk'));
    local.appendChild(ui.el('dl', { class: 'kv' },
      ui.el('dt', {}, 'Folder'), ui.el('dd', { class: 'mono', style: 'word-break:break-all' }, s.localDir)));
    const keepIn = ui.el('input', { type: 'number', min: '1', max: '500', value: String(s.keep), style: 'width:90px' });
    const keepBtn = ui.el('button', { class: 'btn btn-sm' }, 'Save');
    keepBtn.onclick = async () => {
      keepBtn.disabled = true;
      try {
        await api.put('/backup/settings', { keep: Number(keepIn.value) });
        ui.toast(`Keeping the newest ${keepIn.value} backups`);
      } catch (e) { ui.toast(e.message, true); }
      keepBtn.disabled = false;
    };
    local.appendChild(ui.el('label', { style: 'display:flex;gap:8px;align-items:center;font-weight:400;margin-top:6px' },
      'Keep newest', keepIn, keepBtn));
    local.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:12px;margin-bottom:0' },
      'Older backups beyond this count are removed automatically after each run. Pre-update safety copies are managed separately.'));
    grid.appendChild(local);

    /* --- ftp --- */
    const remote = ui.el('div', { style: 'flex:1;min-width:260px' });
    remote.appendChild(ui.el('h4', {}, '📡 FTP destination'));
    const f = (s.ftp && s.ftp.configured) ? s.ftp : null;
    const hostIn = ui.el('input', { type: 'text', placeholder: 'ftp.example.com', value: f ? f.host : '', style: 'width:100%' });
    const portIn = ui.el('input', { type: 'number', placeholder: '21', value: f ? String(f.port) : '21', style: 'width:90px' });
    const userIn = ui.el('input', { type: 'text', placeholder: 'username', value: f ? f.user : '', style: 'width:100%' });
    const passIn = ui.el('input', { type: 'password', placeholder: f && f.passSet ? '(unchanged)' : 'password', style: 'width:100%' });
    const dirIn = ui.el('input', { type: 'text', placeholder: '/backups', value: f ? f.dir : '/', style: 'width:100%' });
    const secureIn = ui.el('input', { type: 'checkbox' });
    secureIn.checked = !!(f && f.secure);

    remote.appendChild(ui.el('label', {}, 'Host', hostIn));
    remote.appendChild(ui.el('div', { style: 'display:flex;gap:8px' },
      ui.el('label', { style: 'flex:1' }, 'Port', portIn),
      ui.el('label', { style: 'flex:2' }, 'Username', userIn)));
    remote.appendChild(ui.el('label', {}, 'Password', passIn));
    remote.appendChild(ui.el('label', {}, 'Folder on server', dirIn));
    remote.appendChild(ui.el('label', { style: 'display:flex;gap:6px;align-items:center;font-weight:400' },
      secureIn, 'Use explicit FTPS (AUTH TLS)'));
    if (f) remote.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:12px;margin:4px 0 0' }, `Saved for ${f.host}:${f.port} — leave the password blank to keep it.`));

    const collect = () => ({
      host: hostIn.value.trim(), port: Number(portIn.value) || 21,
      user: userIn.value, pass: passIn.value, dir: dirIn.value.trim() || '/',
      secure: secureIn.checked
    });
    const testBtn = ui.el('button', { class: 'btn btn-sm' }, 'Test');
    const saveBtn = ui.el('button', { class: 'btn btn-sm btn-primary' }, 'Save');
    testBtn.onclick = async () => {
      testBtn.disabled = true;
      testBtn.textContent = 'Testing…';
      try {
        const r = await api.post('/backup/settings/test', collect());
        ui.toast(r.message || 'FTP works');
      } catch (e) {
        ui.toast(e.message, true);
      }
      testBtn.disabled = false;
      testBtn.textContent = 'Test';
    };
    saveBtn.onclick = async () => {
      if (!collect().host) { ui.toast('Enter the FTP host first', true); return; }
      saveBtn.disabled = true;
      try {
        await api.put('/backup/settings', { keep: s.keep, ftp: collect() });
        ui.toast('FTP destination saved');
        if (rootRef) render(rootRef, meRef);
      } catch (e) { ui.toast(e.message, true); }
      saveBtn.disabled = false;
    };
    remote.appendChild(ui.el('div', { class: 'modal-actions', style: 'justify-content:flex-start' }, testBtn, saveBtn));
    grid.appendChild(remote);

    card.appendChild(grid);
    return card;
  }

  function fileRow(f, source, state) {
    const row = ui.el('div', {
      style: 'display:flex;gap:8px;align-items:center;padding:7px 0;border-bottom:1px solid var(--border);font-size:12.5px;flex-wrap:wrap'
    });
    row.appendChild(ui.el('span', { class: 'mono', style: 'flex:1;min-width:200px;word-break:break-all' }, f.name));
    row.appendChild(ui.badge(f.scope || '?', 'gray'));
    row.appendChild(ui.el('span', { class: 'text-dim', style: 'flex:none' },
      `${ui.fmtBytes(f.bytes)} · ${f.createdAt ? new Date(f.createdAt).toLocaleString() : '-'}`));

    const acts = ui.el('span', { style: 'flex:none;display:flex;gap:6px' });
    if (source === 'local') {
      const dl = ui.el('button', { class: 'btn btn-sm', title: 'Download' }, '⬇');
      dl.onclick = () => { location.href = `/api/backup/file?source=local&name=${encodeURIComponent(f.name)}`; };
      acts.appendChild(dl);
    }
    const rs = ui.el('button', { class: 'btn btn-sm', title: source === 'ftp' ? 'Restore from the FTP server' : 'Restore from this server' }, '↩ Restore');
    rs.onclick = () => restore(source, f.name);
    acts.appendChild(rs);

    if (source === 'local' && state.ftp && state.ftp.configured) {
      const up = ui.el('button', { class: 'btn btn-sm', title: 'Upload to the FTP server' }, '↑ FTP');
      up.onclick = () => transfer('push', f.name);
      acts.appendChild(up);
    }
    if (source === 'ftp') {
      const down = ui.el('button', { class: 'btn btn-sm', title: 'Save a copy on this server' }, '↓ Save here');
      down.onclick = () => transfer('pull', f.name);
      acts.appendChild(down);
    }
    const del = ui.el('button', { class: 'btn btn-sm', title: 'Delete' }, '🗑');
    del.onclick = () => remove(source, f.name);
    acts.appendChild(del);

    row.appendChild(acts);
    return row;
  }

  function listCard(title, hint, files, source, state) {
    const card = ui.el('div', { class: 'card' });
    card.appendChild(ui.el('h3', {}, title));
    if (!files || !files.length) {
      card.appendChild(ui.el('p', { class: 'text-dim', style: 'margin-top:-4px' }, hint));
      return card;
    }
    for (const f of files) card.appendChild(fileRow(f, source, state));
    return card;
  }

  /* ------------------------------- render ------------------------------ */

  async function render(root, me) {
    rootRef = root;
    meRef = me;
    clearInterval(pollTimer);
    pollTimer = null;
    root.innerHTML = '';

    const newBtn = ui.el('button', { class: 'btn btn-primary' }, '＋ New backup');
    const refreshBtn = ui.el('button', { class: 'btn' }, '↻ Refresh');
    refreshBtn.onclick = () => render(root, me);
    root.appendChild(ui.el('div', { class: 'toolbar' }, newBtn, refreshBtn));

    const loading = ui.el('div', { class: 'card' }, ui.el('p', { class: 'text-dim' }, 'Loading backups…'));
    root.appendChild(loading);

    let s;
    try {
      s = await api.get('/backup');
    } catch (e) {
      loading.innerHTML = '';
      loading.appendChild(ui.el('p', {}, `Could not load backups: ${e.message}`));
      return;
    }
    newBtn.onclick = () => openNewModal(s);
    loading.remove();

    const jc = jobCard(s.job);
    if (jc) root.appendChild(jc);

    root.appendChild(destCard(s));

    root.appendChild(listCard(
      'Local backups',
      `Nothing here yet — use “New backup” to make the first one in ${s.localDir}.`,
      s.local, 'local', s));

    if (s.ftp && s.ftp.configured) {
      if (s.remote && s.remote.ok === false) {
        const c = ui.el('div', { class: 'card' });
        c.appendChild(ui.el('h3', {}, 'FTP backups'));
        c.appendChild(ui.el('p', { class: 'text-dim', style: 'margin-top:-4px' },
          `Could not read the FTP server: ${s.remote.error}`));
        root.appendChild(c);
      } else {
        root.appendChild(listCard(
          'FTP backups',
          'No backups on the FTP server yet — tick the FTP box when making one, or push an existing local backup with “↑ FTP”.',
          (s.remote && s.remote.files) || [], 'ftp', s));
      }
    } else {
      const c = ui.el('div', { class: 'card' });
      c.appendChild(ui.el('h3', {}, 'FTP backups'));
      c.appendChild(ui.el('p', { class: 'text-dim', style: 'margin-top:-4px' },
        'No FTP destination configured. Save one above to keep a copy of your backups off this server — and to restore from one if this server is ever lost.'));
      root.appendChild(c);
    }

    if (s.job && s.job.running) startPoll();
  }

  return {
    render,
    destroy() { clearInterval(pollTimer); pollTimer = null; }
  };
})();
