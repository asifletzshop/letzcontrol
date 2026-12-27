import PDFDocument from 'pdfkit';

function makePdf(title, draw) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 56, bottom: 56, left: 56, right: 56 },
      bufferPages: true,
      info: { Title: title, Author: 'LetzMail' },
    });
    const chunks = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);
    try {
      draw(doc);
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function money(value) {
  return `$${Number(value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function fmtDate(date) {
  return new Date(date).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
}

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------

function makeInvoicePdf({
  number,
  vendor,
  vendorEmail,
  vendorAddress = '',
  billTo,
  issueDate,
  dueDate,
  items,
  total,
  accent = '#3454f5',
  status = 'AMOUNT DUE',
  note = 'Thank you for your business. Please include the invoice number with your payment.',
}) {
  return makePdf(`Invoice ${number}`, (doc) => {
    const W = doc.page.width;
    const M = 56;

    doc.rect(0, 0, W, 8).fill(accent);

    // Vendor block
    doc.roundedRect(M, 48, 34, 34, 9).fill(accent);
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(19).text(vendor.trim()[0] || 'L', M, 55, {
      width: 34,
      align: 'center',
    });
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(15).text(vendor, M + 46, 49, { width: 220 });
    doc.font('Helvetica').fontSize(9).fillColor('#64748b').text(vendorEmail, M + 46, 70);
    if (vendorAddress) doc.text(vendorAddress, M + 46, 84, { width: 220 });

    // Invoice title
    doc.fillColor('#0f172a').font('Helvetica-Bold').fontSize(30).text('INVOICE', M, 49, {
      width: W - M * 2,
      align: 'right',
    });
    doc.font('Helvetica').fontSize(10).fillColor('#64748b').text(`#${number}`, M, 86, {
      width: W - M * 2,
      align: 'right',
    });

    doc.moveTo(M, 132).lineTo(W - M, 132).lineWidth(1).strokeColor('#e2e8f0').stroke();

    // Bill to
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#94a3b8').text('BILL TO', M, 154, { characterSpacing: 1.2 });
    doc.font('Helvetica-Bold').fontSize(11.5).fillColor('#0f172a').text(billTo.name, M, 170);
    doc.font('Helvetica').fontSize(10).fillColor('#475569').text(billTo.email, M, 186);
    if (billTo.address) doc.text(billTo.address, M, 200, { width: 220, lineGap: 2 });

    // Details
    const dx = 350;
    const rows = [
      ['ISSUED', fmtDate(issueDate)],
      ['DUE', fmtDate(dueDate)],
      ['STATUS', status === 'PAID' ? 'Paid' : 'Open'],
    ];
    rows.forEach(([label, value], i) => {
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#94a3b8').text(label, dx, 154 + i * 18, {
        width: 70,
        characterSpacing: 1,
      });
      doc.font('Helvetica').fontSize(10).fillColor('#334155').text(value, dx + 82, 153 + i * 18, {
        width: W - M - dx - 82,
        align: 'right',
      });
    });

    // Table
    const tableTop = 268;
    doc.roundedRect(M, tableTop, W - M * 2, 28, 6).fill('#f1f5f9');
    doc.font('Helvetica-Bold').fontSize(8).fillColor('#64748b');
    doc.text('DESCRIPTION', M + 14, tableTop + 10);
    doc.text('QTY', 348, tableTop + 10, { width: 46, align: 'right' });
    doc.text('RATE', 404, tableTop + 10, { width: 70, align: 'right' });
    doc.text('AMOUNT', 484, tableTop + 10, { width: W - M - 484 - 14, align: 'right' });

    let y = tableTop + 44;
    items.forEach((item) => {
      doc.font('Helvetica-Bold').fontSize(10.2).fillColor('#1e293b').text(item.description, M + 14, y, { width: 270 });
      let descBottom = doc.y;
      if (item.detail) {
        doc.font('Helvetica').fontSize(8.8).fillColor('#64748b').text(item.detail, M + 14, descBottom + 2, { width: 270 });
        descBottom = doc.y;
      }
      doc.font('Helvetica').fontSize(10.2).fillColor('#334155');
      doc.text(String(item.qty), 348, y, { width: 46, align: 'right' });
      doc.text(money(item.rate), 404, y, { width: 70, align: 'right' });
      doc.text(money(item.amount), 484, y, { width: W - M - 484 - 14, align: 'right' });
      y = Math.max(descBottom, y + 16) + 18;
      doc.moveTo(M + 14, y - 10).lineTo(W - M - 14, y - 10).lineWidth(0.6).strokeColor('#eef2f7').stroke();
    });

    // Total box
    const boxY = y + 14;
    const boxX = 348;
    doc.roundedRect(boxX, boxY, W - M - boxX, 66, 10).fill(accent);
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(8.5).text(status, boxX + 16, boxY + 14, {
      characterSpacing: 1.2,
    });
    doc.font('Helvetica-Bold').fontSize(22).text(money(total), boxX + 16, boxY + 29, {
      width: W - M - boxX - 32,
      align: 'right',
    });

    doc.font('Helvetica').fontSize(9.5).fillColor('#64748b').text(note, M, boxY + 4, { width: 250, lineGap: 3.5 });

    doc.moveTo(M, 772).lineTo(W - M, 772).lineWidth(0.8).strokeColor('#e2e8f0').stroke();
    doc.font('Helvetica').fontSize(8.5).fillColor('#94a3b8').text(`${vendor}  ·  Billing questions? ${vendorEmail}`, M, 784, {
      width: W - M * 2,
      align: 'center',
    });
  });
}

