// Landing page 2D details: small parachute icons and the dashboard preview
// (tasks ticked one by one). The 3D scene is in landing-3d.js.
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
    ['E', '#fff3c4', '#f5c542', '#7a4f00'],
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
  // Dashboard preview: tasks get ticked one by one, progress and points
  // grow a little. Decorative only.
  // ---------------------------------------------------------------
  const tasks = Array.from(document.querySelectorAll('#bc-tasks li'));
  const doneEl = document.getElementById('bc-done');
  const bar = document.getElementById('bc-bar');
  const ptsEl = document.getElementById('bc-pts');
  const feed = document.getElementById('feed');
  let pts = 1248;

  function paint() {
    const done = tasks.filter((t) => t.classList.contains('done')).length;
    if (doneEl) doneEl.textContent = String(done);
    if (bar) bar.style.width = `${(done / Math.max(1, tasks.length)) * 100}%`;
    if (ptsEl) ptsEl.textContent = pts.toLocaleString('en-US');
  }

  function tickNext() {
    const next = tasks.find((t) => !t.classList.contains('done'));
    if (!next) {
      // new day: start again
      tasks.forEach((t, i) => t.classList.toggle('done', i === 0));
      paint();
      return;
    }
    next.classList.add('done', 'just');
    setTimeout(() => next.classList.remove('just'), 900);
    pts += 1;
    paint();
    if (feed) {
      const item = document.createElement('span');
      item.className = 'feed-item';
      item.textContent = `✓ ${next.querySelector('b')?.textContent || 'Task'} done`;
      item.addEventListener('animationend', () => item.remove());
      feed.appendChild(item);
    }
  }

  paint();
  if (!reduced) setInterval(() => { if (!document.hidden) tickNext(); }, 2600);

  // ---------------------------------------------------------------
  // $EDZ member card: points tick up a little (+1, +2, +10…), the streak
  // and the rank move now and then. Decorative, small numbers, loops,
  // runs only when visible.
  // ---------------------------------------------------------------
  const card = document.getElementById('member-card');
  if (card) {
    const ptsEl = document.getElementById('mc-pts');
    const plusEl = document.getElementById('mc-plus');
    const streakEl = document.getElementById('mc-streak');
    const rankEl = document.getElementById('mc-rank');
    const GAINS = [1, 1, 2, 2, 10, 1, 5];
    const START = { pts: 1248, streak: 12, rank: 128 };
    let st = { ...START };
    let step = 0;
    const bump = (node, text) => {
      node.textContent = text;
      node.classList.add('bump');
      setTimeout(() => node.classList.remove('bump'), 900);
    };
    const tick = () => {
      const g = GAINS[step % GAINS.length];
      step += 1;
      st.pts += g;
      ptsEl.textContent = st.pts.toLocaleString('en-US');
      plusEl.textContent = `+${g}`;
      plusEl.classList.remove('show');
      void plusEl.offsetWidth;
      plusEl.classList.add('show');
      if (step % 4 === 0 && st.rank > 100) bump(rankEl, `#${(st.rank -= 1 + Math.floor(Math.random() * 3))}`);
      if (step % 9 === 0) bump(streakEl, `${(st.streak += 1)} days`);
      if (step >= 36) { // loop quietly
        st = { ...START };
        step = 0;
        ptsEl.textContent = st.pts.toLocaleString('en-US');
        rankEl.textContent = `#${st.rank}`;
        streakEl.textContent = `${st.streak} days`;
      }
    };
    if (!reduced) {
      let timer = null;
      const run = (on) => {
        if (on && !timer) timer = setInterval(() => { if (!document.hidden) tick(); }, 1600);
        if (!on && timer) { clearInterval(timer); timer = null; }
      };
      if ('IntersectionObserver' in window) {
        new IntersectionObserver((entries) => run(entries.some((e) => e.isIntersecting)), { threshold: 0.2 }).observe(card);
      } else run(true);
    }
  }

  // reveal sections on scroll
  const sections = document.querySelectorAll('.reveal');
  if (reduced || !('IntersectionObserver' in window)) {
    sections.forEach((s) => s.classList.add('in'));
  } else {
    const io = new IntersectionObserver((entries) => {
      entries.forEach((e) => { if (e.isIntersecting) { e.target.classList.add('in'); io.unobserve(e.target); } });
    }, { rootMargin: '0px 0px -10% 0px' });
    sections.forEach((s) => io.observe(s));
  }
})();
