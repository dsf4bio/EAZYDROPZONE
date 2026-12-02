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
  // $EDZ points scene: the actions around the coin send their +N into it,
  // the counter grows, the ring fills and "Level up!" pops. Decorative,
  // small numbers, loops.
  // ---------------------------------------------------------------
  const stage = document.getElementById('pts-stage');
  if (stage) {
    const LEVELS = [[0, 'Rookie'], [100, 'Scout'], [250, 'Farmer'], [500, 'Hunter'], [1000, 'Pro'], [2500, 'Whale']];
    const coinEl = document.getElementById('pts-coin');
    const totalEl = document.getElementById('pts-total');
    const levelEl = document.getElementById('pts-level');
    const barEl = document.getElementById('pts-bar');
    const fx = document.getElementById('pts-fx');
    const sats = Array.from(stage.querySelectorAll('.pts-sat'));
    const START = 930;
    const CIRC = 339.3;
    let total = START;
    let lastLevel = null;

    const levelOf = (v) => {
      let i = 0;
      while (i + 1 < LEVELS.length && v >= LEVELS[i + 1][0]) i++;
      return i;
    };
    const paintPts = (fromLevelUp = false) => {
      const i = levelOf(total);
      const [from, name] = LEVELS[i];
      const to = LEVELS[i + 1]?.[0] ?? from + 1000;
      totalEl.textContent = total.toLocaleString('en-US');
      levelEl.textContent = name;
      barEl.style.strokeDashoffset = String(CIRC * (1 - (total - from) / (to - from)));
      if (lastLevel !== null && i > lastLevel && !fromLevelUp) {
        const pop = document.createElement('span');
        pop.className = 'pts-levelup';
        pop.textContent = `Level up! ${LEVELS[lastLevel][1]} → ${name}`;
        pop.addEventListener('animationend', () => pop.remove());
        fx.appendChild(pop);
      }
      lastLevel = i;
    };

    const sparks = (x, y) => {
      for (let k = 0; k < 10; k++) {
        const sp = document.createElement('span');
        sp.className = 'pts-spark';
        const ang = Math.random() * Math.PI * 2;
        const dist = 40 + Math.random() * 50;
        sp.style.left = `${x - 4}px`;
        sp.style.top = `${y - 4}px`;
        sp.style.setProperty('--dx', `${Math.cos(ang) * dist}px`);
        sp.style.setProperty('--dy', `${Math.sin(ang) * dist}px`);
        sp.addEventListener('animationend', () => sp.remove());
        fx.appendChild(sp);
      }
    };

    const fire = () => {
      const sat = sats[Math.floor(Math.random() * sats.length)];
      const amt = Number(sat.dataset.amt);
      const sr = stage.getBoundingClientRect();
      const a = sat.getBoundingClientRect();
      const c = coinEl.getBoundingClientRect();
      const x0 = a.left + a.width / 2 - sr.left;
      const y0 = a.top + a.height / 2 - sr.top;
      const x1 = c.left + c.width / 2 - sr.left;
      const y1 = c.top + c.height / 2 - sr.top;
      sat.classList.add('fire');
      setTimeout(() => sat.classList.remove('fire'), 500);
      const chip = document.createElement('span');
      chip.className = 'pts-fly';
      chip.textContent = `+${amt}`;
      chip.style.transform = `translate(${x0}px, ${y0}px) translate(-50%, -50%) scale(.8)`;
      fx.appendChild(chip);
      requestAnimationFrame(() => requestAnimationFrame(() => {
        chip.style.transform = `translate(${x1}px, ${y1}px) translate(-50%, -50%) scale(.4)`;
        chip.style.opacity = '0.2';
      }));
      setTimeout(() => {
        chip.remove();
        total += amt;
        coinEl.classList.remove('hit');
        void coinEl.offsetWidth;
        coinEl.classList.add('hit');
        sparks(x1, y1);
        paintPts();
        if (total > 1180) { // loop: back to the start, quietly
          setTimeout(() => { total = START; lastLevel = null; paintPts(true); }, 2400);
        }
      }, 900);
    };

    paintPts(true);
    if (!reduced) {
      let timer = null;
      const run = (on) => {
        if (on && !timer) timer = setInterval(() => { if (!document.hidden) fire(); }, 1100);
        if (!on && timer) { clearInterval(timer); timer = null; }
      };
      if ('IntersectionObserver' in window) {
        new IntersectionObserver((entries) => run(entries.some((e) => e.isIntersecting)), { threshold: 0.2 }).observe(stage);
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
