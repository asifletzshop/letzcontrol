'use strict';
/* DNS view: BIND9 zones + records editor */
window.DnsView = (() => {
  let view = { mode: 'zones' }; // { mode:'zones' } | { mode:'zone', zone }
  let pendingDomain = null; // set via forDomain(): open this site's zone on next render

  async function load(root, me) {
    root.innerHTML = '';
    let data;
    try {
      data = await api.get('/dns/zones');
    } catch (e) {
      root.appendChild(ui.el('div', { class: 'banner' }, e.message));
      root.appendChild(ui.el('button', {
        class: 'btn btn-primary',
        onclick: () => { location.hash = '#/setup'; }
      }, '🧩 Open Setup Wizard'));
      return;
    }

    // Arrived from a website's 🛰 DNS button: jump straight to that
    // website's own zone (records editor), not the list of every zone.
    if (view.focus) {
      const f = view.focus;
      const zone = data.zones.find((z) => z.domain === f)
        || data.zones.find((z) => z.domain.endsWith('.' + f));
      if (zone) {
        view = { mode: 'zone', zone };
        return zoneView(root, me, zone, data);
      }
    }

    if (view.mode === 'zone') {
      const zone = data.zones.find((z) => z.id === view.zone.id);
      if (zone) return zoneView(root, me, zone, data);
      view = { mode: 'zones' };
    }
    if (view.mode === 'lookup') return lookupView(root, me, data);

    root.appendChild(ui.el('div', { class: 'toolbar' },
      ui.el('button', { class: 'btn btn-primary', onclick: () => newZoneModal(root, me, data) }, '+ New DNS Zone'),
      ui.el('button', { class: 'btn', onclick: () => { view = { mode: 'lookup' }; load(root, me); } }, '🔍 Lookup'),
      ...(me && me.role === 'admin'
        ? [
          ui.el('button', { class: 'btn', onclick: () => transferModal(root, me) }, '🔗 Transfers…'),
          ui.el('button', { class: 'btn', onclick: () => cloudflareModal(root, me) }, '☁ Cloudflare…')
        ]
        : []),
      ui.el('span', { class: 'spacer' }),
      ui.el('button', { class: 'btn', onclick: () => load(root, me) }, '↻ Refresh')
    ));

    root.appendChild(ui.el('div', { class: 'card', style: 'margin-bottom:16px' },
      ui.el('h3', {}, 'How to point a domain at this DNS server'),
      ui.el('div', { class: 'text-dim', style: 'line-height:1.7' },
        ui.el('div', {}, '1. At your registrar, create a glue record: ', ui.el('code', {}, `ns1.<domain> → ${data.serverIp}`)),
        ui.el('div', {}, '2. Then set the domain\'s Nameservers (NS) to ', ui.el('code', {}, 'ns1.<domain>'), '.'),
        ui.el('div', {}, 'Or, when using your existing DNS provider, just add an A record ', ui.el('code', {}, '@ → ' + data.serverIp), ' pointing here.')
      )
    ));

    if (view.focus) {
      const f = view.focus;
      root.appendChild(ui.el('div', { class: 'banner' },
        `No DNS zone exists for this website (${f}) yet. `,
        ui.el('button', {
          class: 'btn btn-primary', style: 'margin-left:8px',
          onclick: () => newZoneModal(root, me, data, f)
        }, '+ Create zone for it')
      ));
    }

    if (!data.zones.length) {
      root.appendChild(ui.el('div', { class: 'card empty' },
        'No DNS zones yet. Create one below, or use the 🛰 DNS button next to a website.'));
      return;
    }

    const rows = data.zones.map((z) => ui.el('tr', {},
      ui.el('td', {}, ui.el('strong', {}, z.domain)),
      ui.el('td', {}, String(z.records.length)),
      statusCell(z, root, me),
      me.role === 'admin' ? ui.el('td', { class: 'text-dim' }, z.owner) : null,
      ui.el('td', { class: 'text-dim' }, new Date(z.createdAt).toLocaleDateString()),
      ui.el('td', {},
        ui.el('button', {
          class: 'btn btn-sm', onclick: () => { view = { mode: 'zone', zone: z }; load(root, me); }
        }, '📋 Records'), ' ',
        ui.el('button', {
          class: 'btn btn-sm btn-danger', onclick: async () => {
            if (!(await ui.confirmBox(`Delete DNS zone ${z.domain}?`, { okText: 'Delete zone' }))) return;
            try { await api.del(`/dns/zones/${z.id}`); ui.toast('Zone deleted'); view = { mode: 'zones' }; load(root, me); }
            catch (e) { ui.toast(e.message, true); }
          }
        }, '🗑')
      )
    )).filter(Boolean);

    root.appendChild(ui.el('div', { class: 'table-wrap' },
      ui.el('table', {},
        ui.el('thead', {}, ui.el('tr', {},
          ui.el('th', {}, 'Domain'), ui.el('th', {}, 'Records'), ui.el('th', {}, 'Status'),
          me.role === 'admin' ? ui.el('th', {}, 'Owner') : null,
          ui.el('th', {}, 'Created'), ui.el('th', {}, 'Actions'))),
        ui.el('tbody', {}, ...rows))));
  }

  /* One glance per zone: file on disk, BIND serving it, and does the
   * world actually delegate here? "NS elsewhere" is the trap this column
   * exists for - a zone whose NS points at another provider never sees
   * the records edited here, no matter how correct they are. */
  const STATUS_BADGES = {
    ok: ['green', 'Live here'],
    stale: ['yellow', 'Serial behind'],
    'not-delegated': ['yellow', 'NS elsewhere'],
    'no-ns': ['yellow', 'No NS yet'],
    'not-loaded': ['red', 'Not loaded'],
    'missing-file': ['red', 'File missing'],
    unknown: ['gray', 'Unknown']
  };

  function statusCell(z, root, me) {
    const s = z.status;
    if (!s) return ui.el('td', {}, ui.badge('…', 'gray'));
    const [color, label] = STATUS_BADGES[s.state] || ['gray', s.state];
    const cell = ui.el('td', {}, ui.badge(label, color));
    if (s.ns.length) {
      cell.appendChild(ui.el('div', {
        class: 'text-dim',
        style: 'font-size:11px;max-width:230px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap',
        title: 'Nameservers the world uses: ' + s.ns.join(', ')
      }, 'NS: ' + s.ns.join(', ')));
    }
    if (s.state === 'stale' && s.serialLive != null && s.serialLocal != null) {
      cell.appendChild(ui.el('div', { class: 'text-dim', style: 'font-size:11px' },
        `serial ${s.serialLive} live → ${s.serialLocal} here`));
    }
    /* The file is derived from the records the db already holds, so a
     * vanished file is one click from regenerated - which also clears the
     * SERVFAIL the broken zone causes for its whole subtree here. */
    if (s.state === 'missing-file') {
      const fix = ui.el('button', { class: 'btn btn-sm', style: 'margin-top:4px' }, '🛠 Rebuild');
      fix.onclick = async () => {
        fix.disabled = true;
        try {
          await api.post(`/dns/zones/${z.id}/rebuild`);
          ui.toast(`Zone file for ${z.domain} regenerated`);
          load(root, me);
        } catch (e) { ui.toast(e.message, true); fix.disabled = false; }
      };
      cell.appendChild(fix);
    }
    return cell;
  }

  /* Live lookup: the public answer beside this box's own answer. The
   * verdict is the point - "panel-only" means an edit has not reached
   * the internet (not delegated here), "world-only" means this box does
   * not serve the name at all. */
  function lookupView(root, me, data) {
    root.appendChild(ui.el('div', { class: 'toolbar' },
      ui.el('button', { class: 'btn', onclick: () => { view = { mode: 'zones' }; load(root, me); } }, '⬅ All zones'),
      ui.el('span', { class: 'spacer' }),
      ui.el('button', { class: 'btn', onclick: () => load(root, me) }, '↻ Refresh')
    ));

    const nameIn = ui.el('input', {
      type: 'text', id: 'lookup-name',
      placeholder: 'example.com, www.example.com, or 1.2.3.4 with type PTR'
    });
    nameIn.style.flex = '1';
    const typeSel = ui.el('select', { id: 'lookup-type' });
    for (const t of (data.types || ['A']).concat(['PTR', 'SOA'])) typeSel.appendChild(ui.el('option', { value: t }, t));
    const out = ui.el('div', { style: 'margin-top:16px' });

    const VERDICTS = {
      match: ['green', '✅ Identical - the world and this server agree'],
      differs: ['yellow', '⚠️ They differ - the world answers something else than this server'],
      'world-only': ['blue', '🌐 Only the public internet has this - this server does not serve it'],
      'panel-only': ['yellow', '🖥 Only this server has it - the world cannot see it (not delegated here?)'],
      'both-empty': ['gray', '∅ Nothing anywhere - no such name'],
      unknown: ['gray', '❓ Could not compare - a resolver did not answer']
    };

    const col = (title, side) => ui.el('div', { class: 'card', style: 'flex:1;min-width:260px;margin:0' },
      ui.el('h3', {}, title),
      side.ok
        ? (side.records.length
          ? ui.el('div', { class: 'mono', style: 'white-space:pre-wrap;word-break:break-all;font-size:12px' },
            side.records.join('\n'))
          : ui.el('div', { class: 'text-dim' }, side.nxdomain ? 'NXDOMAIN - no such name' : 'No records (name exists, empty answer)'))
        : ui.el('div', { class: 'text-dim' }, 'Query failed: ' + (side.error || 'unknown')));

    const run = async () => {
      out.innerHTML = '';
      out.appendChild(ui.el('div', { class: 'text-dim' }, 'Querying both resolvers…'));
      let r;
      try {
        r = await api.get(`/dns/lookup?name=${encodeURIComponent(nameIn.value.trim())}&type=${typeSel.value}`);
      } catch (e) {
        out.innerHTML = '';
        out.appendChild(ui.el('div', { class: 'banner' }, e.message));
        return;
      }
      out.innerHTML = '';
      const [color, text] = VERDICTS[r.verdict] || ['gray', r.verdict];
      out.appendChild(ui.el('div', { class: 'banner' }, ui.badge(r.verdict, color), ' ', text));
      out.appendChild(ui.el('div', { style: 'display:flex;gap:16px;flex-wrap:wrap;margin-top:12px' },
        col('Public DNS (1.1.1.1)', r.public),
        col('This server (127.0.0.1)', r.local)));
    };

    const go = ui.el('button', { class: 'btn btn-primary' }, 'Lookup');
    go.onclick = () => { if (nameIn.value.trim()) run(); };
    nameIn.onkeydown = (e) => { if (e.key === 'Enter' && nameIn.value.trim()) run(); };

    root.appendChild(ui.el('div', { class: 'card' },
      ui.el('h3', {}, 'Live DNS lookup'),
      ui.el('div', { class: 'text-dim', style: 'margin-bottom:12px' },
        'What the public internet answers, next to what this server has loaded - for any record type, including PTR.'),
      ui.el('div', { class: 'toolbar', style: 'gap:8px' }, nameIn, typeSel, go),
      out));
  }

  function newZoneModal(root, me, data, preset) {
    const body = ui.el('div', {});
    const input = ui.el('input', { type: 'text', id: 'zone-domain', placeholder: 'example.com' });
    if (preset) input.value = preset;
    if (data.availableSites.length) input.setAttribute('list', 'zone-sites');
    const dl = ui.el('datalist', { id: 'zone-sites' });
    for (const d of data.availableSites) dl.appendChild(ui.el('option', { value: d }));
    body.appendChild(ui.el('label', {}, 'Domain', input, dl));
    body.appendChild(ui.el('p', { class: 'text-dim' },
      'Default records: NS ns1.<domain>, A @ / www / ns1 → ', data.serverIp));

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const create = ui.el('button', { class: 'btn btn-primary' }, 'Create zone');
    actions.append(cancel, create);
    body.appendChild(actions);
    const m = ui.modal({ title: 'New DNS Zone', body });
    cancel.onclick = m.close;
    create.onclick = async () => {
      create.disabled = true;
      try {
        const r = await api.post('/dns/zones', { domain: input.value });
        m.close();
        ui.toast(`Zone ${r.zone.domain} created`);
        view = { mode: 'zone', zone: r.zone };
        load(root, me);
      } catch (e) { ui.toast(e.message, true); create.disabled = false; }
    };
  }

  function zoneView(root, me, zone, data) {
    root.appendChild(ui.el('div', { class: 'toolbar' },
      ui.el('button', { class: 'btn', onclick: () => { view = { mode: 'zones' }; load(root, me); } }, '⬅ All zones'),
      ui.el('span', { class: 'spacer' }),
      ui.el('button', { class: 'btn', onclick: () => load(root, me) }, '↻ Refresh')
    ));

    root.appendChild(ui.el('div', { class: 'card', style: 'margin-bottom:16px' },
      ui.el('h3', {}, `Zone: ${zone.domain}`),
      ui.el('div', { class: 'text-dim' },
        `Nameserver: ns1.${zone.domain} → ${data.serverIp} (set as NS at your registrar, with a glue A record)`)
    ));

    /* ---- records table ---- */
    const rows = zone.records.map((r) => ui.el('tr', {},
      ui.el('td', {}, ui.badge(r.type, r.type === 'A' || r.type === 'AAAA' ? 'green' : r.type === 'MX' ? 'yellow' : 'blue')),
      ui.el('td', { class: 'mono' }, r.name),
      ui.el('td', { class: 'mono', style: 'white-space:normal;word-break:break-all' },
        r.type === 'MX' ? `${r.priority || 10} ` : '', r.value),
      ui.el('td', {}, String(r.ttl || 3600)),
      ui.el('td', {},
        ui.el('button', { class: 'btn btn-sm', onclick: () => recordModal(root, me, zone, data, r) }, '✏'), ' ',
        ui.el('button', {
          class: 'btn btn-sm btn-danger', onclick: async () => {
            try {
              await api.del(`/dns/zones/${zone.id}/records/${r.id}`);
              ui.toast('Record deleted');
              view = { mode: 'zone', zone: { ...zone, id: zone.id } };
              load(root, me);
            } catch (e) { ui.toast(e.message, true); }
          }
        }, '🗑')
      )
    )).filter(Boolean);

    root.appendChild(ui.el('div', { class: 'table-wrap' },
      ui.el('table', {},
        ui.el('thead', {}, ui.el('tr', {},
          ui.el('th', {}, 'Type'), ui.el('th', {}, 'Name'), ui.el('th', {}, 'Value'),
          ui.el('th', {}, 'TTL'), ui.el('th', {}, 'Actions'))),
        ui.el('tbody', {}, ...rows))));

    root.appendChild(ui.el('div', { class: 'toolbar', style: 'margin-top:16px' },
      ui.el('button', {
        class: 'btn btn-primary',
        onclick: () => recordModal(root, me, zone, data, null)
      }, '+ Add record'),
      ui.el('button', { class: 'btn', onclick: () => templatesModal(root, me, zone) }, '✨ Templates'),
      ui.el('button', { class: 'btn', onclick: () => importModal(root, me, zone) }, '📥 Import…'),
      ui.el('button', { class: 'btn', onclick: () => exportModal(root, me, zone) }, '📤 Export…'),
      ...(me && me.role === 'admin'
        ? [ui.el('button', { class: 'btn', onclick: () => dnssecModal(root, me, zone) }, '🔏 DNSSEC')]
        : [])
    ));
  }

  /* ------------------------------------------------------ Cloudflare --- */
  /* One modal, three states: token form -> zone list -> import report.
   * The token is write-only (the form never gets it back) and "Forget
   * token" is how it leaves the server. */
  async function cloudflareModal(root, me) {
    const body = ui.el('div', {}, ui.el('p', { class: 'text-dim', style: 'font-size:13px' }, 'Checking…'));
    const m = ui.modal({ title: 'Import from Cloudflare', body });

    const closeRow = () => ui.el('div', { class: 'modal-actions' },
      ui.el('button', { class: 'btn', onclick: () => m.close() }, 'Close'));

    const tokenForm = (note) => {
      body.textContent = '';
      body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin-top:0' },
        'Paste a Cloudflare API token with Zone:Read and DNS:Read - My Profile → API Tokens → Create Token → ' +
        'the "Edit zone DNS" template, with Zone.DNS set to Read. The token is stored on this server only and is never shown again.'));
      if (note) body.appendChild(ui.el('div', { class: 'banner' }, note));
      const inp = ui.el('input', { type: 'password', placeholder: 'Cloudflare API token', style: 'width:100%' });
      const save = ui.el('button', { class: 'btn btn-primary', style: 'margin-top:8px' }, 'Save & list zones');
      save.onclick = async () => {
        save.disabled = true;
        save.textContent = 'Checking with Cloudflare…';
        try {
          const r = await api.post('/dns/cloudflare/token', { token: inp.value.trim() });
          if (r.error) throw new Error(r.error);
          ui.toast(`Token accepted${r.zones != null ? ` - ${r.zones} zone(s) visible` : ''}`);
          zoneList();
        } catch (e) {
          ui.toast(e.message, true);
          save.disabled = false;
          save.textContent = 'Save & list zones';
        }
      };
      body.appendChild(ui.el('label', {}, 'API token', inp));
      body.appendChild(save);
      body.appendChild(closeRow());
    };

    const zoneList = async () => {
      body.textContent = '';
      body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin-top:0' }, 'Loading zones from Cloudflare…'));
      let d;
      try { d = await api.get('/dns/cloudflare/zones'); }
      catch (e) { tokenForm(e.message); return; }
      body.textContent = '';
      if (!d.zones.length) {
        body.appendChild(ui.el('p', { class: 'text-dim' }, 'This token can see no zones.'));
      }
      const picks = [];
      const rows = d.zones.map((z) => {
        const cb = ui.el('input', { type: 'checkbox' });
        cb.disabled = !!z.inPanel;
        if (z.inPanel) cb.title = 'Already in this panel';
        picks.push({ z, cb });
        return ui.el('label', { style: 'display:flex;gap:8px;align-items:center;padding:3px 0;cursor:pointer' },
          cb,
          ui.el('span', { class: 'mono', style: 'flex:1' }, z.name),
          z.inPanel
            ? ui.badge('already here', 'gray')
            : ui.badge(z.status === 'active' ? 'active' : String(z.status || '?'), z.status === 'active' ? 'green' : 'yellow'));
      });
      if (rows.length) {
        body.appendChild(ui.el('div', { style: 'max-height:260px;overflow:auto;margin-bottom:8px' }, ...rows));
      }
      const imp = ui.el('button', { class: 'btn btn-primary' }, 'Import selected');
      imp.onclick = async () => {
        const zoneIds = picks.filter((p) => p.cb.checked && !p.z.inPanel).map((p) => p.z.id);
        if (!zoneIds.length) return ui.toast('Pick at least one zone that is not here yet', true);
        imp.disabled = true;
        imp.textContent = 'Importing…';
        try {
          const r = await api.post('/dns/cloudflare/import', { zoneIds });
          if (r.error) throw new Error(r.error);
          report(r.results);
          load(root, me);
        } catch (e) {
          ui.toast(e.message, true);
          imp.disabled = false;
          imp.textContent = 'Import selected';
        }
      };
      body.appendChild(ui.el('div', { class: 'toolbar', style: 'gap:8px' },
        ui.el('button', { class: 'btn', onclick: () => tokenForm() }, '↻ Replace token'),
        ui.el('button', {
          class: 'btn btn-danger',
          onclick: async () => {
            if (!(await ui.confirmBox('Forget the Cloudflare token stored on this server?', { okText: 'Forget token' }))) return;
            await api.post('/dns/cloudflare/token', { token: null }).catch(() => {});
            ui.toast('Token forgotten');
            tokenForm();
          }
        }, 'Forget token'),
        imp));
      body.appendChild(closeRow());
    };

    const report = (results) => {
      body.textContent = '';
      body.appendChild(ui.el('h3', {}, 'Import report'));
      for (const r of results) {
        const line = [];
        if (r.error) {
          line.push(ui.badge('failed', 'red'), ` ${r.domain || r.id}: ${r.error}`);
        } else if (r.skipped) {
          line.push(ui.badge('skipped', 'gray'), ` ${r.domain}: ${r.skipped}`);
        } else {
          line.push(ui.badge('imported', 'green'), ` ${r.domain} - ${r.added} record(s) added`);
          if (r.proxied) {
            line.push(ui.el('div', { class: 'text-dim', style: 'font-size:12px;margin-left:26px' },
              `${r.proxied} record(s) were proxied through Cloudflare - imported as their origin addresses; ` +
              'the proxy itself does not travel with the zone.'));
          }
          if (r.skipped && r.skipped.length) {
            line.push(ui.el('div', { class: 'text-dim', style: 'font-size:12px;margin-left:26px' },
              `Skipped ${r.skipped.length}: ` + r.skipped.slice(0, 6).join(' · ') + (r.skipped.length > 6 ? ' …' : '')));
          }
        }
        body.appendChild(ui.el('div', { style: 'margin-bottom:8px;font-size:13px' }, ...line));
      }
      body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:12px' },
        'The starter @/www records that pointed at this server were replaced by Cloudflare\'s answers; ' +
        'the zone\'s NS and ns1 glue stay.'));
      body.appendChild(closeRow());
    };

    let st = null;
    try { st = await api.get('/dns/cloudflare'); } catch (e) { tokenForm(e.message); return; }
    if (st.tokenSet) zoneList();
    else tokenForm();
  }

  /* ------------------------------------------------ secondary DNS --- */
  /* Two halves of one feature, each configured from its own panel: this
   * server can PULL zones from a primary (it becomes the secondary), and
   * it can GRANT transfers to one peer (it stays the primary). Nothing
   * here assumes the other box is reachable - the list shows what has
   * actually been fetched, read off the zone file on disk. */
  async function transferModal(root, me) {
    const body = ui.el('div', {}, ui.el('p', { class: 'text-dim', style: 'font-size:13px' }, 'Loading…'));
    const m = ui.modal({ title: 'Secondary DNS', body });
    let d;
    try {
      d = await api.get('/dns/transfer');
    } catch (e) {
      body.textContent = '';
      body.appendChild(ui.el('p', {}, e.message));
      return;
    }
    body.textContent = '';

    /* ---- grant: this box is the primary ---- */
    const peerIn = ui.el('input', {
      type: 'text', placeholder: 'IP of the other server, e.g. 66.151.35.55', style: 'width:100%'
    });
    peerIn.value = d.peer || '';
    const savePeer = ui.el('button', { class: 'btn btn-primary' }, 'Save peer');
    savePeer.onclick = async () => {
      savePeer.disabled = true;
      try {
        const r = await api.post('/dns/transfer', { peer: peerIn.value.trim() });
        if (r.error) throw new Error(r.error);
        ui.toast(r.peer ? `Every zone now transfers to ${r.peer}` : 'Zone transfers turned off');
        d.peer = r.peer;
      } catch (e) { ui.toast(e.message, true); }
      savePeer.disabled = false;
    };
    body.appendChild(ui.el('div', { class: 'card', style: 'margin-bottom:10px' },
      ui.el('h3', {}, '📤 Serve zones to a secondary'),
      ui.el('p', { class: 'text-dim', style: 'font-size:12.5px;margin-top:0' },
        'With a peer set, this server notifies it after every change and lets it pull any zone over AXFR. ' +
        'Leave empty for no transfers - the default.'),
      ui.el('label', {}, 'Peer IP', peerIn),
      savePeer));

    /* ---- fetch: this box is the secondary ---- */
    const domIn = ui.el('input', { type: 'text', placeholder: 'zone to fetch, e.g. example.com', style: 'flex:1;min-width:160px' });
    const primIn = ui.el('input', { type: 'text', placeholder: 'primary IP', style: 'flex:1;min-width:140px' });
    primIn.value = d.peer || '';
    const addBtn = ui.el('button', { class: 'btn btn-primary' }, 'Add secondary');
    addBtn.onclick = async () => {
      addBtn.disabled = true;
      try {
        const r = await api.post('/dns/secondary', { domain: domIn.value.trim(), primary: primIn.value.trim() });
        if (r.error) throw new Error(r.error);
        ui.toast(`${r.domain} added - fetching from ${r.primary}`);
        m.close();
        load(root, me);
        transferModal(root, me);
      } catch (e) { ui.toast(e.message, true); addBtn.disabled = false; }
    };
    const rows = d.secondaries.map((s) => ui.el('tr', {},
      ui.el('td', { class: 'mono' }, s.domain),
      ui.el('td', { class: 'mono' }, s.primary),
      ui.el('td', {}, s.fetched
        ? ui.badge(s.serial ? `serial ${s.serial}` : 'fetched', 'green')
        : ui.badge('waiting for first transfer', 'yellow')),
      ui.el('td', {},
        ui.el('button', {
          class: 'btn btn-sm btn-danger',
          onclick: async () => {
            if (!(await ui.confirmBox(`Stop fetching ${s.domain}?`, { okText: 'Remove' }))) return;
            try {
              const r = await api.del(`/dns/secondary/${s.id}`);
              if (r.error) throw new Error(r.error);
              ui.toast(`${s.domain} removed`);
              m.close();
              load(root, me);
              transferModal(root, me);
            } catch (e) { ui.toast(e.message, true); }
          }
        }, '🗑'))));

    const list = rows.length
      ? ui.el('div', { class: 'table-wrap' },
        ui.el('table', {},
          ui.el('thead', {}, ui.el('tr', {}, ...['Zone', 'Primary', 'Status', ''].map((h) => ui.el('th', {}, h)))),
          ui.el('tbody', {}, ...rows)))
      : ui.el('p', { class: 'text-dim', style: 'font-size:12.5px' }, 'No secondary zones on this server yet.');

    body.appendChild(ui.el('div', { class: 'card' },
      ui.el('h3', {}, '📥 Fetch zones from a primary'),
      ui.el('p', { class: 'text-dim', style: 'font-size:12.5px;margin-top:0' },
        'This server keeps a read-only copy, transferred over AXFR and refreshed whenever the primary notifies it. ' +
        'A zone that already exists here as a master cannot be added - remove the master copy first.'),
      ui.el('div', { class: 'toolbar', style: 'gap:8px;margin-bottom:8px' }, domIn, primIn, addBtn),
      list));

    const close = ui.el('button', { class: 'btn', onclick: () => m.close() }, 'Close');
    body.appendChild(ui.el('div', { class: 'modal-actions' }, close));
  }

  /* ----------------------------------------------------- DNSSEC ----- */
  /* Offline signing: keys are generated once, the zone is signed into a
   * twin file, and every record edit re-signs it automatically. The DS
   * records shown here are what the registrar (or parent zone) needs to
   * start validating - nothing outside this server is touched. */
  async function dnssecModal(root, me, zone) {
    const body = ui.el('div', {}, ui.el('p', { class: 'text-dim', style: 'font-size:13px' }, 'Checking…'));
    const m = ui.modal({ title: `DNSSEC: ${zone.domain}`, body });
    let st = null;
    try {
      const all = await api.get('/dns/dnssec');
      st = all.zones.find((z) => z.id === zone.id) || null;
    } catch (e) {
      body.textContent = '';
      body.appendChild(ui.el('p', {}, e.message));
      return;
    }
    if (!st) {
      body.textContent = '';
      body.appendChild(ui.el('p', {}, 'Zone not found.'));
      return;
    }

    const render = () => {
      body.textContent = '';
      if (!st.signed) {
        body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin-top:0' },
          'This zone is served unsigned. Signing adds RRSIG records over every record set and a DNSKEY pair, ' +
          'so resolvers can tell a forged answer from a real one. Records keep working exactly as before - ' +
          'the panel re-signs automatically after every edit.'));
        const signBtn = ui.el('button', { class: 'btn btn-primary' }, '🔏 Sign this zone');
        signBtn.onclick = async () => {
          signBtn.disabled = true;
          signBtn.textContent = 'Signing…';
          try {
            const r = await api.post(`/dns/dnssec/${zone.id}/sign`);
            if (r.error) throw new Error(r.error);
            st.signed = true;
            st.ds = r.ds || [];
            ui.toast(`${zone.domain} signed`);
            render();
          } catch (e) { ui.toast(e.message, true); signBtn.disabled = false; signBtn.textContent = '🔏 Sign this zone'; }
        };
        body.appendChild(signBtn);
        body.appendChild(ui.el('div', { class: 'modal-actions' },
          ui.el('button', { class: 'btn', onclick: () => m.close() }, 'Close')));
        return;
      }

      body.appendChild(ui.el('div', { style: 'margin-bottom:10px' },
        ui.badge('signed', 'green'),
        ' The served zone file is the signed twin; record edits re-sign it.'));
      if (st.ds.length) {
        const rows = st.ds.map((d) => ui.el('tr', {},
          ui.el('td', {}, String(d.keytag)),
          ui.el('td', {}, String(d.alg)),
          ui.el('td', {}, String(d.digestType)),
          ui.el('td', { class: 'mono', style: 'word-break:break-all;font-size:11.5px' }, d.digest)));
        body.appendChild(ui.el('div', { class: 'table-wrap' },
          ui.el('table', {},
            ui.el('thead', {}, ui.el('tr', {}, ...['Key tag', 'Alg', 'Digest type', 'Digest'].map((h) => ui.el('th', {}, h)))),
            ui.el('tbody', {}, ...rows))));
        body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:12px' },
          'Add these DS records at the registrar (or parent zone) to turn validation on. ' +
          'Until then the zone is signed but not yet validated by resolvers.'));
      } else {
        body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:12px' }, 'No DS records read back yet.'));
      }
      const unsign = ui.el('button', { class: 'btn btn-danger', style: 'margin-top:10px' }, 'Remove signing');
      unsign.onclick = async () => {
        if (!(await ui.confirmBox(`Unsign ${zone.domain}? Records stay, signatures and keys go.`, { okText: 'Unsign' }))) return;
        unsign.disabled = true;
        try {
          const r = await api.post(`/dns/dnssec/${zone.id}/unsign`);
          if (r.error) throw new Error(r.error);
          st.signed = false;
          st.ds = [];
          ui.toast(`${zone.domain} unsigned`);
          render();
        } catch (e) { ui.toast(e.message, true); unsign.disabled = false; }
      };
      body.appendChild(unsign);
      body.appendChild(ui.el('div', { class: 'modal-actions' },
        ui.el('button', { class: 'btn', onclick: () => m.close() }, 'Close')));
    };
    render();
  }

  /* One-click record sets: the website and mail records a zone actually
   * needs, served by the API so the mail set stays the mail module's own
   * (including the DKIM key when this server signs for the domain). */
  async function templatesModal(root, me, zone) {
    let t;
    try {
      t = await api.get(`/dns/templates?domain=${encodeURIComponent(zone.domain)}`);
    } catch (e) { ui.toast(e.message, true); return; }

    const body = ui.el('div', {});
    for (const tpl of t.templates) {
      const card = ui.el('div', { class: 'card', style: 'margin-bottom:12px' },
        ui.el('h3', {}, `${tpl.label} · ${tpl.records.length} records`),
        ui.el('div', { class: 'text-dim', style: 'margin-bottom:8px' }, tpl.hint));
      for (const r of tpl.records) {
        card.appendChild(ui.el('div', { style: 'font-size:12px;line-height:1.7' },
          ui.el('span', { class: 'mono', style: 'word-break:break-all' },
            `${r.type}  ${r.name}  ${r.type === 'MX' ? `${r.priority || 10} ` : ''}${r.value}`),
          r.note ? ui.el('span', { class: 'text-dim' }, `   ← ${r.note}`) : null));
      }
      const add = ui.el('button', { class: 'btn btn-primary', style: 'margin-top:10px' },
        `Add ${tpl.label.toLowerCase()} records`);
      add.onclick = async () => {
        add.disabled = true;
        try {
          const res = await api.post(`/dns/zones/${zone.id}/records/batch`, { records: tpl.records });
          m.close();
          const skipped = res.skipped || [];
          ui.toast(`Added ${res.added.length} record(s)` + (skipped.length ? `, skipped ${skipped.length}: ${skipped[0]}` : ''));
          view = { mode: 'zone', zone: { ...zone, id: zone.id } };
          load(root, me);
        } catch (e) { ui.toast(e.message, true); add.disabled = false; }
      };
      card.appendChild(add);
      body.appendChild(card);
    }
    const close = ui.el('button', { class: 'btn' }, 'Close');
    body.appendChild(ui.el('div', { class: 'modal-actions' }, close));
    const m = ui.modal({ title: `Templates for ${zone.domain}`, body });
    close.onclick = m.close;
  }

  /* Import BIND text - an export, or a provider's zone capture. Line
   * numbers come back with anything that could not be parsed, so a
   * half-broken paste still lands its good lines and says what it skipped. */
  function importModal(root, me, zone) {
    const body = ui.el('div', {});
    const area = ui.el('textarea', {
      style: 'width:100%;min-height:180px;font-family:monospace;font-size:12px',
      placeholder: [
        '$TTL 3600',
        '@    IN  A     1.2.3.4',
        'www  300 IN  A     1.2.3.4',
        '@    IN  MX    10 mail.example.com.',
        '@    IN  TXT   "v=spf1 a mx -all"',
        '@    IN  CAA   0 issue "letsencrypt.org"'
      ].join('\n')
    });
    const modeSel = ui.el('select', {},
      ui.el('option', { value: 'append' }, 'Add to the existing records'),
      ui.el('option', { value: 'replace' }, 'Replace ALL records (the pasted text becomes the zone)'));
    const report = ui.el('div', { style: 'margin-top:8px' });

    body.appendChild(ui.el('label', {}, 'BIND-format records', area));
    body.appendChild(ui.el('label', {}, 'How to apply', modeSel));
    body.appendChild(report);

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const go = ui.el('button', { class: 'btn btn-primary' }, 'Import');
    actions.append(cancel, go);
    body.appendChild(actions);
    const m = ui.modal({ title: `Import into ${zone.domain}`, body });
    cancel.onclick = m.close;

    const showIssues = (errors, skipped) => {
      const lines = [
        ...(errors || []).map((e) => `line ${e.line}: ${e.error}`),
        ...(skipped || [])
      ];
      if (!lines.length) return;
      report.innerHTML = '';
      report.appendChild(ui.el('div', { class: 'banner' },
        ui.el('div', {}, `${lines.length} line(s) not applied:`),
        ...lines.slice(0, 8).map((l) => ui.el('div', { class: 'mono', style: 'font-size:11px' }, l)),
        lines.length > 8 ? ui.el('div', { class: 'text-dim' }, `… and ${lines.length - 8} more`) : null));
    };

    go.onclick = async () => {
      go.disabled = true;
      report.innerHTML = '';
      try {
        const res = await api.post(`/dns/zones/${zone.id}/import`, { text: area.value, mode: modeSel.value });
        m.close();
        ui.toast(`Imported ${res.added} record(s)` + (res.replaced ? ' — zone replaced' : ''));
        view = { mode: 'zone', zone: { ...zone, id: zone.id } };
        load(root, me);
        const issues = (res.errors || []).length + (res.skipped || []).length;
        if (issues) setTimeout(() => ui.toast(`${issues} line(s) skipped — see the import dialog for details`, true), 400);
      } catch (e) {
        go.disabled = false;
        /* a failed import keeps the dialog open with the line report -
         * the zone itself is untouched (rollback happens server-side) */
        showIssues(e.body && e.body.errors, e.body && e.body.skipped);
        if (!(e.body && (e.body.errors || e.body.skipped))) ui.toast(e.message, true);
      }
    };
  }

  /* The zone as BIND text: copy it, or download the .zone file. */
  async function exportModal(root, me, zone) {
    let ex;
    try {
      ex = await api.get(`/dns/zones/${zone.id}/export`);
    } catch (e) { ui.toast(e.message, true); return; }
    const area = ui.el('textarea', {
      readonly: '',
      style: 'width:100%;min-height:240px;font-family:monospace;font-size:12px'
    });
    area.value = ex.text;
    const body = ui.el('div', {}, area);
    const copy = ui.el('button', { class: 'btn' }, 'Copy');
    copy.onclick = async () => {
      try {
        await navigator.clipboard.writeText(area.value);
        ui.toast('Zone text copied');
      } catch {
        area.select();
        document.execCommand('copy');
        ui.toast('Zone text copied');
      }
    };
    const dl = ui.el('button', { class: 'btn' }, 'Download .zone');
    dl.onclick = () => {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([area.value], { type: 'text/plain' }));
      a.download = `${zone.domain}.zone`;
      a.click();
      URL.revokeObjectURL(a.href);
    };
    const close = ui.el('button', { class: 'btn btn-primary' }, 'Close');
    body.appendChild(ui.el('div', { class: 'modal-actions' }, copy, dl, close));
    const m = ui.modal({ title: `Export ${zone.domain}`, body });
    close.onclick = m.close;
  }

  function recordModal(root, me, zone, data, existing) {
    const body = ui.el('div', {});
    const typeSel = ui.el('select', { id: 'rec-type' });
    for (const t of (data.types && data.types.length ? data.types : ['A', 'AAAA', 'CNAME', 'MX', 'NS', 'TXT', 'CAA'])) {
      typeSel.appendChild(ui.el('option', { value: t }, t));
    }
    const nameIn = ui.el('input', { type: 'text', id: 'rec-name', placeholder: '@ or www' });
    const valueIn = ui.el('input', { type: 'text', id: 'rec-value', placeholder: data.serverIp });
    const ttlIn = ui.el('input', { type: 'number', id: 'rec-ttl', value: '3600', min: '60', max: '86400' });
    const prioWrap = ui.el('label', { id: 'rec-prio-wrap' }, 'Priority (MX)',
      ui.el('input', { type: 'number', id: 'rec-prio', value: '10', min: '0', max: '65535' }));
    const hint = ui.el('p', { class: 'text-dim', style: 'font-size:12px;margin:4px 0 0' });

    /* What a well-formed value looks like, per type - the shape the
     * server validates and named-checkzone then confirms. */
    const VALUE_HINTS = {
      A: ['1.2.3.4', 'IPv4 address'],
      AAAA: ['2606:4700::1', 'IPv6 address'],
      CNAME: ['target.example.com', 'Another name - this name may hold no other records'],
      MX: ['mail.example.com', 'Mail host; the priority field sits below'],
      NS: ['ns1.example.com', 'Delegate this name to another nameserver'],
      TXT: ['v=spf1 a mx -all', 'Free text - quoting is handled on export'],
      CAA: ['0 issue "letsencrypt.org"', 'Which certificate authorities may issue here'],
      SRV: ['10 60 5060 sip.example.com.', 'priority weight port target'],
      DS: ['12345 8 2 4e979531…', 'DNSSEC: keytag algorithm digest-type digest'],
      SSHFP: ['1 1 a1b2c3d4e5f6…', 'SSH host key: algorithm fingerprint-type fingerprint'],
      HTTPS: ['1 . alpn=h2,h3', 'priority target [key=value …]; "1 ." points at this name'],
      SVCB: ['1 . alpn=h2', 'priority target [key=value …]']
    };

    if (existing) {
      typeSel.value = existing.type;
      nameIn.value = existing.name;
      valueIn.value = existing.value;
      ttlIn.value = existing.ttl || 3600;
      prioWrap.querySelector('input').value = existing.priority || 10;
    }
    const syncPrio = () => { prioWrap.style.display = typeSel.value === 'MX' ? 'block' : 'none'; };
    const syncHint = () => {
      const h = VALUE_HINTS[typeSel.value];
      valueIn.placeholder = h ? h[0] : data.serverIp;
      hint.textContent = h ? h[1] : '';
      nameIn.placeholder = typeSel.value === 'CNAME' ? 'the name that points elsewhere (e.g. blog)'
        : '@, www, or a wildcard like *.staging';
    };
    typeSel.onchange = () => { syncPrio(); syncHint(); };
    syncPrio();
    syncHint();

    body.appendChild(ui.el('label', {}, 'Type', typeSel));
    body.appendChild(ui.el('label', {}, 'Name (@ = zone root, a subdomain like www / mail, or *.staging)', nameIn));
    body.appendChild(ui.el('label', {}, 'Value', valueIn, hint));
    body.appendChild(ui.el('label', {}, 'TTL (seconds)', ttlIn));
    body.appendChild(prioWrap);

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const ok = ui.el('button', { class: 'btn btn-primary' }, existing ? 'Save record' : 'Add record');
    actions.append(cancel, ok);
    body.appendChild(actions);
    const m = ui.modal({ title: existing ? 'Edit record' : `Add record to ${zone.domain}`, body });
    cancel.onclick = m.close;
    ok.onclick = async () => {
      const payload = {
        type: typeSel.value,
        name: nameIn.value,
        value: valueIn.value,
        ttl: ttlIn.value,
        priority: prioWrap.querySelector('input').value
      };
      try {
        if (existing) await api.put(`/dns/zones/${zone.id}/records/${existing.id}`, payload);
        else await api.post(`/dns/zones/${zone.id}/records`, payload);
        m.close();
        ui.toast(existing ? 'Record updated' : 'Record added');
        load(root, me);
      } catch (e) { ui.toast(e.message, true); }
    };
  }

  return {
    /* Call before navigating to #/dns: open this website's zone directly */
    forDomain: (domain) => { pendingDomain = domain; },
    render: (root, me) => {
      view = { mode: 'zones' };
      if (pendingDomain) {
        view.focus = pendingDomain;
        pendingDomain = null;
      }
      return load(root, me);
    },
    destroy: () => { view = { mode: 'zones' }; pendingDomain = null; }
  };
})();
