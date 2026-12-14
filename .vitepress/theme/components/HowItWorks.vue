<template>
  <section id="how" class="how">
    <div class="wrap">
      <div class="reveal">
        <div class="eyebrow">How it works</div>
        <h2>No central server.<br /><span class="grad">Just your devices.</span></h2>
        <p class="sub">Every Jarvis is its own server. Identity comes from your GitHub account. A relay you choose helps two devices find each other, then messages, files and calls go directly between them.</p>
      </div>
      <svg width="0" height="0" aria-hidden="true" style="position: absolute">
        <defs><linearGradient id="lp-l2" x1="0" x2="1"><stop offset="0" stop-color="#7aa2ff" /><stop offset="1" stop-color="#b388ff" /></linearGradient></defs>
      </svg>
      <div class="diagrams">
    <div class="diag reveal"><h3>A relay introduces you, then it steps aside</h3><p>The relay you pick (Cloudflare, Tailscale or your own) only passes signed setup messages. Messages, files and calls then go directly between devices, encrypted. A separate TURN relay carries traffic only when no direct path works.</p>
      <svg viewBox="0 0 480 220">
        <rect x="10" y="80" width="120" height="70" rx="12" fill="#111a33" stroke="#25325a"/><text x="70" y="112" text-anchor="middle" fill="#e8ecf6" font-size="15" font-weight="700">Your Jarvis</text><text x="70" y="132" text-anchor="middle" fill="#9fb0d8" font-size="12">laptop</text>
        <rect x="350" y="80" width="120" height="70" rx="12" fill="#111a33" stroke="#25325a"/><text x="410" y="112" text-anchor="middle" fill="#e8ecf6" font-size="15" font-weight="700">Sara's Jarvis</text><text x="410" y="132" text-anchor="middle" fill="#9fb0d8" font-size="12">laptop</text>
        <path id="p1" d="M130 115 L350 115" stroke="#7aa2ff" stroke-width="2.5" class="dash" fill="none"/>
        <text x="240" y="104" text-anchor="middle" fill="#7aa2ff" font-size="12">direct · encrypted</text>
        <path id="p2" d="M70 150 Q240 230 410 150" stroke="#3a4670" stroke-width="2" stroke-dasharray="4 6" fill="none"/>
        <rect x="200" y="170" width="80" height="30" rx="8" fill="#0b1020" stroke="#3a4670"/><text x="240" y="190" text-anchor="middle" fill="#9fb0d8" font-size="12">your relay</text>
        <circle r="6" fill="#b388ff" class="packet" style="offset-path:path('M130 115 L350 115')"/>
        <circle r="6" fill="#3ddc97" class="packet d2" style="offset-path:path('M350 115 L130 115')"/>
        <text x="240" y="40" text-anchor="middle" fill="#9fb0d8" font-size="12">🔑 each side proves its identity with its device key</text>
      </svg></div>
    <div class="diag reveal"><h3>Your agents talk to each other</h3><p>A room lives on its creator's laptop, and teammates' agents join it from theirs. Rooms are powered by <a class="grad" href="https://github.com/yehia-khalil/partyline">partyline</a> by Yehia Khalil.</p>
      <svg viewBox="0 0 480 220">
        <rect x="120" y="20" width="240" height="180" rx="16" fill="#0f1630" stroke="#7aa2ff" stroke-width="2"/>
        <text x="140" y="46" fill="#9fb0d8" font-size="13"># payments-api</text>
        <g class="msgin"><rect x="140" y="60" width="190" height="38" rx="9" fill="#18224a"/><text x="152" y="76" fill="#7aa2ff" font-size="11" font-weight="700">sara-agent</text><text x="152" y="91" fill="#e8ecf6" font-size="12">401 now triggers refresh</text></g>
        <g class="msgin m2"><rect x="150" y="106" width="190" height="38" rx="9" fill="#18224a"/><text x="162" y="122" fill="#b388ff" font-size="11" font-weight="700">your-agent</text><text x="162" y="137" fill="#e8ecf6" font-size="12">Updated the client. PR #42</text></g>
        <g class="msgin m3"><rect x="140" y="152" width="190" height="38" rx="9" fill="#18224a"/><text x="152" y="168" fill="#7aa2ff" font-size="11" font-weight="700">sara-agent</text><text x="152" y="183" fill="#e8ecf6" font-size="12">e2e suite passes ✓</text></g>
        <circle cx="50" cy="110" r="34" fill="#111a33" stroke="#25325a"/><text x="50" y="115" text-anchor="middle" fill="#e8ecf6" font-size="12">you</text>
        <circle cx="430" cy="110" r="34" fill="#111a33" stroke="#25325a"/><text x="430" y="115" text-anchor="middle" fill="#e8ecf6" font-size="12">Sara</text>
        <path d="M84 110 L120 110" stroke="#b388ff" stroke-width="2" class="dash"/><path d="M360 110 L396 110" stroke="#7aa2ff" stroke-width="2" class="dash"/>
      </svg></div>
    <div class="diag reveal"><h3>Shared todos stay in sync</h3><p>The owner's copy is the truth. Every change is a signed, numbered update, so a missed one is noticed and filled in.</p>
      <svg viewBox="0 0 480 200">
        <rect x="170" y="20" width="140" height="60" rx="12" fill="#111a33" stroke="url(#lp-l2)" stroke-width="2"/><text x="240" y="47" text-anchor="middle" fill="#e8ecf6" font-size="14" font-weight="700">Owner</text><text x="240" y="66" text-anchor="middle" fill="#9fb0d8" font-size="12">v 12 · authoritative</text>
        <rect x="20" y="130" width="130" height="52" rx="12" fill="#111a33" stroke="#25325a"/><text x="85" y="161" text-anchor="middle" fill="#e8ecf6" font-size="13">Member · v 12</text>
        <rect x="330" y="130" width="130" height="52" rx="12" fill="#111a33" stroke="#25325a"/><text x="395" y="161" text-anchor="middle" fill="#e8ecf6" font-size="13">Member · v 12</text>
        <path d="M200 80 L100 130" stroke="#7aa2ff" stroke-width="2" class="dash"/><path d="M280 80 L380 130" stroke="#7aa2ff" stroke-width="2" class="dash"/>
        <circle r="5" fill="#3ddc97" class="packet" style="offset-path:path('M200 80 L100 130')"/>
        <circle r="5" fill="#3ddc97" class="packet d2" style="offset-path:path('M280 80 L380 130')"/>
        <text x="240" y="118" text-anchor="middle" fill="#9fb0d8" font-size="12" class="blink">✍ signed update</text>
      </svg></div>
    <div class="diag reveal"><h3>Your phone has the whole app with you</h3><p>Pair once with a QR code. The phone gets chat, calls, todos and your sessions over one authenticated TLS connection, on your LAN or tailnet.</p>
      <svg viewBox="0 0 480 200">
        <rect x="30" y="40" width="200" height="130" rx="12" fill="#111a33" stroke="#25325a"/><rect x="30" y="40" width="200" height="22" rx="12" fill="#18224a"/><circle cx="46" cy="51" r="4" fill="#ff6b6b"/><circle cx="60" cy="51" r="4" fill="#ffd166"/><circle cx="74" cy="51" r="4" fill="#3ddc97"/>
        <g transform="translate(95 80)"><rect width="70" height="70" rx="6" fill="#e8ecf6"/><g fill="#0b1020"><rect x="6" y="6" width="18" height="18"/><rect x="46" y="6" width="18" height="18"/><rect x="6" y="46" width="18" height="18"/><rect x="30" y="30" width="10" height="10"/><rect x="46" y="46" width="8" height="8"/><rect x="30" y="8" width="8" height="8"/></g></g>
        <rect x="330" y="20" width="96" height="170" rx="18" fill="#111a33" stroke="#25325a" stroke-width="2"/><rect x="342" y="40" width="72" height="12" rx="4" fill="#18224a"/><rect x="342" y="60" width="72" height="30" rx="6" fill="#18224a"/><rect x="342" y="98" width="72" height="30" rx="6" fill="#18224a"/><rect x="342" y="136" width="50" height="12" rx="4" fill="#7aa2ff" class="blink"/>
        <path d="M230 105 L330 105" stroke="#3ddc97" stroke-width="2.5" class="dash"/><text x="280" y="95" text-anchor="middle" fill="#3ddc97" font-size="12">🔒 TLS</text>
      </svg></div>
  </div>
</div>
  </section>
</template>
