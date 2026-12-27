// Hand-built SVG artwork and text documents used to seed LetzMail Drive.
// Everything is generated locally so the demo works without network access.

function svgAsset(name, svg) {
  return { name, mime: 'image/svg+xml', buffer: Buffer.from(svg.trim(), 'utf8') };
}

function textAsset(name, mime, content) {
  return { name, mime, buffer: Buffer.from(content.trim() + '\n', 'utf8') };
}

const SANS = `Inter, 'Segoe UI', Helvetica, Arial, sans-serif`;
const DISPLAY = `'Plus Jakarta Sans', Inter, 'Segoe UI', Helvetica, Arial, sans-serif`;

export function buildMediaAssets({ monthName, year }) {
  const launchHero = svgAsset(
    'Launch hero.svg',
    `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 760" width="1200" height="760">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#111c4d"/>
      <stop offset="0.55" stop-color="#3454f5"/>
      <stop offset="1" stop-color="#12a3b4"/>
    </linearGradient>
    <linearGradient id="glow" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#8fb4ff" stop-opacity=".65"/>
      <stop offset="1" stop-color="#ff9a8c" stop-opacity=".35"/>
    </linearGradient>
    <filter id="shadow" x="-30%" y="-30%" width="160%" height="160%">
      <feDropShadow dx="0" dy="22" stdDeviation="26" flood-color="#050b2e" flood-opacity=".35"/>
    </filter>
  </defs>
  <rect width="1200" height="760" fill="url(#bg)"/>
  <circle cx="1060" cy="80" r="280" fill="#ffffff" opacity=".07"/>
  <circle cx="1090" cy="670" r="210" fill="#ff8a7a" opacity=".16"/>
  <circle cx="520" cy="700" r="170" fill="#7fe3ea" opacity=".10"/>
  <g opacity=".24" stroke="#ffffff" stroke-width="1">
    <path d="M0 610 C 240 540, 350 690, 620 620 S 980 560, 1200 650" fill="none"/>
    <path d="M0 650 C 260 590, 380 730, 650 660 S 1000 610, 1200 690" fill="none"/>
  </g>

  <!-- brand -->
  <g transform="translate(88 86)">
    <rect width="46" height="46" rx="14" fill="#ffffff"/>
    <path d="M11 24.5 L34 13 L26.5 34 L22 25.8 Z" fill="#3454f5"/>
    <path d="M22 25.8 L34 13" stroke="#ffffff" stroke-width="2" stroke-linecap="round"/>
    <text x="60" y="32" font-family="${DISPLAY}" font-size="30" font-weight="800" fill="#ffffff" letter-spacing="-0.5">letz</text>
  </g>

  <!-- headline -->
  <text x="88" y="292" font-family="${DISPLAY}" font-size="78" font-weight="800" fill="#ffffff" letter-spacing="-3.5">Your day,</text>
  <text x="88" y="376" font-family="${DISPLAY}" font-size="78" font-weight="800" fill="#ffffff" letter-spacing="-3.5">beautifully</text>
  <text x="88" y="460" font-family="${DISPLAY}" font-size="78" font-weight="800" fill="#ffd7d0" letter-spacing="-3.5">organised.</text>
  <text x="91" y="524" font-family="${SANS}" font-size="23" fill="#d8e2ff">Mail and files, finally in one calm place.</text>

  <g transform="translate(91 584)">
    <rect width="180" height="54" rx="27" fill="#ffffff"/>
    <text x="90" y="34" text-anchor="middle" font-family="${SANS}" font-size="17" font-weight="700" fill="#1a2b8f">Open LetzMail</text>
    <rect x="198" width="164" height="54" rx="27" fill="#ffffff" fill-opacity=".12" stroke="#ffffff" stroke-opacity=".35"/>
    <text x="280" y="34" text-anchor="middle" font-family="${SANS}" font-size="16" font-weight="600" fill="#ffffff">15 GB included</text>
  </g>

  <!-- floating mail card -->
  <g transform="translate(790 120) rotate(4)" filter="url(#shadow)">
    <rect width="336" height="330" rx="28" fill="#ffffff"/>
    <rect x="26" y="26" width="52" height="52" rx="16" fill="#eef2ff"/>
    <circle cx="52" cy="52" r="13" fill="#ffb3a8"/>
    <text x="94" y="46" font-family="${SANS}" font-size="15" font-weight="700" fill="#101a3f">Inbox</text>
    <text x="94" y="66" font-family="${SANS}" font-size="12" fill="#7b849a">3 new messages</text>
    <circle cx="292" cy="48" r="14" fill="#3454f5"/>
    <text x="292" y="53" text-anchor="middle" font-family="${SANS}" font-size="13" font-weight="700" fill="#ffffff">3</text>
    <g transform="translate(26 104)">
      <rect width="284" height="60" rx="14" fill="#eef2ff"/>
      <circle cx="26" cy="30" r="13" fill="#3454f5"/>
      <rect x="50" y="16" width="112" height="9" rx="4.5" fill="#1f2b5c"/>
      <rect x="50" y="33" width="168" height="7" rx="3.5" fill="#9aa8d8"/>
      <circle cx="262" cy="30" r="5" fill="#3454f5"/>
    </g>
    <g transform="translate(26 176)">
      <circle cx="20" cy="20" r="13" fill="#ffd9d3"/>
      <rect x="44" y="8" width="92" height="8" rx="4" fill="#33405f"/>
      <rect x="44" y="24" width="184" height="7" rx="3.5" fill="#c1c8d8"/>
      <rect x="0" y="44" width="130" height="24" rx="12" fill="#f2f4f8"/>
      <text x="12" y="60" font-family="${SANS}" font-size="10" fill="#64708a">invoice-1088.pdf</text>
    </g>
    <g transform="translate(26 254)">
      <circle cx="20" cy="20" r="13" fill="#cdeee7"/>
      <rect x="44" y="8" width="74" height="8" rx="4" fill="#33405f"/>
      <rect x="44" y="24" width="156" height="7" rx="3.5" fill="#c1c8d8"/>
    </g>
  </g>

  <!-- floating drive card -->
  <g transform="translate(640 466) rotate(-4)" filter="url(#shadow)">
    <rect width="390" height="190" rx="26" fill="#ffffff"/>
    <g transform="translate(26 28)">
      <path d="M0 18 C0 9.7 6.7 3 15 3 H44 L58 18 H128 C136.3 18 143 24.7 143 33 V96 C143 104.3 136.3 111 128 111 H15 C6.7 111 0 104.3 0 96 Z" fill="#ffc44d"/>
      <rect x="0" y="18" width="143" height="93" rx="10" fill="#ffd36e"/>
      <rect x="16" y="48" width="64" height="8" rx="4" fill="#8a5a00" opacity=".55"/>
      <rect x="16" y="65" width="96" height="7" rx="3.5" fill="#8a5a00" opacity=".3"/>
    </g>
    <text x="196" y="64" font-family="${SANS}" font-size="17" font-weight="700" fill="#101a3f">My Drive</text>
    <text x="196" y="88" font-family="${SANS}" font-size="12.5" fill="#7b849a">12 files · 3 folders</text>
    <rect x="196" y="112" width="164" height="34" rx="17" fill="#eef2ff"/>
    <text x="212" y="134" font-family="${SANS}" font-size="12.5" font-weight="600" fill="#2946d8">Saved to Drive</text>
    <circle cx="338" cy="129" r="10" fill="#3454f5"/>
    <path d="M333 129 L337 133 L343 126" fill="none" stroke="#ffffff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
  </g>

  <g transform="translate(990 346) rotate(8)">
    <rect width="148" height="46" rx="23" fill="#ffffff" opacity=".95"/>
    <circle cx="25" cy="23" r="11" fill="#dff6ef"/>
    <path d="M20 23 L24 27 L30 20" fill="none" stroke="#0e9384" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="44" y="28" font-family="${SANS}" font-size="12.5" font-weight="700" fill="#123c37">Link shared</text>
  </g>
</svg>`
  );

  const brandPalette = svgAsset(
    'Brand palette.svg',
    `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" width="1200" height="800">
  <rect width="1200" height="800" fill="#f5f3ee"/>
  <circle cx="1090" cy="80" r="150" fill="#e9e5da"/>
  <g transform="translate(72 62)">
    <rect width="40" height="40" rx="12" fill="#3454f5"/>
    <path d="M10 21 L30 11.5 L23.5 30 L19.5 22.7 Z" fill="#ffffff"/>
    <text x="52" y="28" font-family="${DISPLAY}" font-size="25" font-weight="800" fill="#101a3f">letz</text>
  </g>
  <text x="72" y="178" font-family="${DISPLAY}" font-size="58" font-weight="800" fill="#101a3f" letter-spacing="-2.2">Brand palette</text>
  <text x="74" y="224" font-family="${SANS}" font-size="21" fill="#697086">Calm surfaces, confident cobalt, one warm spark.</text>

  <g transform="translate(72 280)">
    <rect width="330" height="286" rx="28" fill="#3454f5"/>
    <text x="28" y="46" font-family="${SANS}" font-size="14" font-weight="700" fill="#cfd9ff" letter-spacing="1.2">PRIMARY</text>
    <text x="28" y="122" font-family="${DISPLAY}" font-size="48" font-weight="800" fill="#ffffff" letter-spacing="-1.5">Cobalt</text>
    <text x="28" y="252" font-family="${SANS}" font-size="18" fill="#dbe4ff">#3454F5</text>
  </g>
  <g transform="translate(72 584)">
    <rect width="330" height="146" rx="24" fill="#101a3f"/>
    <text x="28" y="44" font-family="${SANS}" font-size="13" font-weight="700" fill="#9eb0ff" letter-spacing="1.2">INK</text>
    <text x="28" y="92" font-family="${DISPLAY}" font-size="34" font-weight="800" fill="#ffffff">Midnight</text>
    <text x="28" y="122" font-family="${SANS}" font-size="16" fill="#b8c4ec">#101A3F</text>
  </g>

  <g transform="translate(422 280)">
    <rect width="230" height="286" rx="28" fill="#eef2ff"/>
    <text x="26" y="46" font-family="${SANS}" font-size="13" font-weight="700" fill="#6578c9" letter-spacing="1.2">SURFACE</text>
    <text x="26" y="122" font-family="${DISPLAY}" font-size="40" font-weight="800" fill="#1b2a68">Mist</text>
    <text x="26" y="252" font-family="${SANS}" font-size="17" fill="#5365ad">#EEF2FF</text>
  </g>
  <g transform="translate(422 584)">
    <rect width="230" height="146" rx="24" fill="#ff6b5e"/>
    <text x="26" y="44" font-family="${SANS}" font-size="13" font-weight="700" fill="#ffe1dc" letter-spacing="1.2">ACCENT</text>
    <text x="26" y="92" font-family="${DISPLAY}" font-size="34" font-weight="800" fill="#ffffff">Coral</text>
    <text x="26" y="122" font-family="${SANS}" font-size="16" fill="#ffe4df">#FF6B5E</text>
  </g>

  <g transform="translate(672 280)">
    <rect width="220" height="286" rx="28" fill="#ffffff" stroke="#e5e0d6" stroke-width="2"/>
    <text x="26" y="46" font-family="${SANS}" font-size="13" font-weight="700" fill="#8d8a80" letter-spacing="1.2">PAPER</text>
    <text x="26" y="122" font-family="${DISPLAY}" font-size="40" font-weight="800" fill="#1e2433">Paper</text>
    <text x="26" y="252" font-family="${SANS}" font-size="17" fill="#6f746f">#F5F3EE</text>
    <circle cx="170" cy="214" r="24" fill="#f5f3ee"/>
  </g>
  <g transform="translate(672 584)">
    <rect width="220" height="146" rx="24" fill="#0e9384"/>
    <text x="26" y="44" font-family="${SANS}" font-size="13" font-weight="700" fill="#c8f2eb" letter-spacing="1.2">SUCCESS</text>
    <text x="26" y="92" font-family="${DISPLAY}" font-size="34" font-weight="800" fill="#ffffff">Teal</text>
    <text x="26" y="122" font-family="${SANS}" font-size="16" fill="#d5f5f0">#0E9384</text>
  </g>

  <g transform="translate(912 280)">
    <rect width="216" height="286" rx="28" fill="#101a3f"/>
    <text x="24" y="42" font-family="${SANS}" font-size="12" font-weight="700" fill="#9eb0ff" letter-spacing="1.2">TYPE TEST</text>
    <text x="24" y="102" font-family="${DISPLAY}" font-size="46" font-weight="800" fill="#ffffff" letter-spacing="-1.5">Aa</text>
    <text x="24" y="142" font-family="${SANS}" font-size="15" font-weight="600" fill="#ffffff">Plus Jakarta Sans</text>
    <text x="24" y="168" font-family="${SANS}" font-size="13" fill="#9eb0ff">Headlines</text>
    <text x="24" y="212" font-family="${SANS}" font-size="42" font-weight="700" fill="#ffd7d0">Aa</text>
    <text x="24" y="246" font-family="${SANS}" font-size="14" font-weight="600" fill="#ffffff">Inter</text>
    <text x="24" y="268" font-family="${SANS}" font-size="12" fill="#9eb0ff">Interface &amp; body</text>
  </g>
  <g transform="translate(912 584)">
    <rect width="216" height="146" rx="24" fill="#ffd36e"/>
    <text x="24" y="44" font-family="${SANS}" font-size="13" font-weight="700" fill="#825606" letter-spacing="1.2">DRIVE</text>
    <text x="24" y="92" font-family="${DISPLAY}" font-size="34" font-weight="800" fill="#3d2a05">Folder</text>
    <text x="24" y="122" font-family="${SANS}" font-size="16" fill="#6b4c12">#FFD36E</text>
  </g>
  <text x="72" y="772" font-family="${SANS}" font-size="14" fill="#8a8b86">LetzMail Brand System 2.0 · ${monthName} ${year}</text>
</svg>`
  );

  const moodboard = svgAsset(
    'Moodboard.svg',
    `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 850" width="1200" height="850">
  <rect width="1200" height="850" fill="#eee9df"/>
  <text x="56" y="74" font-family="${DISPLAY}" font-size="38" font-weight="800" fill="#17203c" letter-spacing="-1.2">Moodboard · calm, clear, human</text>
  <text x="58" y="108" font-family="${SANS}" font-size="16" fill="#77786f">Visual direction for the LetzMail 2.0 launch</text>

  <g transform="translate(56 146)">
    <rect width="330" height="310" rx="26" fill="#3454f5"/>
    <circle cx="270" cy="58" r="86" fill="#ffffff" opacity=".10"/>
    <circle cx="270" cy="58" r="50" fill="#ff8d82" opacity=".8"/>
    <text x="30" y="62" font-family="${SANS}" font-size="12" font-weight="700" fill="#cfd9ff" letter-spacing="1.2">01 / FOCUS</text>
    <text x="30" y="196" font-family="${DISPLAY}" font-size="48" font-weight="800" fill="#ffffff" letter-spacing="-1.8">Less noise.</text>
    <text x="30" y="250" font-family="${DISPLAY}" font-size="48" font-weight="800" fill="#ffd7d0" letter-spacing="-1.8">More done.</text>
  </g>

  <g transform="translate(410 146)">
    <rect width="360" height="310" rx="26" fill="#fffdf8"/>
    <rect x="28" y="28" width="150" height="176" rx="16" fill="#f6c453"/>
    <path d="M28 140 C 78 104, 118 166, 178 122 L 178 188 C 178 196.8 170.8 204 162 204 L 44 204 C 35.2 204 28 196.8 28 188 Z" fill="#e59f2f"/>
    <circle cx="78" cy="82" r="22" fill="#fff7df"/>
    <text x="198" y="60" font-family="${DISPLAY}" font-size="30" font-weight="800" fill="#17203c" letter-spacing="-1">Warm</text>
    <text x="198" y="94" font-family="${DISPLAY}" font-size="30" font-weight="800" fill="#17203c" letter-spacing="-1">paper,</text>
    <text x="198" y="128" font-family="${DISPLAY}" font-size="30" font-weight="800" fill="#3454f5" letter-spacing="-1">cool ink.</text>
    <text x="28" y="254" font-family="${SANS}" font-size="15" fill="#6c6d66">Soft neutrals make the product feel</text>
    <text x="28" y="278" font-family="${SANS}" font-size="15" fill="#6c6d66">like a desk you actually want to sit at.</text>
  </g>

  <g transform="translate(796 146)">
    <rect width="348" height="310" rx="26" fill="#102b2a"/>
    <circle cx="174" cy="120" r="70" fill="#0e9384"/>
    <circle cx="218" cy="146" r="54" fill="#7fe3ea" opacity=".8"/>
    <circle cx="132" cy="154" r="38" fill="#ffd36e" opacity=".9"/>
    <text x="28" y="258" font-family="${SANS}" font-size="12" font-weight="700" fill="#83d8cf" letter-spacing="1.2">02 / COLOUR</text>
    <text x="28" y="286" font-family="${DISPLAY}" font-size="24" font-weight="700" fill="#ffffff">Grounded, optimistic, bright.</text>
  </g>

  <g transform="translate(56 486)">
    <rect width="500" height="304" rx="26" fill="#ffffff" stroke="#ddd7ca" stroke-width="2"/>
    <text x="30" y="52" font-family="${SANS}" font-size="12" font-weight="700" fill="#9a978c" letter-spacing="1.2">03 / VOICE</text>
    <text x="30" y="108" font-family="${DISPLAY}" font-size="34" font-weight="700" fill="#17203c" letter-spacing="-1">"Saved to Drive."</text>
    <text x="30" y="152" font-family="${DISPLAY}" font-size="34" font-weight="700" fill="#17203c" letter-spacing="-1">"Message sent."</text>
    <text x="30" y="196" font-family="${DISPLAY}" font-size="34" font-weight="700" fill="#9aa1b5" letter-spacing="-1">"You're all caught up."</text>
    <line x1="30" y1="228" x2="470" y2="228" stroke="#ece8de" stroke-width="2"/>
    <text x="30" y="262" font-family="${SANS}" font-size="15" fill="#6c6d66">Short sentences. Real verbs. No confetti unless something</text>
    <text x="30" y="284" font-family="${SANS}" font-size="15" fill="#6c6d66">genuinely wonderful happened.</text>
  </g>

  <g transform="translate(586 486)">
    <rect width="272" height="304" rx="26" fill="#ff6b5e"/>
    <text x="28" y="52" font-family="${SANS}" font-size="12" font-weight="700" fill="#ffe1dc" letter-spacing="1.2">04 / SPARK</text>
    <path d="M136 96 L206 190 L66 190 Z" fill="none" stroke="#ffffff" stroke-width="10" stroke-linejoin="round"/>
    <circle cx="136" cy="226" r="20" fill="#ffd36e"/>
    <text x="28" y="280" font-family="${DISPLAY}" font-size="21" font-weight="700" fill="#ffffff">One bold accent per screen.</text>
  </g>

  <g transform="translate(888 486)">
    <rect width="256" height="304" rx="26" fill="#17203c"/>
    <text x="26" y="48" font-family="${SANS}" font-size="12" font-weight="700" fill="#8fa2df" letter-spacing="1.2">05 / MOTION</text>
    <path d="M30 150 C 90 70, 150 230, 224 108" fill="none" stroke="#7f9bff" stroke-width="6" stroke-linecap="round"/>
    <circle cx="30" cy="150" r="10" fill="#ffd36e"/>
    <circle cx="224" cy="108" r="10" fill="#ff8d82"/>
    <text x="26" y="226" font-family="${DISPLAY}" font-size="21" font-weight="700" fill="#ffffff">Quick ease-out.</text>
    <text x="26" y="256" font-family="${SANS}" font-size="14" fill="#aebbe6">Nothing bounces. Things settle.</text>
  </g>
</svg>`
  );

  const lakeMap = svgAsset(
    'Lake house map.svg',
    `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 800" width="1200" height="800">
  <rect width="1200" height="800" fill="#eef2e7"/>
  <g opacity=".7">
    <path d="M0 130 C 180 90, 320 210, 510 140 S 860 60, 1200 160 L1200 0 L0 0Z" fill="#e1ead5"/>
    <path d="M0 720 C 200 640, 390 760, 610 700 S 980 640, 1200 730 L1200 800 L0 800Z" fill="#e3ecd8"/>
  </g>

  <!-- lake -->
  <path d="M372 240 C 500 158, 742 164, 862 250 C 962 322, 930 452, 838 508 C 742 568, 640 566, 562 622 C 482 680, 330 620, 318 498 C 308 404, 286 306, 372 240 Z" fill="#bfe1e8"/>
  <path d="M412 284 C 520 222, 710 224, 804 286 C 880 338, 850 430, 780 474 C 700 522, 620 524, 552 568 C 486 610, 376 572, 366 482 C 358 406, 342 336, 412 284 Z" fill="#a5d5df" opacity=".8"/>
  <g stroke="#ffffff" stroke-width="3" stroke-linecap="round" opacity=".55" fill="none">
    <path d="M470 350 q 26 -12 52 0 t 52 0"/>
    <path d="M600 440 q 26 -12 52 0 t 52 0"/>
    <path d="M500 500 q 22 -10 44 0 t 44 0"/>
    <path d="M650 316 q 20 -9 40 0 t 40 0"/>
  </g>

  <!-- roads -->
  <g fill="none" stroke-linecap="round">
    <path d="M40 610 C 170 590, 260 540, 322 462 C 372 398, 332 330, 380 270 C 430 208, 560 180, 700 160" stroke="#f8f5ee" stroke-width="22"/>
    <path d="M40 610 C 170 590, 260 540, 322 462 C 372 398, 332 330, 380 270 C 430 208, 560 180, 700 160" stroke="#d6cbb7" stroke-width="2" stroke-dasharray="10 12"/>
    <path d="M760 720 C 800 620, 880 560, 910 470 C 942 372, 980 320, 1130 250" stroke="#f8f5ee" stroke-width="18"/>
    <path d="M760 720 C 800 620, 880 560, 910 470 C 942 372, 980 320, 1130 250" stroke="#d6cbb7" stroke-width="2" stroke-dasharray="10 12"/>
    <path d="M700 160 C 760 120, 860 130, 930 190 C 970 224, 1010 236, 1130 250" stroke="#f8f5ee" stroke-width="14"/>
    <path d="M700 160 C 760 120, 860 130, 930 190 C 970 224, 1010 236, 1130 250" stroke="#d6cbb7" stroke-width="2" stroke-dasharray="8 10"/>
  </g>

  <!-- forest clusters -->
  <g fill="#7fa675">
    <g transform="translate(150 250)"><circle cx="0" cy="0" r="20"/><circle cx="24" cy="10" r="16"/><circle cx="-18" cy="16" r="14"/><circle cx="8" cy="28" r="15"/></g>
    <g transform="translate(980 570)"><circle cx="0" cy="0" r="22"/><circle cx="28" cy="8" r="17"/><circle cx="-20" cy="18" r="15"/><circle cx="10" cy="32" r="17"/></g>
    <g transform="translate(1060 460)"><circle cx="0" cy="0" r="15"/><circle cx="18" cy="12" r="13"/><circle cx="-14" cy="18" r="12"/></g>
    <g transform="translate(150 420)"><circle cx="0" cy="0" r="16"/><circle cx="20" cy="12" r="14"/><circle cx="-14" cy="20" r="12"/></g>
  </g>

  <!-- labels -->
  <text x="592" y="402" text-anchor="middle" font-family="${SANS}" font-size="26" font-style="italic" fill="#4b92a1" letter-spacing="2">LAKE AUREL</text>

  <!-- pin: lake house -->
  <g transform="translate(382 292)">
    <circle cx="0" cy="0" r="58" fill="#3454f5" opacity=".12"/>
    <path d="M0 14 C -26 -14, -30 -30, -30 -40 A 30 30 0 1 1 30 -40 C 30 -30, 26 -14, 0 14 Z" fill="#3454f5"/>
    <circle cx="0" cy="-40" r="11" fill="#ffffff"/>
    <rect x="44" y="-58" width="190" height="70" rx="16" fill="#ffffff"/>
    <text x="62" y="-32" font-family="${DISPLAY}" font-size="19" font-weight="800" fill="#17203c">Lake House</text>
    <text x="62" y="-10" font-family="${SANS}" font-size="12.5" fill="#6f7788">Offsite base · check-in 15:00</text>
  </g>

  <!-- pin: station -->
  <g transform="translate(712 154)">
    <circle cx="0" cy="0" r="17" fill="#ff6b5e"/>
    <circle cx="0" cy="0" r="7" fill="#ffffff"/>
    <rect x="30" y="-24" width="158" height="48" rx="14" fill="#ffffff"/>
    <text x="46" y="-3" font-family="${SANS}" font-size="14" font-weight="700" fill="#17203c">Aurel Station</text>
    <text x="46" y="14" font-family="${SANS}" font-size="11.5" fill="#7b8496">Pickup point · 15:00</text>
  </g>

  <!-- pin: pier -->
  <g transform="translate(482 608)">
    <circle cx="0" cy="0" r="16" fill="#0e9384"/>
    <circle cx="0" cy="0" r="6" fill="#ffffff"/>
    <rect x="-112" y="26" width="224" height="46" rx="14" fill="#ffffff"/>
    <text x="0" y="55" text-anchor="middle" font-family="${SANS}" font-size="14" font-weight="700" fill="#17203c">Town Pier · boat hire</text>
  </g>

  <!-- pin: market -->
  <g transform="translate(918 486)">
    <circle cx="0" cy="0" r="16" fill="#e59f2f"/>
    <circle cx="0" cy="0" r="6" fill="#ffffff"/>
    <rect x="26" y="-22" width="118" height="44" rx="14" fill="#ffffff"/>
    <text x="42" y="4" font-family="${SANS}" font-size="14" font-weight="700" fill="#17203c">Market</text>
  </g>

  <!-- title card -->
  <g transform="translate(52 52)">
    <rect width="352" height="112" rx="24" fill="#ffffff"/>
    <rect x="24" y="26" width="38" height="38" rx="12" fill="#0e7490"/>
    <path d="M34 52 L50 37 L58 45 L42 60 Z" fill="#ffffff"/>
    <text x="78" y="48" font-family="${DISPLAY}" font-size="23" font-weight="800" fill="#17203c">Getting to the Lake House</text>
    <text x="78" y="72" font-family="${SANS}" font-size="13" fill="#737b8c">20 min by car from Aurel Station</text>
    <text x="24" y="96" font-family="${SANS}" font-size="12" fill="#9299a8">Lake Loop trail · 5.2 km · easy</text>
  </g>

  <!-- compass -->
  <g transform="translate(1090 706)">
    <circle cx="0" cy="0" r="42" fill="#ffffff"/>
    <path d="M0 -26 L10 4 L0 -2 L-10 4 Z" fill="#ff6b5e"/>
    <path d="M0 26 L10 -4 L0 2 L-10 -4 Z" fill="#c8d0dc"/>
    <text x="0" y="-28" text-anchor="middle" font-family="${SANS}" font-size="12" font-weight="700" fill="#17203c" dy="-10">N</text>
  </g>
</svg>`
  );

  const oldLogos = svgAsset(
    'Old logo concepts.svg',
    `
<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 700" width="1200" height="700">
  <rect width="1200" height="700" fill="#f1ede5"/>
  <text x="60" y="80" font-family="${DISPLAY}" font-size="38" font-weight="800" fill="#1d2433" letter-spacing="-1.2">Logo explorations · round 1</text>
  <text x="62" y="116" font-family="${SANS}" font-size="16" fill="#7d7b73">Archived — superseded by the folded paper-plane mark.</text>
  <g transform="translate(60 176)">
    <rect width="336" height="420" rx="26" fill="#ffffff" stroke="#ddd7ca" stroke-width="2"/>
    <rect x="34" y="34" width="268" height="230" rx="20" fill="#1d2433"/>
    <circle cx="168" cy="149" r="62" fill="none" stroke="#ffd36e" stroke-width="14"/>
    <path d="M136 149 h64 M168 117 v64" stroke="#ffd36e" stroke-width="14" stroke-linecap="round"/>
    <text x="34" y="312" font-family="${DISPLAY}" font-size="28" font-weight="800" fill="#1d2433">Concept A · "Plus"</text>
    <text x="34" y="346" font-family="${SANS}" font-size="15" fill="#70747f">Friendly, but read as a pharmacy.</text>
    <text x="34" y="372" font-family="${SANS}" font-size="15" fill="#70747f">Too generic at small sizes.</text>
  </g>
  <g transform="translate(432 176)">
    <rect width="336" height="420" rx="26" fill="#ffffff" stroke="#ddd7ca" stroke-width="2"/>
    <rect x="34" y="34" width="268" height="230" rx="20" fill="#ffe8e3"/>
    <path d="M96 196 C 126 84, 210 84, 240 196" fill="none" stroke="#ff6b5e" stroke-width="16" stroke-linecap="round"/>
    <circle cx="168" cy="112" r="24" fill="#3454f5"/>
    <text x="34" y="312" font-family="${DISPLAY}" font-size="28" font-weight="800" fill="#1d2433">Concept B · "Bridge"</text>
    <text x="34" y="346" font-family="${SANS}" font-size="15" fill="#70747f">Nice idea of connection, but felt</text>
    <text x="34" y="372" font-family="${SANS}" font-size="15" fill="#70747f">more like a telecom company.</text>
  </g>
  <g transform="translate(804 176)">
    <rect width="336" height="420" rx="26" fill="#ffffff" stroke="#ddd7ca" stroke-width="2"/>
    <rect x="34" y="34" width="268" height="230" rx="20" fill="#eef2ff"/>
    <rect x="102" y="86" width="132" height="132" rx="36" fill="#3454f5" transform="rotate(-8 168 152)"/>
    <path d="M128 150 L164 180 L210 122" fill="none" stroke="#ffffff" stroke-width="15" stroke-linecap="round" stroke-linejoin="round"/>
    <text x="34" y="312" font-family="${DISPLAY}" font-size="28" font-weight="800" fill="#1d2433">Concept C · "Check"</text>
    <text x="34" y="346" font-family="${SANS}" font-size="15" fill="#70747f">Felt like a task app, not a calm</text>
    <text x="34" y="372" font-family="${SANS}" font-size="15" fill="#70747f">home for mail and files.</text>
  </g>
</svg>`
  );

  const welcomeMd = textAsset(
    'Welcome to LetzMail Drive.md',
    'text/markdown',
    `
# Welcome to LetzMail Drive

This is your home for everything that isn't email — and a few things that are.

## A quick tour

- **My Drive** shows the folders and files you're currently working in.
- **Recent** is the fastest way back to something you touched this week.
- **Starred** keeps the handful of files you open every day one click away.
- **Shared** lists every file with an active public link, so nothing is hard to find or revoke.
- **Trash** holds deleted items until you empty it. Trashed files still count toward your 15 GB allowance.

## What's inside

| Folder | What's in it |
| --- | --- |
| Product Design | Brand guidelines, launch artwork, tokens, and interviews |
| Finance | Invoices, the expense policy, and the ${year} budget |
| Team Offsite | The lake house itinerary, map, and packing list |
| Launch 2026 | Checklist for the ${monthName} launch window |

## Three shortcuts worth knowing

1. **Drag files anywhere** into this window to upload them to the folder you're viewing.
2. Open any file and choose **Share** to create a read-only link you can send to anyone.
3. Choose **Send via email** from a file's menu to open a pre-attached message in LetzMail Mail.
`
  );

  const interviewNotes = textAsset(
    'Customer interview notes.md',
    'text/markdown',
    `
# Customer interviews · ${monthName} ${year}

**Participants:** 5 solo founders and small-team operators who use both email and cloud storage daily.
**Goal:** understand where work gets stuck between the inbox and the drive.

## What we heard

### 1. The "download, rename, re-upload" loop
Four of five participants save email attachments by downloading them to their computer first. Nobody knew where the downloaded file went afterwards.

> "I know the invoice is somewhere in my Downloads folder. I just search for the amount."

### 2. One place to look is the real feature
Everyone we spoke to keeps email open all day. Files are opened less often, but they are what people look for when a project ends.

> "I don't want another tab. I want my files to show up when I'm already writing the email."

### 3. Sharing links need to feel reversible
Two participants had shared files in other tools and forgotten they were public. A visible list of active links would make them more willing to share.

### 4. Storage numbers are reassuring
People checked their storage meter at least weekly. They wanted to know what was using space, not just how much was left.

## Opportunities

- Make **Save to Drive** available directly on every attachment.
- Make **From Drive** a first-class option in the composer, next to "Attach files".
- Show a **Shared** view in the Drive sidebar with one-click revoke.
- Explain Trash clearly in the storage breakdown.

## Next steps

1. Prototype the attachment chip with both actions and test with three of these participants.
2. Add the Shared view to the design system.
3. Bring a storage breakdown concept to the next roadmap review.
`
  );

  const surveyCsv = textAsset(
    'Survey results.csv',
    'text/csv',
    `
respondent,role,plan,tenure_months,satisfaction_1_to_5,top_feature,wish
R-001,Solo founder,Free,4,4,Unified inbox + Drive,Offline mobile access
R-002,Design lead,Team,11,5,Simple sharing links,Expiring links
R-003,Operations manager,Free,2,3,Storage meter,Faster search
R-004,Freelance writer,Free,7,4,Clean reading view,Newsletter grouping
R-005,Product manager,Team,14,5,Attach from Drive,Shared folders
R-006,Accountant,Free,1,3,Trash recovery,Bulk download
R-007,Consultant,Team,9,4,Search,Calendar invites
R-008,Studio owner,Free,5,4,Save attachment to Drive,Custom domains
R-009,Engineer,Free,3,4,Keyboard shortcuts,API access
R-010,Marketing lead,Team,8,5,Shared link pages,Link analytics
R-011,Founder,Free,6,4,Calm interface,Dark mode
R-012,Photographer,Free,1,3,Large file uploads,Client galleries
`
  );

  const designTokensJson = textAsset(
    'Design tokens.json',
    'application/json',
    JSON.stringify(
      {
        color: {
          brand: { cobalt: '#3454F5', cobaltDeep: '#2946D8', mist: '#EEF2FF' },
          ink: { midnight: '#101A3F', slate: '#334155', muted: '#64748B', faint: '#94A3B8' },
          surface: { paper: '#F5F3EE', canvas: '#F7F7F5', white: '#FFFFFF' },
          accent: { coral: '#FF6B5E', amber: '#FFD36E', teal: '#0E9384' },
          semantic: { success: '#0E9384', warning: '#D97706', danger: '#DC2626' },
        },
        typography: {
          display: { family: 'Plus Jakarta Sans Variable', weights: [600, 700, 800], tracking: '-0.02em' },
          body: { family: 'Inter Variable', weights: [400, 500, 600, 700], lineHeight: 1.6 },
        },
        radius: { sm: 8, md: 12, lg: 16, xl: 22, pill: 999 },
        shadow: {
          card: '0 1px 2px rgba(16,26,63,.04), 0 12px 28px -18px rgba(16,26,63,.25)',
          pop: '0 20px 50px -18px rgba(16,26,63,.35)',
        },
        spacing: { unit: 4, scale: [4, 8, 12, 16, 20, 24, 32, 40, 48, 64] },
        motion: { fast: '120ms ease-out', base: '180ms ease-out', slow: '280ms cubic-bezier(.2,.8,.2,1)' },
      },
      null,
      2
    )
  );

  const budgetCsv = textAsset(
    'Budget.csv',
    'text/csv',
    `
category,owner,annual_budget,spent_to_date,remaining,notes
Payroll,Alex Morgan,480000,352000,128000,Team of six including founders
Design partners,Lumen Studio,72000,39000,33000,Brand and launch retainer
Software,Daniel Okafor,24000,14820,9180,Analytics and collaboration tools
Hosting and infrastructure,Daniel Okafor,36000,21100,14900,Scales with storage and mail volume
Travel and offsites,Priya Nair,18000,9400,8600,Lake house offsite included
Marketing and launch,Priya Nair,30000,11250,18750,Launch assets and community events
Legal and finance,Alex Morgan,12000,5200,6800,Partnership agreement and accounting
Learning and wellbeing,All managers,10000,3100,6900,Books courses and team lunches
`
  );

  const launchChecklist = textAsset(
    'Launch checklist.md',
    'text/markdown',
    `
# Launch checklist · LetzMail 2.0

Owner: Alex Morgan · Target window: last two weeks of ${monthName}

## Product
- [x] Save to Drive action on every email attachment
- [x] Attach from Drive inside the composer
- [x] Public share pages with preview and download
- [x] Shared view in the Drive sidebar
- [ ] Empty Trash confirmation shows exactly what will be freed
- [ ] Keyboard shortcut for unified search

## Design
- [x] Brand guidelines approved by Lumen Studio
- [x] Launch hero exported at 1200 × 760
- [x] Empty states for Inbox, Sent, Starred, and Trash
- [ ] Final pass on mobile composer spacing
- [ ] Dark mode contrast audit

## Content
- [x] Welcome email for new accounts
- [x] In-app release notes
- [ ] Customer story from pilot interviews
- [ ] Launch post and changelog entry

## Launch day
- [ ] Freeze non-critical changes at 17:00 the day before
- [ ] Send announcement to the pilot group
- [ ] Watch error rates and storage uploads for two hours
- [ ] Post launch note in the team room
`
  );

  const packingList = textAsset(
    'Packing list.md',
    'text/markdown',
    `
# Lake House packing list

## Everyone
- Comfortable shoes for the lake loop
- Warm layer for the firepit
- Reusable water bottle
- Notebook and pen for the Friday roadmap session
- Phone charger (cabins have outlets, the terrace does not)

## Nice to have
- Swimwear (the lake is cold, the brave still swim)
- Board games for Saturday evening
- A snack from your hometown to share
- Headphones for quiet build time

## Leave at home
- Laptops for Saturday after the demo breakfast
- Anything that needs a meeting room
- The urge to check Slack

See you at the station at 15:00!
`
  );

  return {
    launchHero,
    brandPalette,
    moodboard,
    lakeMap,
    oldLogos,
    welcomeMd,
    interviewNotes,
    surveyCsv,
    designTokensJson,
    budgetCsv,
    launchChecklist,
    packingList,
  };
}
