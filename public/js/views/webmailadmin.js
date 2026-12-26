'use strict';
/* Webmail administration, embedded INSIDE the control panel.
 *
 * The iframe starts at the panel's own handoff endpoint: it answers with a
 *302 carrying a signed one-minute superadmin ticket, the webmail exchanges
 * it for a session (same host, so the cookies ride along) and lands on its
 * /admin - all inside this frame. No new tab, no second password: the
 * webmail's superadmin sections become a page of the control panel.
 */
window.WebmailAdminView = (() => {
  let frame = null;

  function reload() {
    if (frame) {
      /* Re-assigning src replays the whole handoff, which also mints a
       * fresh single-use ticket - the right thing after an expiry. */
      frame.src = frame.src;
    }
  }

  return {
    render(root) {
      root.innerHTML = `
        <div class="webmail-admin">
          <div class="webmail-admin-head">
            <div class="webmail-admin-copy">
              <h2>Webmail administration</h2>
              <p>Overview · People · Shared links · Activity · Workspace · Security - the webmail's superadmin
              sections, served inside this page through the panel's signed handoff. No second password.</p>
            </div>
            <div class="webmail-admin-actions">
              <a class="btn" href="/api/mail/webmail/link?to=admin" target="_blank" rel="noopener">Open in a new tab</a>
              <button class="btn" type="button" id="webmailAdminReload">Reload</button>
            </div>
          </div>
          <iframe class="webmail-admin-frame" src="/api/mail/webmail/link?to=admin&embed=1" title="Webmail administration"></iframe>
        </div>`;
      frame = root.querySelector('.webmail-admin-frame');
      root.querySelector('#webmailAdminReload').addEventListener('click', reload);
    },
    destroy() {
      frame = null;
    },
  };
})();
