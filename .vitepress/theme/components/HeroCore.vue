<template>
  <div class="core" aria-hidden="true">
    <svg viewBox="0 0 520 520">
      <defs>
        <radialGradient id="lp-g" cx="50%" cy="50%" r="50%">
          <stop offset="0" stop-color="#7aa2ff" stop-opacity=".55" />
          <stop offset="1" stop-color="#7aa2ff" stop-opacity="0" />
        </radialGradient>
        <linearGradient id="lp-l" x1="0" x2="1">
          <stop offset="0" stop-color="#7aa2ff" />
          <stop offset="1" stop-color="#b388ff" />
        </linearGradient>
      </defs>
      <circle cx="260" cy="260" r="150" fill="url(#lp-g)" class="pulse" />
      <circle cx="260" cy="260" r="110" fill="none" stroke="#25325a" stroke-dasharray="3 7" />
      <circle cx="260" cy="260" r="170" fill="none" stroke="#25325a" />
      <circle cx="260" cy="260" r="235" fill="none" stroke="#1b2647" stroke-dasharray="2 10" />
      <g class="orbit"><circle cx="370" cy="260" r="11" fill="#3ddc97" /><circle cx="150" cy="260" r="8" fill="#7aa2ff" /></g>
      <g class="orbit r2"><circle cx="260" cy="90" r="13" fill="#b388ff" /><circle cx="380" cy="380" r="9" fill="#7aa2ff" /><circle cx="140" cy="380" r="7" fill="#3ddc97" /></g>
      <g class="orbit r3"><circle cx="495" cy="260" r="7" fill="#b388ff" /><circle cx="25" cy="260" r="10" fill="#7aa2ff" /></g>
      <circle cx="260" cy="260" r="62" fill="#0d1429" stroke="url(#lp-l)" stroke-width="3" />
      <text x="260" y="276" text-anchor="middle" font-size="44" font-weight="800" fill="#7aa2ff" font-family="-apple-system,sans-serif">J</text>
    </svg>
    <div class="chip" style="top: 12%; left: -4%"><span class="dot"></span>claude · payments-api · editing</div>
    <div class="chip" style="top: 46%; right: -6%; animation-delay: -2s"><span class="dot" style="background: #b388ff"></span>sara-agent → your-agent</div>
    <div class="chip" style="bottom: 10%; left: 4%; animation-delay: -4s">✓ Fix token refresh · 2/3</div>
  </div>
</template>
