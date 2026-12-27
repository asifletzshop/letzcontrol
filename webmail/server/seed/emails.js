// Rich demo emails for the primary demo account (Alex Morgan).

const FONT = `Inter, -apple-system, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif`;

const ALEX = { name: 'Alex Morgan', email: 'alex@letzmail.dev' };
const MAYA = { name: 'Maya Chen', email: 'maya@letzmail.dev' };
const DANIEL = { name: 'Daniel Okafor', email: 'daniel@letzmail.dev' };
const PRIYA = { name: 'Priya Nair', email: 'priya@letzmail.dev' };

function wrap(content, footer = 'You are receiving this email because you have a LetzMail account.') {
  return `<div style="margin:0;padding:24px 12px;background:#f3f2ee;font-family:${FONT};color:#1f2937">
  <div style="max-width:620px;margin:0 auto;background:#ffffff;border:1px solid #e7e5df;border-radius:20px;overflow:hidden">
    <div style="padding:28px 34px 32px">${content}</div>
  </div>
  <p style="max-width:600px;margin:14px auto 0;font-size:11px;line-height:1.6;color:#8a92a3;text-align:center">${footer}</p>
</div>`;
}

function chip(label = 'letz', color = '#3454f5') {
  return `<div style="margin:0 0 26px"><span style="display:inline-block;background:${color};color:#ffffff;font-weight:800;font-size:15px;letter-spacing:-.01em;padding:7px 12px;border-radius:10px">${label}</span></div>`;
}

function wordmark(name, color) {
  return `<div style="margin:0 0 26px;font-weight:800;font-size:20px;letter-spacing:-.02em;color:${color}">${name}</div>`;
}

function internalHeader(name, role) {
  return `<div style="margin:0 0 24px;padding-bottom:18px;border-bottom:1px solid #eef0f4">
    <div style="font-weight:800;font-size:17px;letter-spacing:-.01em;color:#101a3f">${name}</div>
    <div style="margin-top:3px;font-size:12.5px;color:#7b8496">${role} · LetzMail</div>
  </div>`;
}

function h1(text) {
  return `<h1 style="margin:0 0 14px;font-size:26px;line-height:1.25;letter-spacing:-.025em;color:#101a3f">${text}</h1>`;
}

function h2(text) {
  return `<h2 style="margin:24px 0 10px;font-size:17px;line-height:1.35;letter-spacing:-.01em;color:#101a3f">${text}</h2>`;
}

function p(text) {
  return `<p style="margin:0 0 15px;font-size:15px;line-height:1.65;color:#3a4558">${text}</p>`;
}

function ul(items) {
  return `<ul style="margin:0 0 16px;padding-left:20px;font-size:15px;line-height:1.7;color:#3a4558">${items
    .map((item) => `<li style="margin:0 0 6px">${item}</li>`)
    .join('')}</ul>`;
}

function card(inner, extra = '') {
  return `<div style="margin:0 0 18px;padding:18px 20px;background:#f6f7fb;border-radius:14px;${extra}">${inner}</div>`;
}

function btn(label, href, color = '#3454f5') {
  return `<div style="margin:6px 0 20px"><a href="${href}" style="display:inline-block;background:${color};color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 20px;border-radius:10px">${label}</a></div>`;
}

function row(label, value) {
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse"><tr><td style="padding:7px 0;font-size:13px;color:#6b7688;width:42%">${label}</td><td style="padding:7px 0;font-size:14px;font-weight:600;color:#101a3f">${value}</td></tr></table>`;
}