// ---------------------------------------------------------------------------
// Generic designed guide / report
// ---------------------------------------------------------------------------

function makeGuidePdf({
  eyebrow,
  title,
  subtitle = '',
  accent = '#3454f5',
  cover = '#0f172a',
  palette = null,
  sections = [],
  footer = 'letz',
}) {
  return makePdf(title, (doc) => {
    const W = doc.page.width;
    const H = doc.page.height;
    const M = 56;

    function pageHeader() {
      doc.rect(0, 0, W, 8).fill(accent);
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#94a3b8').text('LETZ', M, 36, { characterSpacing: 2 });
      doc.font('Helvetica').fontSize(8).fillColor('#94a3b8').text(title, M, 36, { width: W - M * 2, align: 'right' });
      doc.moveTo(M, 52).lineTo(W - M, 52).lineWidth(0.7).strokeColor('#e2e8f0').stroke();
    }

    // Cover band
    doc.rect(0, 0, W, 214).fill(cover);
    doc.save();
    doc.opacity(0.1);
    doc.circle(W - 30, 20, 130).fill('#ffffff');
    doc.circle(W - 120, 20, 64).fill(accent);
    doc.restore();
    doc.roundedRect(M, 44, 38, 38, 11).fill(accent);
    doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(21).text('L', M, 52, { width: 38, align: 'center' });
    doc.font('Helvetica-Bold').fontSize(10).fillColor('#ffffff').text('LETZ', M + 48, 58, { characterSpacing: 2 });

    doc.font('Helvetica-Bold').fontSize(8.5).fillColor(accent).text(String(eyebrow || '').toUpperCase(), M, 112, {
      characterSpacing: 1.5,
      width: W - M * 2 - 80,
    });
    doc.font('Helvetica-Bold').fontSize(27).fillColor('#ffffff').text(title, M, 132, { width: W - M * 2 - 70 });

    let y = 244;

    if (palette && palette.length > 0) {
      const gap = 12;
      const cardW = (W - M * 2 - gap * (palette.length - 1)) / palette.length;
      palette.forEach((color, i) => {
        const x = M + i * (cardW + gap);
        doc.roundedRect(x, y, cardW, 76, 10).fill(color.hex);
        doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#0f172a').text(color.name, x, y + 86, { width: cardW });
        doc.font('Helvetica').fontSize(8).fillColor('#64748b').text(color.hex.toUpperCase(), x, y + 99, { width: cardW });
      });
      y += 134;
    }

    if (subtitle) {
      doc.font('Helvetica').fontSize(11.5).fillColor('#475569').text(subtitle, M, y, {
        width: W - M * 2,
        lineGap: 4,
      });
      y = doc.y + 20;
    }

    function ensure(space) {
      if (y + space > H - 72) {
        doc.addPage();
        pageHeader();
        y = 78;
      }
    }

    sections.forEach((section, index) => {
      ensure(72);
      if (index > 0) {
        doc.moveTo(M, y - 12).lineTo(W - M, y - 12).lineWidth(0.6).strokeColor('#eef2f7').stroke();
      }
      doc.roundedRect(M, y + 1, 4, 14, 2).fill(accent);
      doc.font('Helvetica-Bold').fontSize(13).fillColor('#0f172a').text(section.heading, M + 14, y, {
        width: W - M * 2 - 14,
      });
      y = doc.y + 9;

      for (const paragraph of section.paragraphs || []) {
        ensure(34);
        doc.font('Helvetica').fontSize(10.2).fillColor('#334155').text(paragraph, M, y, {
          width: W - M * 2,
          lineGap: 3.6,
        });
        y = doc.y + 8;
      }

      for (const bullet of section.bullets || []) {
        ensure(24);
        doc.circle(M + 4, y + 5, 2).fill(accent);
        doc.font('Helvetica').fontSize(10.2).fillColor('#334155').text(bullet, M + 16, y, {
          width: W - M * 2 - 16,
          lineGap: 3.2,
        });
        y = doc.y + 6;
      }

      y += 16;
    });

    // Footer on every page
    const range = doc.bufferedPageRange();
    for (let i = range.start; i < range.start + range.count; i += 1) {
      doc.switchToPage(i);
      const savedBottom = doc.page.margins.bottom;
      doc.page.margins.bottom = 0;
      doc.moveTo(M, H - 44).lineTo(W - M, H - 44).lineWidth(0.6).strokeColor('#eef2f7').stroke();
      doc
        .font('Helvetica')
        .fontSize(8)
        .fillColor('#94a3b8')
        .text(`${footer}  ·  ${i + 1} / ${range.count}`, M, H - 34, { width: W - M * 2, align: 'center' });
      doc.page.margins.bottom = savedBottom;
    }
  });
}

