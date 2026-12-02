// 3D background for the landing page (Three.js, WebGL).
// A few metallic crypto coins and three parachutes carrying a coin or a
// gift, lit by a studio environment with neon rim lights. Decorative only.
// If WebGL or the library is unavailable the page simply has no 3D layer.

const canvas = document.getElementById('gl');
const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

(async () => {
  if (!canvas) return;
  let THREE, RoomEnvironment;
  try {
    THREE = await import('three');
    ({ RoomEnvironment } = await import('three/addons/environments/RoomEnvironment.js'));
  } catch (err) {
    console.warn('3D scene disabled:', err);
    return;
  }

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true, powerPreference: 'high-performance' });
  } catch (err) {
    console.warn('WebGL unavailable:', err);
    return;
  }

  const small = window.innerWidth < 760;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, small ? 1.5 : 1.75));
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.25;
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0x04050c, 24, 38);
  const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
  camera.position.set(0, 0, small ? 22 : 16);

  // Studio reflections + neon rim lights
  const pmrem = new THREE.PMREMGenerator(renderer);
  scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environmentIntensity = 1.35;
  scene.add(new THREE.HemisphereLight(0x9fdcff, 0x0b0d1a, 0.35));
  const key = new THREE.DirectionalLight(0xffffff, 1.4);
  key.position.set(4, 6, 8);
  scene.add(key);
  const rimCyan = new THREE.PointLight(0x00ffe0, 60, 40, 2);
  rimCyan.position.set(-8, 2, -4);
  scene.add(rimCyan);
  const rimViolet = new THREE.PointLight(0x8a5cff, 50, 40, 2);
  rimViolet.position.set(9, -4, -3);
  scene.add(rimViolet);

  // ---------------------------------------------------------------
  // Textures drawn on canvas
  // ---------------------------------------------------------------
  function canvasTexture(size, draw, srgb = true) {
    const c = document.createElement('canvas');
    c.width = c.height = size;
    draw(c.getContext('2d'), size);
    const t = new THREE.CanvasTexture(c);
    if (srgb) t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = renderer.capabilities.getMaxAnisotropy();
    return t;
  }

  const COIN_STYLES = {
    drop: { sym: 'E', base: ['#fff3c4', '#f5c542', '#b07a10'], ink: '#7a4f00' },
    // real token logos (assets/img/tokens) on the faces
    eth: { sym: 'Ξ', img: '/assets/img/tokens/eth.svg', base: ['#f1f4ff', '#a9b4d6', '#5b6488'], ink: '#2b3366' },
    sol: { sym: '◎', img: '/assets/img/tokens/sol.svg', base: ['#3a3d4a', '#1d1f29', '#0b0c12'], ink: '#2a0f63' },
    btc: { sym: '₿', img: '/assets/img/tokens/btc.svg', base: ['#fff0d6', '#f7a52b', '#b5610a'], ink: '#5a2c00' },
  };

  function faceMaps(style) {
    const s = COIN_STYLES[style];
    const draw = (ctx, n, forBump) => {
      const r = n / 2;
      if (forBump) {
        ctx.fillStyle = '#808080';
        ctx.fillRect(0, 0, n, n);
      } else {
        const g = ctx.createRadialGradient(r * 0.7, r * 0.6, r * 0.05, r, r, r);
        g.addColorStop(0, s.base[0]);
        g.addColorStop(0.45, s.base[1]);
        g.addColorStop(1, s.base[2]);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, n, n);
      }
      // engraved rings
      ctx.lineWidth = n * 0.018;
      ctx.strokeStyle = forBump ? '#ffffff' : 'rgba(255,255,255,0.55)';
      ctx.beginPath(); ctx.arc(r, r, r * 0.86, 0, Math.PI * 2); ctx.stroke();
      ctx.lineWidth = n * 0.008;
      ctx.strokeStyle = forBump ? '#404040' : 'rgba(0,0,0,0.25)';
      ctx.beginPath(); ctx.arc(r, r, r * 0.8, 0, Math.PI * 2); ctx.stroke();
      // dots around
      for (let i = 0; i < 36; i++) {
        const a = (i / 36) * Math.PI * 2;
        ctx.fillStyle = forBump ? '#e0e0e0' : 'rgba(255,255,255,0.4)';
        ctx.beginPath(); ctx.arc(r + Math.cos(a) * r * 0.93, r + Math.sin(a) * r * 0.93, n * 0.007, 0, Math.PI * 2); ctx.fill();
      }
      if (s.img) return; // the logo is drawn when the image has loaded
      // raised symbol
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = `800 ${n * 0.5}px Inter, "Segoe UI", system-ui, sans-serif`;
      if (forBump) {
        ctx.fillStyle = '#ffffff';
        ctx.fillText(s.sym, r, r * 1.04);
      } else {
        ctx.fillStyle = 'rgba(255,255,255,0.65)';
        ctx.fillText(s.sym, r - n * 0.006, r * 1.04 - n * 0.006);
        ctx.fillStyle = s.ink;
        ctx.fillText(s.sym, r + n * 0.004, r * 1.04 + n * 0.004);
      }
    };
    const map = canvasTexture(512, (ctx, n) => draw(ctx, n, false));
    const bump = canvasTexture(512, (ctx, n) => draw(ctx, n, true), false);
    if (s.img) {
      const img = new Image();
      img.onload = () => {
        for (const [tex, forBump] of [[map, false], [bump, true]]) {
          const c = tex.image;
          const ctx = c.getContext('2d');
          const n = c.width;
          const d = n * 0.64;
          if (forBump) {
            ctx.fillStyle = '#ffffff';
            ctx.beginPath(); ctx.arc(n / 2, n / 2, d / 2, 0, Math.PI * 2); ctx.fill();
          } else {
            ctx.drawImage(img, (n - d) / 2, (n - d) / 2, d, d);
          }
          tex.needsUpdate = true;
        }
      };
      img.src = s.img;
    }
    return { map, bump };
  }

  // fine vertical ridges for the coin edge
  const ridges = canvasTexture(256, (ctx, n) => {
    for (let x = 0; x < n; x += 4) {
      ctx.fillStyle = (x / 4) % 2 ? '#ffffff' : '#000000';
      ctx.fillRect(x, 0, 4, n);
    }
  }, false);
  ridges.wrapS = ridges.wrapT = THREE.RepeatWrapping;
  ridges.repeat.set(40, 1);

  // ---------------------------------------------------------------
  // Coin: lathe body with raised rim + embossed faces
  // ---------------------------------------------------------------
  const H = 0.13;
  const inner = H * 0.62;
  const coinProfile = [
    [0, -inner], [0.79, -inner], [0.82, -H], [0.96, -H], [1, -H * 0.62],
    [1, H * 0.62], [0.96, H], [0.82, H], [0.79, inner], [0, inner],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const coinBodyGeo = new THREE.LatheGeometry(coinProfile, 96).rotateX(Math.PI / 2);
  const coinFaceGeo = new THREE.CircleGeometry(0.79, 96);

  const faceCache = {};
  function makeCoin(style = 'drop', scale = 1) {
    const s = COIN_STYLES[style];
    faceCache[style] ||= faceMaps(style);
    const { map, bump } = faceCache[style];
    const edgeColor = new THREE.Color(s.base[1]);
    const body = new THREE.Mesh(coinBodyGeo, new THREE.MeshPhysicalMaterial({
      color: edgeColor, metalness: 1, roughness: 0.28, bumpMap: ridges, bumpScale: 1.2, clearcoat: 0.4, clearcoatRoughness: 0.2,
    }));
    const faceMat = new THREE.MeshPhysicalMaterial({
      map, bumpMap: bump, bumpScale: 3, metalness: 0.95, roughness: 0.24, clearcoat: 0.6, clearcoatRoughness: 0.15,
    });
    const front = new THREE.Mesh(coinFaceGeo, faceMat);
    front.position.z = inner + 0.001;
    const back = new THREE.Mesh(coinFaceGeo, faceMat);
    back.position.z = -inner - 0.001;
    back.rotation.y = Math.PI;
    const g = new THREE.Group();
    g.add(body, front, back);
    g.scale.setScalar(scale);
    return g;
  }

  // ---------------------------------------------------------------
  // Gift box
  // ---------------------------------------------------------------
  function makeGift(color = 0xff5d8f, ribbon = 0xffd76a) {
    const g = new THREE.Group();
    const boxMat = new THREE.MeshPhysicalMaterial({ color, roughness: 0.35, clearcoat: 1, clearcoatRoughness: 0.1, sheen: 0.4 });
    const ribMat = new THREE.MeshPhysicalMaterial({ color: ribbon, metalness: 0.9, roughness: 0.25 });
    const box = new THREE.Mesh(new THREE.BoxGeometry(1, 0.8, 1), boxMat);
    const lid = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.22, 1.1), boxMat);
    lid.position.y = 0.48;
    const r1 = new THREE.Mesh(new THREE.BoxGeometry(0.18, 1.06, 1.12), ribMat);
    r1.position.y = 0.06;
    const r2 = new THREE.Mesh(new THREE.BoxGeometry(1.12, 1.06, 0.18), ribMat);
    r2.position.y = 0.06;
    const loopGeo = new THREE.TorusGeometry(0.2, 0.06, 12, 32);
    const l1 = new THREE.Mesh(loopGeo, ribMat);
    l1.position.set(-0.16, 0.72, 0); l1.rotation.set(0, Math.PI / 2, 0.6);
    const l2 = new THREE.Mesh(loopGeo, ribMat);
    l2.position.set(0.16, 0.72, 0); l2.rotation.set(0, Math.PI / 2, -0.6);
    g.add(box, lid, r1, r2, l1, l2);
    return g;
  }

  // ---------------------------------------------------------------
  // Parachute: billowed gores, scalloped hem, suspension lines
  // ---------------------------------------------------------------
  function makeParachute(colors, payload) {
    const R = 1.7;
    const thetaLen = Math.PI * 0.42;
    const GORES = 10;
    const geo = new THREE.SphereGeometry(R, 80, 20, 0, Math.PI * 2, 0, thetaLen);
    const pos = geo.attributes.position;
    const cols = [];
    const ca = new THREE.Color(colors[0]);
    const cb = new THREE.Color(colors[1]);
    const v = new THREE.Vector3();
    const rimY = R * Math.cos(thetaLen);
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i);
      const phi = Math.atan2(v.z, v.x) + Math.PI;
      const g = (phi / (Math.PI * 2)) * GORES;
      const t = g - Math.floor(g); // 0..1 inside the gore
      const bulge = Math.sin(Math.PI * t);
      const height = (v.y - rimY) / (R - rimY); // 0 at hem, 1 at top
      const k = 1 + 0.05 * bulge * (1 - height * 0.6);
      v.x *= k; v.z *= k;
      v.y -= 0.16 * bulge * Math.pow(1 - height, 3); // scalloped hem
      pos.setXYZ(i, v.x, v.y - rimY, v.z);
      const c = Math.floor(g) % 2 ? ca : cb;
      cols.push(c.r, c.g, c.b);
    }
    geo.setAttribute('color', new THREE.Float32BufferAttribute(cols, 3));
    geo.computeVertexNormals();
    const canopy = new THREE.Mesh(geo, new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: 0.62, metalness: 0, sheen: 0.35, sheenRoughness: 0.6, sheenColor: ca.clone().lerp(new THREE.Color(0xffffff), 0.4),
      clearcoat: 0.15, envMapIntensity: 0.45, side: THREE.DoubleSide,
    }));

    // top vent ring
    const vent = new THREE.Mesh(new THREE.TorusGeometry(0.22, 0.045, 10, 30), new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.4 }));
    vent.rotation.x = Math.PI / 2;
    vent.position.y = R - rimY - 0.02;

    const attachY = -2.4;
    const pts = [];
    const rimR = R * Math.sin(thetaLen) * 1.0;
    for (let i = 0; i < GORES; i++) {
      const a = (i / GORES) * Math.PI * 2;
      pts.push(new THREE.Vector3(Math.cos(a) * rimR, 0, Math.sin(a) * rimR), new THREE.Vector3(0, attachY, 0));
    }
    const lines = new THREE.LineSegments(
      new THREE.BufferGeometry().setFromPoints(pts),
      new THREE.LineBasicMaterial({ color: 0xdfe8ff, transparent: true, opacity: 0.55 }),
    );

    const group = new THREE.Group();
    group.add(canopy, vent, lines);
    payload.position.y = attachY - 0.55;
    group.add(payload);
    return group;
  }

  // ---------------------------------------------------------------
  // Compose the scene: few objects, different depths
  // ---------------------------------------------------------------
  const coins = [];
  const coinSpots = small
    ? [['drop', -2.5, 6.4, -2, 0.7], ['eth', 2.5, -6.6, -3, 0.65], ['sol', 2.6, 7.0, -6, 0.55]]
    : [
      ['drop', -8.4, 4.4, -3, 0.8],
      ['eth', 7.6, -3.3, -1, 0.72],
      ['sol', 1.6, 4.4, -6, 0.62],
      ['btc', -3.6, -4.2, -3, 0.66],
      ['drop', 9.6, 3.4, -5, 0.6],
    ];
  coinSpots.forEach(([style, x, y, z, s], i) => {
    const c = makeCoin(style, s);
    c.position.set(x, y, z);
    c.userData = { base: new THREE.Vector3(x, y, z), phase: i * 1.7, spin: 0.35 + (i % 3) * 0.12, tilt: 0.35 + (i % 2) * 0.2 };
    scene.add(c);
    coins.push(c);
  });

  const chuteDefs = [
    { colors: [0x00ffe0, 0x0b8f86], payload: () => makeCoin('drop', 0.62), x: -5.5, z: -3, speed: 0.42, delay: 0 },
    { colors: [0xffc94d, 0xe07b00], payload: () => makeGift(0xff4f88, 0xffd76a), x: 5.8, z: -5, speed: 0.36, delay: 0.38 },
    { colors: [0xa68bff, 0x5b3fd6], payload: () => makeCoin('eth', 0.58), x: 0.5, z: -9, speed: 0.3, delay: 0.72 },
  ].slice(0, small ? 2 : 3);

  const TOP = 11;
  const BOTTOM = -12;
  const chutes = chuteDefs.map((d, i) => {
    const c = makeParachute(d.colors, d.payload());
    c.scale.setScalar(small ? 0.75 : 0.85);
    c.userData = { ...d, phase: i * 2.1, y: TOP - (TOP - BOTTOM) * d.delay };
    c.position.set(d.x, c.userData.y, d.z);
    scene.add(c);
    return c;
  });

  // ---------------------------------------------------------------
  // Resize, parallax, loop
  // ---------------------------------------------------------------
  function resize() {
    const w = window.innerWidth;
    const h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
  }
  window.addEventListener('resize', resize);
  resize();

  const pointer = { x: 0, y: 0 };
  window.addEventListener('pointermove', (e) => {
    pointer.x = (e.clientX / window.innerWidth) * 2 - 1;
    pointer.y = (e.clientY / window.innerHeight) * 2 - 1;
  }, { passive: true });

  const timer = new THREE.Timer();
  const camBase = camera.position.clone();

  function update(dt, t) {
    for (const c of coins) {
      const u = c.userData;
      c.position.y = u.base.y + Math.sin(t * 0.8 + u.phase) * 0.35;
      c.position.x = u.base.x + Math.cos(t * 0.5 + u.phase) * 0.15;
      c.rotation.y += dt * u.spin;
      c.rotation.x = Math.sin(t * 0.6 + u.phase) * u.tilt;
    }
    for (const c of chutes) {
      const u = c.userData;
      u.y -= dt * u.speed;
      if (u.y < BOTTOM) u.y = TOP;
      c.position.y = u.y;
      c.position.x = u.x + Math.sin(t * 0.45 + u.phase) * 0.6;
      c.rotation.z = Math.sin(t * 0.7 + u.phase) * 0.12;
      c.rotation.x = Math.cos(t * 0.55 + u.phase) * 0.08;
      c.rotation.y += dt * 0.18;
      const payload = c.children[c.children.length - 1];
      payload.rotation.y = Math.sin(t * 0.9 + u.phase) * 0.6;
    }
    camera.position.x += (camBase.x + pointer.x * 0.9 - camera.position.x) * 0.04;
    camera.position.y += (camBase.y - pointer.y * 0.6 - camera.position.y) * 0.04;
    camera.lookAt(0, 0, -2);
  }

  canvas.classList.add('ready');
  if (reduced) {
    update(0, 0);
    renderer.render(scene, camera);
    return;
  }

  renderer.setAnimationLoop(() => {
    if (document.hidden) return;
    timer.update();
    const dt = Math.min(timer.getDelta(), 0.05);
    update(dt, timer.getElapsed());
    renderer.render(scene, camera);
  });
})();
