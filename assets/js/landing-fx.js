// Landing page animations: falling parachutes with coins / gifts / cash,
// rising coins, the live claim card (counter, countdown, claim bursts).
// Purely decorative. All markup here is static (no user data).
(function () {
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const rand = (a, b) => a + Math.random() * (b - a);
  const pick = (arr) => arr[Math.floor(Math.random() * arr.length)];

  // ---------------------------------------------------------------
  // SVG artwork
  // ---------------------------------------------------------------
  const CANOPIES = [
    ['#00ffe0', '#0aa89a'],
    ['#ffd76a', '#e0a100'],
    ['#a68bff', '#6b4fe0'],
    ['#ff7aa8', '#d63d73'],
    ['#7dd3ff', '#2f8fd6'],
  ];
  const COINS = [
    ['Ξ', '#a9b8ff', '#5a6fe0', '#0e1650'],
    ['◎', '#9cf5d6', '#8b4dff', '#1c0b3d'],
    ['₿', '#ffc061', '#f08a00', '#3d1f00'],
    ['$', '#9ff2c1', '#1fae5e', '#04301a'],
    ['D', '#8ffff0', '#00b8a3', '#002b26'],
  ];

  let uid = 0;
  function payloadSVG(kind) {
    const id = `g${uid++}`;
    if (kind === 'gift') {
      return `<g transform="translate(30 88)">
        <rect x="-15" y="0" width="30" height="24" rx="3" fill="#ff5d8f"/>
        <rect x="-17" y="-6" width="34" height="9" rx="2" fill="#ff8fb2"/>
        <rect x="-3" y="-6" width="6" height="30" fill="#ffd76a"/>
        <path d="M0 -6 C -10 -16 -16 -8 0 -6 C 10 -16 16 -8 0 -6" fill="none" stroke="#ffd76a" stroke-width="3"/>
      </g>`;
    }
    if (kind === 'cash') {
      return `<g transform="translate(30 92) rotate(-8)">
        <rect x="-20" y="-3" width="40" height="22" rx="3" fill="#1fae5e"/>
        <rect x="-17" y="0" width="34" height="16" rx="2" fill="none" stroke="#9ff2c1" stroke-width="1.5"/>
        <circle cx="0" cy="8" r="5" fill="#9ff2c1"/>
        <text x="0" y="11.5" text-anchor="middle" font-size="9" font-weight="800" fill="#04301a" font-family="Inter,sans-serif">$</text>
      </g>`;
    }
    if (kind === 'crate') {
      return `<g transform="translate(30 88)">
        <rect x="-15" y="0" width="30" height="24" rx="2" fill="#b07a3c"/>
        <path d="M-15 0 L15 24 M15 0 L-15 24" stroke="#7a5122" stroke-width="2.5"/>
        <rect x="-15" y="0" width="30" height="24" rx="2" fill="none" stroke="#7a5122" stroke-width="2.5"/>
        <circle cx="0" cy="12" r="7" fill="#ffd76a" stroke="#d99a00" stroke-width="1.5"/>
        <text x="0" y="15.5" text-anchor="middle" font-size="9" font-weight="800" fill="#3a2600" font-family="Inter,sans-serif">$</text>
      </g>`;
    }
    const [sym, c1, c2, ink] = pick(COINS);
    return `<defs><radialGradient id="${id}" cx="35%" cy="30%" r="75%">
        <stop offset="0" stop-color="#fffbe6"/><stop offset=".3" stop-color="${c1}"/><stop offset="1" stop-color="${c2}"/></radialGradient></defs>
      <g transform="translate(30 100)">
        <circle r="15" fill="url(#${id})" stroke="rgba(0,0,0,.25)" stroke-width="1.5"/>
        <circle r="11" fill="none" stroke="rgba(255,255,255,.45)" stroke-width="1.2"/>
        <text y="5.5" text-anchor="middle" font-size="15" font-weight="800" fill="${ink}" font-family="Inter,sans-serif">${sym}</text>
      </g>`;
  }

  function chuteSVG(kind = pick(['coin', 'coin', 'gift', 'cash', 'crate'])) {
    const [a, b] = pick(CANOPIES);
    const ay = kind === 'coin' ? 85 : 88;
    return `<svg viewBox="0 0 60 120" width="100%" height="100%" xmlns="http://www.w3.org/2000/svg">
      <path d="M2 30 C2 8 58 8 58 30 Q51 25 44 30 Q37 25 30 30 Q23 25 16 30 Q9 25 2 30 Z" fill="${a}"/>
      <path d="M16 30 Q23 25 30 30 C30 14 26 9 30 9 C22 9 16 18 16 30 Z" fill="${b}" opacity=".9"/>
      <path d="M44 30 Q37 25 30 30 C30 14 34 9 30 9 C38 9 44 18 44 30 Z" fill="${b}" opacity=".9"/>
      <path d="M2 30 C2 8 58 8 58 30" fill="none" stroke="rgba(255,255,255,.35)" stroke-width="1"/>
      <g stroke="rgba(230,240,255,.55)" stroke-width="0.9">
        <line x1="3" y1="30" x2="27" y2="${ay}"/><line x1="16" y1="30" x2="28" y2="${ay}"/>
        <line x1="44" y1="30" x2="32" y2="${ay}"/><line x1="57" y1="30" x2="33" y2="${ay}"/>
      </g>
      ${payloadSVG(kind)}
    </svg>`;
  }

  // brand + card logo
  const brand = document.getElementById('brand-chute');
  if (brand) brand.innerHTML = chuteSVG('coin');
  const ccLogo = document.getElementById('cc-logo');
  if (ccLogo) ccLogo.innerHTML = chuteSVG('gift');

  // ---------------------------------------------------------------
  // Falling parachutes + rising coins
  // ---------------------------------------------------------------
  const sky = document.getElementById('sky');
  const MAX_DROPS = window.innerWidth < 700 ? 7 : 13;

  function spawnDrop(progress = 0) {
    if (!sky || sky.childElementCount > MAX_DROPS + 8) return;
    const small = window.innerWidth < 700;
    const depth = Math.random(); // 0 far, 1 near
    const size = (small ? 30 : 42) + depth * (small ? 34 : 54);
    const dur = rand(14, 24) - depth * 4;
    const el = document.createElement('div');
    el.className = 'drop';
    el.style.left = `${rand(-2, 96)}vw`;
    el.style.width = `${size}px`;
    el.style.height = `${size * 2}px`;
    el.style.opacity = String(0.25 + depth * 0.5);
    el.style.filter = depth < 0.35 ? `blur(${(0.35 - depth) * 4}px)` : '';
    el.style.zIndex = String(Math.round(depth * 10));
    el.style.animationDuration = `${dur}s`;
    el.style.animationDelay = `${-progress * dur}s`;
    el.innerHTML = `<span class="sway" style="animation-duration:${rand(2.4, 4.2)}s;animation-delay:${-rand(0, 3)}s">${chuteSVG()}</span>`;
    el.addEventListener('animationend', (e) => { if (e.target === el) el.remove(); });
    sky.appendChild(el);
  }

  function spawnFloat(progress = 0) {
    if (!sky) return;
    const [sym, c] = pick([['Ξ', 'eth'], ['◎', 'sol'], ['₿', 'btc'], ['$', 'usd'], ['D', 'drop']]);
    const el = document.createElement('div');
    el.className = 'float';
    const dur = rand(12, 20);
    el.style.left = `${rand(0, 98)}vw`;
    el.style.animationDuration = `${dur}s`;
    el.style.animationDelay = `${-progress * dur}s`;
    el.style.transform = `scale(${rand(0.55, 1.05)})`;
    el.innerHTML = `<i class="coin ${c}">${sym}</i>`;
    el.addEventListener('animationend', () => el.remove());
    sky.appendChild(el);
  }

  if (!reduced && sky) {
    for (let i = 0; i < MAX_DROPS; i++) spawnDrop(Math.random());
    for (let i = 0; i < 5; i++) spawnFloat(Math.random());
    setInterval(() => { if (!document.hidden && sky.querySelectorAll('.drop').length < MAX_DROPS) spawnDrop(); }, 1500);
    setInterval(() => { if (!document.hidden) spawnFloat(); }, 2600);
  }

  // ---------------------------------------------------------------
  // Claim card
  // ---------------------------------------------------------------
  const counter = document.getElementById('cc-counter');
  const usd = document.getElementById('cc-usd');
  const points = document.getElementById('cc-points');
  const countdown = document.getElementById('cc-countdown');
  const claimBtn = document.getElementById('claim-btn');
  const feed = document.getElementById('feed');
  const TARGET = 73687.78;
  const PRICE = 0.42;
  const fmt = (n, d = 2) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
  let amount = 0;
  let pts = 125400;

  function show() {
    if (counter) counter.textContent = fmt(amount);
    if (usd) usd.textContent = fmt(amount * PRICE, 0);
  }

  function countUp() {
    const start = performance.now();
    const ms = 2600;
    const step = (t) => {
      const k = Math.min(1, (t - start) / ms);
      amount = TARGET * (1 - Math.pow(1 - k, 3));
      show();
      if (k < 1) requestAnimationFrame(step);
      else { amount = TARGET; show(); afterCount(); }
    };
    requestAnimationFrame(step);
  }

  function afterCount() {
    if (reduced) return;
    setInterval(() => {
      if (document.hidden) return;
      amount += rand(0.4, 3.6);
      pts += Math.round(rand(5, 60));
      show();
      if (points) points.textContent = pts.toLocaleString('en-US');
    }, 2200);
    setTimeout(claimPop, 900);
    setInterval(() => { if (!document.hidden) claimPop(); }, 4800);
  }

  function claimPop() {
    if (!claimBtn) return;
    claimBtn.classList.remove('pop');
    void claimBtn.offsetWidth;
    claimBtn.classList.add('pop');
    const box = claimBtn.parentElement;
    for (let i = 0; i < 12; i++) {
      const b = document.createElement('span');
      b.className = 'burst';
      const ang = rand(-Math.PI * 0.95, -Math.PI * 0.05);
      const dist = rand(70, 150);
      b.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
      b.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
      b.style.setProperty('--rot', `${rand(-360, 360)}deg`);
      b.style.animationDelay = `${rand(0, 0.12)}s`;
      const [sym, c] = pick([['D', 'drop'], ['D', 'drop'], ['$', 'usd'], ['Ξ', 'eth'], ['◎', 'sol']]);
      b.innerHTML = `<i class="coin ${c}">${sym}</i>`;
      b.addEventListener('animationend', () => b.remove());
      box.appendChild(b);
    }
    if (feed) {
      const item = document.createElement('span');
      item.className = 'feed-item';
      item.textContent = `+${fmt(rand(120, 2400), 0)} $DROP claimed`;
      item.addEventListener('animationend', () => item.remove());
      feed.appendChild(item);
    }
  }

  // countdown: 2d 14h 32m from now, ticking every second
  const end = Date.now() + ((2 * 24 + 14) * 3600 + 32 * 60) * 1000;
  function tick() {
    if (!countdown) return;
    const s = Math.max(0, Math.floor((end - Date.now()) / 1000));
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    const sec = s % 60;
    countdown.textContent = `${d}d ${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }
  tick();
  if (!reduced) setInterval(tick, 1000);

  if (reduced) { amount = TARGET; show(); } else setTimeout(countUp, 500);
})();