// ---------------------------------------------------------------------------
// Asset bundle
// ---------------------------------------------------------------------------

export async function buildPdfAssets(now) {
  const addDays = (d, n) => new Date(d.getTime() + n * 86400000);
  const monthName = now.toLocaleString('en-US', { month: 'long' });
  const prevMonth = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  const prevMonthName = prevMonth.toLocaleString('en-US', { month: 'long' });
  const year = now.getFullYear();
  const nextYear = year + 1;

  const kiteInvoice1088 = await makeInvoicePdf({
    number: '1088',
    vendor: 'Kite Analytics',
    vendorEmail: 'billing@kiteanalytics.io',
    vendorAddress: '18 Harbour Street, Suite 400, Portland, OR 97205',
    billTo: { name: 'Alex Morgan', email: 'alex@letzmail.dev', address: 'Lumen Works, 42 Orchard Lane' },
    issueDate: now,
    dueDate: addDays(now, 14),
    items: [
      {
        description: 'Kite Team plan',
        detail: `Monthly subscription · ${monthName} ${year} · 5 seats`,
        qty: 1,
        rate: 48,
        amount: 48,
      },
    ],
    total: 48,
    accent: '#0f766e',
    note: `Your ${monthName} invoice is ready. Payment is collected automatically from the card on file.`,
  });

  const kiteInvoice0921 = await makeInvoicePdf({
    number: '0921',
    vendor: 'Kite Analytics',
    vendorEmail: 'billing@kiteanalytics.io',
    vendorAddress: '18 Harbour Street, Suite 400, Portland, OR 97205',
    billTo: { name: 'Alex Morgan', email: 'alex@letzmail.dev', address: 'Lumen Works, 42 Orchard Lane' },
    issueDate: prevMonth,
    dueDate: addDays(prevMonth, 14),
    items: [
      {
        description: 'Kite Team plan',
        detail: `Monthly subscription · ${prevMonthName} ${prevMonth.getFullYear()} · 5 seats`,
        qty: 1,
        rate: 48,
        amount: 48,
      },
    ],
    total: 48,
    accent: '#0f766e',
    status: 'PAID',
    note: `Paid automatically on ${fmtDate(addDays(prevMonth, 3))}. Thank you!`,
  });

  const lumenInvoice1042 = await makeInvoicePdf({
    number: '1042',
    vendor: 'Lumen Studio',
    vendorEmail: 'invoices@lumen.studio',
    vendorAddress: '7 Foundry Walk, Lisbon 1200-109',
    billTo: { name: 'Alex Morgan', email: 'alex@letzmail.dev', address: 'Lumen Works, 42 Orchard Lane' },
    issueDate: now,
    dueDate: addDays(now, 14),
    items: [
      {
        description: 'Brand system & art direction',
        detail: `${monthName} retainer · Strategy, identity refinements and launch assets`,
        qty: 1,
        rate: 2400,
        amount: 2400,
      },
    ],
    total: 2400,
    accent: '#3454f5',
    note: 'Payment is due within 14 days. Bank transfer details are on the accompanying statement.',
  });

  const q4Roadmap = await makeGuidePdf({
    eyebrow: `Product · Q4 ${year}`,
    title: 'Q4 Roadmap',
    subtitle:
      'One calm place for mail and files. This quarter we are closing the loop between the inbox and Drive so people can act on what matters without switching tabs.',
    accent: '#3454f5',
    cover: '#101a3f',
    sections: [
      {
        heading: 'North star',
        paragraphs: [
          'Make LetzMail the fastest way to go from "I received something" to "it is filed, shared, and handled." Every bet this quarter should shorten that path or make it more delightful.',
        ],
      },
      {
        heading: 'Now · Foundations',
        bullets: [
          'Unified search across mail and Drive with a single keyboard shortcut.',
          'Attachment hand-off: save to Drive and attach from Drive in one click.',
          'Shared link pages with clean previews for PDFs, images, and documents.',
        ],
      },
      {
        heading: 'Next · Flow',
        bullets: [
          'Smart views that group receipts, travel, and newsletters without rules.',
          'Drag files from Drive directly onto a draft to attach them.',
          'Quick actions on mobile: archive, star, and move with one swipe.',
        ],
      },
      {
        heading: 'Later · Delight',
        bullets: [
          'Follow-up reminders when a sent message has not been answered.',
          'Shared folders for small teams with simple guest access.',
          'A yearly "storage story" that shows what you kept and what you cleared.',
        ],
      },
      {
        heading: 'How we will know it worked',
        bullets: [
          'Seven-day retention moves from 41% to 48%.',
          'At least 30% of weekly senders attach a Drive file.',
          'Median time to file an attachment drops below 8 seconds.',
        ],
      },
      {
        heading: 'Open questions',
        bullets: [
          'Should Trash continue to count toward storage, or should we surface it as a separate allowance?',
          'How much search should happen on-device versus on the server?',
          'What is the lightest possible way to share a folder with someone outside the workspace?',
        ],
      },
    ],
    footer: 'LetzMail Product · Internal planning document',
  });

  const brandGuidelines = await makeGuidePdf({
    eyebrow: 'Brand · Version 2.0',
    title: 'Brand Guidelines',
    subtitle:
      'LetzMail should feel like a clear desk on a quiet morning: calm, capable, and quietly optimistic. These are the ingredients we use to keep that feeling consistent.',
    accent: '#3454f5',
    cover: '#16204a',
    palette: [
      { name: 'Cobalt', hex: '#3454f5' },
      { name: 'Midnight', hex: '#101a3f' },
      { name: 'Mist', hex: '#eef2ff' },
      { name: 'Paper', hex: '#f5f3ee' },
      { name: 'Coral', hex: '#ff6b5e' },
    ],
    sections: [
      {
        heading: 'Our idea',
        paragraphs: [
          'Most productivity tools shout for attention. LetzMail does the opposite. We remove friction, soften sharp edges, and make the next action obvious. The brand is friendly without being childish and confident without being loud.',
        ],
      },
      {
        heading: 'Voice',
        bullets: [
          'Short, human sentences. Say "Saved to Drive" instead of "Operation completed successfully."',
          'Warm, never cute. One well-chosen detail beats three exclamation marks.',
          'Clear about limits. If something did not happen, say so plainly and offer the next step.',
        ],
      },
      {
        heading: 'Typography',
        paragraphs: [
          'Plus Jakarta Sans carries headlines, buttons, and moments of personality. Inter handles dense interfaces and long reading. Body copy should rarely drop below 13px on desktop or 15px on mobile.',
          'Use tight tracking on large headings and generous line height in email reading panes. When in doubt, choose the quieter weight.',
        ],
      },
      {
        heading: 'Using colour',
        bullets: [
          'Cobalt is for action and focus: primary buttons, links, and selected states.',
          'Midnight carries structure and reading surfaces.',
          'Coral is a seasoning: one accent per view at most.',
          'Paper and Mist keep large areas breathable. Never place body text on saturated colour.',
        ],
      },
      {
        heading: 'The mark',
        paragraphs: [
          'The rounded tile and folded paper-plane form hint at both mail and a folder opening. Keep clear space around the mark equal to half its height, and never redraw it in more than two colours.',
        ],
      },
    ],
    footer: 'LetzMail Brand · Internal',
  });

  const expensePolicy = await makeGuidePdf({
    eyebrow: 'Finance · People handbook',
    title: 'Expense Policy',
    subtitle: `How the team spends money thoughtfully. Effective January 1, ${nextYear}.`,
    accent: '#0f766e',
    cover: '#0d2b2a',
    sections: [
      {
        heading: 'The short version',
        paragraphs: [
          'Spend company money as if it were your own, only when it is needed to do great work, and always keep the receipt. When you are unsure, ask before you buy.',
        ],
      },
      {
        heading: 'What you can expense',
        bullets: [
          'Travel: economy rail or air, standard lodging, and reasonable meals while travelling for work.',
          'Home office: up to $500 per year for equipment, with manager approval above $150.',
          'Software and learning: tools required for your role and courses agreed with your manager.',
          'Team meals: up to $35 per person for team lunches and offsites.',
        ],
      },
      {
        heading: 'Submitting a claim',
        bullets: [
          'Submit within 30 days of the purchase through the Finance folder workflow.',
          'Attach an itemised receipt showing the vendor, date, amount, and payment method.',
          'Add a one-line business purpose. "Research" is not enough; "Usability testing supplies" is.',
          'Claims are reviewed every Wednesday and paid with the next payroll run.',
        ],
      },
      {
        heading: 'Receipts and invoices',
        paragraphs: [
          'Invoices should be addressed to Lumen Works and include a valid tax number. Save PDF invoices to the Finance folder in LetzMail Drive so they are searchable later. If a receipt is lost, add a written note explaining the purchase.',
        ],
      },
      {
        heading: 'Questions',
        paragraphs: ['Ask Priya in Finance before the purchase, not after. We would rather help you plan than unwind a surprise.'],
      },
    ],
    footer: 'LetzMail Finance · Internal policy',
  });

  const lisbonItinerary = await makeGuidePdf({
    eyebrow: 'Orbit Travel · Trip confirmation',
    title: 'A Weekend in Lisbon',
    subtitle: `Prepared for Alex Morgan · Confirmation ORB-48291 · ${monthName} ${year}`,
    accent: '#d97706',
    cover: '#2b1a0b',
    sections: [
      {
        heading: 'Trip snapshot',
        bullets: [
          'Flights: LIS arrival Friday 10:40 · departure Monday 18:15 · seats 14A and 14B.',
          'Stay: Casa do Lume, Rua da Bica 28, Lisbon · check-in Friday from 15:00.',
          'Airport transfer: pre-booked taxi, driver will meet you at arrivals with a name board.',
        ],
      },
      {
        heading: 'Friday · Arrival and the old town',
        bullets: [
          '11:30 · Drop bags at Casa do Lume and walk down to Praça do Comércio.',
          '13:00 · Lunch at Time Out Market — try the seafood stall near the east entrance.',
          '16:30 · Tram 28 from Martim Moniz (board early to grab a window seat).',
          '20:00 · Dinner at Taberna da Rua das Flores. Reservation under Morgan.',
        ],
      },
      {
        heading: 'Saturday · Views and tiles',
        bullets: [
          '09:00 · Pastéis de Belém, then walk along the river to Torre de Belém.',
          '12:30 · Lunch in Alcântara and a slow browse through LX Factory.',
          '17:00 · Sunset at Miradouro da Senhora do Monte. Bring a light jacket.',
          '20:30 · Fado in Alfama at Clube de Fado. Doors open at 20:00.',
        ],
      },
      {
        heading: 'Sunday · A slower day',
        bullets: [
          'Morning · National Tile Museum (reserved 10:00 entry).',
          'Afternoon · Ferry to Cacilhas for grilled fish with a view of the city.',
          'Evening · Free. Our concierge recommends a long dinner in Príncipe Real.',
        ],
      },
      {
        heading: 'Before you go',
        bullets: [
          'Carry a photo ID and the booking confirmation for hotel check-in.',
          'Lisbon\'s trams and metro accept contactless cards at the gate.',
          'Questions? Reply to this email or call Orbit Travel at +351 210 000 182.',
        ],
      },
    ],
    footer: 'Orbit Travel · hello@orbittravel.co',
  });

  const lakeHouseItinerary = await makeGuidePdf({
    eyebrow: 'Team Offsite · Autumn',
    title: 'Lake House Offsite',
    subtitle: 'Three days to think big, laugh often, and cook far too much pasta. Everything below is covered by the team budget.',
    accent: '#0e7490',
    cover: '#0b2530',
    sections: [
      {
        heading: 'Thursday · Arrive and settle in',
        bullets: [
          '15:00 · Train from the city; Priya will meet everyone at the station.',
          '16:30 · Pick rooms, stock the kitchen, and walk the lake loop.',
          '19:00 · Welcome dinner cooked by the Lake House chef.',
          '21:00 · Firepit and a short "one thing I want to make better" circle.',
        ],
      },
      {
        heading: 'Friday · Make things',
        bullets: [
          '09:00 · Breakfast and coffee at the long table.',
          '09:45 · Roadmap workshop: what we say no to this quarter.',
          '12:30 · Lunch on the terrace.',
          '14:00 · Quiet build time — two hours, no meetings, phones in the basket.',
          '18:30 · Kayaks on the lake (weather permitting).',
        ],
      },
      {
        heading: 'Saturday · Wrap and head home',
        bullets: [
          '09:30 · Demo breakfast: show one thing you made or learned.',
          '11:30 · Pack up and tidy shared spaces.',
          '13:00 · Train home. Bring snacks for the ride.',
        ],
      },
      {
        heading: 'Practical notes',
        bullets: [
          'Lake House address and directions are on the map in this folder.',
          'Cell service is patchy — download anything you need before Thursday.',
          'Emergency contact: Daniel Okafor · +1 555 0148.',
        ],
      },
    ],
    footer: 'LetzMail Team · Offsite planning',
  });

  const q4PlanningNotes = await makeGuidePdf({
    eyebrow: 'Product & Design · Working notes',
    title: `Q4 Planning Notes`,
    subtitle: 'A shared record of what we discussed, what we decided, and what still needs an owner.',
    accent: '#3454f5',
    cover: '#131b3b',
    sections: [
      {
        heading: 'What we heard',
        bullets: [
          'People love that Drive and Mail live together, but they forget which one they are in.',
          'Saving an attachment currently takes three clicks too many on mobile.',
          'Shared links feel trustworthy; folders feel messy when there are more than twenty.',
        ],
      },
      {
        heading: 'Decisions',
        bullets: [
          'Make "Save to Drive" a first-class action on every attachment chip.',
          'Add a shared-link view to the Drive sidebar so links are easy to audit and revoke.',
          'Ship global search before smart views. Search unlocks everything else.',
          'Keep the free plan at 15 GB. Revisit only after retention data is in.',
        ],
      },
      {
        heading: 'Owners and dates',
        bullets: [
          'Design system for attachment chips — Maya — by the 8th.',
          'Mail-to-Drive and Drive-to-mail bridge — Alex — by the 12th.',
          'Shared link page polish and empty states — Daniel — by the 15th.',
          'Launch note, demo script, and screenshots — Priya — by the 19th.',
        ],
      },
      {
        heading: 'Next check-in',
        paragraphs: [
          'We meet again Thursday at 10:00 with clickable prototypes, not slides. Bring one question you want the group to answer.',
        ],
      },
    ],
    footer: 'LetzMail Product · Working document',
  });

  const partnershipAgreement = await makeGuidePdf({
    eyebrow: 'Legal · Executed copy',
    title: 'Partnership Agreement',
    subtitle: 'This summary copy is provided for the LetzMail team records. The signed original is held by Lumen Studio.',
    accent: '#7c3aed',
    cover: '#1f163d',
    sections: [
      {
        heading: '1. Purpose',
        paragraphs: [
          'Lumen Studio ("Studio") and LetzMail ("Company") will collaborate on brand strategy, identity, and launch design for the LetzMail 2.0 release. The engagement runs for twelve weeks from the start date and may be extended by written agreement.',
        ],
      },
      {
        heading: '2. Scope of work',
        bullets: [
          'Brand strategy workshops and a written creative brief.',
          'Visual identity system, including colour, typography, and motion principles.',
          'Launch campaign assets for web, email, and social channels.',
          'Two rounds of revisions per deliverable; further rounds are billed at the agreed hourly rate.',
        ],
      },
      {
        heading: '3. Fees and payment',
        paragraphs: [
          'The total fee is $18,000, invoiced in three equal monthly instalments of $6,000. Invoices are payable within fourteen days. Work may be paused on accounts more than thirty days overdue.',
        ],
      },
      {
        heading: '4. Ownership and confidentiality',
        paragraphs: [
          "On final payment, all delivered work becomes the property of the Company. Each party will keep the other's non-public information confidential and use it only to perform this agreement.",
        ],
      },
      {
        heading: '5. Signatures',
        paragraphs: [
          'Signed for Lumen Studio: Helena Duarte, Creative Director · 14 October.',
          'Signed for LetzMail: Alex Morgan, Product Lead · 15 October.',
        ],
      },
    ],
    footer: 'LetzMail Legal · Executed copy',
  });

  const asPdf = (buffer, title) => ({
    name: `${title}.pdf`,
    mime: 'application/pdf',
    buffer,
  });

  return {
    kiteInvoice1088: asPdf(kiteInvoice1088, 'Invoice-1088'),
    kiteInvoice0921: asPdf(kiteInvoice0921, 'Invoice-0921'),
    lumenInvoice1042: asPdf(lumenInvoice1042, 'Lumen Studio - Invoice 1042'),
    q4Roadmap: asPdf(q4Roadmap, 'Q4 Roadmap'),
    brandGuidelines: asPdf(brandGuidelines, 'LetzMail 2.0 Brand Guidelines'),
    expensePolicy: asPdf(expensePolicy, 'Expense Policy'),
    lisbonItinerary: asPdf(lisbonItinerary, 'Lisbon Itinerary'),
    lakeHouseItinerary: asPdf(lakeHouseItinerary, 'Lake House Itinerary'),
    q4PlanningNotes: asPdf(q4PlanningNotes, 'Q4 Planning Notes'),
    partnershipAgreement: asPdf(partnershipAgreement, 'Partnership Agreement'),
    monthName,
    prevMonthName,
    prevMonth,
  };
}
