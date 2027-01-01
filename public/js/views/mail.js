'use strict';
/* Mail view: mailboxes (create / password / delete), service health, the
 * outgoing queue, per-domain mail readiness, client settings and the DNS
 * records each domain needs. */
window.MailView = (() => {
  let recordsView = null; // { domain, data } from GET /mail/records/:domain
  let domainFilter = 'all'; // website selected in the mailboxes dropdown
  let search = '';          // the mailbox search box
  let activeTab = 'mailboxes'; // which panel is showing

  /* The tabs this page is split into, for one particular person.
   *
   *  Mailboxes is first because it is what the page is for: the addresses
   *  themselves. Webmail administration sits next to it - the webmail's
   *  superadmin sections, served inside this page through the signed
   *  handoff, so managing the mail and running the webmail happen in one
   *  place. Everything operational - health, the queue, client settings
   *  and DNS - shares the last panel, so the first two stay clean.
   *
   *  Webmail administration is offered ONLY to this server's control-panel
   *  administrator. The webmail refuses anyone who is not its superadmin,
   *  and the panel hands that session over only for its own administrators,
   *  so for everybody else the tab would be a door that opens onto an
   *  error - which is why it is not offered at all rather than shown and
   *  dead. The badge on Mailboxes is filled in once the data is in, so the
   *  bar is worth reading before clicking. */
  const tabsFor = (me) => [
    { id: 'mailboxes', label: 'Mailboxes', icon: '✉️' },
    ...(me && me.role === 'admin'
      ? [{ id: 'webmailadmin', label: 'Webmail administration', icon: '🛡' },
        { id: 'dmarc', label: 'DMARC reports', icon: '📊' }]
      : []),
    { id: 'server', label: 'Mail server', icon: '⚙️' }
  ];

  /** The tab bar, plus the panel it swaps. `mount(id)` builds that panel.
   *  `tabs` is what this person may see - it is not read from a constant,
   *  so a tab that was never offered cannot be reached by any means. */
  function tabBar(mount, tabs) {
    const bar = ui.el('div', { class: 'tab-bar', role: 'tablist', 'aria-label': 'Mail sections' });
    const panel = ui.el('div', { class: 'tab-panel' });
    const buttons = new Map();

    for (const t of tabs) {
      const btn = ui.el('button', {
        class: 'tab-btn', role: 'tab', 'data-tab': t.id, type: 'button'
      }, ui.el('span', {}, t.icon), ui.el('span', {}, t.label));
      btn.onclick = () => show(t.id);
      buttons.set(t.id, btn);
      bar.appendChild(btn);
    }

    /** Swap the visible panel. The choice survives a re-render. */
    function show(id) {
      if (!tabs.some((t) => t.id === id)) id = tabs[0].id;
      activeTab = id;
      for (const [bid, btn] of buttons) {
        const on = bid === id;
        btn.classList.toggle('on', on);
        btn.setAttribute('aria-selected', on ? 'true' : 'false');
      }
      panel.innerHTML = '';
      panel.appendChild(mount(id));
    }

    /* A badge, so the bar carries information: how many addresses, and
     * whether anything in the queue is waiting on a person. */
    const setBadge = (id, text, warn) => {
      const btn = buttons.get(id);
      if (!btn) return;
      let b = btn.querySelector('.tab-badge');
      if (!text) { if (b) b.remove(); return; }
      if (!b) { b = ui.el('span', { class: 'tab-badge' }); btn.appendChild(b); }
      b.textContent = text;
      b.classList.toggle('warn', !!warn);
    };

    return { bar, panel, show, setBadge };
  }

  function genPw() {
    const a = new Uint8Array(15);
    crypto.getRandomValues(a);
    return btoa(String.fromCharCode(...a)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  }

  function domainDatalist(id, sites) {
    const dl = ui.el('datalist', { id });
    for (const s of Array.isArray(sites) ? sites : []) dl.appendChild(ui.el('option', { value: s.domain }));
    return dl;
  }

  const bytes = (n) => {
    if (n === null || n === undefined) return '–';
    const u = ['B', 'KB', 'MB', 'GB', 'TB'];
    let v = Number(n);
    let i = 0;
    while (v >= 1024 && i < u.length - 1) { v /= 1024; i++; }
    return `${v.toFixed(i ? 1 : 0)} ${u[i]}`;
  };

  /* A mailbox size: the limit itself, or "Unlimited" when it has none. */
  const sizeLabel = (n) => (n ? bytes(n) : 'Unlimited');

  const ago = (ms) => {
    if (!ms) return '–';
    const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
    if (s < 60) return `${s}s ago`;
    if (s < 3600) return `${Math.round(s / 60)}m ago`;
    if (s < 86400) return `${Math.round(s / 3600)}h ago`;
    return `${Math.round(s / 86400)}d ago`;
  };

  /* A card that shows one number, the way the dashboard does. */
  function statCard(id, label, icon, tone, sub) {
    return ui.el('div', { class: 'stat-card tone-' + tone },
      ui.el('div', { class: 'stat-head' },
        ui.el('span', { class: 'stat-icon' }, icon),
        ui.el('div', { class: 'stat-label' }, label)),
      ui.el('div', { class: 'stat-value', id }, '–'),
      ui.el('div', { class: 'stat-sub' }, sub || ''));
  }

  async function load(root, me) {
    root.innerHTML = '';
    let status;
    try {
      status = await api.get('/mail/status');
    } catch (e) {
      root.appendChild(ui.el('div', { class: 'banner' }, e.message));
      root.appendChild(ui.el('button', {
        class: 'btn btn-primary',
        onclick: () => { location.hash = '#/setup'; }
      }, '🧩 Open Setup Wizard'));
      return;
    }

    const [{ mailboxes, storage, domains }, { sites }, sieve] = await Promise.all([
      api.get('/mail/mailboxes'),
      api.get('/sites'),
      api.get('/mail/sieve').catch(() => null)
    ]);
    const sieveData = sieve && sieve.ok ? sieve : { rules: {}, catchalls: {}, package: false, conf: false };
    const totalStorage = Object.values(storage || {}).reduce((a, b) => a + (Number(b) || 0), 0);
    const queueCount = (status.queue && status.queue.count) || 0;
    const webmailUrl = status.webmail.installed ? status.webmail.url : null;

    /* The toolbar is page-level: create is a Mailboxes action, but it is the
     * one thing everyone comes here to do, so it stays reachable regardless
     * of which panel is open. */
    root.appendChild(ui.el('div', { class: 'toolbar' },
      ui.el('button', {
        class: 'btn btn-primary',
        onclick: () => mailboxModal(root, me, null, sites, domainFilter === 'all' ? null : domainFilter)
      }, '+ New mailbox'),
      ui.el('span', { class: 'spacer' }),
      /* The toolbar button opens the webmail SIGNED OUT - it is for starting
       * fresh, not for dropping back into whoever this browser already is.
       * ?fresh=1 says so; only the webmail can drop its own cookie. */
      webmailUrl
        ? ui.el('a', { class: 'btn', href: '/api/mail/webmail/link?fresh=1', target: '_blank', rel: 'noopener' }, '🌐 Webmail ↗')
        : null,
      ui.el('button', { class: 'btn', onclick: () => load(root, me) }, '↻ Refresh')
    ));

    /* ---------- the tabs ---------- */
    const tabs = tabBar((id) => {
      if (id === 'mailboxes') {
        /* Mailboxes: the addresses, with the numbers that describe them. */
        const box = ui.el('div', {});
        /* Held rather than looked up by id: the card is right here, and a
         * direct reference works without a querySelector that understands
         * id selectors. */
        const storedCard = statCard('st-count', 'Mail stored', '💾', 'violet', 'on disk for this server');
        box.appendChild(ui.el('div', { class: 'hero-grid', style: 'margin-bottom:16px' },
          statCard('mb-count', 'Mailboxes', '✉️', 'green', `across ${domains.length} domain(s)`),
          statCard('dom-count', 'Mail domains', '🌐', 'cyan', `server ${status.serverIp}`),
          statCard('q-count', 'In the queue', '⏳', queueCount ? 'amber' : 'green',
            queueCount ? 'waiting to be delivered' : 'nothing waiting'),
          storedCard
        ));
        /* The other three counts are static text in their subtitle; this one
         * is a measured figure, so it goes in after the card exists. */
        storedCard.querySelector('.stat-value').textContent = bytes(totalStorage);
        if (queueCount) box.appendChild(queueCard(root, me, status.queue));
        box.appendChild(mailboxSection(root, me, mailboxes, storage, sites, webmailUrl, sieveData));
        return box;
      }

      if (id === 'webmailadmin') {
        /* Belt and braces. The tab is not offered to anyone who is not the
         * control-panel administrator, so this should be unreachable - but
         * the webmail's own sections must never render for a session that
         * could not have opened them, whatever reaches here. */
        if (!me || me.role !== 'admin') {
          return ui.el('div', { class: 'card' },
            ui.el('h3', {}, 'Webmail administration'),
            ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin:0' },
              'Only this server\'s control-panel administrator can run the webmail from here.'));
        }
        /* The webmail's superadmin sections, embedded in this page - the
         * same view object the sidebar used, now a tab of Mail so mail and
         * webmail administration live in one place. */
        const box = ui.el('div', {});
        window.WebmailAdminView.render(box, me);
        return box;
      }

      if (id === 'dmarc') return dmarcPanel();

      /* Mail server: everything operational. */
      const box = ui.el('div', {});
      const svc = status.services;
      const svcRow = (name, state, detail) => ui.el('div', { class: 'svc-row' },
        ui.el('span', { class: 'dot ' + (state === 'active' ? 'ok' : 'bad') }),
        ui.el('span', { class: 'svc-name' }, name),
        ui.el('span', { class: 'svc-state ' + (state === 'active' ? 'ok' : 'bad') }, state),
        detail ? ui.el('span', { class: 'text-dim', style: 'font-size:11.5px;margin-left:8px' }, detail) : null);

      const health = ui.el('div', { class: 'card' },
        ui.el('h3', {}, 'Service health'),
        ui.el('div', { class: 'svc-list' },
          svcRow('Postfix', svc.postfix, 'SMTP · queues'),
          svcRow('Dovecot', svc.dovecot, 'IMAP · POP3'),
          svcRow('OpenDKIM', svc.opendkim, 'signs outgoing mail'),
          svc.rspamd !== undefined ? svcRow('rspamd', svc.rspamd, 'spam · phishing · scoring') : null,
          svc.clamav !== undefined ? svcRow('ClamAV', svc.clamav, 'virus scanning') : null,
          svc.fail2ban !== undefined ? svcRow('fail2ban', svc.fail2ban, 'bans brute-force IPs') : null,
          status.webmail.installed
            ? svcRow('Webmail', status.webmail.state, 'LetzMail')
            : null));

      const client = ui.el('div', { class: 'card' },
        ui.el('h3', {}, 'Mail client settings'),
        ui.el('div', { class: 'client-grid' },
          clientRow('IMAP (STARTTLS)', `mail.${status.serverIp}`, '143', 'username = the full address'),
          clientRow('SMTP (STARTTLS)', `mail.${status.serverIp}`, '587', 'same username and password')
        ),
        ui.el('p', { class: 'text-dim', style: 'font-size:12px;margin:10px 0 0' },
          'Use the full address (user@domain) as the username. The password is the one set when the mailbox was created.'),
        ui.el('p', { class: 'text-dim', style: 'font-size:12px;margin:6px 0 0;color:var(--warn)' },
          'The provider blocks ports 993 (IMAPS), 465 (SMTPS) and 995 (POP3S) — use STARTTLS on 143/587 instead.'));

      /* Outbound delivery status - MEASURED, not assumed: status.outbound
       * carries this box's own facts (does port 25 leave here, does the
       * configured relay answer), so the same card is truthful on every
       * server the panel runs on. */
      const ob = status.outbound || {};
      const sending =
        (ob.relayhost && ob.relayOk === true) || (!ob.relayhost && ob.port25 === true);
      const unknown = !ob.relayhost && ob.port25 == null;
      const relayLine = ob.relayhost
        ? ob.relayOk === true
          ? `Outbound mail relays through ${ob.relayhost} - it answers, so messages deliver through it.`
          : ob.relayOk === false
            ? `A relay is configured (${ob.relayhost}) but it is NOT reachable - outbound messages are queued until it answers.`
            : `Relay configured: ${ob.relayhost} - checking whether it answers…`
        : ob.port25 === true
          ? 'No relay needed: this provider allows direct delivery (port 25 open) - messages leave this server directly, signed by OpenDKIM.'
          : ob.port25 === false
            ? 'The provider blocks outbound mail (port 25 refused) and no relay is configured - outbound messages are queued until a delivery path exists.'
            : 'Checking outbound delivery…';
      const relay = ui.el('div', {
        class: 'card',
        style: `border-left:4px solid ${sending ? 'var(--accent)' : unknown ? 'var(--border)' : 'var(--amber)'}`
      },
        ui.el('h3', {}, '📧 Outbound mail'),
        ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin:0' }, relayLine),
        queueCount > 0
          ? ui.el('p', { style: 'font-size:12px;margin:8px 0 0;color:var(--amber)' },
              `${queueCount} message(s) waiting in the queue - they deliver automatically once a path exists.`)
          : ui.el('p', { class: 'text-dim', style: 'font-size:12px;margin:8px 0 0' },
              'Nothing is waiting in the queue right now.'));

      box.appendChild(ui.el('div', { class: 'ops-grid', style: 'margin-bottom:16px' }, health, client));
      box.appendChild(relay);
      if (svc.rspamd !== undefined) box.appendChild(filterCard(svc));
      box.appendChild(relayConfigCard(root, me));
      box.appendChild(trackingCard());
      if (queueCount) box.appendChild(queueCard(root, me, status.queue));
      dnsCard(box, me, sites, status);
      return box;
    }, tabsFor(me));

    root.appendChild(tabs.bar);
    root.appendChild(tabs.panel);
    tabs.show(activeTab);
    tabs.setBadge('mailboxes', String(mailboxes.length));
    tabs.setBadge('server', queueCount ? `${queueCount} queued` : null, !!queueCount);
  }

  /* ---------------------- DMARC aggregate reports ---------------------- */
  /* Fetched when the tab opens: the parse walks every postmaster maildir
   * on this server, and most sessions never look at this tab. */

  const dmarcDay = (sec) => (sec ? new Date(sec * 1000).toISOString().slice(0, 10) : '—');

  function dmarcPanel() {
    const card = ui.el('div', { class: 'card' },
      ui.el('h3', {}, '📊 DMARC aggregate reports'),
      ui.el('p', { class: 'text-dim', style: 'font-size:13px' }, 'Reading postmaster mailboxes…'));

    api.get('/mail/dmarc').then((d) => {
      card.innerHTML = '';
      card.appendChild(ui.el('h3', {}, '📊 DMARC aggregate reports'));

      if (!d.reports.length) {
        card.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:13px;max-width:72ch' },
          d.mailboxes.length
            ? `${d.mailboxes.length} postmaster mailbox(es) on this server, and no reports in them yet. ` +
              'Senders (Google, Microsoft, Yahoo…) publish aggregates daily or weekly - they appear here as they arrive.'
            : 'No postmaster@ mailbox exists on this server. DMARC aggregate reports are addressed to ' +
              'postmaster@<domain> on the server that receives the domain\'s mail (its MX).'));
      } else {
        const rows = d.reports.map((rep) => {
          const s = rep.summary;
          const disp = s.reject > 0 ? [`reject ${s.reject}`, 'red']
            : s.quarantine > 0 ? [`quarantine ${s.quarantine}`, 'yellow']
              : ['none', 'green'];
          const pct = (n) => (s.total ? Math.round((n / s.total) * 100) : 0);
          const rateBadge = (n) => {
            const p = pct(n);
            return ui.badge(`${p}%`, p === 100 ? 'green' : p >= 90 ? 'yellow' : 'red');
          };
          const tr = ui.el('tr', { style: 'cursor:pointer' },
            ui.el('td', {}, `${dmarcDay(rep.begin)} → ${dmarcDay(rep.end)}`),
            ui.el('td', {}, ui.el('strong', {}, rep.org || '?'),
              ui.el('div', { class: 'text-dim', style: 'font-size:11.5px' }, rep.domain || '')),
            ui.el('td', {}, String(s.sources)),
            ui.el('td', {}, s.total.toLocaleString()),
            ui.el('td', {}, ui.badge(disp[0], disp[1])),
            ui.el('td', {}, rateBadge(s.spfPass)),
            ui.el('td', {}, rateBadge(s.dkimPass)));
          tr.onclick = () => dmarcDetail(rep);
          return tr;
        });
        card.appendChild(ui.el('div', { class: 'table-wrap' },
          ui.el('table', {},
            ui.el('thead', {}, ui.el('tr', {},
              ...['Period', 'Submitter', 'Sources', 'Volume', 'Disposition', 'SPF', 'DKIM']
                .map((h) => ui.el('th', {}, h)))),
            ui.el('tbody', {}, ...rows))));
        if (d.parseErrors) {
          card.appendChild(ui.el('p', { class: 'text-dim', style: 'margin:8px 0 0;font-size:12px' },
            `${d.parseErrors} report-looking message(s) could not be parsed.`));
        }
      }
      if (d.mailboxes.length) {
        card.appendChild(ui.el('p', { class: 'text-dim', style: 'margin:10px 0 0;font-size:12px' },
          `Mailboxes read: ${d.mailboxes.map((m) => `${m.domain} (${m.messages})`).join(', ')}`));
      }
    }).catch((e) => {
      card.innerHTML = '';
      card.appendChild(ui.el('h3', {}, '📊 DMARC aggregate reports'));
      card.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:13px' }, e.message));
    });
    return card;
  }

  function dmarcDetail(rep) {
    const s = rep.summary;
    const body = ui.el('div', {});
    body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:12.5px;margin-top:0' },
      `Report ${rep.reportId || '—'} · ${dmarcDay(rep.begin)} → ${dmarcDay(rep.end)} · ` +
      `${s.total.toLocaleString()} messages across ${s.sources} source(s)` +
      (rep.email ? ` · sent to ${rep.email}` : '')));
    const rows = [...rep.rows].sort((a, b) => b.count - a.count).map((r) => ui.el('tr', {},
      ui.el('td', { class: 'mono' }, r.ip || '—'),
      ui.el('td', {}, r.count.toLocaleString()),
      ui.el('td', {}, r.headerFrom || '—'),
      ui.el('td', {}, ui.badge(r.disposition || '?',
        r.disposition === 'reject' ? 'red' : r.disposition === 'quarantine' ? 'yellow' : 'gray')),
      ui.el('td', {}, ui.badge(r.spf || '?', r.spf === 'pass' ? 'green' : 'red')),
      ui.el('td', {}, ui.badge(r.dkim || '?', r.dkim === 'pass' ? 'green' : 'red')),
      ui.el('td', { class: 'text-dim' }, `${r.authSpf || '—'} / ${r.authDkim || '—'}`)));
    body.appendChild(ui.el('div', { class: 'table-wrap' },
      ui.el('table', {},
        ui.el('thead', {}, ui.el('tr', {},
          ...['Source IP', 'Count', 'From', 'Disposition', 'SPF', 'DKIM', 'Auth (spf/dkim)']
            .map((h) => ui.el('th', {}, h)))),
        ui.el('tbody', {}, ...rows))));
    ui.modal({ title: `DMARC: ${rep.domain || rep.org || 'report'}`, body, wide: true });
  }

  function clientRow(protocol, host, port, note) {
    return ui.el('div', { class: 'client-row' },
      ui.el('div', { class: 'client-name' }, protocol),
      ui.el('div', { class: 'client-endpoint' },
        ui.el('span', { class: 'mono' }, host),
        ui.el('span', { class: 'client-port mono' }, port)),
      ui.el('div', { class: 'text-dim', style: 'font-size:11.5px' }, note));
  }

  /* -------------------------------------------------- the queue -------- */
  function queueCard(root, me, queue) {
    const card = ui.el('div', { class: 'card', style: 'margin-bottom:16px' });
    card.appendChild(ui.el('h3', {},
      `Messages waiting to go out (${queue.count})`,
      ui.el('span', { class: 'spacer' }),
      queue.oldestAt ? ui.el('span', { class: 'text-dim', style: 'text-transform:none;letter-spacing:0' },
        `oldest ${ago(queue.oldestAt)}`) : null));

    const list = ui.el('div', { class: 'queue-list' });
    for (const m of queue.messages) {
      for (const r of m.recipients) {
        list.appendChild(ui.el('div', { class: 'queue-row' },
          ui.el('span', { class: 'dot warn' }),
          ui.el('div', { class: 'queue-body' },
            ui.el('div', { class: 'queue-to mono' }, r.address || m.sender),
            ui.el('div', { class: 'queue-reason' }, r.reason || 'no reason given')),
          ui.el('span', { class: 'text-dim queue-when' }, ago(m.arrivedAt))));
      }
    }
    card.appendChild(list);

    card.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:12.5px;margin:12px 0 0' },
      'A message stays here until the receiving server accepts it. Most of the time the '
      + 'reason is a domain whose MX record points at a host that does not answer.'));

    const flush = ui.el('button', { class: 'btn btn-sm btn-danger', style: 'margin-top:10px' }, '🗑 Empty the queue');
    flush.onclick = async () => {
      if (!(await ui.confirmBox(
        `Delete all ${queue.count} waiting message(s)? They will not be delivered. `
        + 'Fix the DNS first, otherwise the next message goes to the same place.',
        { okText: 'Empty the queue' }))) return;
      flush.disabled = true;
      try {
        const r = await api.post('/mail/queue/flush');
        ui.toast(r.message || 'The queue was emptied');
        load(root, me);
      } catch (e) { ui.toast(e.message, true); flush.disabled = false; }
    };
    const manage = ui.el('button', { class: 'btn btn-sm', style: 'margin-top:10px;margin-left:8px' }, '📋 Manage queue');
    manage.onclick = () => queueManageModal(root, me);
    card.appendChild(ui.el('div', {}, flush, manage));
    return card;
  }

  /* The full queue with per-message actions: hold, requeue, delete. The
   * card above shows what is waiting; this is what to do about one of
   * them - postsuper's four verbs, and the only sensible answers to
   * "this message is stuck". */
  async function queueManageModal(root, me) {
    const body = ui.el('div', {});
    const actions = ui.el('div', { class: 'modal-actions' });
    const close = ui.el('button', { class: 'btn' }, 'Close');
    actions.appendChild(close);
    const m = ui.modal({ title: 'Mail queue', body });
    close.onclick = m.close;
    body.appendChild(ui.el('div', { class: 'text-dim' }, 'Loading the queue…'));

    let data;
    try {
      data = await api.get('/mail/queue');
    } catch (e) {
      body.innerHTML = '';
      body.appendChild(ui.el('div', { class: 'banner' }, e.message));
      body.appendChild(actions);
      return;
    }
    body.innerHTML = '';
    if (!data.count) {
      body.appendChild(ui.el('div', { class: 'text-dim' }, 'The queue is empty - nothing is waiting to go out.'));
    }
    for (const msg of data.messages) {
      const row = ui.el('div', { class: 'card', style: 'margin-bottom:10px' },
        ui.el('div', { style: 'display:flex;gap:10px;align-items:baseline;flex-wrap:wrap' },
          ui.el('span', { class: 'mono', style: 'font-size:12px;font-weight:600' }, msg.id),
          ui.el('span', { class: 'text-dim', style: 'font-size:12px' },
            `${bytes(msg.size)} · from ${msg.sender || '(none)'} · ${ago(msg.arrivedAt)}`)),
        ...msg.recipients.map((r) => ui.el('div', { style: 'font-size:12.5px;margin-top:4px' },
          ui.el('span', { class: 'mono' }, r.address),
          r.reason ? ui.el('span', { class: 'text-dim' }, ` — ${r.reason}`) : null)));
      const bar = ui.el('div', { class: 'toolbar', style: 'gap:6px;margin-top:8px' });
      for (const [label, act, danger] of [['⏸ Hold', 'hold', false], ['▶ Requeue', 'requeue', false], ['🗑 Delete', 'delete', true]]) {
        const b = ui.el('button', { class: 'btn btn-sm' + (danger ? ' btn-danger' : '') }, label);
        b.onclick = async () => {
          if (act === 'delete' && !(await ui.confirmBox(
            `Delete message ${msg.id}? It will not be delivered.`, { okText: 'Delete' }))) return;
          b.disabled = true;
          try {
            const r = await api.post(`/mail/queue/${msg.id}/action`, { action: act });
            ui.toast(r.output || `${act} done`);
            m.close();
            queueManageModal(root, me);
            load(root, me);
          } catch (e) { ui.toast(e.message, true); b.disabled = false; }
        };
        bar.appendChild(b);
      }
      row.appendChild(bar);
      body.appendChild(row);
    }
    body.appendChild(actions);
  }

  /* Message tracking: the delivery log, searched. "Did my mail arrive?"
   * answered with the receiving server's own words, newest first. */
  function trackingCard() {
    const card = ui.el('div', { class: 'card', style: 'margin-bottom:16px' });
    card.appendChild(ui.el('h3', {}, '🔎 Message tracking'));
    card.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin:0 0 10px' },
      'Search the delivery log by address, domain or queue id - what happened to the mail, '
      + 'and what the receiving server said.'));
    const input = ui.el('input', { type: 'text', placeholder: 'recipient@example.com, a domain, or a queue id' });
    input.style.flex = '1';
    const go = ui.el('button', { class: 'btn btn-primary' }, 'Search');
    const out = ui.el('div', { style: 'margin-top:10px' });
    const search = async () => {
      const q = input.value.trim();
      if (q.length < 3) { ui.toast('Type at least 3 characters', true); return; }
      out.innerHTML = '';
      out.appendChild(ui.el('div', { class: 'text-dim' }, 'Searching…'));
      go.disabled = true;
      try {
        const r = await api.get(`/mail/tracking?q=${encodeURIComponent(q)}`);
        out.innerHTML = '';
        if (!r.events.length) {
          out.appendChild(ui.el('div', { class: 'text-dim' }, `Nothing in ${r.source} matches "${q}".`));
          return;
        }
        out.appendChild(ui.el('div', { class: 'text-dim', style: 'font-size:12px;margin-bottom:6px' },
          `${r.total} matching line(s) from ${r.source} - newest first:`));
        const rows = r.events.map((e) => ui.el('tr', {},
          ui.el('td', { class: 'text-dim', style: 'white-space:nowrap;font-size:11px;vertical-align:top' },
            (e.ts || '').replace(/\s+[\d:]+$/, (x) => x)),
          ui.el('td', { style: 'vertical-align:top' },
            e.status
              ? ui.badge(e.status, e.status === 'sent' ? 'green' : e.status === 'deferred' ? 'yellow' : e.status === 'bounced' ? 'red' : 'blue')
              : ui.badge((e.unit || '').split('/').pop(), 'gray')),
          ui.el('td', { class: 'mono', style: 'font-size:11.5px;word-break:break-all' },
            e.queueId ? `${e.queueId} ` : '',
            e.to ? `→ ${e.to} ` : '',
            e.from ? `← ${e.from} ` : '',
            e.user ? `user ${e.user} ` : '',
            ui.el('span', { class: 'text-dim', style: 'font-family:inherit' },
              `${e.relay ? `(${e.relay}) ` : ''}${e.detail ? e.detail + ' — ' : ''}${e.message.slice(0, 160)}`))));
        out.appendChild(ui.el('div', { class: 'table-wrap' },
          ui.el('table', {}, ui.el('tbody', {}, ...rows))));
      } catch (e) {
        out.innerHTML = '';
        out.appendChild(ui.el('div', { class: 'banner' }, e.message));
      }
      go.disabled = false;
    };
    go.onclick = search;
    input.onkeydown = (e) => { if (e.key === 'Enter') search(); };
    card.appendChild(ui.el('div', { class: 'toolbar', style: 'gap:8px' }, input, go));
    card.appendChild(out);
    return card;
  }

  /* What the filter does, in the operator's terms: rspamd's stock
   * thresholds (measured on this box: add_header at 6, reject at 15), the
   * folder the webmail files marked mail into, and viruses refused
   * outright. Shown only where rspamd is installed. */
  function filterCard(svc) {
    const ok = svc.rspamd === 'active';
    const clamav = svc.clamav;
    return ui.el('div', {
      class: 'card',
      style: `margin-bottom:16px;border-left:4px solid ${ok ? 'var(--accent)' : 'var(--amber)'}`
    },
      ui.el('h3', {}, '🛡 Spam & virus filtering'),
      ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin:0' },
        ok
          ? 'Inbound mail is scored by rspamd before it reaches a mailbox: messages scoring 6+ arrive '
            + 'marked X-Spam and the webmail files them into the Spam folder; 15+ is refused at the door, '
            + `with the reason given to the sending server.${clamav === 'active' ? ' ClamAV scans attachments and refuses anything infected.' : ''}`
          : 'rspamd is not running - inbound mail arrives unscored. Start it to re-enable filtering.'));
  }

  /* The outgoing relay, editable: set host + SMTP login, test the
   * handshake without sending anything. The Outbound card above stays
   * the measurement; this is the control. */
  function relayConfigCard(root, me) {
    const card = ui.el('div', { class: 'card', style: 'margin-bottom:16px' });
    card.appendChild(ui.el('h3', {}, '🔗 Outgoing relay'));
    const body = ui.el('div', {});
    card.appendChild(body);

    const render = async () => {
      body.innerHTML = '';
      let st;
      try {
        st = await api.get('/mail/relay');
      } catch (e) {
        body.appendChild(ui.el('div', { class: 'banner' }, e.message));
        return;
      }
      body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:13px;margin:0 0 10px' },
        st.relayhost
          ? `Sending through ${st.relayhost}${st.auth ? ` with login ${st.user}` : ' without a login'}. `
            + 'The Outbound card above shows whether it answers.'
          : 'No relay configured: this server delivers directly. '
            + 'Set one when your provider requires SMTP authentication, or when port 25 is blocked.'));

      const hostIn = ui.el('input', { type: 'text', placeholder: '[smtp.provider.com]:587', value: st.relayhost || '' });
      const userIn = ui.el('input', { type: 'text', placeholder: st.user || 'SMTP username (optional)', value: st.user || '' });
      const passIn = ui.el('input', { type: 'password', placeholder: st.auth ? '(password kept - type to change)' : 'SMTP password (optional)' });
      const save = ui.el('button', { class: 'btn btn-primary' }, 'Save relay');
      const test = ui.el('button', { class: 'btn' }, '🧪 Test connection');
      const out = ui.el('div', { style: 'margin-top:8px' });

      body.appendChild(ui.el('div', { style: 'display:grid;grid-template-columns:repeat(auto-fit,minmax(200px,1fr));gap:10px' },
        ui.el('label', {}, 'Relay (empty = direct delivery)', hostIn),
        ui.el('label', {}, 'Username', userIn),
        ui.el('label', {}, 'Password', passIn)));
      body.appendChild(ui.el('div', { class: 'toolbar', style: 'gap:8px;margin-top:8px' }, save, test));
      body.appendChild(out);

      save.onclick = async () => {
        save.disabled = true;
        try {
          const r = await api.post('/mail/relay', {
            relayhost: hostIn.value,
            user: userIn.value.trim(),
            password: passIn.value,
            previousRelayhost: st.relayhost
          });
          ui.toast(r.relayhost ? `Relay set: ${r.relayhost}` : 'Relay cleared - direct delivery');
          render();
        } catch (e) { ui.toast(e.message, true); save.disabled = false; }
      };
      test.onclick = async () => {
        test.disabled = true;
        out.innerHTML = '';
        out.appendChild(ui.el('div', { class: 'text-dim' }, 'Talking to the relay (no message is sent)…'));
        try {
          const r = await api.post('/mail/relay/test', {});
          out.innerHTML = '';
          for (const s of r.steps) {
            out.appendChild(ui.el('div', { style: 'font-size:12.5px;margin-top:3px' },
              `${s.ok ? '✅' : '❌'} ${s.step}: ${s.detail}`));
          }
          out.appendChild(ui.el('div', {
            class: r.ok ? 'text-dim' : 'banner',
            style: 'font-size:12.5px;margin-top:6px'
          }, r.note || (r.ok ? 'The relay accepted the handshake.' : 'The handshake failed.')));
        } catch (e) {
          out.innerHTML = '';
          out.appendChild(ui.el('div', { class: 'banner' }, e.message));
        }
        test.disabled = false;
      };
    };
    render();
    return card;
  }

  /* -------------------------------------------------- mailboxes section -- */
  function domainChoices(sites, mailboxes) {
    const set = new Set(sites.map((s) => s.domain));
    for (const m of mailboxes) set.add(m.domain); // mail domains that are not (yet) panel sites
    return [...set].sort();
  }

  /** Heading + website dropdown + the mailboxes, grouped by domain.
   *
   *  Grouped, because a domain is the unit that matters: it has its own DNS,
   *  its own DKIM key and its own storage, and a flat list of addresses
   *  scatters those apart. */
  function mailboxSection(root, me, mailboxes, storage, sites, webmailUrl, sieveData) {
    const box = ui.el('div', {});
    const rebuild = () => {
      box.innerHTML = '';
      const shown = domainFilter === 'all'
        ? mailboxes
        : mailboxes.filter((m) => m.domain === domainFilter);
      const q = search.trim().toLowerCase();
      const filtered = q ? shown.filter((m) => m.username.toLowerCase().includes(q)) : shown;

      const sel = ui.el('select', { style: 'max-width:260px', 'aria-label': 'Website' },
        ui.el('option', { value: 'all' }, 'All websites'),
        ...domainChoices(sites, mailboxes).map((d) => ui.el('option', { value: d }, d)));
      sel.value = domainFilter;
      if (sel.value !== domainFilter) { domainFilter = sel.value; } // selection vanished (site removed)
      sel.onchange = () => { domainFilter = sel.value; rebuild(); };

      const searchIn = ui.el('input', {
        type: 'search', placeholder: 'Search addresses…', value: search,
        style: 'max-width:220px'
      });
      searchIn.oninput = () => {
        search = searchIn.value;
        // Rebuild the list, but keep the caret in the search box.
        rebuild();
        const again = box.querySelector('input[type=search]');
        if (again) { again.focus(); again.setSelectionRange(again.value.length, again.value.length); }
      };

      box.appendChild(ui.el('div', { class: 'section-head' },
        ui.el('h3', { style: 'margin:0' },
          domainFilter === 'all'
            ? `Mailboxes (${mailboxes.length})`
            : `Mailboxes for ${domainFilter} (${shown.length})`),
        ui.el('span', { class: 'spacer' }),
        ui.el('span', { class: 'text-dim', style: 'font-size:12px' }, 'Website:'),
        sel,
        searchIn
      ));

      if (!mailboxes.length) {
        box.appendChild(ui.el('div', { class: 'card empty' },
          'No mailboxes yet. Create one above - the full address (user@domain) is also the webmail login.'));
        return;
      }
      if (!filtered.length) {
        box.appendChild(ui.el('div', { class: 'card empty' },
          q ? `No address matches “${q}”.` : `No mailboxes for ${domainFilter} yet.`));
        return;
      }

      /* Grouped by domain, with a readiness badge for each. */
      const groups = new Map();
      for (const mb of filtered) {
        if (!groups.has(mb.domain)) groups.set(mb.domain, []);
        groups.get(mb.domain).push(mb);
      }

      for (const [domain, list] of groups) {
        const group = ui.el('div', { class: 'mb-group' });
        const head = ui.el('div', { class: 'mb-group-head' },
          ui.el('span', { class: 'mb-domain' }, domain),
          ui.el('span', { class: 'text-dim', style: 'font-size:12px' },
            `${list.length} mailbox${list.length === 1 ? '' : 'es'}`),
          storage && storage[domain] !== undefined
            ? ui.el('span', { class: 'text-dim', style: 'font-size:12px' }, `· ${bytes(storage[domain])} stored`)
            : null,
          ui.el('span', { class: 'spacer' }),
          ui.el('button', {
            class: 'btn btn-sm',
            style: sieveData.catchalls[domain] ? 'border-color:var(--accent)' : '',
            onclick: () => catchallModal(root, me, domain, list, sieveData),
            title: 'What happens to mail for addresses of this domain that do not exist'
          }, sieveData.catchalls[domain] ? `🌐 Catch-all: on` : '🌐 Catch-all'),
          readinessBadge(domain, root, me));
        group.appendChild(head);
        group.appendChild(mailboxTable(root, me, list, webmailUrl, sites, sieveData));
        box.appendChild(group);
      }
    };
    rebuild();
    return box;
  }

  /** The per-domain readiness badge, fetched once and cached. When the
   *  RFC mailboxes are what is missing, the badge offers to create them
   *  right there - postmaster@ is also where DMARC reports are addressed,
   *  so the warning is not just compliance paperwork. */
  const readinessCache = new Map();
  function readinessBadge(domain, root, me) {
    const badge = ui.el('span', { class: 'readiness' }, ui.el('span', { class: 'dot idle' }), 'checking…');
    const cached = readinessCache.get(domain);
    if (cached && Date.now() - cached.at < 60_000) { paint(cached.data); return badge; }
    api.get(`/mail/readiness/${encodeURIComponent(domain)}`).then((d) => {
      readinessCache.set(domain, { at: Date.now(), data: d });
      paint(d);
    }).catch(() => {
      badge.textContent = '';
      badge.appendChild(ui.el('span', { class: 'dot idle' }));
      badge.appendChild(document.createTextNode('not checked'));
    });
    function paint(d) {
      badge.textContent = '';
      badge.appendChild(ui.el('span', { class: 'dot ' + (d.ready ? 'ok' : 'warn') }));
      badge.appendChild(document.createTextNode(d.ready ? 'mail is set up' : `${d.checks.filter((c) => !c.ok).length} thing(s) to fix`));
      badge.title = d.checks.map((c) => `${c.ok ? '✓' : '✗'} ${c.label}${c.detail ? ' — ' + c.detail : ''}`).join('\n');
      const rfcCheck = (d.checks || []).find((c) => c.key === 'rfc');
      if (rfcCheck && !rfcCheck.ok) {
        const fix = ui.el('button', { class: 'btn btn-sm', style: 'margin-left:8px' }, '🛠 Create postmaster + abuse');
        fix.onclick = async () => {
          fix.disabled = true;
          try {
            const r = await api.post('/mail/mailboxes/rfc', { domain });
            const addrs = Object.keys(r.created || {});
            if (!addrs.length) {
              ui.toast(r.failed && r.failed.length ? `Could not create: ${r.failed.join(', ')}` : 'Both already exist');
            } else {
              const actions = ui.el('div', { class: 'modal-actions' });
              const m2 = ui.modal({
                title: 'RFC mailboxes created',
                body: ui.el('div', {},
                  ui.el('p', { class: 'text-dim' },
                    'Save these passwords now - they are shown once. Both are ordinary mailboxes: '
                    + 'sign in with them, or reset their passwords from the list at any time.'),
                  ...addrs.map((a) => ui.el('div', { class: 'mono', style: 'font-size:12.5px;word-break:break-all;margin-top:6px' },
                    `${a}  ·  ${r.created[a].password}${r.created[a].webmail ? '' : '   (webmail sign-in not provisioned)'}`)),
                  actions)
              });
              const ok = ui.el('button', { class: 'btn btn-primary' }, 'I have saved them');
              ok.onclick = m2.close;
              actions.appendChild(ok);
            }
            readinessCache.delete(domain);
            load(root, me);
          } catch (e) { ui.toast(e.message, true); fix.disabled = false; }
        };
        badge.appendChild(fix);
      }
    }
    return badge;
  }

  function mailboxTable(root, me, list, webmailUrl, sites, sieveData) {
    const rows = list.map((mb) => ui.el('tr', {},
      ui.el('td', { class: 'mono' }, mb.username),
      ui.el('td', {}, sizeLabel(mb.quota_bytes)),
      ui.el('td', { class: 'text-dim' }, new Date(mb.created_at).toLocaleDateString()),
      ui.el('td', {},
        // Opens the webmail SIGNED IN AS THIS MAILBOX. The panel has no
        // password for it - only the hash Dovecot reads - so the handoff
        // carries a signed ticket naming the address instead.
        webmailUrl ? ui.el('a', {
          class: 'btn btn-sm',
          href: `/api/mail/webmail/link?as=${encodeURIComponent(mb.username)}`,
          target: '_blank',
          rel: 'noopener',
          title: `Open ${mb.username} in webmail`
        }, '🌐 Webmail ↗') : null,
        webmailUrl ? ' ' : '',
        ui.el('button', {
          class: 'btn btn-sm',
          onclick: () => sieveModal(root, me, mb),
          title: 'Forwarding and auto-reply for this address'
        }, (sieveData.rules[mb.username]
          && (sieveData.rules[mb.username].forward.enabled || sieveData.rules[mb.username].autoReply.enabled))
          ? '✨ Rules •' : '✨ Rules'), ' ',
        ui.el('button', { class: 'btn btn-sm', onclick: () => mailboxModal(root, me, mb, sites) }, '🔑 Password'), ' ',
        copyButton(mb.username),
        ' ',
        ui.el('button', {
          class: 'btn btn-sm btn-danger', onclick: async () => {
            if (!(await ui.confirmBox(`Delete mailbox ${mb.username}? Its emails will be removed permanently.`, { okText: 'Delete mailbox' }))) return;
            try { await api.del(`/mail/mailboxes/${mb.id}`); ui.toast(`${mb.username} deleted`); load(root, me); }
            catch (e) { ui.toast(e.message, true); }
          }
        }, '🗑')
      )));
    return ui.el('div', { class: 'table-wrap' },
      ui.el('table', {},
        ui.el('thead', {}, ui.el('tr', {},
          ui.el('th', {}, 'Address'), ui.el('th', {}, 'Size'), ui.el('th', {}, 'Created'), ui.el('th', {}, 'Actions'))),
        ui.el('tbody', {}, ...rows)));
  }

  /** Copy an address to the clipboard. */
  function copyButton(text) {
    const b = ui.el('button', { class: 'btn btn-sm', title: `Copy ${text}` }, '📋');
    b.onclick = async () => {
      try {
        await navigator.clipboard.writeText(text);
        ui.toast(`${text} copied`);
      } catch {
        // Clipboard access needs a secure context; a plain HTTP panel does
        // not have one, so fall back to selecting the text.
        const ta = ui.el('textarea', { style: 'position:fixed;left:-9999px' });
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        try { document.execCommand('copy'); ui.toast(`${text} copied`); }
        catch { ui.toast('Could not copy - select it manually', true); }
        ta.remove();
      }
    };
    return b;
  }

  /* -------------------------------------------------- sieve modal --- */
  /* Forwarding and auto-reply for one address. The state comes fresh from
   * the API (another tab may have saved since the page loaded); the script
   * itself is regenerated server-side from exactly these fields. */
  async function sieveModal(root, me, mb) {
    const body = ui.el('div', {}, ui.el('p', { class: 'text-dim', style: 'font-size:13px' }, 'Loading…'));
    const m = ui.modal({ title: `Rules for ${mb.username}`, body });
    let data;
    try {
      data = await api.get('/mail/sieve');
    } catch (e) {
      body.textContent = '';
      body.appendChild(ui.el('p', {}, e.message));
      return;
    }
    const cur = data.rules[mb.username] || {
      forward: { enabled: false, to: [], mode: 'keep' },
      autoReply: { enabled: false, subject: '', message: '' }
    };
    body.textContent = '';

    if (!data.package || !data.conf) {
      body.appendChild(ui.el('div', { class: 'banner', style: 'margin-bottom:10px' },
        data.package
          ? 'Sieve is installed but not wired up yet - the first save configures it.'
          : 'Sieve support is not installed on this server yet - the first save installs it (one apt run).'));
    }

    const fwOn = ui.el('input', { type: 'checkbox' });
    fwOn.checked = cur.forward.enabled;
    const fwTo = ui.el('textarea', {
      rows: '3', placeholder: 'one address per line, e.g. backup@example.com',
      style: 'width:100%;font-family:monospace;font-size:12.5px'
    });
    fwTo.value = (cur.forward.to || []).join('\n');
    const fwMode = ui.el('select', {},
      ui.el('option', { value: 'keep' }, 'Keep a copy in this mailbox'),
      ui.el('option', { value: 'move' }, 'Move - no local copy'));
    fwMode.value = cur.forward.mode === 'move' ? 'move' : 'keep';
    body.appendChild(ui.el('div', { class: 'card', style: 'margin-bottom:10px' },
      ui.el('label', {}, fwOn, ' Forward every message received here'),
      ui.el('div', { style: 'margin-top:6px' }, fwTo),
      ui.el('label', { style: 'margin-top:6px;display:block' }, 'Then: ', fwMode)));

    const arOn = ui.el('input', { type: 'checkbox' });
    arOn.checked = cur.autoReply.enabled;
    const arSub = ui.el('input', { type: 'text', placeholder: 'Out of office', style: 'width:100%' });
    arSub.value = cur.autoReply.subject || '';
    const arMsg = ui.el('textarea', {
      rows: '4', placeholder: 'I am away until Monday and will reply then…',
      style: 'width:100%;font-size:12.5px'
    });
    arMsg.value = cur.autoReply.message || '';
    body.appendChild(ui.el('div', { class: 'card', style: 'margin-bottom:10px' },
      ui.el('label', {}, arOn, ' Auto-reply (vacation)'),
      ui.el('label', {}, 'Subject', arSub),
      ui.el('label', {}, 'Message', arMsg),
      ui.el('p', { class: 'text-dim', style: 'margin:6px 0 0;font-size:12px' },
        'At most one reply per sender per day - never to mailing lists, machines or mail marked spam.')));

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const save = ui.el('button', { class: 'btn btn-primary' }, 'Save rules');
    actions.append(cancel, save);
    body.appendChild(actions);
    cancel.onclick = m.close;
    save.onclick = async () => {
      const settings = {
        forward: { enabled: fwOn.checked, to: fwTo.value.split(/\n+/), mode: fwMode.value },
        autoReply: { enabled: arOn.checked, subject: arSub.value, message: arMsg.value }
      };
      save.disabled = true;
      try {
        const r = await api.post('/mail/sieve', { username: mb.username, settings });
        if (r.error) throw new Error(r.error);
        m.close();
        ui.toast(`Rules saved for ${mb.username}`);
        load(root, me);
      } catch (e) { ui.toast(e.message, true); save.disabled = false; }
    };
  }

  /* Per-domain catch-all: mail for addresses that do not exist lands in a
   * chosen mailbox instead of bouncing. The two queries behind it are
   * written by ensureSieve; this only flips the row they read. */
  function catchallModal(root, me, domain, list, sieveData) {
    const body = ui.el('div', {});
    const sel = ui.el('select', { style: 'width:100%' },
      ui.el('option', { value: '' }, 'Off - unknown addresses are rejected as usual'),
      ...list.map((mb) => ui.el('option', { value: mb.username }, mb.username)));
    const current = sieveData.catchalls[domain] || '';
    sel.value = list.some((mb) => mb.username === current) ? current : '';
    body.appendChild(ui.el('label', {}, `Deliver unknown addresses on ${domain} to:`, sel));
    body.appendChild(ui.el('p', { class: 'text-dim', style: 'font-size:12.5px' },
      'With a catch-all on, mail to any address of this domain that is not a real mailbox is accepted ' +
      'and delivered here instead of bounced. Only turn it on if you really want everything - ' +
      'typo addresses and spam included.'));

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const save = ui.el('button', { class: 'btn btn-primary' }, 'Save');
    actions.append(cancel, save);
    body.appendChild(actions);
    const m = ui.modal({ title: `Catch-all for ${domain}`, body });
    cancel.onclick = m.close;
    save.onclick = async () => {
      save.disabled = true;
      try {
        const r = await api.post('/mail/sieve/catchall', { domain, target: sel.value || null });
        if (r.error) throw new Error(r.error);
        m.close();
        ui.toast(sel.value ? `Catch-all for ${domain} → ${sel.value}` : `Catch-all off for ${domain}`);
        load(root, me);
      } catch (e) { ui.toast(e.message, true); save.disabled = false; }
    };
  }

  /* -------------------------------------------------- mailbox modal -- */
  function mailboxModal(root, me, existing, sites, preferred) {
    const body = ui.el('div', {});
    const localIn = ui.el('input', { type: 'text', id: 'mb-local' });
    const domainIn = ui.el('input', { type: 'text', id: 'mb-domain', list: 'mb-domains' });
    const pwIn = ui.el('input', { type: 'text', id: 'mb-pw', value: genPw() });

    /* How much mail this address may hold. GB is the default unit on
     * purpose: a distracted "5" should mean five gigabytes rather than a
     * 5 MB mailbox that starts bouncing mail the same afternoon. Blank
     * means no limit. */
    const sizeIn = ui.el('input', { type: 'number', id: 'mb-size', min: '0', step: 'any', placeholder: 'Unlimited' });
    const unitIn = ui.el('select', { id: 'mb-unit' },
      ui.el('option', { value: 'GB' }, 'GB'),
      ui.el('option', { value: 'MB' }, 'MB'));

    if (existing) {
      localIn.value = existing.username.split('@')[0];
      domainIn.value = existing.domain;
      localIn.disabled = true;
      domainIn.disabled = true;
    } else if (preferred) {
      domainIn.value = preferred;
    } else if (sites.length === 1) {
      domainIn.value = sites[0].domain;
    }

    body.appendChild(ui.el('label', {}, 'Local part (before @)', localIn));
    body.appendChild(ui.el('label', {}, 'Domain', domainIn, domainDatalist('mb-domains', sites)));
    body.appendChild(ui.el('label', {}, 'Password', pwIn));
    /* Only when creating: the dialog for an existing address exists to
     * change its password, and it must not quietly clear the size. */
    if (!existing) {
      body.appendChild(ui.el('label', {}, 'Mailbox size',
        ui.el('div', { style: 'display:flex; gap:8px; align-items:center' }, sizeIn, unitIn)));
      body.appendChild(ui.el('p', { class: 'text-dim' },
        'Caps how much mail this address can hold - delivery is refused once it is full, so the box '
        + 'cannot fill the disk. The same size is the account\'s storage allotment in webmail. '
        + 'Leave blank for no limit.'));
    }
    body.appendChild(ui.el('p', { class: 'text-dim' },
      existing
        ? 'The address is kept; only the password changes. Mailbox owners can also change it themselves in webmail (Settings → Password).'
        : 'Log in at webmail with the full address (user@domain). The password is shown here only - save it. It can be changed later from webmail (Settings → Password).'));

    const actions = ui.el('div', { class: 'modal-actions' });
    const cancel = ui.el('button', { class: 'btn' }, 'Cancel');
    const ok = ui.el('button', { class: 'btn btn-primary' }, existing ? 'Set password' : 'Create mailbox');
    actions.append(cancel, ok);
    body.appendChild(actions);
    const m = ui.modal({ title: existing ? `Password for ${existing.username}` : 'Create mailbox', body });
    cancel.onclick = m.close;

    ok.onclick = async () => {
      if (pwIn.value.length < 8) return ui.toast('Password must be at least 8 characters', true);

      /* Read the size only when creating - see above. Converted to bytes
       * here so the API and the webmail never have to guess a unit. */
      let quotaBytes = null;
      if (!existing) {
        const raw = String(sizeIn.value || '').trim();
        if (raw !== '') {
          const n = Number(raw);
          if (!Number.isFinite(n) || n <= 0) {
            return ui.toast('Enter a mailbox size, or leave it blank for no limit', true);
          }
          quotaBytes = Math.round(n * (unitIn.value === 'GB' ? 1024 ** 3 : 1024 ** 2));
          if (quotaBytes < 1024 ** 2) return ui.toast('Mailbox size must be at least 1 MB', true);
          if (quotaBytes > 1024 ** 4) return ui.toast('Mailbox size must be at most 1 TB', true);
        }
      }

      ok.disabled = true;
      try {
        const payload = { local: localIn.value, domain: domainIn.value, password: pwIn.value };
        /* Sent only when creating: a password reset must leave the size the
         * address already has alone. */
        if (!existing) payload.quotaBytes = quotaBytes;
        const r = await api.post('/mail/mailboxes', payload);
        m.close();
        const size = quotaBytes ? `, ${sizeLabel(quotaBytes)}` : '';
        /* `webmail: false` means the webmail was unreachable or not
         * configured - the address is still good and the account is made
         * on that person's first sign-in, so say so rather than fail. */
        ui.toast(r.webmail === false
          ? `${r.address} saved${size} - webmail account will be made on first sign-in`
          : `${r.address} saved${size} - webmail account ready`);
        load(root, me);
      } catch (e) {
        ui.toast(e.message, true);
        ok.disabled = false;
      }
    };
  }

  /* -------------------------------------------------- DNS records ----- */
  function dnsCard(root, me, sites, status) {
    const card = ui.el('div', { class: 'card', style: 'margin-top:18px' },
      ui.el('h3', {}, 'DNS records for mail (MX · SPF · DKIM · DMARC)'));
    root.appendChild(card);

    const input = ui.el('input', { type: 'text', id: 'mail-rec-domain', list: 'rec-domains', placeholder: 'example.com' });
    const showBtn = ui.el('button', { class: 'btn btn-primary' }, 'Show records');
    card.appendChild(ui.el('div', { class: 'toolbar', style: 'margin-bottom:0' },
      input, domainDatalist('rec-domains', sites), ' ',
      showBtn));
    if (recordsView) input.value = recordsView.domain;

    showBtn.onclick = async () => {
      const domain = input.value.trim().toLowerCase();
      if (!domain) return ui.toast('Enter a domain', true);
      showBtn.disabled = true;
      try {
        recordsView = { domain, data: await api.get(`/mail/records/${encodeURIComponent(domain)}`) };
        load(root, me);
      } catch (e) {
        ui.toast(e.message, true);
        showBtn.disabled = false;
      }
    };

    if (!recordsView) {
      card.appendChild(ui.el('p', { class: 'text-dim' },
        'Enter a domain to see the records required to send and receive mail here. '
        + 'If the panel hosts its zone, they can be added in one click.'));
      return;
    }

    const { domain, data } = recordsView;

    if (!data.dkimReady) {
      card.appendChild(ui.el('div', { class: 'banner' },
        `No DKIM signing key for ${domain} yet. `,
        ui.el('button', {
          class: 'btn btn-primary', style: 'margin-left:8px',
          onclick: async (ev) => {
            ev.target.disabled = true;
            try {
              await api.post(`/mail/dkim/${encodeURIComponent(domain)}`);
              ui.toast('DKIM key generated');
              recordsView = { domain, data: await api.get(`/mail/records/${encodeURIComponent(domain)}`) };
              load(root, me);
            } catch (e) { ui.toast(e.message, true); ev.target.disabled = false; }
          }
        }, '🔑 Generate DKIM key')));
    }

    const rows = data.records.map((r) => ui.el('tr', {},
      ui.el('td', {}, ui.badge(r.type, r.type === 'MX' ? 'yellow' : 'green')),
      ui.el('td', { class: 'mono', style: 'white-space:normal;word-break:break-all' }, r.name),
      ui.el('td', { class: 'mono', style: 'white-space:normal;word-break:break-all' },
        r.type === 'MX' ? `${r.priority || 10} ` : '', r.value),
      ui.el('td', { class: 'text-dim', style: 'white-space:normal' }, r.note || '')));
    card.appendChild(ui.el('div', { class: 'table-wrap' },
      ui.el('table', {},
        ui.el('thead', {}, ui.el('tr', {},
          ui.el('th', {}, 'Type'), ui.el('th', {}, 'Name'),
          ui.el('th', {}, 'Value'), ui.el('th', {}, 'Meaning'))),
        ui.el('tbody', {}, ...rows))));

    if (data.zoneInPanel) {
      card.appendChild(ui.el('div', { class: 'toolbar', style: 'margin-top:12px' },
        ui.el('button', {
          class: 'btn btn-primary',
          onclick: async (ev) => {
            ev.target.disabled = true;
            try {
              const r = await api.post(`/mail/records/${encodeURIComponent(domain)}/add`);
              ui.toast(`${r.added.length} record(s) added, ${r.skipped.length} skipped${r.dkimNote ? ` (${r.dkimNote})` : ''}`);
              recordsView = { domain, data: await api.get(`/mail/records/${encodeURIComponent(domain)}`) };
              load(root, me);
            } catch (e) { ui.toast(e.message, true); ev.target.disabled = false; }
          }
        }, '＋ Add all to panel zone'),
        ui.el('span', { class: 'text-dim' }, 'Validated by named-checkzone before BIND reloads.')));
    } else {
      card.appendChild(ui.el('p', { class: 'text-dim' },
        `No panel zone for ${domain} - copy these records to your DNS provider.`));
    }
  }

  return {
    /* A fresh visit starts on Mailboxes and forgets any DNS lookup; a tab
     * switch inside the page calls load() directly and keeps both. */
    render: (root, me) => { recordsView = null; activeTab = 'mailboxes'; return load(root, me); },
    destroy: () => { recordsView = null; activeTab = 'mailboxes'; readinessCache.clear(); }
  };
})();
