'use strict';
/* WordPress manager: per-site status, one-click install, core/plugin/theme
 * updates, WP_DEBUG & auto-updates, admin password reset. */
window.WordpressView = (() => {
  let pendingSite = null;
  let state = { mode: 'sites' }; // { mode:'sites' } | { mode:'site', id }

  async function load(root, me, opts = {}) {
    if (state.mode === 'site') return manager(root, me, state.id, opts);
    return sitesList(root, me, opts);
  }

  function genPw() {
    const a = new Uint8Array(15);
    crypto.getRandomValues(a);
    return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function showOutput(title, output) {
    ui.modal({ title, body: ui.el('pre', { class: 'pre-log' }, output || 'No output') });
  }

  /* ------------------------------------------------ sites overview -- */
  async function sitesList(root, me, opts = {}) {
    root.innerHTML = '';
    const { sites } = await api.get('/sites');
    const fresh = opts.fresh ? '?fresh=1' : '';

    root.appendChild(ui.el('div', { class: 'toolbar' },
      ui.el('span', { class: 'text-dim' }, 'WordPress for every website'),
      ui.el('span', { class: 'spacer' }),
      ui.el('button', { class: 'btn', onclick: () => load(root, me, { fresh: true }) }, '↻ Refresh')
    ));

    if (!sites.length) {
      root.appendChild(ui.el('div', { class: 'card empty' },
        'No websites yet. Create one under Websites first, then install WordPress on it here.'));
      return;
    }

    /* Show the table immediately with "checking" placeholders, then fill
     * each row's status as its request lands - the page never blocks on
     * wp-cli round-trips. */
    const open = (s) => {
      state = { mode: 'site', id: s.id };
      load(root, me);
    };
    const slots = sites.map(() => ({
      wp: ui.el('td', {}, ui.badge('checking…', 'gray')),
      upd: ui.el('td', {}, ui.el('span', { class: 'text-dim' }, '…')),
      act: ui.el('td', {})
    }));

    const rows = sites.map((s, i) => ui.el('tr', {},
      ui.el('td', {}, ui.el('a', { href: `http://${s.domain}`, target: '_blank' }, s.domain)),
      slots[i].wp,
      slots[i].upd,
      ui.el('td', {}, s.phpVersion ? `PHP ${s.phpVersion}` : '—'),
      slots[i].act
    ));

    root.appendChild(ui.el('div', { class: 'table-wrap' },
      ui.el('table', {},
        ui.el('thead', {}, ui.el('tr', {},
          ui.el('th', {}, 'Domain'), ui.el('th', {}, 'WordPress'),
          ui.el('th', {}, 'Updates'), ui.el('th', {}, 'PHP'), ui.el('th', {}, 'Actions'))),
        ui.el('tbody', {}, ...rows))));

    const fill = (i, s, st) => {
      const slot = slots[i];
      let wpCell, updCell, action;
      const openBtn = (label, cls) => ui.el('button', {
        class: `btn btn-sm ${cls || ''}`.trim(),
        onclick: () => open(s)
      }, label);

      if (!st || st.error) {
        wpCell = ui.badge(st && st.error ? 'wp-cli error' : 'unreachable', 'red');
        if (st && st.error) wpCell.title = st.error;
        updCell = '—';
        action = openBtn('Open');
      } else if (!st.installed) {
        wpCell = ui.badge('not installed', 'gray');
        updCell = '—';
        action = openBtn('⚡ Install');
      } else {
        wpCell = ui.badge(`WP ${st.wpVersion || '?'}`, 'green');
        const n = (st.coreUpdate ? 1 : 0)
          + st.plugins.filter((p) => p.hasUpdate).length
          + st.themes.filter((t) => t.hasUpdate).length;
        updCell = n
          ? ui.badge(`${n} update${n === 1 ? '' : 's'}`, 'yellow')
          : ui.badge('up to date', 'green');
        action = openBtn('🧭 Manage');
      }

      slot.wp.replaceChildren(wpCell);
      slot.upd.replaceChildren(updCell);
      slot.act.replaceChildren(action);
    };

    const slotAlive = (i) => rows[i].isConnected;
    sites.forEach((s, i) => {
      api.get(`/wordpress/${s.id}/status${fresh}`)
        .then((st) => { if (slotAlive(i)) fill(i, s, st); })
        .catch((e) => { if (slotAlive(i)) fill(i, s, { error: e.message }); });
    });
  }

  /* ---------------------------------------------------- activity ----- */
  /* One list for everything that happened to this site: WP's own events
   * (logins, in-wp-admin updates - via the mu-plugin) and every panel
   * operation, both written to the same file above the webroot. */
  async function activityModal(root, me, id) {
    const body = ui.el('div', {});
    const m = ui.modal({ title: 'Activity', body, wide: true });
    body.appendChild(ui.el('div', { class: 'text-dim' }, 'Loading…'));
    let d;
    try {
      d = await api.get(`/wordpress/${id}/activity`);
    } catch (e) {
      body.innerHTML = '';
      body.appendChild(ui.el('div', { class: 'banner' }, e.message));
      return;
    }
    body.innerHTML = '';
    if (!d.events.length) {
      body.appendChild(ui.el('div', { class: 'text-dim' },
        'Nothing recorded yet - logins, updates and panel operations land here.'));
    }
    const color = (ev) => (ev.includes('failed') ? 'red'
      : ev.startsWith('login') ? 'green'
      : ev.includes('delete') || ev.includes('trash') ? 'red'
      : ev.includes('backup') || ev.includes('restore') ? 'yellow'
      : 'blue');
    for (const e of d.events) {
      body.appendChild(ui.el('div', {
        style: 'display:flex;gap:10px;align-items:baseline;padding:5px 0;border-bottom:1px solid var(--border)'
      },
      ui.badge(e.event, color(e.event)),
      ui.el('span', { class: 'text-dim', style: 'font-size:11.5px;white-space:nowrap' },
        new Date(e.at).toLocaleString()),
      ui.el('span', { style: 'flex:1;font-size:12.5px;word-break:break-all' },
        e.user ? ui.el('strong', {}, `${e.user} `) : null,
        e.detail || ''),
      e.via === 'wp' ? ui.badge('wp', 'gray') : null));
    }
    const actions = ui.el('div', { class: 'modal-actions' });
    const close = ui.el('button', { class: 'btn' }, 'Close');
    actions.appendChild(close);
    body.appendChild(actions);
    close.onclick = m.close;
  }

  /* ---------------------------------------------------- comments ----- */
  /* Moderation without opening wp-admin: list, approve, hold, spam,
   * trash, restore, delete - wp-cli's comment commands under the hood. */
  async function commentsModal(root, me, id, refresh) {
    const body = ui.el('div', {});
    const m = ui.modal({ title: 'Comments', body, wide: true });

    const render = async () => {
      body.innerHTML = '';
      body.appendChild(ui.el('div', { class: 'text-dim' }, 'Loading comments…'));
      let d;
      try {
        d = await api.get(`/wordpress/${id}/comments`);
      } catch (e) {
        body.innerHTML = '';
        body.appendChild(ui.el('div', { class: 'banner' }, e.message));
        return;
      }
      body.innerHTML = '';
      body.appendChild(ui.el('div', { class: 'toolbar', style: 'gap:8px;flex-wrap:wrap' },
        ui.badge(`${d.counts.approved} approved`, 'green'),
        ui.badge(`${d.counts.pending} pending`, d.counts.pending ? 'yellow' : 'gray'),
        ui.badge(`${d.counts.spam} spam`, d.counts.spam ? 'red' : 'gray'),
        ui.badge(`${d.counts.trash} trash`, 'gray')));
      if (!d.comments.length) {
        body.appendChild(ui.el('div', { class: 'text-dim', style: 'margin-top:8px' }, 'No comments yet.'));
        return;
      }
      const PAST = {
        approve: 'approved', unapprove: 'moved to pending', spam: 'marked as spam',
        unspam: 'restored from spam', trash: 'trashed', untrash: 'restored', delete: 'deleted'
      };
      const doAct = async (c, action) => {
        try {
          const r = await api.post(`/wordpress/${id}/comments/${c.id}`, { action });
          if (!r.ok) { ui.toast(r.output || 'Failed', true); return; }
          ui.toast(`Comment ${PAST[action] || action}`);
          await render();
          if (refresh) refresh();
        } catch (e) { ui.toast(e.message, true); }
      };
      for (const c of d.comments) {
        const status = c.approved === '1' ? 'approved'
          : c.approved === 'spam' ? 'spam'
          : c.approved === 'trash' ? 'trash' : 'pending';
        const row = ui.el('div', { class: 'card', style: 'margin-top:8px' },
          ui.el('div', { style: 'display:flex;gap:8px;align-items:baseline;flex-wrap:wrap' },
            ui.badge(status, status === 'approved' ? 'green' : status === 'pending' ? 'yellow' : 'red'),
            ui.el('strong', {}, c.author),
            ui.el('span', { class: 'text-dim', style: 'font-size:11.5px' }, c.date),
            c.post ? ui.el('span', { class: 'text-dim', style: 'font-size:11.5px' }, `· ${c.post}`) : null),
          ui.el('div', { style: 'font-size:12.5px;margin-top:4px' },
            String(c.content).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 240) || '(no text)'));
        const bar = ui.el('div', { class: 'toolbar', style: 'gap:6px;margin-top:8px' });
        const btn = (label, action, danger) => {
          const b = ui.el('button', { class: `btn btn-sm${danger ? ' btn-danger' : ''}` }, label);
          b.onclick = () => doAct(c, action);
          return b;
        };
        if (status === 'approved') bar.append(btn('⏸ Hold', 'unapprove'), btn('🚫 Spam', 'spam'), btn('🗑 Trash', 'trash', true));
        else if (status === 'spam') bar.append(btn('✅ Not spam', 'unspam'), btn('🗑 Delete', 'delete', true));
        else if (status === 'trash') bar.append(btn('♻ Restore', 'untrash'), btn('🗑 Delete', 'delete', true));
        else bar.append(btn('✅ Approve', 'approve'), btn('🚫 Spam', 'spam'), btn('🗑 Trash', 'trash', true));
        row.appendChild(bar);
        body.appendChild(row);
      }
    };

    await render();
  }

  /* ---------------------------------------------------- cron -------- */
  /* Real WP-cron: system schedule on/off, what is due next, and the
   * proof run the server performs when enabling. */
  async function cronModal(root, me, id, refresh) {
    const body = ui.el('div', {});
    const m = ui.modal({ title: 'WordPress cron', body, wide: true });

    const render = async () => {
      body.innerHTML = '';
      body.appendChild(ui.el('div', { class: 'text-dim' }, 'Loading scheduled events…'));
      let d;
      try {
        d = await api.get(`/wordpress/${id}/cron`);
      } catch (e) {
        body.innerHTML = '';
        body.appendChild(ui.el('div', { class: 'banner' }, e.message));
        return;
      }
      body.innerHTML = '';
      body.appendChild(ui.el('div', { class: 'toolbar', style: 'gap:8px;flex-wrap:wrap' },
        ui.badge(d.systemCron ? 'system cron: ON' : 'system cron: OFF', d.systemCron ? 'green' : 'red'),
        ui.badge(d.loopbackDisabled ? 'loopback cron: OFF' : 'loopback cron: ON', d.loopbackDisabled ? 'green' : 'yellow')));
      body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin:6px 0 0' },
        d.systemCron
          ? `A system cron entry runs the due events every ${d.intervalMinutes} minutes, so scheduled posts and queued updates fire even when nobody visits. WordPress's own loopback cron is off (WP_CRON = false).`
          : 'WordPress only runs cron when somebody visits the site - on a quiet site, scheduled posts miss their window. A system cron fixes that.'));

      const toggle = ui.el('button', { class: d.systemCron ? 'btn' : 'btn-primary', style: 'margin-top:10px' },
        d.systemCron ? '⏰ Turn system cron off (restore WordPress cron)' : '⏰ Enable system cron (recommended)');
      body.appendChild(toggle);
      toggle.onclick = async () => {
        toggle.disabled = true;
        try {
          const r = await api.post(`/wordpress/${id}/cron`, { enabled: !d.systemCron });
          if (r.enabled) {
            ui.toast(r.testRun && r.testRun.ok
              ? `System cron enabled · test run: ${(r.testRun.output || '').slice(0, 90)}`
              : 'System cron enabled');
          } else {
            ui.toast('System cron off - WordPress cron runs on visits again');
          }
          await render();
          if (refresh) refresh();
        } catch (e) {
          ui.toast(e.message, true);
          toggle.disabled = false;
        }
      };

      body.appendChild(ui.el('h3', { style: 'margin-top:16px' },
        d.events.length ? `Next scheduled events (${d.events.length})` : 'Scheduled events'));
      if (!d.events.length) {
        body.appendChild(ui.el('div', { class: 'text-dim', style: 'font-size:12.5px' },
          'Nothing scheduled - or WordPress could not list its events.'));
      }
      for (const e of d.events) {
        body.appendChild(ui.el('div', { style: 'font-size:12.5px;padding:3px 0;display:flex;gap:10px;align-items:baseline' },
          ui.el('span', { class: 'mono', style: 'flex:1;word-break:break-all' }, e.name),
          ui.el('span', { class: 'text-dim', style: 'white-space:nowrap' }, e.schedule),
          ui.el('span', { class: 'text-dim', style: 'white-space:nowrap' }, e.nextRun)));
      }
      body.appendChild(ui.el('div', { class: 'text-dim', style: 'font-size:12px;margin-top:12px' },
        `Runs as: ${d.log}`));
    };

    await render();
  }

  /* ---------------------------------------------------- backup ----- */
  /* One-click WordPress backup: files + databases in one archive, with
   * restore that takes a snapshot of the current state first - so
   * restoring the wrong archive is never the last copy of anything. */
  async function backupModal(root, me, id, refresh) {
    const body = ui.el('div', {});
    const m = ui.modal({ title: 'WordPress backup', body, wide: true });

    const render = async () => {
      body.innerHTML = '';
      body.appendChild(ui.el('div', { class: 'text-dim' }, 'Loading…'));
      let data;
      try {
        data = await api.get(`/wordpress/${id}/backups`);
      } catch (e) {
        body.innerHTML = '';
        body.appendChild(ui.el('div', { class: 'banner' }, e.message));
        return;
      }
      body.innerHTML = '';
      body.appendChild(ui.el('p', { class: 'text-dim', style: 'margin-top:0' },
        'Files and database in one archive. A snapshot of the current state is taken automatically before any restore.'));

      const now = ui.el('button', { class: 'btn btn-primary' }, '📦 Back up now');
      const status = ui.el('span', { class: 'text-dim', style: 'margin-left:10px;font-size:12.5px' });
      body.appendChild(ui.el('div', {}, now, status));
      now.onclick = async () => {
        now.disabled = true;
        status.textContent = 'Copying files and dumping databases…';
        try {
          const r = await api.post(`/wordpress/${id}/backup`, {});
          status.textContent = '';
          ui.toast(`Backed up · ${ui.fmtBytes(r.size)}` + (r.databases.length ? ` · ${r.databases.join(', ')}` : ' · files only'));
          await render();
        } catch (e) {
          status.textContent = '';
          ui.toast(e.message, true);
          now.disabled = false;
        }
      };

      if (!data.backups.length) {
        body.appendChild(ui.el('div', { class: 'text-dim', style: 'margin-top:12px' }, 'No backups yet.'));
        return;
      }
      body.appendChild(ui.el('h3', { style: 'margin-top:14px' }, `${data.backups.length} backup(s)`));
      for (const b of data.backups) {
        const row = ui.el('div', { class: 'toolbar', style: 'gap:8px;margin-top:6px;align-items:center' },
          ui.el('span', { class: 'mono', style: 'font-size:11.5px;word-break:break-all;flex:1' }, b.name),
          ui.el('span', { class: 'text-dim', style: 'font-size:12px;white-space:nowrap' }, ui.fmtBytes(b.size)));
        const restore = ui.el('button', { class: 'btn btn-sm' }, '♻ Restore');
        const del = ui.el('button', { class: 'btn btn-sm btn-danger' }, '🗑');
        restore.onclick = async () => {
          if (!(await ui.confirmBox(
            `Restore ${b.name}? The site's files and database are replaced with this archive. `
            + 'A snapshot of the current state is taken first, so this can be undone.',
            { okText: 'Restore' }))) return;
          restore.disabled = true;
          status.textContent = 'Restoring…';
          try {
            const r = await api.post(`/wordpress/${id}/restore`, { name: b.name });
            const extra = (r.failed || []).length ? ` · ${r.failed.length} database(s) failed` : '';
            ui.toast(`Restored${extra}`);
            m.close();
            refresh();
          } catch (e) {
            ui.toast(e.message, true);
            restore.disabled = false;
            status.textContent = '';
          }
        };
        del.onclick = async () => {
          if (!(await ui.confirmBox(`Delete ${b.name}?`, { okText: 'Delete' }))) return;
          try {
            await api.del(`/wordpress/${id}/backups/${encodeURIComponent(b.name)}`);
            await render();
          } catch (e) { ui.toast(e.message, true); }
        };
        row.appendChild(restore);
        row.appendChild(del);
        body.appendChild(row);
      }
    };

    await render();
  }

  /* ---------------------------------------------------- manager ----- */
  async function manager(root, me, id, opts = {}) {
    root.innerHTML = '';
    const fresh = opts.fresh ? '?fresh=1' : '';
    const refresh = () => load(root, me, { fresh: true });

    /* Paint the shell first: /status can take seconds (wp-cli boots) and
     * used to leave this whole page blank until it answered. */
    const domainEl = ui.el('strong', {}, '…');
    const fill = ui.el('div', {},
      ui.el('div', { class: 'banner' }, '⏳ Checking WordPress…'));
    root.appendChild(ui.el('div', { class: 'toolbar' },
      ui.el('button', {
        class: 'btn',
        onclick: () => { state = { mode: 'sites' }; load(root, me); }
      }, '⬅ All sites'),
      domainEl,
      ui.el('span', { class: 'spacer' }),
      ui.el('button', { class: 'btn', onclick: () => adminLogin(id) }, '🔓 Admin login'),
      ui.el('button', { class: 'btn', onclick: () => cronModal(root, me, id, refresh) }, '⏰ Cron'),
      ui.el('button', { class: 'btn', onclick: () => activityModal(root, me, id) }, '📋 Activity'),
      ui.el('button', { class: 'btn', onclick: () => commentsModal(root, me, id, refresh) }, '💬 Comments'),
      ui.el('button', { class: 'btn', onclick: () => backupModal(root, me, id, refresh) }, '📦 Backup'),
      ui.el('button', { class: 'btn', onclick: () => cacheModal(root, me, id, refresh) }, '🧹 Purge cache'),
      ui.el('button', { class: 'btn', onclick: refresh }, '↻ Refresh')
    ));
    root.appendChild(fill);

    const sitesP = api.get('/sites');
    const stP = api.get(`/wordpress/${id}/status${fresh}`).catch((e) => ({ error: e.message }));

    const { sites } = await sitesP;
    const site = sites.find((s) => s.id === id);
    if (site) domainEl.textContent = site.domain;
    fill.textContent = '';
    if (!site) {
      fill.appendChild(ui.el('div', { class: 'banner' }, 'Site not found.'));
      return;
    }

    const st = await stP;
    if (st.error) {
      fill.appendChild(ui.el('div', { class: 'banner' }, `wp-cli error: ${st.error}`));
      return;
    }
    if (!site.phpVersion) {
      fill.appendChild(ui.el('div', { class: 'banner' },
        'No PHP version is set for this site - WordPress needs one. Set it in Websites → PHP column.'));
    }

    if (!st.installed) {
      const card = ui.el('div', { class: 'card' },
        ui.el('h3', {}, '⚡ Install WordPress'),
        ui.el('p', { class: 'text-dim' },
          `Nothing WordPress-related found in ${site.docroot}/public. ` +
          'One click creates a database, downloads the latest WordPress and sets up your admin account.'),
        ui.el('button', { class: 'btn btn-primary' }, 'Install WordPress')
      );
      card.querySelector('button').onclick = () => installModal(root, me, site);
      fill.appendChild(card);
      return;
    }

    /* Hardening state rides along after status: the status cache is warm
     * by now, so /harden is a file read (plus one SQL) - no second
     * wp-cli boot. */
    const hs = await api.get(`/wordpress/${id}/harden`).catch(() => null);

    if (st.maintenance && st.maintenance.present) {
      /* WordPress is answering 503 to everybody because an update died
       * without clearing its own lock. Say so, and offer to clear it. */
      const banner = ui.el('div', { class: 'banner' },
        st.maintenance.live
          ? `⚠ This site is locked in maintenance mode (${st.maintenance.ageSeconds}s ago) - it is answering 503 to every visitor.`
          : `⚠ A maintenance lock is still in place (${st.maintenance.ageSeconds}s ago). It is about to lapse on its own.`
      );
      const clearBtn = ui.el('button', { class: 'btn btn-primary' }, 'Clear the lock');
      clearBtn.onclick = async () => {
        clearBtn.disabled = true;
        try {
          const r = await api.post(`/wordpress/${id}/maintenance`);
          ui.toast(r.removed ? 'The maintenance lock is cleared' : (r.message || 'Nothing to clear'));
          refresh();
        } catch (e) {
          ui.toast(e.message, true);
          clearBtn.disabled = false;
        }
      };
      banner.appendChild(ui.el('span', { style: 'margin-left:10px' }, clearBtn));
      fill.appendChild(banner);
    }

    const upd = {
      core: st.coreUpdate,
      plugins: st.plugins.filter((p) => p.hasUpdate),
      themes: st.themes.filter((t) => t.hasUpdate)
    };

    /* ---- overview cards ---- */
    const grid = ui.el('div', { style: 'display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px' });
    const infoCard = (title, ...children) => ui.el('div', {
      class: 'card', style: 'margin:0;min-width:180px;flex:0 0 auto'
    }, ui.el('div', { class: 'text-dim', style: 'font-size:12px;text-transform:uppercase;letter-spacing:.5px;margin-bottom:6px' }, title), ...children);

    grid.appendChild(infoCard('WordPress',
      ui.el('div', { style: 'font-size:20px;font-weight:600' }, st.wpVersion || '?'),
      upd.core
        ? ui.el('button', {
            class: 'btn btn-sm btn-primary', style: 'margin-top:8px',
            onclick: async (ev) => {
              ev.target.disabled = true;
              const r = await api.post(`/wordpress/${id}/core-update`).catch((e) => ({ ok: false, output: e.message }));
              if (!r.ok) showOutput('WordPress update failed', r.output);
              else ui.toast('WordPress updated');
              refresh();
            }
          }, `⬆ Update to ${st.latest || 'latest'}`)
        : ui.badge('up to date', 'green')));

    grid.appendChild(infoCard('PHP', ui.el('div', { style: 'font-size:20px;font-weight:600' },
      site.phpVersion || 'not set')));
    grid.appendChild(infoCard('Database', ui.el('div', { class: 'mono' }, st.dbName || '?')));
    grid.appendChild(infoCard('Site URL',
      ui.el('a', { href: st.siteurl, target: '_blank' }, st.siteurl || st.domain)));
    grid.appendChild(infoCard('WP_DEBUG',
      ui.badge(st.debug ? 'On' : 'Off', st.debug ? 'yellow' : 'green')));
    fill.appendChild(grid);

    /* ---- bulk updates banner ---- */
    const bulkBtns = [];
    if (upd.plugins.length) {
      bulkBtns.push(ui.el('button', {
        class: 'btn btn-primary',
        onclick: () => bulk(root, me, id, upd.plugins.map((p) => p.slug), 'plugin')
      }, `⬆ Update plugins (${upd.plugins.length})`));
    }
    if (upd.themes.length) {
      bulkBtns.push(ui.el('button', {
        class: 'btn btn-primary',
        onclick: () => bulk(root, me, id, upd.themes.map((t) => t.slug), 'theme')
      }, `⬆ Update themes (${upd.themes.length})`));
    }
    if (bulkBtns.length) {
      fill.appendChild(ui.el('div', { class: 'banner' },
        `Updates available: ${upd.core ? 'core, ' : ''}${upd.plugins.length} plugin(s), ${upd.themes.length} theme(s).`,
        ui.el('span', { style: 'margin-left:10px' }, ...bulkBtns)));
    }

    /* ---- settings ---- */
    const settings = ui.el('div', { class: 'card' },
      ui.el('h3', {}, 'Settings'));

    const dbgSel = ui.el('select', { style: 'width:auto' },
      ui.el('option', { value: '0' }, 'Off'),
      ui.el('option', { value: '1' }, 'On'));
    dbgSel.value = st.debug ? '1' : '0';
    dbgSel.onchange = () => save(root, me, id, { debug: dbgSel.value === '1' }, 'WP_DEBUG');
    settings.appendChild(ui.el('label', {}, 'WP_DEBUG (error display)', dbgSel));

    const coreSel = ui.el('select', { style: 'width:auto' },
      ui.el('option', { value: 'all' }, 'All updates (incl. major)'),
      ui.el('option', { value: 'minor' }, 'Minor only (WordPress default)'),
      ui.el('option', { value: 'off' }, 'Off'));
    coreSel.value = st.coreAuto || 'minor';
    coreSel.onchange = () => save(root, me, id, { coreAuto: coreSel.value }, 'Core auto-updates');
    settings.appendChild(ui.el('label', {}, 'Core auto-updates', coreSel));

    settings.appendChild(ui.el('p', { class: 'text-dim', style: 'margin:2px 0 0;font-size:12px' },
      'Plugin auto-updates are toggled per plugin in the table below.'));

    const pwBtn = ui.el('button', { class: 'btn' }, 'Change admin password…');
    pwBtn.onclick = () => adminPwModal(root, me, id, st);
    settings.appendChild(ui.el('label', {}, 'Administrator', pwBtn));
    fill.appendChild(settings);

    /* ---- hardening ---- */
    if (hs && hs.ok) {
      const hardCard = ui.el('div', { class: 'card' }, ui.el('h3', {}, 'Hardening'));
      const saveHard = (payload, what) => api.post(`/wordpress/${id}/harden`, payload)
        .then((r) => { if (r.error) throw new Error(r.error); ui.toast(`${what} saved`); load(root, me); })
        .catch((e) => { ui.toast(`${what}: ${e.message}`, true); load(root, me); });
      /* Each select reads and writes the protective state: "On" means
       * the protection is on (constant set / guard switch flipped). */
      const tog = (key, label, hint) => {
        const sel = ui.el('select', { style: 'width:auto' },
          ui.el('option', { value: '1' }, 'On'),
          ui.el('option', { value: '0' }, 'Off'));
        sel.value = hs[key] ? '1' : '0';
        sel.onchange = () => saveHard({ [key]: sel.value === '1' }, label);
        const row = ui.el('label', {}, label, sel);
        if (hint) row.title = hint;
        return row;
      };
      hardCard.appendChild(tog('fileEdit', 'Block the file editor',
        'Sets DISALLOW_FILE_EDIT: nobody can edit theme or plugin PHP from wp-admin.'));
      hardCard.appendChild(tog('fileMods', 'Block file modifications',
        'Sets DISALLOW_FILE_MODS: also blocks plugin installs and updates from wp-admin.'));
      hardCard.appendChild(tog('sslAdmin', 'Force HTTPS in wp-admin',
        'Sets FORCE_SSL_ADMIN.'));
      hardCard.appendChild(tog('blockXmlrpc', 'Block XML-RPC',
        'The guard mu-plugin answers 403 to /xmlrpc.php.'));
      hardCard.appendChild(tog('loginAlerts', 'Login alerts',
        'Emails the site admin on every login, and on failed logins (at most one per username per 10 minutes).'));

      const rev = Array.isArray(hs.review) ? hs.review : [];
      hardCard.appendChild(ui.el('div', {
        style: 'margin-top:10px;font-size:12px;text-transform:uppercase;letter-spacing:.5px;color:var(--text-dim)'
      }, 'Security review'));
      if (!rev.length) {
        hardCard.appendChild(ui.el('div', { style: 'margin-top:6px;font-size:13px' },
          ui.badge('clean', 'green'), ' No findings.'));
      }
      for (const f of rev) {
        hardCard.appendChild(ui.el('div', {
          style: 'display:flex;gap:8px;align-items:baseline;font-size:13px;margin-top:5px'
        },
        ui.badge(f.level, f.level === 'gray' ? 'gray' : f.level),
        ui.el('span', {}, f.label)));
      }
      hardCard.appendChild(ui.el('p', { class: 'text-dim', style: 'margin:8px 0 0;font-size:12px' },
        'The plugin check is a curated list of historically exploited plugins, not a live vulnerability scanner.'));
      fill.appendChild(hardCard);
    }

    /* ---- plugins table ---- */
    fill.appendChild(ui.el('h3', { style: 'margin:18px 0 8px' }, `Plugins (${st.plugins.length})`));
    fill.appendChild(listTable(root, me, id, st.plugins, 'plugin', ['activate', 'deactivate', 'update', 'delete'], st.exploited));

    /* ---- themes table ---- */
    fill.appendChild(ui.el('h3', { style: 'margin:18px 0 8px' }, `Themes (${st.themes.length})`));
    fill.appendChild(listTable(root, me, id, st.themes, 'theme', ['activate', 'update', 'delete'], null));
  }

  function listTable(root, me, id, items, kind, actions, exploited) {
    const act = (slug, action, label, danger) => ui.el('button', {
      class: `btn btn-sm${danger ? ' btn-danger' : ''}`,
      onclick: async () => {
        if (danger && !(await ui.confirmBox(`Delete ${kind} "${slug}"?`, { okText: 'Delete' }))) return;
        try {
          const r = await api.post(`/wordpress/${id}/${kind}/${slug}`, { action });
          if (!r.ok) { showOutput(`${action} ${slug}`, r.output); return; }
          ui.toast(`${slug}: ${label}`);
          load(root, me);
        } catch (e) { ui.toast(e.message, true); }
      }
    }, label);

    const rows = items.map((it) => {
      const active = String(it.status).toLowerCase() === 'active';
      const exp = Array.isArray(exploited) ? exploited.find((e) => e.slug === it.slug) : null;
      const btns = [];
      if (actions.includes('update') && it.hasUpdate) btns.push(act(it.slug, 'update', '⬆ Update'));
      if (actions.includes('activate') && !active) btns.push(act(it.slug, 'activate', '▶ Activate'));
      if (actions.includes('deactivate') && active) btns.push(act(it.slug, 'deactivate', '⏸ Deactivate'));
      if (kind === 'plugin' || kind === 'theme') {
        // toggle button: text = the action (turn auto-updates off/on)
        const b = act(
          it.slug,
          it.autoUpdate ? 'auto-off' : 'auto-on',
          it.autoUpdate ? '⏲ Auto off' : '⏲ Auto on'
        );
        b.title = it.autoUpdate
          ? `Auto-updates are ON for this ${kind} — click to turn off`
          : `Auto-updates are OFF for this ${kind} — click to turn on`;
        btns.push(b);
      }
      if (actions.includes('delete') && !active) btns.push(act(it.slug, 'delete', '🗑', true));

      return ui.el('tr', {},
        ui.el('td', {}, ui.el('strong', {}, it.name),
          exp ? ui.el('span', { class: 'badge red', style: 'margin-left:6px', title: exp.title }, '⚠ exploited') : null,
          ui.el('div', { class: 'text-dim mono', style: 'font-size:12px' }, it.slug)),
        ui.el('td', {}, it.version || '—',
          it.hasUpdate ? ui.el('span', {}, ' ', ui.badge('update', 'yellow')) : null),
        ui.el('td', {}, ui.badge(it.status || '?', active ? 'green' : 'gray')),
        ui.el('td', {}, ...btns.flatMap((b) => [b, ' ']))
      );
    });

    if (!items.length) {
      return ui.el('div', { class: 'card empty' }, `No ${kind}s found.`);
    }
    return ui.el('div', { class: 'table-wrap' },
      ui.el('table', {},
        ui.el('thead', {}, ui.el('tr', {},
          ui.el('th', {}, kind === 'plugin' ? 'Plugin' : 'Theme'),
          ui.el('th', {}, 'Version'), ui.el('th', {}, 'Status'), ui.el('th', {}, 'Actions'))),
        ui.el('tbody', {}, ...rows)));
  }

  async function bulk(root, me, id, slugs, kind) {
    ui.toast(`Updating ${slugs.length} ${kind}(s)…`);
    const failed = [];
    for (const slug of slugs) {
      try {
        const r = await api.post(`/wordpress/${id}/${kind}/${slug}`, { action: 'update' });
        if (!r.ok) failed.push(`${slug}: ${r.output}`);
      } catch (e) { failed.push(`${slug}: ${e.message}`); }
    }
    if (failed.length) showOutput(`${failed.length} update(s) failed`, failed.join('\n\n'));
    else ui.toast(`${slugs.length} ${kind}(s) updated`);
    load(root, me);
  }

  async function save(root, me, id, payload, what) {
    try {
      await api.post(`/wordpress/${id}/settings`, payload);
      ui.toast(`${what} saved`);
      load(root, me);
    } catch (e) { ui.toast(`${what}: ${e.message}`, true); load(root, me); }
  }

  /* ---------------------------------------------------- cache purge -- */
  /* Two scopes, because the caches are not all the site's own.
   *
   * The object cache can be shared: the LiteSpeed Cache plugin stores it
   * in Redis, and two sites on one Redis would lose each other's cache
   * every time either was purged. The panel trims it to the site's own
   * keys instead, and says so.
   *
   * The page cache belongs to the web server and every site it serves
   * shares it, so clearing that is a wider act and is offered separately. */
  async function cacheModal(root, me, id, refresh) {
    const body = ui.el('div', {});
    body.appendChild(ui.el('p', { class: 'text-dim', style: 'margin-top:0' },
      'Loading what is cached…'));

    const m = ui.modal({ title: 'Purge cache', body });
    let report;
    try {
      report = await api.get(`/wordpress/${id}/cache`);
    } catch (e) {
      body.textContent = e.message;
      return;
    }
    if (report.error) { body.textContent = report.error; return; }

    body.innerHTML = '';

    const bytes = (n) => {
      if (!n && n !== 0) return '?';
      const u = ['B', 'KB', 'MB', 'GB'];
      let i = 0;
      let v = n;
      while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
      return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
    };

    /* what is there now */
    const facts = [];
    if (report.objectCache) {
      const oc = report.objectCache;
      facts.push(`object cache: ${oc.driver} on ${oc.host}:${oc.port} (db ${oc.db})` +
        (oc.keys !== null ? ` - ${oc.keys} key(s) for this site` : ''));
    }
    if (report.lscwp) {
      facts.push(`generated files: ${report.lscwp.files} in the docroot (${bytes(report.lscwp.bytes)})`);
    }
    if (report.server) {
      facts.push(`server page cache: ${report.server.files} file(s) (${bytes(report.server.bytes)}) - shared by every site this server runs`);
    }
    if (!facts.length) facts.push('nothing recognisable is cached for this site');

    body.appendChild(ui.el('div', { class: 'card', style: 'margin-bottom:12px' },
      ui.el('h3', { style: 'margin-top:0' }, 'What is cached'),
      ...facts.map((f) => ui.el('div', { class: 'text-dim' }, f)),
      report.shared && report.shared.length
        ? ui.el('div', { class: 'text-dim', style: 'margin-top:6px' },
          `The object cache is shared with ${report.shared.map((s) => s.domain).join(', ')}.`)
        : null
    ));

    const siteSel = ui.el('input', { type: 'radio', name: 'cache-scope', value: 'site' });
    siteSel.checked = true;
    const allSel = ui.el('input', { type: 'radio', name: 'cache-scope', value: 'all' });

    body.appendChild(ui.el('label', { class: 'checkbox-label' }, siteSel,
      "This site's cache only — the object cache is trimmed to this site's own keys, " +
      'the transients are dropped and the generated files are removed. Other sites are untouched.'));
    body.appendChild(ui.el('label', { class: 'checkbox-label' }, allSel,
      'Everything — also clears the server page cache, which every site on this server shares, ' +
      'and flushes the whole object cache store.'));

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const go = ui.el('button', { class: 'btn btn-primary' }, '🧹 Purge');
    actions.append(cancel, go);
    body.appendChild(actions);

    cancel.onclick = m.close;
    go.onclick = async () => {
      go.disabled = true;
      const scope = allSel.checked ? 'all' : 'site';
      try {
        const r = await api.post(`/wordpress/${id}/cache`, { scope });
        m.close();
        const lines = [...(r.done || [])];
        for (const n of r.notes || []) lines.push(`note: ${n}`);
        showOutput('Cache purged', lines.join('\n'));
        refresh();
      } catch (e) {
        ui.toast(e.message, true);
        go.disabled = false;
      }
    };
  }

  /* One-click wp-admin login: the server mints a single-use token (5
   * minutes, sha256 on disk, unlinked on first use) and this opens
   * wp-admin with it - no password typed, none stored. */
  async function adminLogin(id) {
    try {
      const r = await api.post(`/wordpress/${id}/sso`);
      if (!r.ok || !r.url) return ui.toast(r.error || 'Could not mint a login link', true);
      const w = window.open(r.url, '_blank');
      if (w) ui.toast('wp-admin opened - this link works once');
      else ui.toast('Pop-up blocked - allow pop-ups to use admin login', true);
    } catch (e) { ui.toast(e.message, true); }
  }

  function adminPwModal(root, me, id, st) {
    const body = ui.el('div', {});
    const userSel = ui.el('select', { id: 'wp-admin-user' });
    for (const u of st.admins.length ? st.admins : ['admin']) {
      userSel.appendChild(ui.el('option', { value: u }, u));
    }
    const pwIn = ui.el('input', { type: 'text', id: 'wp-admin-pw', value: genPw() });
    body.appendChild(ui.el('label', {}, 'Administrator', userSel));
    body.appendChild(ui.el('label', {}, 'New password', pwIn));

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const ok = ui.el('button', { class: 'btn btn-primary' }, 'Set password');
    actions.append(cancel, ok);
    body.appendChild(actions);
    const m = ui.modal({ title: 'Change WordPress admin password', body });
    cancel.onclick = m.close;
    ok.onclick = async () => {
      if (pwIn.value.length < 8) return ui.toast('Password must be at least 8 characters', true);
      ok.disabled = true;
      try {
        const r = await api.post(`/wordpress/${id}/admin-password`, {
          username: userSel.value, password: pwIn.value
        });
        if (!r.ok) { showOutput('Password change failed', r.output); ok.disabled = false; return; }
        m.close();
        ui.toast(`Password changed for ${userSel.value}`);
      } catch (e) { ui.toast(e.message, true); ok.disabled = false; }
    };
  }

  /* ----------------------------------------------------- install ----- */
  function installModal(root, me, site) {
    const body = ui.el('div', {});
    const base = ('wp_' + site.domain.replace(/[^a-z0-9]+/gi, '_').toLowerCase()).replace(/_+$/, '');

    const titleIn = ui.el('input', { type: 'text', id: 'wp-title', value: site.domain });
    const userIn = ui.el('input', { type: 'text', id: 'wp-user', value: 'admin' });
    const emailIn = ui.el('input', { type: 'email', id: 'wp-email', value: `admin@${site.domain}` });
    const pwIn = ui.el('input', { type: 'text', id: 'wp-pw', value: genPw() });

    const dbNameIn = ui.el('input', { type: 'text', id: 'wp-dbname', value: base.slice(0, 48) });
    const dbUserIn = ui.el('input', { type: 'text', id: 'wp-dbuser', value: `${base}_u`.slice(0, 48) });
    const dbPwIn = ui.el('input', { type: 'text', id: 'wp-dbpw', value: genPw() });

    body.appendChild(ui.el('label', {}, 'Site title', titleIn));
    body.appendChild(ui.el('label', {}, 'Admin username', userIn));
    body.appendChild(ui.el('label', {}, 'Admin email', emailIn));
    body.appendChild(ui.el('label', {}, 'Admin password', pwIn));
    body.appendChild(ui.el('div', { class: 'text-dim', style: 'margin:14px 0 6px;font-weight:600' },
      'Database (created automatically)'));
    body.appendChild(ui.el('label', {}, 'Database name', dbNameIn));
    body.appendChild(ui.el('label', {}, 'Database user', dbUserIn));
    body.appendChild(ui.el('label', {}, 'Database password', dbPwIn));
    body.appendChild(ui.el('p', { class: 'text-dim' },
      'Copy these credentials - the database is also added to your Databases list.'));

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const ok = ui.el('button', { class: 'btn btn-primary' }, '⚡ Install WordPress');
    actions.append(cancel, ok);
    body.appendChild(actions);
    const m = ui.modal({ title: `Install WordPress on ${site.domain}`, body, wide: true });
    cancel.onclick = m.close;

    ok.onclick = async () => {
      if (pwIn.value.length < 8) return ui.toast('Admin password must be at least 8 characters', true);
      ok.disabled = true;
      ok.textContent = '⏳ Installing…';
      try {
        const r = await api.post(`/wordpress/${site.id}/install`, {
          title: titleIn.value,
          adminUser: userIn.value,
          adminEmail: emailIn.value,
          adminPassword: pwIn.value,
          dbName: dbNameIn.value,
          dbUser: dbUserIn.value,
          dbPassword: dbPwIn.value
        });
        m.close();
        load(root, me);
        ui.modal({
          title: '✅ WordPress installed',
          body: ui.el('div', {},
            ui.el('p', {}, 'Your site is live. Save these credentials now:'),
            ui.el('pre', { class: 'pre-log' },
              `Site:      ${r.url}\n` +
              `wp-admin:  ${r.url}/wp-admin/\n` +
              `Username:  ${r.adminUser}\n` +
              `Password:  ${r.adminPassword}\n` +
              `Database:  ${r.db.name}\n` +
              `DB user:   ${r.db.user}\n` +
              `DB pass:   ${r.db.password}`)
          )
        });
      } catch (e) {
        ui.toast(e.message, true);
        ok.disabled = false;
        ok.textContent = '⚡ Install WordPress';
      }
    };
  }

  return {
    /* Call before navigating to #/wordpress: open that site's manager */
    forSite: (id) => { pendingSite = id; },
    render: (root, me) => {
      state = pendingSite ? { mode: 'site', id: pendingSite } : { mode: 'sites' };
      pendingSite = null;
      return load(root, me);
    },
    destroy: () => { state = { mode: 'sites' }; pendingSite = null; }
  };
})();