export function buildEmailDefinitions({ now, pdfs, media }) {
  const ago = (days = 0, hours = 0, minutes = 0) =>
    new Date(now.getTime() - ((days * 24 + hours) * 60 + minutes) * 60000).toISOString();
  const { monthName, prevMonthName, year, prevMonth } = pdfs;
  const fmt = (d) => new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  const dueDate = fmt(new Date(now.getTime() + 14 * 86400000));

  const emails = [];

  // -------------------------------------------------------------------------
  // Inbox
  // -------------------------------------------------------------------------

  emails.push({
    folder: 'inbox',
    from: MAYA,
    to: [ALEX],
    subject: 'Design review: LetzMail Mobile 2.4',
    isRead: 0,
    isStarred: 1,
    createdAt: ago(0, 0, 25),
    html: wrap(
      `${internalHeader('Maya Chen', 'Product Designer')}
      ${h1('Design review: LetzMail Mobile 2.4')}
      ${p('Hi Alex,')}
      ${p("I've finished a pass on the mobile flows for 2.4 and would love your eyes before Thursday's session. The big change: the composer now opens as a full-screen sheet, and attachment chips carry both <strong>Save to Drive</strong> and preview.")}
      ${card(`<div style="font-size:13px;font-weight:700;color:#101a3f;margin-bottom:8px">What changed</div>
        <ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.7;color:#3a4558">
          <li>Full-screen composer keeps To / Cc / Bcc on one compact line.</li>
          <li>Attachment chip gets a Save to Drive cloud icon.</li>
          <li>Drive picker remembers the last folder you opened.</li>
          <li>Trash action now reads <em>Move to Trash</em> vs <em>Delete forever</em>.</li>
        </ul>`)}
      ${p("Three questions I'd love your take on:")}
      ${ul([
        'Should the Drive picker open on <strong>Recent</strong> or on the last folder?',
        'Is a 44px tap target enough for the star on smaller phones?',
        'Do we show a storage warning inline before upload, or only if it fails?',
      ])}
      ${p("If you can reply by tomorrow afternoon, I'll fold your notes into the prototype before we meet.")}
      ${p("Thanks!<br>Maya")}`,
      'Internal message · LetzMail'
    ),
  });

  emails.push({
    folder: 'inbox',
    from: { name: 'Kite Analytics', email: 'billing@kiteanalytics.io' },
    to: [ALEX],
    subject: `Your ${monthName} invoice is ready`,
    isRead: 0,
    isStarred: 0,
    createdAt: ago(0, 2, 5),
    attachments: [{ name: 'Invoice-1088.pdf', mime: 'application/pdf', buffer: pdfs.kiteInvoice1088.buffer }],
    html: wrap(
      `${wordmark('Kite Analytics', '#0f766e')}
      ${h1(`Your ${monthName} invoice is ready`)}
      ${p('Hi Alex,')}
      ${p(`Your monthly invoice for the Kite Team plan is attached to this email. Everything is in order — no action is needed if you pay by card on file.`)}
      ${card(`
        ${row('Invoice number', '#1088')}
        ${row('Billing period', `${monthName} ${year}`)}
        ${row('Amount', '$48.00 USD')}
        ${row('Due date', dueDate)}
      `)}
      ${btn('View billing portal', 'https://example.com/kite/billing', '#0f766e')}
      ${p('The Team plan renews automatically each month. You can update seats, download receipts, or change your payment method at any time from the billing portal.')}
      ${p('Thanks for building with us,<br>The Kite team')}`,
      'Kite Analytics · 18 Harbour Street, Suite 400, Portland, OR 97205 · You are receiving this because you have an active Kite Team subscription.'
    ),
  });

  emails.push({
    folder: 'inbox',
    from: { name: 'Orbit Travel', email: 'hello@orbittravel.co' },
    to: [ALEX],
    subject: 'Your Lisbon trip is confirmed ✈️',
    isRead: 0,
    isStarred: 1,
    createdAt: ago(0, 5, 20),
    attachments: [{ name: 'Lisbon itinerary.pdf', mime: 'application/pdf', buffer: pdfs.lisbonItinerary.buffer }],
    html: wrap(
      `${wordmark('Orbit Travel', '#c2410c')}
      ${h1('Your Lisbon trip is confirmed ✈️')}
      ${p("Olá Alex, you're going to Lisbon! We've locked in your flights, your room at Casa do Lume, and a table with a view for Friday night.")}
      ${card(`
        ${row('Trip reference', 'ORB-48291')}
        ${row('When', '3 nights · Friday to Monday')}
        ${row('Stay', 'Casa do Lume · Rua da Bica 28')}
        ${row('Traveller', 'Alex Morgan')}
      `)}
      ${p('Your full day-by-day itinerary is attached as a PDF. A few things we are most excited about:')}
      ${ul([
        'Sunset at Miradouro da Senhora da Graça with the whole city below you.',
        'A slow morning in Belém, ideally with a warm pastel de nata in hand.',
        'Fado in Alfama — doors open at 20:00, and your table is under Morgan.',
      ])}
      ${btn('Open trip in Orbit', 'https://example.com/orbit/trips/ORB-48291')}
      ${p('Need to change anything? Just reply to this email and a real human will help within a few hours.')}
      ${p('Boas viagens,<br>The Orbit Travel team')}`,
      'Orbit Travel · hello@orbittravel.co · You received this email because you booked a trip with us.'
    ),
  });

  emails.push({
    folder: 'inbox',
    from: MAYA,
    to: [ALEX],
    subject: 'Tiny copy question on the empty states',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(0, 7, 10),
    html: wrap(
      `${internalHeader('Maya Chen', 'Product Designer')}
      ${p('Alex — quick one before I finalise the Trash empty state.')}
      ${p('Which reads better to you?')}
      ${card(`<div style="font-size:15px;font-weight:700;color:#101a3f;margin-bottom:10px">A · Plain and clear</div>
        <div style="font-size:14px;line-height:1.6;color:#4b566a">"Trash is empty. Items you delete will show up here for 30 days."</div>
        <div style="height:14px;border-top:1px solid #e4e7f0;margin:14px 0"></div>
        <div style="font-size:15px;font-weight:700;color:#101a3f;margin-bottom:10px">B · A little warmer</div>
        <div style="font-size:14px;line-height:1.6;color:#4b566a">"Nothing in Trash. When you delete something, it'll wait here until you empty it."</div>`)}
      ${p('I lean toward A because it sets the expiry expectation, but I like the tone of B. Happy to go with your gut — no rush before Monday.')}
      ${p('Maya')}`,
      'Internal message · LetzMail'
    ),
  });

  emails.push({
    folder: 'inbox',
    from: { name: 'LetzMail ID', email: 'security@letzmail.dev' },
    to: [ALEX],
    subject: 'New sign-in to your LetzMail account',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(1, 3, 15),
    html: wrap(
      `${chip('letz', '#101a3f')}
      ${h1('New sign-in to your LetzMail account')}
      ${p('Hi Alex, we noticed a new sign-in to <strong>alex@letzmail.dev</strong>.')}
      ${card(`
        ${row('Device', 'Chrome on Linux')}
        ${row('Approximate location', 'Lisbon, Portugal')}
        ${row('When', `${fmt(new Date(now.getTime() - 27 * 3600000))} at ${new Date(now.getTime() - 27 * 3600000).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`)}
      `)}
      ${p('If this was you, no action is needed. If you don\'t recognise this activity, change your password right away and review your active sessions.')}
      ${btn('Review active sessions', 'https://example.com/letz/security/sessions', '#101a3f')}
      ${p('For your security, we will never ask for your password by email.')}
      ${p('— The LetzMail ID team')}`,
      'LetzMail ID · Security notification for alex@letzmail.dev'
    ),
  });

  emails.push({
    folder: 'inbox',
    from: DANIEL,
    to: [ALEX],
    cc: [MAYA, PRIYA],
    subject: 'Q4 roadmap planning — notes & next steps',
    isRead: 0,
    isStarred: 0,
    createdAt: ago(1, 5, 30),
    attachments: [{ name: 'Q4 planning notes.pdf', mime: 'application/pdf', buffer: pdfs.q4PlanningNotes.buffer }],
    html: wrap(
      `${internalHeader('Daniel Okafor', 'Product Manager')}
      ${h1('Q4 roadmap planning — notes & next steps')}
      ${p('Hey Alex,')}
      ${p('Thanks for a sharp session yesterday. The cleaned-up notes are attached — here is the short version so we are all pointing at the same things.')}
      ${card(`<div style="font-size:13px;font-weight:700;color:#101a3f;margin-bottom:8px">What we decided</div>
        <ul style="margin:0;padding-left:18px;font-size:14px;line-height:1.75;color:#3a4558">
          <li><strong>Save to Drive</strong> becomes a first-class action on every attachment chip.</li>
          <li>A dedicated <strong>Shared</strong> view lands in the Drive sidebar.</li>
          <li>Global search ships before smart views — it unlocks everything else.</li>
          <li>Free plan stays at <strong>15 GB</strong> until we have retention data.</li>
        </ul>`)}
      ${p('Owners for this round:')}
      ${ul([
        '<strong>Maya</strong> — attachment chip design system, by the 8th.',
        '<strong>Alex</strong> — Mail ↔ Drive bridge prototype, by the 12th.',
        '<strong>Daniel</strong> — shared link polish and empty states, by the 15th.',
        '<strong>Priya</strong> — launch note, demo script, and screenshots, by the 19th.',
      ])}
      ${p('Bring one question you want the group to answer to Thursday\'s check-in. Prototypes over slides, please.')}
      ${p('Talk soon,<br>Daniel')}`,
      'Internal message · LetzMail'
    ),
  });

  emails.push({
    folder: 'inbox',
    from: PRIYA,
    to: [ALEX, MAYA, DANIEL],
    subject: 'Friday team lunch — vote for a spot',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(2, 1, 45),
    html: wrap(
      `${internalHeader('Priya Nair', 'Operations')}
      ${h1('Friday team lunch — vote for a spot')}
      ${p('Hi team, it is my turn to pick, and I am told democracy is important. Choose wisely:')}
      ${card(`<div style="font-size:14px;line-height:1.75;color:#3a4558">
        <strong style="color:#101a3f">1 · Green Table</strong> — big salads, sunny patio, quick service<br>
        <strong style="color:#101a3f">2 · Casa Nori</strong> — hand rolls, excellent miso, tiny tables<br>
        <strong style="color:#101a3f">3 · The Baker's Arms</strong> — pies, obviously, and a fireplace
      </div>`)}
      ${p("Reply with a 1, 2, or 3 by Wednesday noon and I'll book for 12:30. Dietary notes welcome.")}
      ${p('Priya')}`,
      'Internal message · LetzMail'
    ),
  });

  emails.push({
    folder: 'inbox',
    from: { name: 'Northwind Coffee', email: 'orders@northwind.coffee' },
    to: [ALEX],
    subject: 'Your order has shipped ☕',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(3, 2, 10),
    html: wrap(
      `${wordmark('Northwind Coffee', '#6b4a2f')}
      ${h1('Good news — your coffee is on its way')}
      ${p('Hi Alex, your beans were roasted this morning, packed while they were still warm, and handed to our courier an hour ago.')}
      ${card(`
        ${row('Order', '#NW-88214')}
        ${row('Ethiopia Guji · whole bean', '× 2')}
        ${row('House Espresso Blend', '× 1')}
        ${row('Estimated delivery', '2–3 business days')}
      `)}
      ${btn('Track your parcel', 'https://example.com/northwind/track/NW-88214', '#6b4a2f')}
      ${p('Brew tip: give the Guji a little longer to bloom — it opens up into peach and jasmine after about 30 seconds.')}
      ${p('Enjoy,<br>Northwind Coffee Roasters')}`,
      'Northwind Coffee · orders@northwind.coffee · You are receiving this because you placed an order with us.'
    ),
  });

  emails.push({
    folder: 'inbox',
    from: { name: 'Product Craft Weekly', email: 'hello@productcraft.dev' },
    to: [ALEX],
    subject: 'Issue #48 · The quiet power of defaults',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(4, 0, 40),
    html: wrap(
      `${wordmark('Product Craft Weekly', '#b45309')}
      ${h1('The quiet power of defaults')}
      ${p('Happy Thursday! This week we are thinking about the decisions we make once and then never think about again.')}
      ${card(`<div style="font-size:19px;line-height:1.45;font-weight:700;letter-spacing:-.02em;color:#101a3f">"A good default is a decision made once, so your future self can think about something else."</div>
      <div style="margin-top:10px;font-size:12.5px;color:#7b8496">— Issue #48</div>`)}
      ${h2('Three defaults worth stealing')}
      ${ul([
        '<strong>Save next to the message.</strong> An attachment saved from an email should land in one obvious place, not in a downloads folder you have to hunt through later.',
        '<strong>Let empty states teach.</strong> The first thing a new user sees should explain the one action that makes the product useful.',
        '<strong>Put the common action where attention already is.</strong> If people are reading an email, let them save its attachments without leaving the message.',
      ])}
      ${h2('A small exercise')}
      ${p('Open the main screen of your product and count how many decisions a first-time user has to make before anything good happens. If the answer is more than two, pick one and turn it into a sensible default this week.')}
      ${p('That is all for this issue. Hit reply and tell us which default you are rethinking — we read every response.')}
      ${p('Until next week,<br>The Product Craft Weekly team')}`,
      'Product Craft Weekly · Issue #48 · You can unsubscribe at any time.'
    ),
  });

  emails.push({
    folder: 'inbox',
    from: { name: 'Helena Duarte', email: 'helena@lumen.studio' },
    to: [ALEX],
    subject: 'Brand workshop — Thursday at 14:00',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(5, 3, 0),
    html: wrap(
      `${wordmark('Lumen Studio', '#7c3aed')}
      ${h1('See you Thursday at 14:00')}
      ${p('Hi Alex,')}
      ${p('Just a friendly note to confirm our brand workshop. We will bring three visual directions and a pile of good pens. All we need from you is a room, the team, and your honest first reactions.')}
      ${card(`
        ${row('When', 'Thursday · 14:00–14:45')}
        ${row('Where', 'Lumen Studio · 7 Foundry Walk')}
        ${row('Bring', 'One artefact that feels like LetzMail to you')}
      `)}
      ${p('No slides needed. See you then,<br>Helena')}`,
      'Lumen Studio · 7 Foundry Walk, Lisbon · invoices@lumen.studio'
    ),
  });

  // -------------------------------------------------------------------------
  // Sent
  // -------------------------------------------------------------------------

  emails.push({
    folder: 'sent',
    from: ALEX,
    to: [MAYA],
    subject: 'Re: Design review: LetzMail Mobile 2.4',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(0, 0, 12),
    html: wrap(
      `${p('Hi Maya,')}
      ${p('This looks really good — the full-screen composer is absolutely the right call for mobile. Quick answers:')}
      ${ul([
        '<strong>Picker:</strong> open on the last folder, with Recent as a tab at the top. People remember where they put things.',
        '<strong>Tap target:</strong> 44px works, but keep the star away from the row tap area. Accidental archive is the enemy.',
        '<strong>Storage warning:</strong> show it inline before upload if the file will take someone past 90% of their plan. A failed upload after a long wait feels awful.',
      ])}
      ${p('One extra thought: can the attachment chip show the file size when it is over 10 MB? It sets expectations before someone tries to open it on mobile data.')}
      ${p("Let's walk through it together on Thursday.")}
      ${p('Alex')}`,
      'Sent with LetzMail Mail'
    ),
  });

  emails.push({
    folder: 'sent',
    from: ALEX,
    to: [MAYA, DANIEL, PRIYA],
    subject: 'LetzMail Q4 launch — timeline & owners',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(2, 1, 15),
    html: wrap(
      `${h1('LetzMail Q4 launch — timeline & owners')}
      ${p('Hi team,')}
      ${p("Here is the plan we agreed on, in one place. I've kept it deliberately short so we can all carry it around in our heads.")}
      ${card(`<div style="font-size:14px;line-height:1.9;color:#3a4558">
        <strong style="color:#101a3f">8th</strong> — Attachment chips + Save to Drive <span style="color:#7b8496">(Maya)</span><br>
        <strong style="color:#101a3f">12th</strong> — Mail ↔ Drive bridge prototype <span style="color:#7b8496">(Alex)</span><br>
        <strong style="color:#101a3f">15th</strong> — Shared link polish + empty states <span style="color:#7b8496">(Daniel)</span><br>
        <strong style="color:#101a3f">19th</strong> — Launch note, demo script, screenshots <span style="color:#7b8496">(Priya)</span><br>
        <strong style="color:#3454f5">24th</strong> — Launch day 🚀
      </div>`)}
      ${p('The one rule for the next three weeks: if something is slipping, say so early and we will cut scope together. Nobody is expected to quietly absorb a surprise.')}
      ${p('Shout if anything looks off. Otherwise, see you at Thursday check-in.')}
      ${p('Alex')}`,
      'Sent with LetzMail Mail'
    ),
  });

  emails.push({
    folder: 'sent',
    from: ALEX,
    to: [PRIYA],
    cc: [DANIEL],
    subject: 'Offsite headcount + dietary notes',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(6, 4, 20),
    html: wrap(
      `${p('Hi Priya,')}
      ${p('We are eight for the lake house, including two partners joining for Saturday dinner. Dietary notes:')}
      ${card(`<div style="font-size:14px;line-height:1.8;color:#3a4558">
        <strong style="color:#101a3f">Alex</strong> — no shellfish<br>
        <strong style="color:#101a3f">Maya</strong> — vegetarian<br>
        <strong style="color:#101a3f">Daniel</strong> — no pork<br>
        <strong style="color:#101a3f">Priya</strong> — will eat anything with chilli in it<br>
        <strong style="color:#101a3f">Guests</strong> — one gluten-free
      </div>`)}
      ${p("Could you send the train details to everyone on Monday? I'll take care of the firewood and the board games.")}
      ${p('Thanks for organising this — it is going to be a good few days.')}
      ${p('Alex')}`,
      'Sent with LetzMail Mail'
    ),
  });

  // -------------------------------------------------------------------------
  // Drafts
  // -------------------------------------------------------------------------

  emails.push({
    folder: 'drafts',
    from: ALEX,
    to: [PRIYA],
    subject: 'Q1 hiring plan — first pass',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(1, 2, 10),
    html: `${p('Hi Priya,')}
      ${p("Before we lock the Q1 plan, I'd love your read on two roles:")}
      ${ul([
        '<strong>Product designer</strong> — mobile-first, comfortable owning end-to-end flows.',
        '<strong>Lifecycle marketer</strong> — to help teams actually adopt Drive after sign-up.',
      ])}
      ${p('Do you think we can open both by February, or should we sequence them? My instinct is designer first, but I can be talked out of it.')}
      ${p('Alex')}`,
  });

  emails.push({
    folder: 'drafts',
    from: ALEX,
    to: [{ name: 'Jordan Lee', email: 'jordan@northstar.studio' }],
    subject: 'Re: Partnership proposal',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(4, 0, 30),
    html: `${p('Hi Jordan,')}
      ${p("Thanks for sending this over — the shape of it looks interesting. I'm reviewing it with the team this week and will come back with a few questions on the revenue share.")}
      ${p('One thing I noticed straight away: the timeline assumes a launch in March. We are working toward late this quarter, so we would need to compress the first phase by a few weeks.')}
      ${p('Best,<br>Alex')}`,
  });

  // -------------------------------------------------------------------------
  // Archive
  // -------------------------------------------------------------------------

  emails.push({
    folder: 'archive',
    from: { name: 'Kite Analytics', email: 'billing@kiteanalytics.io' },
    to: [ALEX],
    subject: `Your ${prevMonthName} invoice (paid)`,
    isRead: 1,
    isStarred: 0,
    createdAt: ago(32, 2, 0),
    attachments: [{ name: 'Invoice-0921.pdf', mime: 'application/pdf', buffer: pdfs.kiteInvoice0921.buffer }],
    html: wrap(
      `${wordmark('Kite Analytics', '#0f766e')}
      ${h1(`Your ${prevMonthName} invoice was paid`)}
      ${p('Hi Alex, this is a receipt for your records.')}
      ${card(`
        ${row('Invoice number', '#0921')}
        ${row('Billing period', `${prevMonthName} ${prevMonth.getFullYear()}`)}
        ${row('Amount paid', '$48.00 USD')}
        ${row('Status', 'Paid')}
      `)}
      ${p('No action is needed. A PDF copy is attached for your bookkeeping.')}
      ${p('Thanks,<br>Kite Analytics Billing')}`,
      'Kite Analytics · billing@kiteanalytics.io'
    ),
  });

  emails.push({
    folder: 'archive',
    from: { name: 'Helena Duarte', email: 'helena@lumen.studio' },
    to: [ALEX],
    cc: [DANIEL],
    subject: 'Countersigned: LetzMail × Lumen partnership agreement',
    isRead: 1,
    isStarred: 1,
    createdAt: ago(38, 1, 30),
    attachments: [{ name: 'Partnership agreement — Lumen Studio.pdf', mime: 'application/pdf', buffer: pdfs.partnershipAgreement.buffer }],
    html: wrap(
      `${wordmark('Lumen Studio', '#7c3aed')}
      ${h1('Countersigned — partnership agreement')}
      ${p('Hi Alex,')}
      ${p("Helena here. We've countersigned the partnership agreement — the executed copy is attached for your records. We're genuinely excited to get started.")}
      ${card(`
        ${row('Next step', 'Kickoff workshop')}
        ${row('When', 'Thursday at 14:00 · 45 minutes')}
        ${row('Where', 'Lumen Studio · 7 Foundry Walk')}
      `)}
      ${p("We'll bring three early visual directions and a lot of questions about how LetzMail should feel. If you can, bring one artefact that feels like LetzMail to you — a screenshot, a note, even a colour chip.")}
      ${p('Speak soon,<br>Helena')}`,
      'Lumen Studio · 7 Foundry Walk, Lisbon · invoices@lumen.studio'
    ),
  });

  // -------------------------------------------------------------------------
  // Spam
  // -------------------------------------------------------------------------

  emails.push({
    folder: 'spam',
    from: { name: 'Rewards Center', email: 'prizes@reward-center.example' },
    to: [ALEX],
    subject: "You've won a $500 gift card 🎉",
    isRead: 0,
    isStarred: 0,
    createdAt: ago(0, 6, 45),
    html: wrap(
      `<div style="background:linear-gradient(135deg,#f97316,#e11d48);border-radius:14px;padding:24px;color:#ffffff;margin-bottom:20px">
        <div style="font-size:12px;letter-spacing:.14em;font-weight:700;opacity:.85">EXCLUSIVE REWARD NOTICE</div>
        <div style="font-size:28px;font-weight:800;letter-spacing:-.02em;margin-top:8px">You've won a $500 gift card!</div>
      </div>
      ${p('Dear lucky winner,')}
      ${p('Your email address was selected at random to receive a $500 shopping gift card. To release your prize, simply confirm your details within the next 24 hours.')}
      ${btn('CLAIM MY $500 NOW', 'https://example.com/claim-prize', '#e11d48')}
      ${p('Hurry — this offer expires soon and cannot be extended!')}`,
      'Rewards Center · Promotional email · Unsubscribe by replying STOP'
    ),
  });

  emails.push({
    folder: 'spam',
    from: { name: 'Crypto Insider', email: 'alerts@fast-profit.example' },
    to: [ALEX],
    subject: 'Final reminder: exclusive crypto opportunity',
    isRead: 0,
    isStarred: 0,
    createdAt: ago(2, 3, 15),
    html: wrap(
      `${wordmark('Crypto Insider', '#111827')}
      ${h1('Last chance: 12x returns before Friday')}
      ${p('Alex, this is your final reminder to join our private trading circle before the doors close.')}
      ${p('Our members turned $250 into $3,000 in just 14 days using a secret algorithm. Spots are strictly limited.')}
      ${btn('Secure my spot', 'https://example.com/crypto-circle', '#111827')}
      ${p('Do not miss out.')}`,
      'Crypto Insider · alerts@fast-profit.example · Past performance is not a guarantee of future results.'
    ),
  });

  // -------------------------------------------------------------------------
  // Trash
  // -------------------------------------------------------------------------

  emails.push({
    folder: 'trash',
    from: { name: 'Growth Loop Digest', email: 'digest@growthloop.example' },
    to: [ALEX],
    subject: 'Midweek marketing digest: 7 growth loops to copy',
    isRead: 1,
    isStarred: 0,
    createdAt: ago(8, 2, 0),
    html: wrap(
      `${wordmark('Growth Loop Digest', '#2563eb')}
      ${h1('7 growth loops to copy this quarter')}
      ${p('Hi Alex, here are the loops our community could not stop talking about this week.')}
      ${ul([
        'The referral loop that pays both sides in storage space.',
        'A template gallery that ranks for the job to be done.',
        'The "send to a colleague" loop built into every shared link.',
      ])}
      ${p('Read the full breakdown on the blog.')}`,
      'Growth Loop Digest · digest@growthloop.example'
    ),
  });

  return emails;
}
