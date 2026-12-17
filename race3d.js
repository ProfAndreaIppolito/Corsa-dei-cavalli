/* global THREE */
/*
 * Race3D — mondo tridimensionale della Corsa dei cavalli.
 * Espone window.Race3D con una piccola API usata da app.js:
 *   init(container)                 crea canvas + scena e avvia il loop
 *   setRunners(runners)             ricostruisce cavalli e cancelletti (legge runner.progress ogni frame)
 *   updateName(index, name)         aggiorna l'etichetta sopra il cavallo
 *   setPhase(phase, data)           "idle" | "countdown" | "racing" | "finished"
 *   openGates() / resetGates()      apertura/chiusura dei cancelletti
 *   flashFinish()                   lampo al traguardo
 *   setCameraMode(mode)             "tv" | "heli" | "chase"
 *   course                          lunghezza della pista, posizione dei tre ostacoli e punto di atterraggio
 *
 * Il salto degli ostacoli dipende solo dalla posizione del cavallo. Gli imprevisti dopo un salto
 * arrivano da app.js in runner.incident = { type: "slow" | "slip" | "fall", level, time, side, rising }.
 * Dopo ogni ostacolo c'è una pozzanghera di fango: è solo scena (schizzi, cavalli che si sporcano),
 * non cambia i tempi di gara.
 */
(function (global) {
  "use strict";

  if (!global.THREE) {
    console.error("Race3D: Three.js non trovato (assets/vendor/three.min.js).");
    return;
  }

  // ─── Geometria del mondo ────────────────────────────────────────────────────
  const TRACK_LENGTH = 130;
  const START_X = -60;
  const FINISH_X = START_X + TRACK_LENGTH;
  const RUNOFF = 48;
  const TRACK_PAD_START = 28;
  const LANE_SPACING = 2.45;
  const MAX_LANES = 8;
  const TRACK_WIDTH = MAX_LANES * LANE_SPACING + 2.6;
  const HALF_W = TRACK_WIDTH / 2;
  const TRACK_X0 = START_X - TRACK_PAD_START;
  const TRACK_X1 = FINISH_X + RUNOFF;
  const TRACK_LEN_TOTAL = TRACK_X1 - TRACK_X0;
  const TRACK_CX = (TRACK_X0 + TRACK_X1) / 2;
  const GATE_FRONT_X = START_X + 2.4;
  const STAND_Z0 = HALF_W + 4.2;
  const STAND_X0 = START_X - 14;
  const STAND_X1 = FINISH_X + 24;
  const STAND_TIERS = 6;
  const SUN_DIR = new THREE.Vector3(0.42, 0.78, -0.46).normalize();

  // Ostacoli: posizione lungo il percorso (frazione della pista) e zona di salto in metri
  const OBSTACLE_PROGRESS = [0.3, 0.54, 0.78];
  const OBSTACLE_X = OBSTACLE_PROGRESS.map((p) => START_X + p * TRACK_LENGTH);
  const JUMP_TAKEOFF = 2.6; // stacco prima dell'ostacolo
  const JUMP_LANDING = 3.0; // atterraggio dopo l'ostacolo
  const JUMP_LENGTH = JUMP_TAKEOFF + JUMP_LANDING;
  const JUMP_HEIGHT = 0.72; // quanto si solleva il tronco al culmine

  // Fango: dopo ogni ostacolo c'è una pozzanghera (inizio e fine in metri oltre l'ostacolo; il
  // bordo è ondulato, MUD_EDGE è di quanto può rientrare). Copre l'atterraggio e tutto il tratto in
  // cui chi cade va giù, striscia e resta a terra: con le velocità di gara il cavallo tocca terra
  // fra 5 e 7 metri dopo l'ostacolo e si ferma fra 7,5 e 11, lungo disteso fino a 12,4.
  const MUD_START = 1.0;
  const MUD_END = 13.4;
  const MUD_EDGE = 0.8;
  const MUD_HALF_WIDTH = 10.25;
  const MUD_Y = 0.04; // superficie del fango, poco sopra la pista: gli zoccoli ci affondano appena
  const MUD_SINK = 0.05; // quanto affonda in più il cavallo a terra

  // Mantelli: corpo, "punti" (arti inferiori), criniera/coda, muso, pomellatura
  const COATS = [
    { body: 0x6b4423, points: 0x1a1512, mane: 0x15100d, muzzle: 0x2a201a, dapple: 0 },
    { body: 0x3a2618, points: 0x120c09, mane: 0x0e0907, muzzle: 0x1c1310, dapple: 0 },
    { body: 0xa4592a, points: 0x8c4620, mane: 0x6e3413, muzzle: 0x7a4a2c, dapple: 0 },
    { body: 0x1e1c1f, points: 0x121113, mane: 0x0b0b0d, muzzle: 0x141314, dapple: 0 },
    { body: 0x9c9c9e, points: 0x55555a, mane: 0x4a4a4f, muzzle: 0x3e3e42, dapple: 1 },
    { body: 0xcda45f, points: 0xb98f4e, mane: 0xf3e7c4, muzzle: 0x8a6a3a, dapple: 0 },
    { body: 0x5c341d, points: 0x4a2915, mane: 0x2f1a0c, muzzle: 0x3d2416, dapple: 0 },
    { body: 0xe4e0d8, points: 0xc9c2b6, mane: 0xd8d2c7, muzzle: 0x7d7670, dapple: 0.6 },
  ];

  const CLOTHES = ["#e63946", "#f1faee", "#a8dadc", "#457b9d", "#1d3557", "#ffb703", "#fb8500", "#8ecae6",
    "#219ebc", "#ff006e", "#8338ec", "#3a86ff", "#ffbe0b", "#06d6a0", "#ef476f", "#ffffff", "#2b2b2b", "#7cb518"];
  const SKINS = ["#f2d3b8", "#e0b394", "#c68b62", "#8d5a3b", "#5c3a24", "#f7e0cf"];
  const FLOWERS = [0xff5e7e, 0xffd23f, 0xffffff, 0xff8c42, 0xb388ff, 0xff3d6e];

  const { clamp, lerp, smoothstep } = THREE.MathUtils;
  const rand = (min, max) => min + Math.random() * (max - min);
  const damp = (current, target, rate, dt) => lerp(current, target, 1 - Math.exp(-rate * dt));
  // Molla con smorzamento critico: porta s.p verso target (che si muove a velocità targetV) senza
  // scatti né rimbalzi; se target salta, lo raggiunge partendo piano. La soluzione è esatta: la
  // molla, da sola, fa lo stesso percorso a qualunque frequenza di fotogrammi.
  function springTo(s, target, targetV, omega, dt) {
    const dp = s.p + targetV * dt - target;
    const dv = s.v - targetV;
    const c = dv + omega * dp;
    const e = Math.exp(-omega * dt);
    s.p = target + (dp + c * dt) * e;
    s.v = targetV + (dv - omega * c * dt) * e;
  }

  // ─── Stato interno ─────────────────────────────────────────────────────────
  const S = {
    container: null,
    renderer: null,
    scene: null,
    camera: null,
    sun: null,
    hemi: null,
    clock: null,
    maxAniso: 1,
    runners: [],
    horses: [],
    horsesGroup: null,
    gate: null,
    laneLines: null,
    flags: [],
    clouds: [],
    birds: [],
    crowd: null,
    flashes: [],
    dust: null,
    splash: null,
    mudGrain: null,
    board: null,
    finishLight: null,
    phase: "idle",
    phaseTime: 0,
    cameraMode: "tv",
    camPos: new THREE.Vector3(),
    camLook: new THREE.Vector3(),
    trackX: START_X,
    wide: 0,
    shot: null,
    chase: { live: false, subject: null, x: { p: 0, v: 0 }, z: { p: 0, v: 0 }, far: { p: 0, v: 0 }, low: { p: 0, v: 0 } },
    gatesOpen: false,
    gateAnim: 0,
    leaderName: "",
    boardDirty: true,
    time: 0,
  };

  // ─── Materiali & texture procedurali ───────────────────────────────────────
  function makeCanvas(w, h) {
    const c = document.createElement("canvas");
    c.width = w;
    c.height = h;
    return c;
  }

  function finishTexture(tex, repeat) {
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = S.maxAniso;
    if (repeat) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
    }
    tex.needsUpdate = true;
    return tex;
  }

  function makeNoiseTexture({ size = 256, base, spots, count = 2400, minR = 1, maxR = 4, streaks = 0, streakColor = "#000" }) {
    const c = makeCanvas(size, size);
    const ctx = c.getContext("2d");
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < count; i += 1) {
      ctx.fillStyle = spots[(Math.random() * spots.length) | 0];
      ctx.globalAlpha = 0.22 + Math.random() * 0.5;
      const r = minR + Math.random() * (maxR - minR);
      ctx.beginPath();
      ctx.ellipse(Math.random() * size, Math.random() * size, r, r * (0.45 + Math.random() * 0.7), Math.random() * Math.PI, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 0.14;
    ctx.strokeStyle = streakColor;
    ctx.lineWidth = 1;
    for (let i = 0; i < streaks; i += 1) {
      const y = Math.random() * size;
      ctx.beginPath();
      ctx.moveTo(0, y);
      ctx.lineTo(size, y + (Math.random() - 0.5) * 3);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;
    return finishTexture(new THREE.CanvasTexture(c), true);
  }

  function roundRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function makeLabelTexture(number, name, color) {
    const c = makeCanvas(640, 160);
    const ctx = c.getContext("2d");
    ctx.clearRect(0, 0, c.width, c.height);
    roundRect(ctx, 6, 18, c.width - 12, 124, 62);
    ctx.fillStyle = "rgba(255,255,255,0.96)";
    ctx.fill();
    ctx.lineWidth = 6;
    ctx.strokeStyle = color;
    ctx.stroke();
    // badge
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(80, 80, 50, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.font = "800 62px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(number), 80, 84);
    // name
    ctx.fillStyle = "#152753";
    ctx.textAlign = "left";
    let font = 66;
    ctx.font = `800 ${font}px Inter, system-ui, sans-serif`;
    const maxW = c.width - 170;
    while (ctx.measureText(name).width > maxW && font > 30) {
      font -= 4;
      ctx.font = `800 ${font}px Inter, system-ui, sans-serif`;
    }
    ctx.fillText(name, 150, 84);
    return finishTexture(new THREE.CanvasTexture(c));
  }

  function makeNumberTexture(number, color) {
    const c = makeCanvas(256, 256);
    const ctx = c.getContext("2d");
    ctx.fillStyle = color;
    ctx.fillRect(0, 0, 256, 256);
    ctx.strokeStyle = "rgba(255,255,255,0.9)";
    ctx.lineWidth = 14;
    ctx.strokeRect(10, 10, 236, 236);
    ctx.fillStyle = "#fff";
    ctx.font = "900 170px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(String(number), 128, 140);
    return finishTexture(new THREE.CanvasTexture(c));
  }

  function makeCheckerTexture(cells = 4) {
    const size = 128;
    const c = makeCanvas(size, size);
    const ctx = c.getContext("2d");
    const cell = size / cells;
    for (let y = 0; y < cells; y += 1) {
      for (let x = 0; x < cells; x += 1) {
        ctx.fillStyle = (x + y) % 2 === 0 ? "#f5f5f0" : "#1b1b1f";
        ctx.fillRect(x * cell, y * cell, cell, cell);
      }
    }
    return finishTexture(new THREE.CanvasTexture(c), true);
  }

  function makeBannerTexture(text) {
    const c = makeCanvas(2048, 256);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#fbfbf7";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = "#d62828";
    ctx.fillRect(0, 0, c.width, 26);
    ctx.fillRect(0, c.height - 26, c.width, 26);
    const cell = 64;
    for (let i = 0; i < 4; i += 1) {
      for (let j = 0; j < 4; j += 1) {
        ctx.fillStyle = (i + j) % 2 === 0 ? "#1b1b1f" : "#fbfbf7";
        ctx.fillRect(i * cell, j * cell, cell, cell);
        ctx.fillRect(c.width - (i + 1) * cell, j * cell, cell, cell);
      }
    }
    ctx.fillStyle = "#d62828";
    ctx.font = "900 150px Inter, system-ui, sans-serif";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, c.width / 2, c.height / 2 + 8);
    return finishTexture(new THREE.CanvasTexture(c));
  }

  function makeBoard() {
    const c = makeCanvas(1024, 320);
    const ctx = c.getContext("2d");
    const tex = finishTexture(new THREE.CanvasTexture(c));
    const board = { tex, line1: "", line2: "", color: "#ffd84a" };
    board.update = (line1, line2, color) => {
      if (line1 === board.line1 && line2 === board.line2 && color === board.color) return;
      board.line1 = line1;
      board.line2 = line2;
      board.color = color || "#ffd84a";
      ctx.fillStyle = "#0b1220";
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.strokeStyle = "#31405c";
      ctx.lineWidth = 10;
      ctx.strokeRect(5, 5, c.width - 10, c.height - 10);
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#ffd84a";
      ctx.font = "800 64px Inter, system-ui, sans-serif";
      ctx.fillText(line1, c.width / 2, 92);
      ctx.fillStyle = board.color;
      let font = 132;
      ctx.font = `900 ${font}px Inter, system-ui, sans-serif`;
      while (ctx.measureText(line2).width > c.width - 80 && font > 50) {
        font -= 6;
        ctx.font = `900 ${font}px Inter, system-ui, sans-serif`;
      }
      ctx.fillText(line2, c.width / 2, 215);
      tex.needsUpdate = true;
    };
    board.update("CORSA DEI CAVALLI", "Pronti al via");
    return board;
  }

  function makeSoftCircleTexture() {
    const c = makeCanvas(128, 128);
    const ctx = c.getContext("2d");
    const g = ctx.createRadialGradient(64, 64, 4, 64, 64, 62);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.45, "rgba(255,255,255,0.55)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, 128, 128);
    return finishTexture(new THREE.CanvasTexture(c));
  }

  function makeBirdTexture() {
    const c = makeCanvas(64, 32);
    const ctx = c.getContext("2d");
    ctx.strokeStyle = "#233";
    ctx.lineWidth = 4;
    ctx.lineCap = "round";
    ctx.beginPath();
    ctx.moveTo(4, 22);
    ctx.quadraticCurveTo(18, 6, 32, 18);
    ctx.quadraticCurveTo(46, 6, 60, 22);
    ctx.stroke();
    return finishTexture(new THREE.CanvasTexture(c));
  }

  function std(color, opts = {}) {
    return new THREE.MeshStandardMaterial(Object.assign({ color, roughness: 0.85, metalness: 0 }, opts));
  }

  function mesh(geometry, material, { shadow = true, receive = true } = {}) {
    const m = new THREE.Mesh(geometry, material);
    m.castShadow = shadow;
    m.receiveShadow = receive;
    return m;
  }

  function box(w, h, d, material, opts) {
    return mesh(new THREE.BoxGeometry(w, h, d), material, opts);
  }

  function disposeObject(root) {
    root.traverse((obj) => {
      if (obj.geometry) obj.geometry.dispose();
      if (obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        mats.forEach((m) => {
          if (m.map) m.map.dispose();
          m.dispose();
        });
      }
    });
  }

  // ─── Cielo, sole, nuvole, uccelli ──────────────────────────────────────────
  function buildSky() {
    const geo = new THREE.SphereGeometry(1400, 32, 16);
    const mat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      uniforms: {
        top: { value: new THREE.Color(0x2f6fd1) },
        mid: { value: new THREE.Color(0x7fb4ec) },
        horizon: { value: new THREE.Color(0xd6e9fb) },
        bottom: { value: new THREE.Color(0x8fb59a) },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vDir = normalize(wp.xyz - cameraPosition);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: `
        uniform vec3 top; uniform vec3 mid; uniform vec3 horizon; uniform vec3 bottom;
        varying vec3 vDir;
        void main() {
          float h = vDir.y;
          vec3 c;
          if (h >= 0.0) {
            float t = pow(h, 0.62);
            c = t < 0.35 ? mix(horizon, mid, t / 0.35) : mix(mid, top, (t - 0.35) / 0.65);
          } else {
            c = mix(horizon, bottom, clamp(-h * 4.0, 0.0, 1.0));
          }
          gl_FragColor = vec4(c, 1.0);
        }`,
    });
    const sky = new THREE.Mesh(geo, mat);
    sky.frustumCulled = false;
    S.scene.add(sky);

    const soft = makeSoftCircleTexture();
    const sun = new THREE.Sprite(new THREE.SpriteMaterial({ map: soft, color: 0xfff4cc, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    sun.position.copy(SUN_DIR).multiplyScalar(1150);
    sun.scale.set(140, 140, 1);
    S.scene.add(sun);
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: soft, color: 0xffe9b0, transparent: true, opacity: 0.35, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    halo.position.copy(sun.position);
    halo.scale.set(420, 420, 1);
    S.scene.add(halo);
  }

  function buildClouds() {
    const mat = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.94, emissive: 0x223344, emissiveIntensity: 0.15 });
    const puff = new THREE.SphereGeometry(1, 12, 10);
    for (let i = 0; i < 16; i += 1) {
      const cloud = new THREE.Group();
      const n = 4 + ((Math.random() * 4) | 0);
      const size = rand(9, 20);
      for (let k = 0; k < n; k += 1) {
        const p = new THREE.Mesh(puff, mat);
        const r = size * rand(0.35, 0.65);
        p.position.set((k - n / 2) * size * 0.42 + rand(-2, 2), rand(-1.5, 2.5), rand(-3, 3));
        p.scale.set(r, r * 0.55, r * 0.8);
        cloud.add(p);
      }
      cloud.position.set(rand(-600, 600), rand(55, 105), rand(120, 420));
      cloud.userData.speed = rand(0.6, 1.6);
      S.scene.add(cloud);
      S.clouds.push(cloud);
    }
  }

  function buildBirds() {
    const tex = makeBirdTexture();
    for (let i = 0; i < 7; i += 1) {
      const bird = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, transparent: true, depthWrite: false, fog: false }));
      bird.scale.set(2.2, 1.1, 1);
      bird.userData = { angle: rand(0, Math.PI * 2), radius: rand(60, 110), y: rand(38, 60), speed: rand(0.08, 0.14), flap: rand(0, 6), cx: rand(-40, 80), cz: rand(120, 200) };
      S.scene.add(bird);
      S.birds.push(bird);
    }
  }

  // ─── Terreno, colline, pista ───────────────────────────────────────────────
  function buildGround() {
    const grass = makeNoiseTexture({ base: "#5f9a3c", spots: ["#4f8a33", "#6fae48", "#3f7a2c", "#83bd55", "#57923a", "#65a340"], count: 3200, minR: 1, maxR: 3.5 });
    grass.repeat.set(220, 220);
    const ground = mesh(new THREE.PlaneGeometry(2600, 2600), std(0xffffff, { map: grass, roughness: 1 }), { shadow: false });
    ground.rotation.x = -Math.PI / 2;
    ground.position.y = -0.02;
    S.scene.add(ground);

    // Colline sullo sfondo
    const geo = new THREE.PlaneGeometry(2600, 760, 170, 56);
    geo.rotateX(-Math.PI / 2);
    const pos = geo.attributes.position;
    const colors = new Float32Array(pos.count * 3);
    const cNear = new THREE.Color(0x66a544);
    const cHigh = new THREE.Color(0x3d7a3a);
    const cFar = new THREE.Color(0x8db2c8);
    const tmp = new THREE.Color();
    for (let i = 0; i < pos.count; i += 1) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const d = clamp((z + 380) / 760, 0, 1);
      let h = Math.sin(x * 0.0042 + 1.3) * 16 + Math.sin(x * 0.011 + z * 0.006) * 10 + Math.sin(x * 0.027 - z * 0.013) * 4.5 + Math.sin(x * 0.0021) * 22;
      h = Math.max(h, 0) * (0.4 + d * 1.3) + d * d * 70;
      h *= smoothstep(d, 0, 0.14);
      pos.setY(i, h);
      tmp.copy(cNear).lerp(cHigh, clamp(h / 50, 0, 1)).lerp(cFar, d * 0.6);
      colors[i * 3] = tmp.r;
      colors[i * 3 + 1] = tmp.g;
      colors[i * 3 + 2] = tmp.b;
    }
    geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    const hills = new THREE.Mesh(geo, new THREE.MeshLambertMaterial({ vertexColors: true }));
    hills.position.set(60, -0.05, 500);
    hills.receiveShadow = true;
    S.scene.add(hills);
  }

  function buildTrack() {
    const dirt = makeNoiseTexture({ base: "#c9a06a", spots: ["#b98c57", "#d8b27c", "#a87d4c", "#e0c08e", "#b5905d", "#cba572"], count: 2600, minR: 0.8, maxR: 3, streaks: 60, streakColor: "#8a6236" });
    dirt.repeat.set(TRACK_LEN_TOTAL / 7, TRACK_WIDTH / 7);
    const track = mesh(new THREE.PlaneGeometry(TRACK_LEN_TOTAL, TRACK_WIDTH), std(0xffffff, { map: dirt, roughness: 1 }), { shadow: false });
    track.rotation.x = -Math.PI / 2;
    track.position.set(TRACK_CX, 0.015, 0);
    S.scene.add(track);

    // Bordo rastrellato più chiaro
    const edgeMat = std(0xe4cf9f, { roughness: 1 });
    [-1, 1].forEach((side) => {
      const edge = mesh(new THREE.PlaneGeometry(TRACK_LEN_TOTAL, 0.7), edgeMat, { shadow: false });
      edge.rotation.x = -Math.PI / 2;
      edge.position.set(TRACK_CX, 0.02, side * (HALF_W - 0.35));
      S.scene.add(edge);
    });

    // Staccionate bianche
    const railMat = std(0xf5f3ec, { roughness: 0.55 });
    const postGeo = new THREE.BoxGeometry(0.13, 1.15, 0.13);
    const postCount = Math.floor(TRACK_LEN_TOTAL / 3) + 1;
    const posts = new THREE.InstancedMesh(postGeo, railMat, postCount * 2);
    posts.castShadow = true;
    const m = new THREE.Matrix4();
    let idx = 0;
    for (let i = 0; i < postCount; i += 1) {
      const x = TRACK_X0 + i * 3;
      [-1, 1].forEach((side) => {
        m.makeTranslation(x, 0.575, side * (HALF_W + 0.35));
        posts.setMatrixAt(idx, m);
        idx += 1;
      });
    }
    S.scene.add(posts);
    [-1, 1].forEach((side) => {
      [0.68, 1.08].forEach((y) => {
        const rail = box(TRACK_LEN_TOTAL, 0.08, 0.07, railMat);
        rail.position.set(TRACK_CX, y, side * (HALF_W + 0.35));
        S.scene.add(rail);
      });
    });

    // Siepe fiorita lato pubblico vicino alla telecamera
    const hedge = box(TRACK_LEN_TOTAL + 6, 0.95, 1.5, std(0x2f6b2a, { roughness: 1 }));
    hedge.position.set(TRACK_CX, 0.475, -(HALF_W + 2.1));
    S.scene.add(hedge);
    const flowerGeo = new THREE.SphereGeometry(0.1, 6, 5);
    const flowers = new THREE.InstancedMesh(flowerGeo, std(0xffffff, { roughness: 0.7 }), 420);
    const col = new THREE.Color();
    for (let i = 0; i < 420; i += 1) {
      m.makeTranslation(TRACK_X0 - 3 + Math.random() * (TRACK_LEN_TOTAL + 6), 0.95 + Math.random() * 0.08, -(HALF_W + 2.1) + rand(-0.6, 0.6));
      flowers.setMatrixAt(i, m);
      flowers.setColorAt(i, col.setHex(FLOWERS[(Math.random() * FLOWERS.length) | 0]));
    }
    flowers.instanceColor.needsUpdate = true;
    S.scene.add(flowers);
  }

  function buildLaneLines(count) {
    if (S.laneLines) {
      S.scene.remove(S.laneLines);
      disposeObject(S.laneLines);
    }
    const group = new THREE.Group();
    const mat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.26, depthWrite: false });
    for (let i = 0; i <= count; i += 1) {
      const z = (count / 2 - i) * LANE_SPACING;
      const line = new THREE.Mesh(new THREE.PlaneGeometry(TRACK_LENGTH + 12, 0.07), mat);
      line.rotation.x = -Math.PI / 2;
      line.position.set(START_X + TRACK_LENGTH / 2 + 1, 0.035, z);
      line.renderOrder = -2; // prima del fango, che così le copre
      group.add(line);
    }
    S.laneLines = group;
    S.scene.add(group);
  }

  function laneZ(index, count) {
    return ((count - 1) / 2 - index) * LANE_SPACING;
  }

  // ─── Traguardo, tabellone, bandiere ────────────────────────────────────────
  function makeFlag(color, x, y, z, height = 2.4) {
    const pole = mesh(new THREE.CylinderGeometry(0.04, 0.05, height, 8), std(0xe9e9e4, { roughness: 0.4, metalness: 0.3 }));
    pole.position.set(x, y + height / 2, z);
    S.scene.add(pole);
    const geo = new THREE.PlaneGeometry(1.35, 0.8, 10, 4);
    geo.translate(0.675, 0, 0);
    const flag = new THREE.Mesh(geo, std(color, { side: THREE.DoubleSide, roughness: 0.8 }));
    flag.castShadow = true;
    flag.position.set(x, y + height - 0.5, z);
    flag.userData.base = geo.attributes.position.array.slice();
    flag.userData.phase = Math.random() * 6;
    S.scene.add(flag);
    S.flags.push(flag);
    return flag;
  }

  function buildFinish() {
    const lineMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const line = new THREE.Mesh(new THREE.PlaneGeometry(0.55, TRACK_WIDTH), lineMat);
    line.rotation.x = -Math.PI / 2;
    line.position.set(FINISH_X, 0.04, 0);
    S.scene.add(line);

    const checker = makeCheckerTexture(2);
    checker.repeat.set(1, 6);
    const postMat = std(0xffffff, { map: checker, roughness: 0.6 });
    [-1, 1].forEach((side) => {
      const post = box(0.42, 4.6, 0.42, postMat);
      post.position.set(FINISH_X, 2.3, side * (HALF_W + 0.9));
      S.scene.add(post);
      const cap = mesh(new THREE.SphereGeometry(0.3, 12, 10), std(0xd62828, { roughness: 0.4 }));
      cap.position.set(FINISH_X, 4.75, side * (HALF_W + 0.9));
      S.scene.add(cap);
      makeFlag(side < 0 ? 0xd62828 : 0xffffff, FINISH_X, 4.9, side * (HALF_W + 0.9), 1.8);
    });

    const beam = box(0.22, 0.22, TRACK_WIDTH + 1.8, std(0xf3f3ee, { roughness: 0.5 }));
    beam.position.set(FINISH_X, 5.0, 0);
    S.scene.add(beam);
    const banner = new THREE.Mesh(new THREE.PlaneGeometry(TRACK_WIDTH + 1.6, 1.25), std(0xffffff, { map: makeBannerTexture("ARRIVO"), side: THREE.DoubleSide, roughness: 0.9 }));
    banner.position.set(FINISH_X, 4.3, 0);
    banner.rotation.y = -Math.PI / 2;
    banner.castShadow = true;
    S.scene.add(banner);

    // Torretta fotofinish lato telecamera
    const tower = new THREE.Group();
    const legMat = std(0xdcdcd4, { roughness: 0.5, metalness: 0.2 });
    [-0.6, 0.6].forEach((dx) => {
      [-0.6, 0.6].forEach((dz) => {
        const leg = mesh(new THREE.CylinderGeometry(0.06, 0.08, 5.2, 8), legMat);
        leg.position.set(dx, 2.6, dz);
        tower.add(leg);
      });
    });
    const cabin = box(1.9, 1.3, 1.9, std(0x2b3a55, { roughness: 0.6 }));
    cabin.position.y = 5.85;
    tower.add(cabin);
    const glass = box(1.6, 0.6, 0.1, std(0x9fd3ff, { roughness: 0.1, metalness: 0.4 }));
    glass.position.set(0, 5.95, 0.96);
    tower.add(glass);
    const cam = box(0.35, 0.3, 0.6, std(0x111111, { roughness: 0.4 }));
    cam.position.set(0.5, 6.65, 0.5);
    tower.add(cam);
    tower.position.set(FINISH_X + 0.8, 0, -(HALF_W + 4.2));
    S.scene.add(tower);

    // Luce del flash al traguardo
    S.finishLight = new THREE.PointLight(0xfff2cc, 0, 38, 2);
    S.finishLight.position.set(FINISH_X, 4.2, 0);
    S.scene.add(S.finishLight);
  }

  // ─── Ostacoli ──────────────────────────────────────────────────────────────
  function makeStripeTexture() {
    const c = makeCanvas(256, 64);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#f7f5ee";
    ctx.fillRect(0, 0, c.width, c.height);
    ctx.fillStyle = "#d62828";
    for (let x = -64; x < c.width; x += 64) {
      ctx.beginPath();
      ctx.moveTo(x, 64);
      ctx.lineTo(x + 32, 64);
      ctx.lineTo(x + 96, 0);
      ctx.lineTo(x + 64, 0);
      ctx.closePath();
      ctx.fill();
    }
    return finishTexture(new THREE.CanvasTexture(c), true);
  }

  function makeBrickTexture() {
    const c = makeCanvas(256, 128);
    const ctx = c.getContext("2d");
    ctx.fillStyle = "#d9cfc0";
    ctx.fillRect(0, 0, c.width, c.height);
    const bw = 64;
    const bh = 32;
    for (let row = 0; row < 4; row += 1) {
      for (let col = -1; col < 5; col += 1) {
        ctx.fillStyle = `hsl(${12 + Math.random() * 8}, ${46 + Math.random() * 12}%, ${37 + Math.random() * 9}%)`;
        ctx.fillRect(col * bw + (row % 2 ? bw / 2 : 0) + 2, row * bh + 2, bw - 4, bh - 4);
      }
    }
    return finishTexture(new THREE.CanvasTexture(c), true);
  }

  // Tre ostacoli diversi, larghi quanto la pista: siepe, barriera a strisce e muretto
  function buildObstacles() {
    const span = TRACK_WIDTH - 0.9;
    const white = std(0xf5f3ec, { roughness: 0.55 });
    const red = std(0xd62828, { roughness: 0.45 });
    const builders = [
      (group) => {
        const leaves = makeNoiseTexture({ base: "#2f6b2a", spots: ["#3d7f33", "#255a22", "#4a8f3c", "#1f4d1c"], count: 2200, minR: 1, maxR: 3.2 });
        leaves.repeat.set(span / 1.6, 1);
        const board = box(0.62, 0.26, span, white);
        board.position.y = 0.13;
        const brush = box(0.5, 0.6, span, std(0xffffff, { map: leaves, roughness: 1 }));
        brush.position.y = 0.56;
        group.add(board, brush);
      },
      (group) => {
        const stripes = makeStripeTexture();
        stripes.repeat.set(span / 1.6, 1);
        const foot = box(0.5, 0.2, span, white);
        foot.position.y = 0.1;
        const plank = box(0.12, 0.66, span, std(0xffffff, { map: stripes, roughness: 0.6 }));
        plank.position.y = 0.53;
        group.add(foot, plank);
      },
      (group) => {
        const bricks = makeBrickTexture();
        bricks.repeat.set(span / 1.3, 2);
        const wall = box(0.46, 0.76, span, std(0xffffff, { map: bricks, roughness: 0.9 }));
        wall.position.y = 0.38;
        const cap = box(0.58, 0.1, span, std(0xe6ded0, { roughness: 0.8 }));
        cap.position.y = 0.81;
        group.add(wall, cap);
      },
    ];
    OBSTACLE_X.forEach((x, k) => {
      const group = new THREE.Group();
      builders[k % builders.length](group);
      // ali laterali con il numero dell'ostacolo, leggibile da fuori e da dentro la pista
      const signMat = new THREE.MeshBasicMaterial({ map: makeNumberTexture(k + 1, "#d62828") });
      [-1, 1].forEach((side) => {
        const z = side * (span / 2 + 0.3);
        const wing = box(1.5, 1.7, 0.12, white);
        wing.position.set(0, 0.85, z);
        const top = box(1.62, 0.14, 0.2, red);
        top.position.set(0, 1.76, z);
        group.add(wing, top);
        [-1, 1].forEach((face) => {
          const sign = new THREE.Mesh(new THREE.PlaneGeometry(0.82, 0.82), signMat);
          sign.position.set(0, 1.05, z + face * 0.065);
          sign.rotation.y = face > 0 ? 0 : Math.PI;
          group.add(sign);
        });
      });
      group.position.x = x;
      S.scene.add(group);
    });
  }

  // Pozzanghera vista dall'alto, disegnata in metri: una mappa del colore e una maschera che ha nel
  // rosso quanto il fango è bagnato (le pozze d'acqua) e nel verde il contorno, irregolare e sfumato
  function makeMudTextures(planeL, planeW) {
    const W = 512;
    const H = 1024;
    const rnd = seededRandom(23);
    const half = (MUD_END - MUD_START) / 2;
    const corner = 1.5;
    // bordi ondulati: quello d'ingresso poco, quello d'uscita di più (mai oltre MUD_EDGE)
    const waves = (size, a, b, c) => (z) => size * (0.52 * Math.sin(0.83 * z + a) + 0.31 * Math.sin(1.9 * z + b) + 0.17 * Math.sin(4.3 * z + c));
    const entry = waves(0.45, rnd() * TAU, rnd() * TAU, rnd() * TAU);
    const exit = waves(MUD_EDGE, rnd() * TAU, rnd() * TAU, rnd() * TAU);
    const halfLength = (z, inset) => {
      const over = Math.max(0, Math.abs(z) - (MUD_HALF_WIDTH - inset - corner));
      return half - inset - corner + Math.sqrt(Math.max(0, corner * corner - over * over));
    };
    // contorno: rettangolo arrotondato, con i bordi d'ingresso e d'uscita ondulati
    const trace = (ctx, inset) => {
      const zMax = MUD_HALF_WIDTH - inset;
      const n = 150;
      ctx.beginPath();
      for (let i = 0; i <= n; i += 1) {
        const z = -zMax + (2 * zMax * i) / n;
        ctx.lineTo(-halfLength(z, inset) + entry(z), z);
      }
      for (let i = n; i >= 0; i -= 1) {
        const z = -zMax + (2 * zMax * i) / n;
        ctx.lineTo(halfLength(z, inset) + exit(z), z);
      }
      ctx.closePath();
    };
    const layer = (background) => {
      const ctx = makeCanvas(W, H).getContext("2d");
      ctx.fillStyle = background;
      ctx.fillRect(0, 0, W, H);
      ctx.setTransform(W / planeL, 0, 0, H / planeW, W / 2, H / 2);
      return ctx;
    };
    // riempie il contorno con il bordo sfumato (l'alone è l'ombra della forma, dello stesso colore)
    const soft = (ctx, inset, fill, blur) => {
      ctx.save();
      ctx.shadowColor = fill;
      ctx.shadowBlur = blur;
      ctx.fillStyle = fill;
      trace(ctx, inset);
      ctx.fill();
      ctx.restore();
    };
    const anywhere = () => [(rnd() - 0.5) * planeL, (rnd() - 0.5) * planeW];
    // pozze d'acqua fangosa, dal contorno irregolare
    const pools = Array.from({ length: 8 }, () => {
      const z = (rnd() * 2 - 1) * (MUD_HALF_WIDTH - 1.6);
      return { x: (rnd() * 2 - 1) * (halfLength(z, 1.4) - 0.6), z, rx: 0.5 + rnd() * 0.8, rz: 0.8 + rnd() * 1.5, turn: (rnd() - 0.5) * 0.7, phase: rnd() * TAU };
    });
    const blob = (ctx, p) => {
      ctx.beginPath();
      for (let i = 0; i <= 40; i += 1) {
        const a = (i / 40) * TAU;
        const k = 1 + 0.16 * Math.sin(3 * a + p.phase) + 0.09 * Math.sin(5 * a + 2 * p.phase);
        const px = p.rx * k * Math.cos(a);
        const pz = p.rz * k * Math.sin(a);
        ctx.lineTo(p.x + px * Math.cos(p.turn) - pz * Math.sin(p.turn), p.z + px * Math.sin(p.turn) + pz * Math.cos(p.turn));
      }
      ctx.closePath();
    };
    const fillPools = (ctx, fill, blur) => {
      ctx.save();
      trace(ctx, 0.45);
      ctx.clip();
      ctx.shadowColor = fill;
      ctx.shadowBlur = blur;
      ctx.fillStyle = fill;
      pools.forEach((p) => {
        blob(ctx, p);
        ctx.fill();
      });
      ctx.restore();
    };
    // schizzi caduti intorno ai due bordi
    const drops = Array.from({ length: 170 }, () => {
      const z = (rnd() * 2 - 1) * (MUD_HALF_WIDTH - 0.3);
      const out = 0.05 + rnd() * rnd() * 0.75;
      const x = rnd() < 0.5 ? -halfLength(z, 0) + entry(z) - out : halfLength(z, 0) + exit(z) + out;
      return { x, z, r: 0.04 + rnd() * 0.13 };
    });
    const fillDrops = (ctx, fill, grow) => {
      ctx.fillStyle = fill;
      drops.forEach((d) => {
        ctx.beginPath();
        ctx.ellipse(d.x, d.z, d.r * 1.4 + grow, d.r + grow, 0, 0, TAU);
        ctx.fill();
      });
    };

    // colore: terra umida intorno, fango scuro e bagnato dentro, pozze appena più chiare
    const color = layer("#a07c4d");
    soft(color, 0, "#8a6841", 10);
    soft(color, 0.4, "#5c4129", 16);
    color.save();
    trace(color, 0.05);
    color.clip();
    // chiazze larghe e morbide, più scure dove il fango è più bagnato (la grana fine la aggiunge
    // lo shader, con una trama ripetuta che resta nitida anche da vicino)
    const browns = ["#3f2c1c", "#75573a", "#49331f", "#6a4e33", "#35251a", "#7f6243"];
    for (let i = 0; i < 520; i += 1) {
      const [x, z] = anywhere();
      const r = 0.18 + rnd() * 0.55;
      const tone = browns[(rnd() * browns.length) | 0];
      const glow = color.createRadialGradient(x, z, 0, x, z, r);
      glow.addColorStop(0, tone);
      glow.addColorStop(1, `${tone}00`);
      color.globalAlpha = 0.25 + rnd() * 0.3;
      color.fillStyle = glow;
      color.beginPath();
      color.ellipse(x, z, r * (1 + rnd() * 0.8), r, 0, 0, TAU);
      color.fill();
    }
    // solchi lasciati dagli zoccoli nel senso di corsa
    for (let i = 0; i < 110; i += 1) {
      const [x, z] = anywhere();
      color.globalAlpha = 0.12 + rnd() * 0.2;
      color.strokeStyle = rnd() < 0.6 ? "#38271a" : "#86673f";
      color.lineWidth = 0.03 + rnd() * 0.05;
      color.beginPath();
      color.moveTo(x, z);
      color.lineTo(x + 0.5 + rnd() * 2, z + (rnd() - 0.5) * 0.15);
      color.stroke();
    }
    color.restore();
    fillPools(color, "#6d5339", 8);
    fillDrops(color, "#5c4129", 0.05);

    const alpha = layer("#000");
    soft(alpha, 0, "#fff", 20);
    fillDrops(alpha, "#fff", 0);

    const wet = layer("#000");
    soft(wet, 0.4, "#6a6a6a", 16);
    wet.save();
    trace(wet, 0.45);
    wet.clip();
    for (let i = 0; i < 420; i += 1) {
      const [x, z] = anywhere();
      const r = 0.2 + rnd() * 0.6;
      const tone = rnd() < 0.5 ? "#262626" : "#a4a4a4";
      const glow = wet.createRadialGradient(x, z, 0, x, z, r);
      glow.addColorStop(0, tone);
      glow.addColorStop(1, `${tone}00`);
      wet.globalAlpha = 0.45;
      wet.fillStyle = glow;
      wet.beginPath();
      wet.ellipse(x, z, r * (1 + rnd() * 0.8), r, 0, 0, TAU);
      wet.fill();
    }
    wet.restore();
    fillPools(wet, "#f2f2f2", 6);
    fillDrops(wet, "#5a5a5a", 0);

    // maschera: rosso = bagnato, verde = contorno
    const outline = alpha.getImageData(0, 0, W, H).data;
    const image = wet.getImageData(0, 0, W, H);
    for (let i = 0; i < outline.length; i += 4) {
      image.data[i + 1] = outline[i];
      image.data[i + 2] = 0;
      image.data[i + 3] = 255;
    }
    wet.putImageData(image, 0, 0);
    const mask = new THREE.CanvasTexture(wet.canvas);
    mask.anisotropy = S.maxAniso;
    return { color: finishTexture(new THREE.CanvasTexture(color.canvas)), mask };
  }

  // Dopo ogni ostacolo una pozzanghera di fango larga quanto la pista
  function buildMud() {
    const planeL = MUD_END - MUD_START + 3.2;
    const planeW = MUD_HALF_WIDTH * 2 + 1.1;
    const textures = makeMudTextures(planeL, planeW);
    const mat = new THREE.MeshStandardMaterial({ map: textures.color, alphaMap: textures.mask, transparent: true, depthWrite: false, roughness: 0.95, metalness: 0 });
    // grana del fango, ripetuta a due scale diverse perché la ripetizione non si noti
    const grain = mudGrainTexture();
    // Il fango bagnato riflette il cielo, tanto più quanto più lo sguardo è radente: è questo che lo
    // fa sembrare bagnato. Quanto è bagnato ogni punto arriva dal canale rosso della maschera; le
    // pozze d'acqua restano lisce, il resto prende la grana.
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.mudSky = { value: new THREE.Color(0x93a4b0) };
      shader.uniforms.mudGrain = { value: grain };
      shader.uniforms.mudGrainScale = { value: new THREE.Vector2(planeL / 1.7, planeW / 1.7) };
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform vec3 mudSky;\nuniform sampler2D mudGrain;\nuniform vec2 mudGrainScale;")
        .replace("#include <emissivemap_fragment>", `#include <emissivemap_fragment>
          #ifdef USE_ALPHAMAP
            float mudWet = texture2D( alphaMap, vAlphaMapUv ).r;
            vec2 mudUv = vAlphaMapUv * mudGrainScale;
            float mudClod = 0.5 * ( texture2D( mudGrain, mudUv ).g + texture2D( mudGrain, mudUv * 0.37 + 0.31 ).g ) / 0.216;
            float mudSoil = 1.0 - smoothstep( 0.62, 0.9, mudWet );
            diffuseColor.rgb *= mix( 1.0, 0.56 + 0.44 * mudClod, mudSoil );
            mudWet = saturate( mudWet + 0.3 * ( 1.0 - mudClod ) * mudSoil );
            roughnessFactor = mix( 0.95, 0.22, mudWet );
            float mudFacing = saturate( dot( normalize( vViewPosition ), normal ) );
            totalEmissiveRadiance += mudSky * mudWet * mudWet * ( 0.04 + 0.96 * pow( 1.0 - mudFacing, 4.0 ) );
          #endif`);
    };
    OBSTACLE_X.forEach((x, k) => {
      const geo = new THREE.PlaneGeometry(planeL, planeW);
      geo.rotateX(-Math.PI / 2);
      // la stessa pozzanghera, specchiata, non sembra la stessa
      const uv = geo.attributes.uv;
      for (let i = 0; i < uv.count; i += 1) {
        if (k % 2) uv.setY(i, 1 - uv.getY(i));
        if (k % 3 === 2) uv.setX(i, 1 - uv.getX(i));
      }
      const mud = new THREE.Mesh(geo, mat);
      mud.position.set(x + (MUD_START + MUD_END) / 2, MUD_Y, 0);
      mud.receiveShadow = true;
      mud.renderOrder = -1; // prima di polvere e ombre di contatto, che le si disegnano sopra
      S.scene.add(mud);
    });
  }

  function buildBoard() {
    S.board = makeBoard();
    const group = new THREE.Group();
    const poleMat = std(0x8a8f99, { roughness: 0.5, metalness: 0.5 });
    [-5.4, 5.4].forEach((dx) => {
      const pole = mesh(new THREE.CylinderGeometry(0.18, 0.22, 4.4, 10), poleMat);
      pole.position.set(dx, 2.2, 0);
      group.add(pole);
    });
    const frame = box(13.2, 4.4, 0.5, std(0x1d2330, { roughness: 0.6 }));
    frame.position.y = 6.4;
    group.add(frame);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(12.4, 3.7), new THREE.MeshBasicMaterial({ map: S.board.tex }));
    screen.position.set(0, 6.45, -0.27);
    screen.rotation.y = Math.PI;
    group.add(screen);
    group.position.set(FINISH_X - 34, 0, STAND_Z0 - 1.6);
    S.scene.add(group);
  }

  // ─── Tribuna e pubblico ────────────────────────────────────────────────────
  function buildGrandstand() {
    const length = STAND_X1 - STAND_X0;
    const cx = (STAND_X0 + STAND_X1) / 2;
    const concrete = std(0xd9d6cf, { roughness: 0.95 });
    const concreteDark = std(0xbfbbb3, { roughness: 0.95 });
    for (let t = 0; t < STAND_TIERS; t += 1) {
      const tier = box(length, (t + 1) * 1.0, 1.7, t % 2 ? concreteDark : concrete);
      tier.position.set(cx, (t + 1) * 0.5, STAND_Z0 + t * 1.7 + 0.85);
      S.scene.add(tier);
    }
    const fascia = box(length + 0.4, 1.25, 0.25, std(0x8b1d2c, { roughness: 0.8 }));
    fascia.position.set(cx, 0.625, STAND_Z0 - 0.12);
    S.scene.add(fascia);
    const frontRail = box(length, 0.08, 0.08, std(0xf5f3ec, { roughness: 0.5 }));
    frontRail.position.set(cx, 1.55, STAND_Z0 + 0.1);
    S.scene.add(frontRail);
    const backWall = box(length + 0.4, STAND_TIERS * 1.0 + 3.6, 0.4, std(0xcfcac0, { roughness: 0.9 }));
    backWall.position.set(cx, (STAND_TIERS * 1.0 + 3.6) / 2, STAND_Z0 + STAND_TIERS * 1.7 + 0.2);
    S.scene.add(backWall);

    const roofY = STAND_TIERS * 1.0 + 3.4;
    const roofDepth = STAND_TIERS * 1.7 + 3.2;
    const roof = box(length + 5, 0.3, roofDepth, std(0x7d1a27, { roughness: 0.7 }));
    roof.position.set(cx, roofY, STAND_Z0 + roofDepth / 2 - 1.4);
    roof.rotation.x = 0.07;
    S.scene.add(roof);
    const trim = box(length + 5, 0.5, 0.25, std(0xfaf8f2, { roughness: 0.6 }));
    trim.position.set(cx, roofY - 0.05, STAND_Z0 - 1.35);
    S.scene.add(trim);
    const supportMat = std(0xe8e6df, { roughness: 0.5, metalness: 0.3 });
    for (let x = STAND_X0 - 1; x <= STAND_X1 + 1; x += 12) {
      const post = mesh(new THREE.CylinderGeometry(0.17, 0.2, roofY, 10), supportMat);
      post.position.set(x, roofY / 2, STAND_Z0 - 1.1);
      S.scene.add(post);
    }
    for (let i = 0; i < 9; i += 1) {
      const x = STAND_X0 + 4 + (i / 8) * (length - 8);
      makeFlag(new THREE.Color().setHSL(i / 9, 0.75, 0.55).getHex(), x, roofY + 0.1, STAND_Z0 - 1.1, 2.6);
    }

    // Pubblico (instanced)
    const seats = [];
    for (let t = 0; t < STAND_TIERS; t += 1) {
      const yTop = (t + 1) * 1.0;
      const z = STAND_Z0 + t * 1.7 + 1.05;
      for (let x = STAND_X0 + 1.2; x < STAND_X1 - 1.2; x += 0.8) {
        if (Math.random() < 0.26) continue;
        seats.push({ x: x + rand(-0.18, 0.18), y: yTop, z: z + rand(-0.15, 0.15), phase: Math.random() * Math.PI * 2, freq: rand(2.4, 4.2), jumper: Math.random() < 0.55, scale: rand(0.9, 1.1) });
      }
    }
    const bodyGeo = new THREE.BoxGeometry(0.44, 1.05, 0.32);
    bodyGeo.translate(0, 0.525, 0);
    const headGeo = new THREE.SphereGeometry(0.17, 8, 7);
    headGeo.translate(0, 1.22, 0);
    const bodies = new THREE.InstancedMesh(bodyGeo, std(0xffffff, { roughness: 0.9 }), seats.length);
    const heads = new THREE.InstancedMesh(headGeo, std(0xffffff, { roughness: 0.75 }), seats.length);
    bodies.castShadow = false;
    heads.castShadow = false;
    const col = new THREE.Color();
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const sc = new THREE.Vector3();
    const p = new THREE.Vector3();
    seats.forEach((s, i) => {
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), rand(-0.3, 0.3));
      sc.set(s.scale, s.scale, s.scale);
      p.set(s.x, s.y, s.z);
      m.compose(p, q, sc);
      bodies.setMatrixAt(i, m);
      heads.setMatrixAt(i, m);
      bodies.setColorAt(i, col.set(CLOTHES[(Math.random() * CLOTHES.length) | 0]));
      heads.setColorAt(i, col.set(SKINS[(Math.random() * SKINS.length) | 0]));
      s.q = q.clone();
    });
    bodies.instanceColor.needsUpdate = true;
    heads.instanceColor.needsUpdate = true;
    S.scene.add(bodies, heads);
    S.crowd = { seats, bodies, heads, m, p, sc };

    // Flash delle fotocamere
    const soft = makeSoftCircleTexture();
    for (let i = 0; i < 46; i += 1) {
      const s = seats[(Math.random() * seats.length) | 0];
      const spr = new THREE.Sprite(new THREE.SpriteMaterial({ map: soft, color: 0xffffff, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
      spr.position.set(s.x, s.y + 1.25, s.z - 0.3);
      spr.scale.set(1.6, 1.6, 1);
      spr.visible = false;
      spr.userData.next = rand(0, 2);
      S.scene.add(spr);
      S.flashes.push(spr);
    }
  }

  // ─── Alberi ────────────────────────────────────────────────────────────────
  function buildTrees() {
    const spots = [];
    const backZ = STAND_Z0 + STAND_TIERS * 1.7 + 6;
    for (let i = 0; i < 90; i += 1) spots.push([rand(STAND_X0 - 60, STAND_X1 + 60), rand(backZ, backZ + 50)]);
    for (let i = 0; i < 26; i += 1) spots.push([rand(TRACK_X0 - 70, TRACK_X0 - 12), rand(-40, 60)]);
    for (let i = 0; i < 26; i += 1) spots.push([rand(TRACK_X1 + 10, TRACK_X1 + 70), rand(-40, 60)]);
    for (let i = 0; i < 14; i += 1) spots.push([rand(TRACK_X0 - 40, TRACK_X1 + 40), rand(-95, -60)]);

    const trunkGeo = new THREE.CylinderGeometry(0.22, 0.38, 2.6, 7);
    trunkGeo.translate(0, 1.3, 0);
    const lowGeo = new THREE.ConeGeometry(1.9, 3.4, 8);
    lowGeo.translate(0, 3.6, 0);
    const highGeo = new THREE.ConeGeometry(1.25, 2.8, 8);
    highGeo.translate(0, 5.5, 0);
    const trunks = new THREE.InstancedMesh(trunkGeo, std(0x5a3b22, { roughness: 1 }), spots.length);
    const lows = new THREE.InstancedMesh(lowGeo, std(0xffffff, { roughness: 1 }), spots.length);
    const highs = new THREE.InstancedMesh(highGeo, std(0xffffff, { roughness: 1 }), spots.length);
    [trunks, lows, highs].forEach((im) => { im.castShadow = true; im.receiveShadow = true; });
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const sc = new THREE.Vector3();
    const col = new THREE.Color();
    spots.forEach(([x, z], i) => {
      const s = rand(0.85, 1.7);
      q.setFromAxisAngle(new THREE.Vector3(0, 1, 0), Math.random() * Math.PI * 2);
      p.set(x, 0, z);
      sc.set(s, s * rand(0.9, 1.25), s);
      m.compose(p, q, sc);
      trunks.setMatrixAt(i, m);
      lows.setMatrixAt(i, m);
      highs.setMatrixAt(i, m);
      col.setHSL(rand(0.24, 0.36), rand(0.45, 0.65), rand(0.26, 0.38));
      lows.setColorAt(i, col);
      col.offsetHSL(0, 0, 0.06);
      highs.setColorAt(i, col);
    });
    lows.instanceColor.needsUpdate = true;
    highs.instanceColor.needsUpdate = true;
    S.scene.add(trunks, lows, highs);
  }

  // ─── Cancelletti di partenza ───────────────────────────────────────────────
  function buildGate(runners) {
    if (S.gate) {
      S.scene.remove(S.gate.group);
      disposeObject(S.gate.group);
    }
    const count = runners.length;
    const group = new THREE.Group();
    const totalW = count * LANE_SPACING;
    const frameMat = std(0xe9ede8, { roughness: 0.45, metalness: 0.25 });
    const greenMat = std(0x1f5a45, { roughness: 0.7 });
    const padMat = std(0xf2f2ec, { roughness: 0.9 });
    const doors = [];

    for (let i = 0; i <= count; i += 1) {
      const z = (count / 2 - i) * LANE_SPACING;
      const wall = box(4.0, 1.5, 0.1, greenMat);
      wall.position.set(START_X + 0.4, 1.1, z);
      group.add(wall);
      const wallTop = box(4.0, 0.14, 0.14, frameMat);
      wallTop.position.set(START_X + 0.4, 1.88, z);
      group.add(wallTop);
    }
    for (let i = 0; i < count; i += 1) {
      const z = laneZ(i, count);
      const back = box(0.08, 1.4, LANE_SPACING - 0.14, greenMat);
      back.position.set(START_X - 1.6, 1.05, z);
      group.add(back);

      // porte anteriori (due ante), alte fino al petto del cavallo
      const halfW = LANE_SPACING / 2;
      [1, -1].forEach((side) => {
        const hinge = new THREE.Group();
        hinge.position.set(GATE_FRONT_X, 0, z + side * halfW);
        const door = box(0.07, 1.3, halfW - 0.07, greenMat);
        door.position.set(0, 1.0, -side * (halfW / 2));
        hinge.add(door);
        const pad = box(0.06, 0.42, halfW - 0.14, padMat);
        pad.position.set(0.06, 1.4, -side * (halfW / 2));
        hinge.add(pad);
        hinge.userData.openSign = -side;
        group.add(hinge);
        doors.push(hinge);
      });

      // numero sul fronte
      const numTex = makeNumberTexture(runners[i].id, runners[i].color.base);
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.72), std(0xffffff, { map: numTex, roughness: 0.8 }));
      plate.position.set(GATE_FRONT_X + 0.08, 2.42, z);
      plate.rotation.y = Math.PI / 2;
      plate.castShadow = true;
      group.add(plate);
      const plateBack = box(0.06, 0.8, 0.8, frameMat);
      plateBack.position.set(GATE_FRONT_X + 0.02, 2.42, z);
      group.add(plateBack);
    }
    const topBeam = box(4.3, 0.16, totalW + 0.5, frameMat);
    topBeam.position.set(START_X + 0.4, 1.98, 0);
    group.add(topBeam);
    // telaio superiore aperto (niente tetto pieno: teste e fantini restano visibili)
    const redMat = std(0xd62828, { roughness: 0.75 });
    [GATE_FRONT_X, START_X - 1.5].forEach((x) => {
      const beam = box(0.16, 0.16, totalW + 0.5, redMat);
      beam.position.set(x, 2.95, 0);
      group.add(beam);
    });
    for (let i = 0; i <= count; i += 1) {
      const z = (count / 2 - i) * LANE_SPACING;
      const cross = box(4.1, 0.1, 0.1, frameMat);
      cross.position.set(START_X + 0.4, 2.95, z);
      group.add(cross);
    }
    [-1, 1].forEach((side) => {
      const pillar = box(0.16, 3.0, 0.16, frameMat);
      pillar.position.set(START_X + 2.3, 1.5, side * (totalW / 2 + 0.25));
      group.add(pillar);
      const pillar2 = box(0.16, 3.0, 0.16, frameMat);
      pillar2.position.set(START_X - 1.5, 1.5, side * (totalW / 2 + 0.25));
      group.add(pillar2);
      [START_X - 1.0, START_X + 1.7].forEach((x) => {
        const wheel = mesh(new THREE.CylinderGeometry(0.42, 0.42, 0.3, 14), std(0x1a1a1a, { roughness: 0.9 }));
        wheel.rotation.x = Math.PI / 2;
        wheel.position.set(x, 0.42, side * (totalW / 2 + 0.55));
        group.add(wheel);
        const hub = mesh(new THREE.CylinderGeometry(0.16, 0.16, 0.34, 10), frameMat);
        hub.rotation.x = Math.PI / 2;
        hub.position.copy(wheel.position);
        group.add(hub);
      });
    });
    S.scene.add(group);
    S.gate = { group, doors };
    S.gatesOpen = false;
    S.gateAnim = 0;
  }

  // ─── Cavalli ───────────────────────────────────────────────────────────────
  function seededRandom(seed) {
    let s = (seed * 9301 + 49297) % 233280;
    return () => {
      s = (s * 9301 + 49297) % 233280;
      return s / 233280;
    };
  }

  const TAU = Math.PI * 2;
  const frac = (value) => ((value % 1) + 1) % 1;
  const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
  const lerpAngle = (a, b, k) => a + wrapAngle(b - a) * k;
  const softPow = (value, exponent) => Math.max(0, value) ** exponent;

  /*
   * Anatomia di un purosangue in coordinate del tronco a riposo (metri): x in avanti, y in alto,
   * z verso il fianco destro, origine a terra sotto il centro del corpo. Garrese 1,63 m, gomito
   * a circa 1 m, punta della spalla–punta della natica circa 1,8 m.
   */
  const FRONT_JOINTS = {
    s0: [0.55, 1.47], // perno della scapola, sotto il garrese
    p1: [0.8, 1.2], // punta della spalla
    elbow: [0.58, 0.98],
    knee: [0.6, 0.53],
    fetlock: [0.6, 0.24],
    ground: [0.715, 0],
  };
  const HIND_JOINTS = {
    hip: [-0.5, 1.32],
    stifle: [-0.3, 1.0], // grassella
    hock: [-0.62, 0.58], // garretto
    fetlock: [-0.6, 0.24],
    ground: [-0.495, 0],
  };
  const FRONT_Z = 0.165;
  const HIND_Z = 0.18;
  const NECK_BASE = [0.66, 1.33];
  const HEAD_POLL = [0.6, 0.745]; // nuca, rispetto alla base del collo
  const HEAD_REST = -1.01; // a riposo la testa scende di circa 58°
  const TAIL_ROOT = [-0.93, 1.47];
  const JOCKEY_Y = 1.66;
  const HOOF_GROUND = 0.014; // la superficie della pista è a 1,5 cm
  const TAKEOFF_PHASE = 0.14; // fase della falcata allo stacco: posteriori in appoggio, pronti a spingere
  const FRONT_TOUCH_PHASE = 0.31; // fase in cui il primo anteriore tocca terra
  const FALL_DROP = 0.93; // di quanto scende il tronco quando il cavallo è a terra

  const angleOf = (a, b) => Math.atan2(b[1] - a[1], b[0] - a[0]);
  const distOf = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const bendSide = (from, joint, to) =>
    Math.sign((to[0] - from[0]) * (joint[1] - from[1]) - (to[1] - from[1]) * (joint[0] - from[0]));

  // Angoli e lunghezze a riposo, base della cinematica inversa
  const FRONT_REST = (() => {
    const j = FRONT_JOINTS;
    const r = {
      a0: angleOf(j.s0, j.p1),
      a1: angleOf(j.p1, j.elbow),
      a2: angleOf(j.elbow, j.knee),
      a3: angleOf(j.knee, j.fetlock),
      a4: angleOf(j.fetlock, j.ground),
      l1: distOf(j.p1, j.elbow),
      l2: distOf(j.elbow, j.knee),
      l3: distOf(j.knee, j.fetlock),
      lf: distOf(j.fetlock, j.ground),
      psi: angleOf(j.ground, j.fetlock),
      bend: bendSide(j.p1, j.elbow, j.fetlock),
    };
    r.knee = r.a2 - r.a3; // il ginocchio piega lo stinco all'indietro
    r.foot = r.a4 - r.a3;
    return r;
  })();

  const HIND_REST = (() => {
    const j = HIND_JOINTS;
    const r = {
      a1: angleOf(j.hip, j.stifle),
      a2: angleOf(j.stifle, j.hock),
      a3: angleOf(j.hock, j.fetlock),
      a4: angleOf(j.fetlock, j.ground),
      l1: distOf(j.hip, j.stifle),
      l2: distOf(j.stifle, j.hock),
      l3: distOf(j.hock, j.fetlock),
      lf: distOf(j.fetlock, j.ground),
      psi: angleOf(j.ground, j.fetlock),
      bend: bendSide(j.hip, j.stifle, j.fetlock),
    };
    r.hock = r.a3 - r.a2; // il garretto piega lo stinco in avanti
    r.foot = r.a4 - r.a3;
    return r;
  })();

  // Profilo del tronco: dalla natica al petto (centro, semi-altezza d, semi-larghezza w)
  const TRUNK = [
    { x: -0.975, y: 1.36, d: 0.05, w: 0.04 },
    { x: -0.94, y: 1.34, d: 0.15, w: 0.13, wt: 0.85, wb: 0.7 },
    { x: -0.86, y: 1.325, d: 0.225, w: 0.205, wt: 0.92, wb: 0.72 },
    { x: -0.72, y: 1.325, d: 0.265, w: 0.25, wt: 0.96, wb: 0.78 },
    { x: -0.55, y: 1.33, d: 0.27, w: 0.265, wt: 0.95, wb: 0.82 },
    { x: -0.36, y: 1.325, d: 0.26, w: 0.268, wt: 0.9, wb: 0.86 },
    { x: -0.16, y: 1.292, d: 0.272, w: 0.275, wt: 0.86, wb: 0.9 },
    { x: 0.06, y: 1.268, d: 0.288, w: 0.284, wt: 0.82, wb: 0.9 },
    { x: 0.28, y: 1.268, d: 0.302, w: 0.28, wt: 0.8, wb: 0.84 },
    { x: 0.47, y: 1.29, d: 0.315, w: 0.265, wt: 0.76, wb: 0.72 },
    { x: 0.63, y: 1.3, d: 0.29, w: 0.245, wt: 0.74, wb: 0.62 },
    { x: 0.76, y: 1.275, d: 0.225, w: 0.225, wt: 0.8, wb: 0.58 },
    { x: 0.86, y: 1.24, d: 0.14, w: 0.18, wt: 0.85, wb: 0.62 },
    { x: 0.92, y: 1.225, d: 0.075, w: 0.11 },
    { x: 0.945, y: 1.225, d: 0.02, w: 0.03 },
  ];

  // Collo, rispetto alla sua base: profondo e largo sul garrese, sottile alla gola
  const NECK = [
    { x: -0.12, y: -0.08, d: 0.29, w: 0.19 },
    { x: 0, y: 0, d: 0.33, w: 0.205 },
    { x: 0.18, y: 0.19, d: 0.255, w: 0.165, off: 0.02 },
    { x: 0.35, y: 0.39, d: 0.195, w: 0.13, off: 0.03 },
    { x: 0.49, y: 0.57, d: 0.155, w: 0.11, off: 0.022 },
    { x: 0.585, y: 0.7, d: 0.13, w: 0.1, off: 0.008 },
    { x: 0.64, y: 0.78, d: 0.085, w: 0.075 },
  ];

  // Testa lungo il suo asse (+x) dalla nuca al muso: guance larghe, profilo dritto, muso morbido
  const HEAD = [
    { x: -0.06, y: -0.01, d: 0.07, w: 0.07 },
    { x: 0.02, y: -0.045, d: 0.13, w: 0.1 },
    { x: 0.11, y: -0.07, d: 0.175, w: 0.115 },
    { x: 0.22, y: -0.06, d: 0.15, w: 0.104 },
    { x: 0.33, y: -0.037, d: 0.116, w: 0.088 },
    { x: 0.44, y: -0.03, d: 0.096, w: 0.077 },
    { x: 0.53, y: -0.035, d: 0.09, w: 0.074 },
    { x: 0.6, y: -0.045, d: 0.08, w: 0.07 },
    { x: 0.645, y: -0.05, d: 0.055, w: 0.05 },
    { x: 0.667, y: -0.05, d: 0.018, w: 0.018 },
  ];

  // Direzione della linea di sfilatura in ogni stazione e normale nel piano sagittale
  function stationFrames(stations) {
    return stations.map((st, s) => {
      const prev = stations[Math.max(0, s - 1)];
      const next = stations[Math.min(stations.length - 1, s + 1)];
      const ang = Math.atan2(next.y - prev.y, next.x - prev.x);
      return { ang, nx: -Math.sin(ang), ny: Math.cos(ang) };
    });
  }

  // Punto della sezione all'angolo a (0 = lato "alto" della normale, π/2 = fianco destro)
  function sectionPoint(st, frame, a, inflate = 0, out = [0, 0, 0]) {
    const e = 2 / (st.n || 2.2);
    const ca = Math.cos(a);
    const sa = Math.sin(a);
    const depth = (st.off || 0) + (st.d + inflate) * Math.sign(ca) * Math.abs(ca) ** e;
    const widthFactor = ca >= 0 ? lerp(1, st.wt ?? 1, ca) : lerp(1, st.wb ?? 1, -ca);
    out[0] = st.x + frame.nx * depth;
    out[1] = st.y + frame.ny * depth;
    out[2] = (st.z || 0) + (st.w + inflate) * widthFactor * Math.sign(sa) * Math.abs(sa) ** e;
    return out;
  }

  /*
   * Superficie organica "sfilata" lungo una linea del piano sagittale. Ogni stazione ha centro
   * (x, y), semi-profondità d (perpendicolare alla linea) e semi-larghezza w; facoltativi off
   * (spostamento lungo la profondità), wt/wb (larghezza relativa dei due lati, per sezioni a uovo),
   * n (esponente della superellisse) e z. Con a0/a1 si ottiene solo una fascia (gualdrappa).
   */
  function organicLoft(stations, radial = 20, { a0 = 0, a1 = TAU, inflate = 0, uv = null } = {}) {
    const closed = a1 - a0 >= TAU - 1e-6;
    const cols = closed ? radial : radial + 1;
    const rings = stations.length;
    const frames = stationFrames(stations);
    const positions = new Float32Array(rings * cols * 3);
    const uvs = new Float32Array(rings * cols * 2);
    const point = [0, 0, 0];
    let p = 0;
    let q = 0;
    for (let s = 0; s < rings; s += 1) {
      for (let i = 0; i < cols; i += 1) {
        const k = i / radial;
        sectionPoint(stations[s], frames[s], a0 + (a1 - a0) * k, inflate, point);
        positions[p++] = point[0];
        positions[p++] = point[1];
        positions[p++] = point[2];
        const along = s / (rings - 1);
        if (uv) {
          const [u, w] = uv(k, along);
          uvs[q++] = u;
          uvs[q++] = w;
        } else {
          uvs[q++] = k;
          uvs[q++] = along;
        }
      }
    }
    const indices = [];
    for (let s = 0; s < rings - 1; s += 1) {
      for (let i = 0; i < radial; i += 1) {
        const a = s * cols + i;
        const a2 = s * cols + (closed ? (i + 1) % radial : i + 1);
        const b = a + cols;
        const b2 = a2 + cols;
        indices.push(a, a2, b, a2, b2, b);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  // Stazione del tronco interpolata a una certa x (per la gualdrappa che ne segue la forma)
  function trunkAt(x) {
    let k = 1;
    while (k < TRUNK.length - 1 && TRUNK[k].x < x) k += 1;
    const a = TRUNK[k - 1];
    const b = TRUNK[k];
    const u = clamp((x - a.x) / (b.x - a.x), 0, 1);
    const mix = (key, fallback) => lerp(a[key] ?? fallback, b[key] ?? fallback, u);
    return { x, y: mix("y", 0), d: mix("d", 0), w: mix("w", 0), wt: mix("wt", 1), wb: mix("wb", 1) };
  }

  function ellipsoidGeo(rx, ry, rz, x, y, z = 0, segments = 14) {
    const geo = new THREE.SphereGeometry(1, segments, Math.max(6, Math.round(segments * 0.7)));
    geo.scale(rx, ry, rz);
    geo.translate(x, y, z);
    return geo;
  }

  // Zoccolo: tronco di cono con la parete anteriore inclinata e la suola orizzontale
  function hoofGeo(x) {
    const geo = new THREE.CylinderGeometry(0.05, 0.066, 0.11, 18, 1);
    const pos = geo.attributes.position;
    for (let i = 0; i < pos.count; i += 1) {
      pos.setX(i, pos.getX(i) - 0.32 * pos.getY(i));
      pos.setZ(i, pos.getZ(i) * 0.92);
    }
    geo.computeVertexNormals();
    geo.translate(x, 0.055, 0);
    return geo;
  }

  // Ciocca di crini: tre nastri a stella lungo -y (coda), così ha volume da ogni lato
  function hairCrossGeo(length, w0, w1) {
    const positions = [];
    const uvs = [];
    const indices = [];
    for (let k = 0; k < 3; k += 1) {
      const a = (k * Math.PI) / 3;
      const cx = Math.cos(a);
      const cz = Math.sin(a);
      const base = k * 4;
      positions.push(
        (-w0 / 2) * cx, 0, (-w0 / 2) * cz,
        (w0 / 2) * cx, 0, (w0 / 2) * cz,
        (-w1 / 2) * cx, -length, (-w1 / 2) * cz,
        (w1 / 2) * cx, -length, (w1 / 2) * cz,
      );
      uvs.push(0, 1, 1, 1, 0, 0, 1, 0);
      indices.push(base, base + 2, base + 1, base + 1, base + 2, base + 3);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  // Criniera: crini che ricadono dalla cresta del collo, dalla nuca al garrese. La falda lunga
  // scende sul lato destro, una più corta sul sinistro le dà spessore.
  function maneGeo() {
    const frames = stationFrames(NECK);
    const cols = [];
    for (let s = NECK.length - 1; s > 1; s -= 1) {
      for (let k = 0; k < 2; k += 1) {
        const u = k / 2;
        const a = NECK[s];
        const b = NECK[s - 1];
        const st = {
          x: lerp(a.x, b.x, u),
          y: lerp(a.y, b.y, u),
          d: lerp(a.d, b.d, u),
          w: lerp(a.w, b.w, u),
          off: lerp(a.off || 0, b.off || 0, u),
        };
        const ang = lerp(frames[s].ang, frames[s - 1].ang, u);
        cols.push({ st, frame: { nx: -Math.sin(ang), ny: Math.cos(ang) } });
      }
    }
    const rows = 4;
    const falls = [{ sign: 1, scale: 1 }, { sign: -1, scale: 0.42 }];
    const count = cols.length * rows * falls.length;
    const positions = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    // per l'animazione: quanto ogni vertice è vicino alla punta, la sua colonna e il lato
    const tip = new Float32Array(count);
    const column = new Float32Array(count);
    const side = new Float32Array(count);
    const indices = [];
    const point = [0, 0, 0];
    let v = 0;
    falls.forEach(({ sign, scale }) => {
      const first = v;
      cols.forEach(({ st, frame }, c) => {
        const along = c / (cols.length - 1);
        const length = (0.09 + 0.13 * Math.sin(Math.PI * Math.min(1, along * 1.15))) * scale;
        const sweep = Math.min(1.35, length / ((st.d + st.w) / 2));
        for (let r = 0; r < rows; r += 1) {
          const k = r / (rows - 1);
          // le radici restano un po' sollevate dal collo: la criniera ha volume
          sectionPoint(st, frame, sign * sweep * k, 0.012 + 0.012 * (1 - k), point);
          positions[v * 3] = point[0];
          positions[v * 3 + 1] = point[1];
          positions[v * 3 + 2] = point[2] + sign * 0.004;
          uvs[v * 2] = along;
          uvs[v * 2 + 1] = 1 - k;
          tip[v] = k;
          column[v] = c;
          side[v] = sign;
          v += 1;
        }
      });
      for (let c = 0; c < cols.length - 1; c += 1) {
        for (let r = 0; r < rows - 1; r += 1) {
          const a = first + c * rows + r;
          const b = a + rows;
          indices.push(a, a + 1, b, b, a + 1, b + 1);
        }
      }
    });
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    Object.assign(geo.userData, { tip, column, side });
    return geo;
  }

  // Unisce in una sola mesh le parti statiche con lo stesso materiale (meno chiamate di disegno)
  function mergeStatic(group) {
    const buckets = new Map();
    group.children.slice().forEach((child) => {
      if (!child.isMesh || child.children.length || child.userData.keep || !child.geometry.index) return;
      if (!buckets.has(child.material)) buckets.set(child.material, []);
      buckets.get(child.material).push(child);
    });
    buckets.forEach((meshes, material) => {
      if (meshes.length < 2) return;
      let vertexCount = 0;
      let indexCount = 0;
      const prepared = meshes.map((m) => {
        m.updateMatrix();
        const geo = m.geometry.clone().applyMatrix4(m.matrix);
        if (!geo.attributes.normal) geo.computeVertexNormals();
        vertexCount += geo.attributes.position.count;
        indexCount += geo.index.count;
        return geo;
      });
      const positions = new Float32Array(vertexCount * 3);
      const normals = new Float32Array(vertexCount * 3);
      const uvs = new Float32Array(vertexCount * 2);
      // colori per vertice (mantello): chi non ne ha resta bianco, cioè del colore del materiale
      const colors = prepared.some((geo) => geo.attributes.color) ? new Float32Array(vertexCount * 3).fill(1) : null;
      // quanto fango prende ogni vertice (vedi paintCoat): chi non lo dichiara resta pulito
      const mud = prepared.some((geo) => geo.attributes.mud) ? new Float32Array(vertexCount * 3) : null;
      const indices = new Uint32Array(indexCount);
      let vo = 0;
      let io = 0;
      prepared.forEach((geo) => {
        positions.set(geo.attributes.position.array, vo * 3);
        normals.set(geo.attributes.normal.array, vo * 3);
        if (geo.attributes.uv) uvs.set(geo.attributes.uv.array, vo * 2);
        if (colors && geo.attributes.color) colors.set(geo.attributes.color.array, vo * 3);
        if (mud && geo.attributes.mud) mud.set(geo.attributes.mud.array, vo * 3);
        const src = geo.index.array;
        for (let k = 0; k < src.length; k += 1) indices[io + k] = src[k] + vo;
        vo += geo.attributes.position.count;
        io += src.length;
        geo.dispose();
      });
      const merged = new THREE.BufferGeometry();
      merged.setAttribute("position", new THREE.BufferAttribute(positions, 3));
      merged.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
      merged.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
      if (colors) merged.setAttribute("color", new THREE.BufferAttribute(colors, 3));
      if (mud) merged.setAttribute("mud", new THREE.BufferAttribute(mud, 3));
      merged.setIndex(new THREE.BufferAttribute(indices, 1));
      meshes.forEach((m) => {
        group.remove(m);
        m.geometry.dispose();
      });
      group.add(mesh(merged, material, { shadow: meshes.some((m) => m.castShadow) }));
    });
  }

  // Gruppo-articolazione posizionato nel punto di riposo (relativo all'articolazione madre)
  function jointGroup(parent, at, parentAt = [0, 0]) {
    const g = new THREE.Group();
    g.position.set(at[0] - parentAt[0], at[1] - parentAt[1], 0);
    parent.add(g);
    return g;
  }

  // Parte modellata in coordinate di riposo e agganciata al gruppo che ruota nell'articolazione
  function part(group, origin, geometry, material, z = 0) {
    geometry.translate(-origin[0], -origin[1], z);
    const m = mesh(geometry, material);
    group.add(m);
    return m;
  }

  const _v1 = new THREE.Vector3();
  const _v2 = new THREE.Vector3();
  const _dir = new THREE.Vector3();
  const _up = new THREE.Vector3(0, 1, 0);
  const _zAxis = new THREE.Vector3(0, 0, 1);

  // Capsula tra due punti (arti del fantino, montanti della briglia)
  function limb(a, b, radius, material) {
    const length = a.distanceTo(b);
    const m = mesh(new THREE.CapsuleGeometry(radius, Math.max(length - radius * 0.4, 0.01), 4, 10), material);
    m.position.copy(a).add(b).multiplyScalar(0.5);
    m.quaternion.setFromUnitVectors(_up, _dir.subVectors(b, a).normalize());
    return m;
  }

  // Cilindro unitario riposizionato tra due punti (redini, aggiornate ogni frame)
  function poseCylinder(cyl, a, b) {
    _dir.subVectors(b, a);
    const length = _dir.length();
    if (length < 1e-4) return;
    cyl.position.copy(a).addScaledVector(_dir, 0.5);
    cyl.scale.set(1, length, 1);
    cyl.quaternion.setFromUnitVectors(_up, _dir.normalize());
  }

  // Grana del pelo: una trama chiara e neutra (il colore arriva dai vertici) con peli sottili e,
  // per i grigi pomellati, macchie tonde più chiare
  function makeCoatDetailTexture(dapple = 0) {
    const size = 256;
    const c = makeCanvas(size, size);
    const ctx = c.getContext("2d");
    ctx.fillStyle = dapple > 0 ? "#e2e2e2" : "#f6f6f6";
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 2600; i += 1) {
      ctx.fillStyle = Math.random() < 0.6 ? "rgba(0,0,0,0.06)" : "rgba(255,255,255,0.5)";
      ctx.fillRect(Math.random() * size, Math.random() * size, 1, 2 + Math.random() * 4);
    }
    if (dapple > 0) {
      for (let i = 0; i < 80; i += 1) {
        const x = Math.random() * size;
        const y = Math.random() * size;
        const r = 6 + Math.random() * 9;
        const spot = ctx.createRadialGradient(x, y, 1, x, y, r);
        spot.addColorStop(0, `rgba(255,255,255,${0.55 * dapple})`);
        spot.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = spot;
        ctx.beginPath();
        ctx.arc(x, y, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    return finishTexture(new THREE.CanvasTexture(c), true);
  }

  // Colora un pezzo di mantello vertice per vertice. shade riceve la posizione (nelle coordinate
  // in cui il pezzo è modellato), la componente verticale della normale e il colore da riempire.
  // soil, se c'è, dice quanto fango prende ogni vertice in tre casi: caduta sul fianco sinistro,
  // caduta sul fianco destro, passaggio in una pozzanghera. Finisce nell'attributo "mud", che lo
  // shader del mantello usa quando il cavallo si sporca (vedi muddy).
  const _paint = new THREE.Color();
  const _soil = [0, 0, 0];
  function paintCoat(geometry, shade, soil) {
    if (!geometry.attributes.normal) geometry.computeVertexNormals();
    const pos = geometry.attributes.position;
    const nor = geometry.attributes.normal;
    const colors = new Float32Array(pos.count * 3);
    const mud = soil ? new Float32Array(pos.count * 3) : null;
    for (let i = 0; i < pos.count; i += 1) {
      shade(pos.getX(i), pos.getY(i), pos.getZ(i), nor.getY(i), _paint);
      colors[i * 3] = _paint.r;
      colors[i * 3 + 1] = _paint.g;
      colors[i * 3 + 2] = _paint.b;
      if (mud) {
        soil(pos.getX(i), pos.getY(i), pos.getZ(i), _soil);
        mud.set(_soil, i * 3);
      }
    }
    geometry.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    if (mud) geometry.setAttribute("mud", new THREE.BufferAttribute(mud, 3));
    return geometry;
  }

  // Grana del fango (zolle e grumi): la stessa trama per le pozzanghere e per il mantello sporco
  function mudGrainTexture() {
    if (!S.mudGrain) {
      S.mudGrain = makeNoiseTexture({ base: "#808080", spots: ["#565656", "#a8a8a8", "#6c6c6c", "#959595", "#3f3f3f", "#bdbdbd"], count: 2400, minR: 1.2, maxR: 5.5 });
    }
    return S.mudGrain;
  }

  // Un materiale che si può sporcare di fango. Sul mantello ogni vertice dice quanto fango gli
  // tocca (attributo "mud") e amount quanto il cavallo è sporco nei tre casi; fantino e finimenti
  // non hanno l'attributo e si sporcano tutti allo stesso modo (flat). Dove il totale, mosso dalla
  // grana, supera la soglia la superficie è coperta: fitto dove il valore è alto, a schizzi sempre
  // più radi dove è basso.
  const MUD_COAT = new THREE.Color(0x66523d);
  const NO_MUD = { value: new THREE.Vector3() };
  function muddy(material, amount, flat) {
    material.onBeforeCompile = (shader) => {
      shader.uniforms.mudAmount = amount;
      shader.uniforms.mudFlat = flat;
      shader.uniforms.mudGrain = { value: mudGrainTexture() };
      shader.uniforms.mudColor = { value: MUD_COAT };
      shader.vertexShader = shader.vertexShader
        .replace("#include <common>", "#include <common>\nattribute vec3 mud;\nuniform vec3 mudAmount;\nuniform float mudFlat;\nvarying float vMud;\nvarying vec2 vMudUv;")
        .replace("#include <begin_vertex>", "#include <begin_vertex>\nvMud = dot( mud, mudAmount ) + mudFlat;\nvMudUv = position.xy * 2.3 + position.z * vec2( 1.7, 0.9 );");
      shader.fragmentShader = shader.fragmentShader
        .replace("#include <common>", "#include <common>\nuniform sampler2D mudGrain;\nuniform vec3 mudColor;\nvarying float vMud;\nvarying vec2 vMudUv;")
        .replace("#include <color_fragment>", `#include <color_fragment>
          float mudClod = ( texture2D( mudGrain, vMudUv ).g + texture2D( mudGrain, vMudUv * 0.31 + 0.4 ).g ) / 0.432;
          float mudMask = smoothstep( 0.44, 0.56, vMud + 0.3 * ( mudClod - 1.0 ) ) * step( 0.02, vMud );
          float mudTone = texture2D( mudGrain, vMudUv * 1.9 + 0.17 ).g / 0.216;
          diffuseColor.rgb = mix( diffuseColor.rgb, mudColor * mix( 0.7, 1.2, saturate( 0.5 * mudTone ) ), mudMask );`)
        // il fango è opaco: niente riflesso morbido del pelo dove copre
        .replace("#include <roughnessmap_fragment>", "#include <roughnessmap_fragment>\nroughnessFactor = mix( roughnessFactor, 0.9, mudMask );")
        .replace("#include <lights_physical_fragment>", "#include <lights_physical_fragment>\n#ifdef USE_SHEEN\nmaterial.sheenColor *= 1.0 - mudMask;\n#endif");
    };
  }

  // Aggiorna quanto è sporco un cavallo: fango della caduta (mudFall, sul fianco mudSide) e delle
  // pozzanghere attraversate (mudSplash). Chi cade sporca anche fantino, gualdrappa e finimenti.
  function soilCoat(h) {
    h.coatMud.value.set(h.mudSide < 0 ? h.mudFall : 0, h.mudSide < 0 ? 0 : h.mudFall, h.mudSplash);
    h.soiled.forEach((part) => {
      part.flat.value = part.amount * h.mudFall;
    });
  }

  // Avvicina le normali di un muscolo a quelle del tronco su cui poggia: dove le due superfici si
  // compenetrano la luce non cambia più di colpo e il muscolo sembra parte del corpo, non un pezzo
  // aggiunto. zShift porta la z del pezzo (modellato sul piano della zampa) nelle coordinate del tronco.
  function blendIntoTrunk(geometry, weight, zShift) {
    const pos = geometry.attributes.position;
    const nor = geometry.attributes.normal;
    const x0 = TRUNK[0].x;
    const x1 = TRUNK[TRUNK.length - 1].x;
    for (let i = 0; i < pos.count; i += 1) {
      const st = trunkAt(clamp(pos.getX(i), x0, x1));
      const d = Math.max(st.d, 0.05);
      const w = Math.max(st.w, 0.05);
      // normale dell'ellisse del tronco nel punto più vicino
      _v1.set(0, (pos.getY(i) - st.y) / (d * d), (pos.getZ(i) + zShift) / (w * w)).normalize();
      _v2.set(nor.getX(i), nor.getY(i), nor.getZ(i)).lerp(_v1, weight).normalize();
      nor.setXYZ(i, _v2.x, _v2.y, _v2.z);
    }
    return geometry;
  }

  // Ciocche di criniera/coda: pennellate opache su fondo trasparente (bordo frastagliato via alphaTest)
  function makeHairTexture(colorHex) {
    const w = 128;
    const hgt = 256;
    const c = makeCanvas(w, hgt);
    const ctx = c.getContext("2d");
    const col = new THREE.Color(colorHex);
    ctx.clearRect(0, 0, w, hgt);
    ctx.lineCap = "round";
    const stroke = (style, width, count, maxLen) => {
      ctx.strokeStyle = style;
      for (let i = 0; i < count; i += 1) {
        const x = Math.random() * w;
        const len = hgt * (maxLen - Math.random() * 0.35);
        ctx.lineWidth = width * (0.7 + Math.random() * 0.6);
        ctx.beginPath();
        ctx.moveTo(x, -4);
        ctx.quadraticCurveTo(x + (Math.random() - 0.5) * 16, len * 0.5, x + (Math.random() - 0.5) * 22, len);
        ctx.stroke();
      }
    };
    stroke(`rgb(${Math.round(col.r * 255)},${Math.round(col.g * 255)},${Math.round(col.b * 255)})`, 7, 80, 1.0);
    stroke("rgba(255,255,255,0.16)", 2, 40, 0.95);
    stroke("rgba(0,0,0,0.28)", 2, 40, 0.95);
    return finishTexture(new THREE.CanvasTexture(c));
  }

  function createHorse(runner) {
    const coat = COATS[runner.index % COATS.length];
    const rnd = seededRandom(runner.index + 7);
    const laneColor = new THREE.Color(runner.color.base);
    const v = (x, y, z) => new THREE.Vector3(x, y, z);

    const bodyColor = new THREE.Color(coat.body);
    const pointsColor = new THREE.Color(coat.points);
    const muzzleColor = new THREE.Color(coat.muzzle);
    const sockColor = new THREE.Color(0xf3efe7);
    // un solo materiale per tutto il mantello: il colore cambia da vertice a vertice (estremità,
    // balzane, muso), la trama dà la grana del pelo e il riflesso è quello morbido e radente del
    // pelo corto, non la lucentezza "da plastica"
    const coatMat = new THREE.MeshPhysicalMaterial({
      map: makeCoatDetailTexture(coat.dapple),
      vertexColors: true,
      roughness: 0.6,
      metalness: 0,
      sheen: 0.3,
      sheenRoughness: 0.6,
      sheenColor: bodyColor.clone().lerp(new THREE.Color(0xffffff), 0.6),
    });
    // quanto è sporco di fango: caduta sul fianco sinistro, sul destro, pozzanghere attraversate
    const coatMud = { value: new THREE.Vector3() };
    muddy(coatMat, coatMud, { value: 0 });
    const grain = rnd() * 10;
    // lieve variazione naturale del colore lungo il corpo
    const mottle = (x, y, z) => 1 + 0.045 * Math.sin(x * 8.3 + grain) * Math.sin(y * 6.7 + z * 5.1 + grain * 2);
    // Mantello nelle coordinate del tronco: le estremità (scure nei bai, grigie nei grigi) sfumano
    // dal ginocchio e dal garretto in giù, il dorso è appena più scuro del ventre. sockTop è
    // l'altezza della balzana bianca, 0 se la zampa non ne ha.
    const shadeBody = (sockTop = 0) => (x, y, z, ny, out) => {
      out.copy(bodyColor).lerp(pointsColor, 1 - smoothstep(y, 0.5, 0.86));
      out.multiplyScalar((1 - 0.07 * Math.max(0, ny) + 0.05 * Math.max(0, -ny)) * mottle(x, y, z));
      if (sockTop > 0) {
        const edge = sockTop + 0.018 * Math.sin(z * 55 + x * 37);
        out.lerp(sockColor, 1 - smoothstep(y, edge - 0.025, edge + 0.025));
      }
    };
    const shadeTrunk = shadeBody();
    const shadeNeck = (x, y, z, ny, out) => shadeTrunk(x + NECK_BASE[0], y + NECK_BASE[1], z, ny, out);
    // testa: il muso sfuma verso il colore della pelle; orecchie con la punta più scura
    const shadeHead = (x, y, z, ny, out) => {
      out.copy(bodyColor).lerp(muzzleColor, smoothstep(x, 0.4, 0.62)).multiplyScalar(mottle(x, y, z));
    };
    const shadeEar = (x, y, z, ny, out) => {
      out.copy(bodyColor).lerp(pointsColor, 0.6 * smoothstep(y, 0.03, 0.12));
    };
    // Fango (vedi paintCoat e muddy), nelle coordinate del tronco. Chi cade finisce a terra
    // sul petto, piegato su un fianco: si copre di fango fino a mezzo costato, più in alto dal lato
    // su cui è caduto, e sopra restano schizzi sempre più radi fino al dorso. Chi attraversa una
    // pozzanghera si sporca le zampe, dallo zoccolo in su, ogni volta un po' di più.
    const soilBody = (zShift = 0) => (x, y, z, out) => {
      const zz = z + zShift;
      for (let k = 0; k < 2; k += 1) {
        const top = 1.1 + 0.14 * clamp((zz * (k ? 1 : -1)) / 0.2, -1, 1);
        out[k] = 0.95 - 0.85 * smoothstep(y, top, top + 0.95) ** 0.55;
      }
      out[2] = 0.95 * (1 - smoothstep(y, 0.2, 1.05));
    };
    const soilTrunk = soilBody();
    const soilNeck = (x, y, z, out) => soilTrunk(x + NECK_BASE[0], y + NECK_BASE[1], z, out);
    // la testa resta alta: solo qualche schizzo
    const soilHead = (x, y, z, out) => {
      out[0] = 0.36;
      out[1] = 0.36;
      out[2] = 0;
    };
    const muzzleMat = std(coat.muzzle, { roughness: 0.8 });
    const glintMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    const hairMat = new THREE.MeshStandardMaterial({ map: makeHairTexture(coat.mane), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.9 });
    const tailMat = std(coat.mane, { roughness: 0.9 });
    const hoofMat = std(0x2a2421, { roughness: 0.45 });
    const whiteMat = std(0xf3efe7, { roughness: 0.75 });
    const eyeMat = std(0x0d0907, { roughness: 0.12 });
    const silkMat = std(laneColor.getHex(), { roughness: 0.5 });
    const clothSilkMat = std(laneColor.getHex(), { roughness: 0.7, side: THREE.DoubleSide });
    const skinMat = std(SKINS[(rnd() * SKINS.length) | 0], { roughness: 0.8 });
    const breechesMat = std(0xf4f2ec, { roughness: 0.85 });
    const leatherMat = std(0x3d2414, { roughness: 0.6 });
    const metalMat = std(0xd8d8d2, { roughness: 0.3, metalness: 0.7 });
    const darkMat = std(0x141414, { roughness: 0.5 });

    const root = new THREE.Group();
    const body = new THREE.Group();
    root.add(body);

    // tronco e garrese
    body.add(mesh(paintCoat(organicLoft(TRUNK, 26), shadeTrunk, soilTrunk), coatMat));
    body.add(mesh(paintCoat(ellipsoidGeo(0.2, 0.075, 0.085, 0.5, 1.555), shadeTrunk, soilTrunk), coatMat));

    // collo con criniera
    const neck = jointGroup(body, NECK_BASE);
    neck.add(mesh(paintCoat(organicLoft(NECK, 22), shadeNeck, soilNeck), coatMat));
    const mane = new THREE.Mesh(maneGeo(), hairMat);
    mane.castShadow = true;
    mane.userData.keep = true;
    mane.userData.base = mane.geometry.attributes.position.array.slice();
    neck.add(mane);

    // testa
    const head = jointGroup(neck, HEAD_POLL);
    head.rotation.z = HEAD_REST;
    head.add(mesh(paintCoat(organicLoft(HEAD, 20), shadeHead, soilHead), coatMat));
    head.add(mesh(ellipsoidGeo(0.05, 0.05, 0.068, 0.585, -0.08, 0, 12), muzzleMat));
    const ears = [];
    const bits = [];
    [-1, 1].forEach((side) => {
      // occhio con palpebra e un punto di luce, che lo fa sembrare vivo
      head.add(mesh(ellipsoidGeo(0.03, 0.027, 0.02, 0.1, 0.035, side * 0.104, 10), eyeMat));
      head.add(mesh(paintCoat(ellipsoidGeo(0.038, 0.015, 0.02, 0.09, 0.058, side * 0.099, 10), shadeHead), coatMat));
      head.add(mesh(ellipsoidGeo(0.007, 0.007, 0.004, 0.112, 0.043, side * 0.122, 6), glintMat, { shadow: false }));
      head.add(mesh(ellipsoidGeo(0.028, 0.018, 0.012, 0.6, -0.028, side * 0.056, 8), darkMat));
      const ear = jointGroup(head, [0.015, 0.085]);
      ear.position.z = side * 0.056;
      ear.rotation.x = side * 0.28;
      const tip = [0.16 * Math.cos(2.45), 0.16 * Math.sin(2.45)];
      ear.add(mesh(paintCoat(organicLoft([
        { x: 0, y: 0, d: 0.03, w: 0.018 },
        { x: tip[0] * 0.25, y: tip[1] * 0.25, d: 0.04, w: 0.016 },
        { x: tip[0] * 0.6, y: tip[1] * 0.6, d: 0.032, w: 0.012 },
        { x: tip[0] * 0.9, y: tip[1] * 0.9, d: 0.012, w: 0.006 },
        { x: tip[0], y: tip[1], d: 0.003, w: 0.002 },
      ], 10), shadeEar), coatMat));
      ears.push(ear);
      // briglia: montanti e anelli del morso
      head.add(limb(v(0.02, -0.07, side * 0.103), v(0.5, -0.1, side * 0.079), 0.008, leatherMat));
      const ring = mesh(new THREE.TorusGeometry(0.026, 0.005, 6, 14), metalMat, { shadow: false });
      ring.position.set(0.53, -0.1, side * 0.08);
      ring.userData.keep = true;
      head.add(ring);
      bits.push(ring);
    });
    const noseband = new THREE.TorusGeometry(0.105, 0.011, 6, 24);
    noseband.rotateY(Math.PI / 2);
    noseband.scale(1, 1, 0.8);
    noseband.translate(0.4, -0.032, 0);
    head.add(mesh(noseband, leatherMat));
    const browband = new THREE.TorusGeometry(0.128, 0.01, 6, 24);
    browband.rotateY(Math.PI / 2);
    browband.scale(1, 1, 0.82);
    browband.translate(0.005, -0.035, 0);
    head.add(mesh(browband, leatherMat));
    head.add(mesh(ellipsoidGeo(0.075, 0.006, 0.066, 0.6, -0.11, 0, 10), darkMat));
    const marking = rnd();
    if (marking < 0.45) {
      const blaze = new THREE.SphereGeometry(1, 14, 8);
      blaze.scale(0.22, 0.016, marking < 0.2 ? 0.045 : 0.03);
      blaze.rotateZ(-0.14);
      blaze.translate(0.33, 0.075, 0);
      head.add(mesh(blaze, whiteMat));
    } else if (marking < 0.7) {
      head.add(mesh(ellipsoidGeo(0.035, 0.012, 0.03, 0.14, 0.104, 0, 10), whiteMat));
    }
    const forelockGeo = new THREE.BufferGeometry();
    forelockGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array([0, 0.118, -0.05, 0, 0.118, 0.05, 0.17, 0.1, -0.04, 0.17, 0.1, 0.04]), 3));
    forelockGeo.setAttribute("uv", new THREE.BufferAttribute(new Float32Array([0, 1, 1, 1, 0, 0, 1, 0]), 2));
    forelockGeo.setIndex([0, 2, 1, 1, 2, 3]);
    forelockGeo.computeVertexNormals();
    head.add(mesh(forelockGeo, hairMat, { shadow: false }));
    mergeStatic(head);

    // zampe anteriori: scapola, omero, avambraccio, stinco, piede (nodello, pastorale, zoccolo)
    // balzane: altezza del bianco su ogni zampa (0 = nessuna), dalla corona a metà stinco
    const socks = [0, 1, 2, 3].map(() => (rnd() < 0.3 ? 0.27 + rnd() * 0.24 : 0));
    const lead = rnd() < 0.5 ? -1 : 1; // galoppo a sinistra o a destra
    // Momento dell'appoggio di ogni zampa (frazione del ciclo) nelle quattro andature. "leading" è
    // il lato del galoppo. I valori sono scelti perché passando da un'andatura all'altra ogni zampa
    // debba spostarsi il meno possibile: trotto = bipedi diagonali, passo = un piede ogni quarto di ciclo.
    const gaitOffsets = (side, front) => {
      const leading = side === lead;
      if (front) {
        return leading
          ? { gallop: 0.42, canter: 0.44, trot: 0.72, walk: 0.595 }
          : { gallop: 0.31, canter: 0.22, trot: 0.22, walk: 0.095 };
      }
      return leading
        ? { gallop: 0.1, canter: 0.22, trot: 0.22, walk: 0.345 }
        : { gallop: 0, canter: 0, trot: -0.28, walk: -0.155 };
    };

    function buildFrontLeg(side, sock) {
      const j = FRONT_JOINTS;
      // ogni pezzo viene colorato nelle coordinate di riposo, prima di essere agganciato al suo snodo
      const shade = shadeBody(sock);
      const soil = soilBody(side * FRONT_Z);
      const coatPart = (group, origin, geometry, z) => part(group, origin, paintCoat(geometry, shade, soil), coatMat, z);
      const g0 = jointGroup(body, j.s0);
      g0.position.z = side * FRONT_Z;
      const g1 = jointGroup(g0, j.p1, j.s0);
      const g2 = jointGroup(g1, j.elbow, j.p1);
      const g3 = jointGroup(g2, j.knee, j.elbow);
      const g4 = jointGroup(g3, j.fetlock, j.knee);
      // muscoli della spalla: affiorano appena dal torace
      coatPart(g0, j.s0, blendIntoTrunk(organicLoft([
        { x: 0.5, y: 1.55, d: 0.04, w: 0.03 },
        { x: 0.54, y: 1.47, d: 0.12, w: 0.06 },
        { x: 0.62, y: 1.37, d: 0.15, w: 0.066 },
        { x: 0.71, y: 1.27, d: 0.14, w: 0.066 },
        { x: 0.79, y: 1.19, d: 0.085, w: 0.056 },
        { x: 0.82, y: 1.15, d: 0.02, w: 0.02 },
      ], 16), 0.7, side * FRONT_Z));
      // braccio e tricipite
      coatPart(g1, j.p1, blendIntoTrunk(organicLoft([
        { x: 0.84, y: 1.25, d: 0.04, w: 0.04 },
        { x: 0.81, y: 1.2, d: 0.105, w: 0.08 },
        { x: 0.73, y: 1.12, d: 0.145, w: 0.09, off: -0.025 },
        { x: 0.64, y: 1.03, d: 0.12, w: 0.08, off: -0.015 },
        { x: 0.585, y: 0.975, d: 0.075, w: 0.065 },
        { x: 0.56, y: 0.95, d: 0.025, w: 0.025 },
      ], 16), 0.4, side * FRONT_Z));
      // avambraccio muscoloso in alto, sottile verso il ginocchio; punta del gomito
      coatPart(g2, j.elbow, organicLoft([
        { x: 0.575, y: 1.05, d: 0.06, w: 0.06 },
        { x: 0.58, y: 0.98, d: 0.085, w: 0.072, off: 0.008 },
        { x: 0.585, y: 0.86, d: 0.08, w: 0.066, off: 0.012 },
        { x: 0.592, y: 0.73, d: 0.063, w: 0.054, off: 0.006 },
        { x: 0.598, y: 0.61, d: 0.05, w: 0.045 },
        { x: 0.6, y: 0.545, d: 0.048, w: 0.044 },
      ], 14));
      coatPart(g2, j.elbow, ellipsoidGeo(0.045, 0.055, 0.045, 0.535, 0.985));
      // ginocchio piatto e stinco con i tendini dietro
      coatPart(g3, j.knee, ellipsoidGeo(0.056, 0.062, 0.05, 0.602, 0.535));
      coatPart(g3, j.knee, ellipsoidGeo(0.03, 0.035, 0.03, 0.565, 0.545, 0, 10));
      coatPart(g3, j.knee, organicLoft([
        { x: 0.602, y: 0.52, d: 0.05, w: 0.044 },
        { x: 0.6, y: 0.47, d: 0.043, w: 0.038, off: -0.006 },
        { x: 0.6, y: 0.36, d: 0.04, w: 0.034, off: -0.008 },
        { x: 0.6, y: 0.27, d: 0.046, w: 0.038, off: -0.006 },
        { x: 0.6, y: 0.235, d: 0.04, w: 0.036 },
      ], 12));
      // nodello, pastorale e zoccolo
      coatPart(g4, j.fetlock, ellipsoidGeo(0.058, 0.06, 0.048, 0.597, 0.235));
      coatPart(g4, j.fetlock, ellipsoidGeo(0.028, 0.026, 0.026, 0.555, 0.205, 0, 8));
      coatPart(g4, j.fetlock, organicLoft([
        { x: 0.6, y: 0.24, d: 0.046, w: 0.042 },
        { x: 0.635, y: 0.17, d: 0.04, w: 0.039 },
        { x: 0.665, y: 0.11, d: 0.045, w: 0.045 },
        { x: 0.672, y: 0.095, d: 0.04, w: 0.04 },
      ], 12));
      part(g4, j.fetlock, hoofGeo(0.69), hoofMat);
      [g0, g1, g2, g3, g4].forEach(mergeStatic);
      return {
        front: true,
        rest: FRONT_REST,
        g0, g1, g2, g3, g4,
        groundX: j.ground[0],
        bias: 0.02,
        offsets: gaitOffsets(side, true),
        down: false,
        step: 0,
        stepX: 0,
      };
    }

    // zampe posteriori: coscia e muscoli della natica, gamba, stinco, piede
    function buildHindLeg(side, sock) {
      const j = HIND_JOINTS;
      const shade = shadeBody(sock);
      const soil = soilBody(side * HIND_Z);
      const coatPart = (group, origin, geometry, z) => part(group, origin, paintCoat(geometry, shade, soil), coatMat, z);
      const g1 = jointGroup(body, j.hip);
      g1.position.z = side * HIND_Z;
      const g2 = jointGroup(g1, j.stifle, j.hip);
      const g3 = jointGroup(g2, j.hock, j.stifle);
      const g4 = jointGroup(g3, j.fetlock, j.hock);
      coatPart(g1, j.hip, blendIntoTrunk(organicLoft([
        { x: -0.47, y: 1.56, d: 0.05, w: 0.05 },
        { x: -0.5, y: 1.47, d: 0.19, w: 0.12 },
        { x: -0.48, y: 1.32, d: 0.235, w: 0.15 },
        { x: -0.42, y: 1.16, d: 0.2, w: 0.14 },
        { x: -0.34, y: 1.04, d: 0.12, w: 0.11 },
        { x: -0.3, y: 0.98, d: 0.045, w: 0.05 },
      ], 18), 0.6, side * (HIND_Z - 0.05)), -side * 0.05);
      coatPart(g1, j.hip, blendIntoTrunk(organicLoft([
        { x: -0.85, y: 1.44, d: 0.04, w: 0.05 },
        { x: -0.86, y: 1.35, d: 0.1, w: 0.11 },
        { x: -0.8, y: 1.2, d: 0.115, w: 0.115 },
        { x: -0.72, y: 1.06, d: 0.1, w: 0.1 },
        { x: -0.64, y: 0.94, d: 0.075, w: 0.08 },
        { x: -0.6, y: 0.89, d: 0.03, w: 0.04 },
      ], 16), 0.6, side * (HIND_Z - 0.07)), -side * 0.07);
      // gamba con il muscolo dietro: parte da dentro la coscia, così la grassella non sporge
      coatPart(g2, j.stifle, organicLoft([
        { x: -0.29, y: 1.06, d: 0.04, w: 0.045, z: -side * 0.05 },
        { x: -0.32, y: 0.96, d: 0.105, w: 0.08, off: -0.025, z: -side * 0.022 },
        { x: -0.41, y: 0.84, d: 0.115, w: 0.08, off: -0.045 },
        { x: -0.51, y: 0.71, d: 0.085, w: 0.063, off: -0.028 },
        { x: -0.59, y: 0.61, d: 0.06, w: 0.05, off: -0.008 },
        { x: -0.625, y: 0.565, d: 0.045, w: 0.045 },
      ], 14));
      // garretto, punta del garretto e stinco
      coatPart(g3, j.hock, ellipsoidGeo(0.062, 0.07, 0.05, -0.625, 0.585));
      coatPart(g3, j.hock, ellipsoidGeo(0.03, 0.042, 0.028, -0.68, 0.628, 0, 10));
      coatPart(g3, j.hock, organicLoft([
        { x: -0.62, y: 0.57, d: 0.052, w: 0.042 },
        { x: -0.615, y: 0.5, d: 0.046, w: 0.037, off: -0.008 },
        { x: -0.607, y: 0.37, d: 0.042, w: 0.034, off: -0.009 },
        { x: -0.6, y: 0.275, d: 0.046, w: 0.037, off: -0.006 },
        { x: -0.6, y: 0.235, d: 0.04, w: 0.035 },
      ], 12));
      coatPart(g4, j.fetlock, ellipsoidGeo(0.056, 0.058, 0.046, -0.603, 0.235));
      coatPart(g4, j.fetlock, ellipsoidGeo(0.027, 0.025, 0.025, -0.645, 0.205, 0, 8));
      coatPart(g4, j.fetlock, organicLoft([
        { x: -0.6, y: 0.24, d: 0.045, w: 0.041 },
        { x: -0.567, y: 0.17, d: 0.039, w: 0.038 },
        { x: -0.538, y: 0.11, d: 0.044, w: 0.044 },
        { x: -0.53, y: 0.095, d: 0.039, w: 0.039 },
      ], 12));
      part(g4, j.fetlock, hoofGeo(-0.515), hoofMat);
      [g1, g2, g3, g4].forEach(mergeStatic);
      return {
        front: false,
        rest: HIND_REST,
        g1, g2, g3, g4,
        groundX: j.ground[0],
        bias: 0.12,
        offsets: gaitOffsets(side, false),
        down: false,
        step: 0,
        stepX: 0,
      };
    }
    // ordine: anteriore sinistra, anteriore destra, posteriore sinistra, posteriore destra
    const legs = [buildFrontLeg(-1, socks[0]), buildFrontLeg(1, socks[1]), buildHindLeg(-1, socks[2]), buildHindLeg(1, socks[3])];

    // coda: attaccatura muscolosa e tre ciocche di crini che ondeggiano
    const tail = jointGroup(body, TAIL_ROOT);
    tail.add(mesh(organicLoft([
      { x: 0.04, y: 0.03, d: 0.045, w: 0.04 },
      { x: -0.04, y: -0.01, d: 0.055, w: 0.05 },
      { x: -0.12, y: -0.07, d: 0.05, w: 0.046 },
      { x: -0.18, y: -0.15, d: 0.042, w: 0.04 },
      { x: -0.21, y: -0.24, d: 0.03, w: 0.03 },
      { x: -0.22, y: -0.28, d: 0.012, w: 0.012 },
    ], 12), tailMat));
    const tailSegments = [];
    let tailParent = tail;
    let tailAt = [-0.1, -0.05];
    [[0.36, 0.15, 0.22], [0.32, 0.22, 0.22], [0.3, 0.22, 0.1]].forEach(([length, w0, w1]) => {
      const segment = new THREE.Group();
      segment.position.set(tailAt[0], tailAt[1], 0);
      tailParent.add(segment);
      segment.add(mesh(hairCrossGeo(length, w0, w1), hairMat));
      tailSegments.push(segment);
      tailParent = segment;
      tailAt = [0, -length * 0.9];
    });

    // gualdrappa con il numero sui fianchi, sella e sottopancia
    const clothStations = [-0.06, 0.04, 0.16, 0.28, 0.4, 0.5].map(trunkAt);
    const numberMat = std(0xffffff, { map: makeNumberTexture(runner.id, runner.color.base), roughness: 0.8, side: THREE.DoubleSide });
    const square = (k) => (k - 0.5) * 1.6 + 0.5; // il numero resta quadrato sul pannello largo
    body.add(mesh(organicLoft(clothStations, 12, { a0: -0.6, a1: 0.6, inflate: 0.012 }), clothSilkMat));
    body.add(mesh(organicLoft(clothStations, 10, { a0: 0.6, a1: 1.78, inflate: 0.012, uv: (k, along) => [square(along), 1 - k] }), numberMat));
    body.add(mesh(organicLoft(clothStations, 10, { a0: TAU - 1.78, a1: TAU - 0.6, inflate: 0.012, uv: (k, along) => [square(1 - along), k] }), numberMat));
    body.add(mesh(ellipsoidGeo(0.21, 0.06, 0.175, 0.12, 1.588), leatherMat));
    body.add(mesh(ellipsoidGeo(0.065, 0.05, 0.08, 0.31, 1.625, 0, 10), leatherMat));
    body.add(mesh(ellipsoidGeo(0.06, 0.055, 0.1, -0.07, 1.62, 0, 10), leatherMat));
    const girth = new THREE.TorusGeometry(0.318, 0.022, 6, 32);
    girth.rotateY(Math.PI / 2);
    girth.scale(1, 1, 0.88);
    girth.translate(0.42, 1.285, 0);
    body.add(mesh(girth, leatherMat));
    mergeStatic(body);

    // fantino accucciato da corsa: busto quasi orizzontale, ginocchia alte, mani sul collo
    const jockey = new THREE.Group();
    jockey.position.set(0.12, JOCKEY_Y, 0);
    body.add(jockey);
    jockey.add(mesh(ellipsoidGeo(0.11, 0.083, 0.13, 0, 0), breechesMat));
    const torso = new THREE.Group();
    jockey.add(torso);
    torso.add(limb(v(0.02, 0.05, 0), v(0.33, 0.21, 0), 0.12, silkMat));
    torso.add(mesh(ellipsoidGeo(0.085, 0.075, 0.155, 0.32, 0.21, 0, 12), silkMat));
    const sash = mesh(new THREE.TorusGeometry(0.128, 0.022, 6, 18), breechesMat, { shadow: false });
    sash.position.set(0.19, 0.14, 0);
    sash.quaternion.setFromUnitVectors(_zAxis, _dir.set(0.31, 0.16, 0).normalize());
    torso.add(sash);
    torso.add(mesh(ellipsoidGeo(0.105, 0.11, 0.1, 0.44, 0.35, 0, 12), skinMat));
    const helmet = mesh(new THREE.SphereGeometry(0.13, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.6), silkMat);
    helmet.position.set(0.435, 0.37, 0);
    helmet.rotation.z = -0.35;
    torso.add(helmet);
    const peak = mesh(new THREE.BoxGeometry(0.11, 0.018, 0.16), silkMat, { shadow: false });
    peak.position.set(0.55, 0.365, 0);
    peak.rotation.z = -0.35;
    torso.add(peak);
    torso.add(mesh(new THREE.BoxGeometry(0.05, 0.045, 0.19).translate(0.535, 0.34, 0), darkMat, { shadow: false }));
    const hands = [];
    let whip = null;
    [-1, 1].forEach((side) => {
      const shoulder = v(0.31, 0.19, side * 0.15);
      const elbow = v(0.45, 0.03, side * 0.2);
      const hand = v(0.62, 0.075, side * 0.085);
      torso.add(limb(shoulder, elbow, 0.042, silkMat));
      torso.add(limb(elbow, hand, 0.036, silkMat));
      const handMesh = mesh(new THREE.SphereGeometry(0.045, 8, 6), skinMat, { shadow: false });
      handMesh.position.copy(hand);
      handMesh.userData.keep = true;
      torso.add(handMesh);
      hands.push(handMesh);
      if (side > 0) {
        whip = new THREE.Group();
        whip.position.copy(hand);
        const whipMesh = mesh(new THREE.CylinderGeometry(0.008, 0.01, 0.55, 6), darkMat, { shadow: false });
        whipMesh.position.set(-0.12, 0.24, 0.02);
        whipMesh.rotation.z = 0.45;
        whip.add(whipMesh);
        whip.rotation.z = 0.6;
        torso.add(whip);
      }
    });
    [-1, 1].forEach((side) => {
      const hip = v(0, -0.02, side * 0.14);
      const knee = v(0.28, 0.06, side * 0.26);
      const ankle = v(0.13, -0.3, side * 0.33);
      jockey.add(limb(hip, knee, 0.06, breechesMat));
      jockey.add(limb(knee, ankle, 0.045, darkMat));
      jockey.add(mesh(new THREE.BoxGeometry(0.16, 0.05, 0.07).translate(ankle.x + 0.04, ankle.y - 0.02, ankle.z), darkMat));
      const stirrup = mesh(new THREE.TorusGeometry(0.045, 0.006, 6, 12), metalMat, { shadow: false });
      stirrup.position.set(ankle.x, ankle.y - 0.03, ankle.z);
      stirrup.rotation.y = Math.PI / 2;
      jockey.add(stirrup);
      jockey.add(limb(v(0.08, -0.06, side * 0.22), v(ankle.x, ankle.y + 0.02, ankle.z - side * 0.02), 0.01, leatherMat));
    });
    mergeStatic(torso);
    mergeStatic(jockey);

    // redini (riposizionate ogni frame tra anelli del morso e mani)
    const reins = [0, 1].map(() => {
      const rein = mesh(new THREE.CylinderGeometry(0.009, 0.009, 1, 6), leatherMat, { shadow: false });
      rein.userData.keep = true;
      body.add(rein);
      return rein;
    });

    // etichetta
    const label = new THREE.Sprite(new THREE.SpriteMaterial({ map: makeLabelTexture(runner.id, runner.name, runner.color.base), transparent: true, depthWrite: false }));
    label.scale.set(3.4, 0.85, 1);
    label.position.set(0, 3.2, 0);
    label.center.set(0.5, 0);
    root.add(label);

    // ombra morbida di contatto
    const contact = new THREE.Mesh(new THREE.CircleGeometry(0.75, 16), new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.18, depthWrite: false }));
    contact.rotation.x = -Math.PI / 2;
    contact.position.y = 0.03;
    contact.scale.set(1.7, 0.7, 1);
    root.add(contact);

    // per il fango: fantino, gualdrappa, coda e finimenti si sporcano quando il cavallo cade (i
    // calzoni e gli stivali più del resto; il numero resta leggibile); il mantello ha i suoi pesi
    const soiled = [[breechesMat, 0.64], [darkMat, 0.58], [tailMat, 0.6], [leatherMat, 0.52], [clothSilkMat, 0.52], [silkMat, 0.47], [numberMat, 0.43], [skinMat, 0.38]]
      .map(([material, amount]) => {
        const flat = { value: 0 };
        muddy(material, NO_MUD, flat);
        return { flat, amount };
      });

    return {
      runner,
      root, body, neck, head, ears, legs, tail, tailSegments, mane, jockey, jockeyTorso: torso, hands, bits, reins, whip, label, contact,
      coatMud,
      soiled,
      phase: rnd(),
      seed: rnd() * 10,
      x: START_X,
      prevX: START_X,
      speed: 0,
      accel: 0,
      coolSpeed: null,
      lateral: 0,
      jumpU: -1,
      lift: 0,
      landX: START_X,
      landed: -1,
      // fango: quanto è sporco (zampe e caduta), su che fianco è caduto, per quanto gocciola
      mudSplash: 0,
      mudFall: 0,
      mudSide: 1,
      plunged: false,
      spray: 0,
      drip: 0,
    };
  }

  // Punto del salto in cui si trova il cavallo: 0 allo stacco, 1 all'atterraggio, -1 fuori dal salto
  function jumpAt(x) {
    for (let k = 0; k < OBSTACLE_X.length; k += 1) {
      const u = (x - OBSTACLE_X[k] + JUMP_TAKEOFF) / JUMP_LENGTH;
      if (u > 0 && u < 1) return u;
    }
    return -1;
  }

  // Ostacolo dopo il quale il cavallo è atterrato andando da from a to (-1 se non è atterrato): gli
  // zoccoli tornano a terra al 90% dell'arco del salto. Conta la posizione e non il fotogramma,
  // così l'atterraggio non sfugge nemmeno quando i fotogrammi sono pochi e il cavallo fa più di
  // mezzo metro per volta.
  function landingBetween(from, to) {
    let landed = -1;
    for (let k = 0; k < OBSTACLE_X.length; k += 1) {
      const touch = OBSTACLE_X[k] - JUMP_TAKEOFF + 0.9 * JUMP_LENGTH;
      if (from < touch && to >= touch) landed = k;
    }
    return landed;
  }

  // Pozzanghera in cui si trova il punto x (indice dell'ostacolo che la precede), -1 sull'asciutto
  function mudZone(x) {
    for (let k = 0; k < OBSTACLE_X.length; k += 1) {
      const d = x - OBSTACLE_X[k];
      if (d > MUD_START + 0.4 && d < MUD_END - MUD_EDGE) return k;
    }
    return -1;
  }

  // Quanto fango c'è nel punto x: 0 sull'asciutto, 1 dentro la pozzanghera, sfumato ai bordi
  function mudAt(x) {
    for (let k = 0; k < OBSTACLE_X.length; k += 1) {
      const d = x - OBSTACLE_X[k];
      if (d > MUD_START && d < MUD_END) {
        return smoothstep(d, MUD_START, MUD_START + 0.8) * (1 - smoothstep(d, MUD_END - MUD_EDGE - 0.4, MUD_END - MUD_EDGE + 0.4));
      }
    }
    return 0;
  }

  // Metri che mancano al prossimo stacco
  function takeoffDistance(x) {
    for (let k = 0; k < OBSTACLE_X.length; k += 1) {
      const d = OBSTACLE_X[k] - JUMP_TAKEOFF - x;
      if (d > 0) return d;
    }
    return Infinity;
  }

  // Cinematica inversa a due segmenti nel piano sagittale: angolo del primo segmento
  function solveTwoBone(px, py, tx, ty, l1, l2, bend) {
    const dx = tx - px;
    const dy = ty - py;
    const d = clamp(Math.hypot(dx, dy), Math.abs(l1 - l2) + 1e-4, l1 + l2 - 1e-4);
    const cosA = clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1);
    return Math.atan2(dy, dx) + bend * Math.acos(cosA);
  }

  // Zampa anteriore: la scapola ruota verso l'appoggio, poi omero e (avambraccio+stinco) raggiungono il nodello
  function poseFrontLeg(leg, fx, fy, knee, gait) {
    const R = FRONT_REST;
    const j = FRONT_JOINTS;
    const sigma = clamp(0.32 * (fx - j.fetlock[0]), -0.28, 0.28) * gait;
    const cs = Math.cos(sigma);
    const sn = Math.sin(sigma);
    const ox = j.p1[0] - j.s0[0];
    const oy = j.p1[1] - j.s0[1];
    const px = j.s0[0] + ox * cs - oy * sn;
    const py = j.s0[1] + ox * sn + oy * cs;
    const lower = Math.sqrt(R.l2 * R.l2 + R.l3 * R.l3 + 2 * R.l2 * R.l3 * Math.cos(knee));
    const a0 = R.a0 + sigma;
    const a1 = solveTwoBone(px, py, fx, fy, R.l1, lower, R.bend);
    const ex = px + R.l1 * Math.cos(a1);
    const ey = py + R.l1 * Math.sin(a1);
    const a2 = Math.atan2(fy - ey, fx - ex) + Math.atan2(R.l3 * Math.sin(knee), R.l2 + R.l3 * Math.cos(knee));
    const a3 = a2 - knee;
    leg.g0.rotation.z = sigma;
    leg.g1.rotation.z = a1 - R.a1 - sigma;
    leg.g2.rotation.z = a2 - R.a2 - (a1 - R.a1);
    leg.g3.rotation.z = a3 - R.a3 - (a2 - R.a2);
    return a3;
  }

  // Zampa posteriore: femore e (gamba+stinco) con il garretto che piega in avanti
  function poseHindLeg(leg, fx, fy, hock) {
    const R = HIND_REST;
    const j = HIND_JOINTS;
    const lower = Math.sqrt(R.l2 * R.l2 + R.l3 * R.l3 + 2 * R.l2 * R.l3 * Math.cos(hock));
    const a1 = solveTwoBone(j.hip[0], j.hip[1], fx, fy, R.l1, lower, R.bend);
    const sx = j.hip[0] + R.l1 * Math.cos(a1);
    const sy = j.hip[1] + R.l1 * Math.sin(a1);
    const a2 = Math.atan2(fy - sy, fx - sx) - Math.atan2(R.l3 * Math.sin(hock), R.l2 + R.l3 * Math.cos(hock));
    const a3 = a2 + hock;
    leg.g1.rotation.z = a1 - R.a1;
    leg.g2.rotation.z = a2 - R.a2 - (a1 - R.a1);
    leg.g3.rotation.z = a3 - R.a3 - (a2 - R.a2);
    return a3;
  }

  function updateReins(h) {
    for (let side = 0; side < 2; side += 1) {
      h.bits[side].getWorldPosition(_v1);
      h.hands[side].getWorldPosition(_v2);
      h.body.worldToLocal(_v1);
      h.body.worldToLocal(_v2);
      poseCylinder(h.reins[side], _v1, _v2);
    }
  }

  /*
   * Andature e dinamica. Il cavallo cambia andatura con la velocità, come uno vero: passo (quattro
   * tempi, un piede alla volta), trotto (bipedi diagonali), piccolo galoppo (tre tempi) e galoppo
   * disteso (quattro tempi: posteriore esterno, posteriore interno, anteriore esterno, anteriore
   * interno, poi la sospensione con le zampe raccolte). In ogni andatura lo zoccolo in appoggio
   * resta fermo sul terreno (scorre all'indietro rispetto al corpo); in volo il nodello descrive
   * un arco mentre ginocchio e garretto si flettono. La cinematica inversa ricava gli angoli delle
   * articolazioni. La postura segue l'accelerazione: in frenata il cavallo si siede sui posteriori
   * e alza la testa mentre il fantino si raddrizza; quando spinge si distende in avanti.
   *
   * Sugli ostacoli il tronco segue un arco che dipende solo dalla posizione: gli anteriori si
   * raccolgono sotto il petto, i posteriori spingono e poi si ripiegano, e all'atterraggio toccano
   * terra per primi gli anteriori. Dopo il salto possono arrivare gli imprevisti (runner.incident):
   * rallentamento, scivolata con i posteriori che partono, caduta con il cavallo che finisce a terra.
   */
  function animateHorse(h, dt, t) {
    const speed = h.speed;
    const accel = h.accel;
    const amp = clamp(speed / 16, 0, 1);
    const gait = smoothstep(speed, 0.3, 3.5);
    const moving = smoothstep(speed, 0.05, 0.6);
    const idle = 1 - smoothstep(speed, 0.15, 1.2);
    const brake = smoothstep(-accel, 1.5, 7);
    const drive = smoothstep(accel, 1.5, 6);
    const seed = h.seed;

    // andatura in base alla velocità; con una spinta forte (cancelletti, ripartenza) è subito galoppo
    const trotting = smoothstep(speed, 1.5, 2.4);
    const cantering = Math.max(smoothstep(speed, 4, 5.4), smoothstep(accel, 3, 6) * smoothstep(speed, 0.2, 1));
    const galloping = smoothstep(speed, 6.5, 10.5);
    const stride = h.runner.strideScale || 1;
    // falcate al secondo: circa 1 al passo, 1,6 al trotto, 2,6 al galoppo disteso
    const freq = lerp(0.55 + 0.3 * speed, 1.5 + 0.062 * speed, Math.max(trotting, cantering)) / Math.sqrt(stride);
    // frazione del ciclo con lo zoccolo a terra: lunga al passo, breve al galoppo
    const gallopDuty = clamp(0.5 - 0.018 * speed, 0.2, 0.36);
    const duty = lerp(lerp(0.62, 0.42, trotting), lerp(0.36, gallopDuty, galloping), cantering);

    // salto: arco, beccheggio e quanto le zampe lasciano il galoppo per la posa di volo
    const ju = jumpAt(h.x);
    const jumping = ju >= 0;
    let lift = 0;
    let jumpPitch = 0;
    let tuckFront = 0;
    let tuckHind = 0;
    if (jumping) {
      lift = JUMP_HEIGHT * Math.sin(Math.PI * ju);
      jumpPitch = 0.24 * Math.sin(TAU * ju);
      tuckFront = smoothstep(ju, 0.02, 0.16) * (1 - smoothstep(ju, 0.78, 0.98));
      tuckHind = smoothstep(ju, 0.16, 0.3) * (1 - smoothstep(ju, 0.86, 1));
    }
    const air = Math.max(tuckFront, tuckHind);
    h.landed = landingBetween(h.landX, h.x);
    h.landX = h.x;
    h.lift = lift;

    // imprevisto in corso dopo un salto
    const incident = h.runner.incident || null;
    const incidentTime = incident ? incident.time : 0;
    const incidentSide = incident && incident.side < 0 ? -1 : 1;
    const level = incident ? incident.level : 0;
    const fall = incident && incident.type === "fall" ? level : 0;
    const slip = incident && incident.type === "slip" ? level : 0;
    const slow = incident && incident.type === "slow" ? level : 0;

    // falcata: avvicinandosi all'ostacolo il cavallo aggiusta il passo per staccare con i posteriori
    // in appoggio; al culmine la fase viene riallineata perché tocchino terra per primi gli anteriori
    let rate = freq * moving;
    const ahead = takeoffDistance(h.x);
    if (ahead < 11 && speed > 6) {
      const advance = (freq * ahead) / speed;
      const error = TAKEOFF_PHASE - (h.phase + advance);
      rate *= clamp(1 + (error - Math.round(error)) / Math.max(advance, 0.3), 0.72, 1.38);
    }
    h.phase += dt * rate;
    if (jumping && h.jumpU < 0.5 && ju >= 0.5 && speed > 1) {
      const untilTouch = (0.4 * JUMP_LENGTH) / speed;
      h.phase = Math.floor(h.phase) + frac(FRONT_TOUCH_PHASE - freq * untilTouch);
    }
    h.jumpU = ju;
    const cyc = frac(h.phase);
    const sweep = Math.min((speed * duty) / freq, 1.3);

    // quanto si alza lo zoccolo in volo, quanto si piegano ginocchio e garretto, quanto cede il nodello
    const liftFront = lerp(lerp(0.05, 0.15, trotting), Math.max(0.15, 0.4 * amp), cantering) * moving;
    const liftHind = lerp(lerp(0.04, 0.11, trotting), Math.max(0.11, 0.3 * amp), cantering) * moving;
    const foldFront = lerp(lerp(0.5, 0.95, trotting), Math.max(0.8, 1.8 * amp), cantering);
    const foldHind = lerp(lerp(0.4, 0.6, trotting), Math.max(0.5, 0.85 * amp), cantering);
    const give = clamp(speed / 12, 0.15, 1);

    // tronco: al galoppo si abbassa, si solleva nella sospensione e beccheggia sugli appoggi; al
    // trotto rimbalza due volte per falcata; in frenata si siede sui posteriori. Sul salto segue
    // l'arco, nella scivolata cede dietro, nella caduta scende fino a terra
    const gallopBob = 0.045 * amp * Math.cos(TAU * (cyc - 0.8));
    const trotBob = 0.02 * Math.cos(2 * TAU * (cyc - 0.18)) * moving;
    const walkBob = 0.006 * Math.cos(2 * TAU * cyc) * moving;
    const bob = lerp(lerp(walkBob, trotBob, trotting), gallopBob, cantering) * (1 - air);
    // (nel fango chi cade affonda un po')
    const bodyY = HOOF_GROUND - 0.07 * amp - 0.025 * brake + bob + lift - 0.16 * slip - (FALL_DROP + MUD_SINK * mudAt(h.x)) * fall + idle * 0.006 * Math.sin(t * 1.7 + seed);
    const fallPitch = (incident && incident.rising ? 0.2 : -0.3) * Math.sin(Math.PI * fall);
    const gallopPitch = 0.055 * amp * Math.cos(TAU * (cyc - 0.13)) * cantering;
    const walkPitch = 0.008 * Math.cos(2 * TAU * (cyc - 0.1)) * moving * (1 - trotting);
    const posture = 0.05 * brake - 0.025 * drive;
    const pitch = (gallopPitch + walkPitch) * (1 - air) + jumpPitch + posture + 0.13 * slip + fallPitch;
    h.body.position.y = bodyY;
    h.body.rotation.z = pitch;
    h.body.rotation.x = incidentSide * 0.3 * fall + 0.14 * slip * Math.sin(incidentTime * 14);
    const cp = Math.cos(pitch);
    const sp = Math.sin(pitch);

    for (let i = 0; i < 4; i += 1) {
      const leg = h.legs[i];
      const R = leg.rest;
      // momento dell'appoggio nel ciclo, secondo l'andatura
      const o = leg.offsets;
      const offset = lerp(lerp(o.walk, o.trot, trotting), lerp(o.canter, o.gallop, galloping), cantering);
      // in frenata le zampe puntano in avanti; nella scivolata i posteriori partono all'indietro
      const groundX = leg.groundX + leg.bias * amp + (leg.front ? 0.06 : 0.14) * brake - (leg.front ? 0 : 0.34 * slip);
      const p = frac(cyc - offset);
      const psiLift = R.psi - 0.3 * give;
      let rx;
      let ry;
      let mid;
      let footAngle;
      let swing = -1;
      if (p < duty) {
        // appoggio: lo zoccolo scorre all'indietro, il nodello cede sotto il carico e poi si stacca
        const s = p / duty;
        const psi = R.psi + give * (0.34 * Math.sin(Math.PI * s) - 0.3 * smoothstep(s, 0.55, 1));
        rx = groundX + sweep * (0.5 - s) + R.lf * Math.cos(psi);
        ry = HOOF_GROUND + R.lf * Math.sin(psi);
        footAngle = psi + Math.PI - pitch;
        mid = leg.front ? R.knee : R.hock + amp * (0.18 * Math.sin(Math.PI * s) - 0.24 * smoothstep(s, 0.5, 1));
      } else {
        // sospensione: arco del nodello dal distacco al nuovo appoggio, articolazioni raccolte
        swing = (p - duty) / (1 - duty);
        const s = swing;
        const loX = groundX - sweep / 2 + R.lf * Math.cos(psiLift);
        const loY = HOOF_GROUND + R.lf * Math.sin(psiLift);
        const tdX = groundX + sweep / 2 + R.lf * Math.cos(R.psi);
        const tdY = HOOF_GROUND + R.lf * Math.sin(R.psi);
        rx = lerp(loX, tdX, s * s * (3 - 2 * s));
        ry = lerp(loY, tdY, s) + (leg.front ? liftFront : liftHind) * softPow(Math.sin(Math.PI * s), 1.2);
        const fold = softPow(Math.sin(Math.PI * Math.min(1, s / 0.88)), 1.5);
        mid = leg.front ? R.knee + foldFront * fold : R.hock + foldHind * fold;
      }
      // dal riferimento del terreno a quello del tronco, che rimbalza e beccheggia
      const by = ry - bodyY;
      let fx = rx * cp + by * sp;
      let fy = -rx * sp + by * cp;

      // in volo sull'ostacolo (nel riferimento del tronco): anteriori raccolti sotto il petto e poi
      // distesi in avanti per atterrare; posteriori ripiegati dietro e poi richiamati sotto il corpo
      const tuck = leg.front ? tuckFront : tuckHind;
      if (tuck > 0) {
        const stagger = i % 2 ? 0.05 : -0.05;
        let jx;
        let jy;
        let jm;
        if (leg.front) {
          const reach = smoothstep(ju, 0.6, 0.94);
          jx = lerp(0.86, 1.15, reach) + stagger;
          jy = lerp(0.66, 0.34, reach);
          jm = R.knee + lerp(2.0, 0.1, reach);
        } else {
          const gather = smoothstep(ju, 0.66, 0.98);
          jx = lerp(-1.05, -0.45, gather) + stagger;
          jy = lerp(0.85, 0.45, gather);
          jm = R.hock + lerp(0.9, 0.5, gather);
        }
        fx = lerp(fx, jx, tuck);
        fy = lerp(fy, jy, tuck);
        mid = lerp(mid, jm, tuck);
      }
      // a terra dopo una caduta: anteriori distesi in avanti, posteriori ripiegati sotto il corpo
      if (fall > 0) {
        fx = lerp(fx, leg.front ? (i % 2 ? 1.28 : 1.18) : -0.31, fall);
        fy = lerp(fy, leg.front ? 1.04 : 1.09, fall);
        mid = lerp(mid, leg.front ? R.knee + (i % 2 ? 0.05 : 0.5) : R.hock + 2.08, fall);
      }

      const a3 = leg.front ? poseFrontLeg(leg, fx, fy, mid, gait) : poseHindLeg(leg, fx, fy, mid);
      if (swing >= 0) {
        const fold = softPow(Math.sin(Math.PI * Math.min(1, swing / 0.8)), 1.4);
        footAngle = a3 + R.foot - (leg.front ? 1.9 : 1.2) * Math.max(amp, 0.4 * trotting) * fold;
        if (swing < 0.15) footAngle = lerpAngle(psiLift + Math.PI - pitch, footAngle, smoothstep(swing, 0, 0.15));
        else if (swing > 0.85) footAngle = lerpAngle(footAngle, R.psi + Math.PI - pitch, smoothstep(swing, 0.85, 1));
      }
      if (tuck > 0) footAngle = lerpAngle(footAngle, a3 + R.foot - (leg.front ? 1.3 : 0.9), tuck);
      if (fall > 0) footAngle = lerpAngle(footAngle, a3 + R.foot - (leg.front ? 0.6 : 0.3), fall);
      leg.g4.rotation.z = footAngle - R.a4 - (a3 - R.a3);

      // lo zoccolo ha appena toccato terra (1) o si è appena staccato (2): nel fango solleva schizzi
      const down = swing < 0 && tuck < 0.5 && fall < 0.3;
      leg.step = down === leg.down ? 0 : down ? 1 : 2;
      leg.down = down;
      leg.stepX = groundX + sweep * (swing < 0 ? 0.5 - p / duty : -0.5);
    }

    // collo e testa: si distendono in avanti con la velocità e annuiscono a ogni falcata
    // da fermo (ai cancelletti) collo alto e testa all'erta, così si vede sopra le porte
    // sul salto il collo si allunga verso il basso e si rialza all'atterraggio; negli imprevisti la testa si alza
    // al galoppo annuisce una volta per falcata, al passo due; al trotto la testa resta ferma
    const gallopNod = 0.075 * amp * Math.cos(TAU * (cyc - 0.05)) * cantering;
    const walkNod = 0.045 * Math.cos(2 * TAU * (cyc - 0.05)) * moving * (1 - trotting);
    const nod = (gallopNod + walkNod) * (1 - air);
    const bascule = jumping ? -0.2 * Math.sin(Math.PI * ju) + 0.14 * smoothstep(ju, 0.75, 1) : 0;
    const alarm = 0.15 * slow + 0.24 * slip + 0.3 * fall;
    // portamento: disteso in avanti al galoppo, alto quando frena, più basso quando spinge
    const carriage = -0.38 * amp * cantering + 0.26 * brake - 0.1 * drive;
    h.neck.rotation.z = carriage + nod + bascule + alarm + idle * (0.14 + 0.05 * Math.sin(t * 0.6 + seed));
    h.neck.rotation.y = idle * 0.14 * Math.sin(t * 0.45 + seed * 2);
    const headAngle = lerp(HEAD_REST + 0.17 * idle, -0.6, amp * cantering) - 0.5 * nod - 0.14 * brake + idle * 0.04 * Math.sin(t * 1.1 + seed);
    h.head.rotation.z = headAngle - h.neck.rotation.z;
    h.ears.forEach((ear, k) => {
      const flick = idle * 0.35 * Math.max(0, Math.sin(t * 2.6 + seed * 3 + k * 2.1) - 0.7);
      ear.rotation.z = 0.5 * amp + 0.3 * brake - flick;
    });

    // coda: si alza e si distende all'indietro, le ciocche ondeggiano nel vento
    h.tail.rotation.z = -0.8 * amp - 0.35 * (lift / JUMP_HEIGHT) + idle * 0.05 * Math.sin(t * 0.8 + seed);
    h.tail.rotation.x = (0.22 - 0.14 * amp) * Math.sin(t * (1.6 + 2.2 * amp) + seed);
    h.tailSegments.forEach((segment, k) => {
      const wave = Math.sin(t * (2 + 8 * amp) - k * 1.25 + seed);
      // la prima ciocca segue l'attaccatura, le altre ricadono e fluttuano
      segment.rotation.z = (k === 0 ? -0.22 * amp : 0.16 * amp) + (0.05 + 0.12 * amp) * wave;
      segment.rotation.x = (0.05 + 0.1 * amp) * Math.sin(t * (1.7 + 5 * amp) - k * 0.9 + seed * 2);
    });

    // criniera al vento: le punte si sollevano dal collo e ondeggiano
    const attr = h.mane.geometry.attributes.position;
    const base = h.mane.userData.base;
    const { tip, column, side } = h.mane.geometry.userData;
    for (let i = 0; i < attr.count; i += 1) {
      const k = tip[i];
      const flutter = k * (0.01 + 0.045 * amp) * Math.sin(column[i] * 0.9 - t * (3 + 10 * amp) + seed);
      attr.array[i * 3] = base[i * 3] - k * 0.04 * amp;
      attr.array[i * 3 + 1] = base[i * 3 + 1] + k * 0.03 * amp;
      attr.array[i * 3 + 2] = base[i * 3 + 2] + side[i] * (flutter + k * 0.03 * amp);
    }
    attr.needsUpdate = true;

    // fantino: resta quasi orizzontale mentre il cavallo beccheggia e spinge col collo; quando il
    // cavallo frena o ha un imprevisto si raddrizza in sella, dopo il traguardo si rialza del tutto
    const relaxed = h.runner.finished ? 1 - smoothstep(speed, 2.5, 10) : 0;
    const crouch = gait > 0.5 ? -0.04 * amp * Math.cos(TAU * (cyc - 0.5)) * cantering : 0.08;
    h.jockey.position.y = JOCKEY_Y + 0.02 * amp * Math.cos(TAU * (cyc - 0.85)) * cantering * (1 - air);
    h.jockey.rotation.z = -0.8 * pitch;
    h.jockeyTorso.position.x = 0.035 * amp * Math.cos(TAU * (cyc - 0.05)) * cantering * (1 - air);
    h.jockeyTorso.rotation.z = Math.min(0.95, crouch + 0.42 * brake - 0.05 * drive + 0.5 * relaxed + 0.24 * slow + 0.2 * slip + 0.25 * fall);
    const whipping = amp > 0.6 && !jumping && !incident;
    if (h.whip) h.whip.rotation.z = 0.6 + (whipping ? 0.7 * Math.max(0, Math.sin(t * 3.3 + seed * 3) - 0.3) : 0);

    updateReins(h);

    // leggera deriva in corsia; nella scivolata il posteriore sbanda
    h.lateral = gait > 0.5 ? 0.1 * amp * Math.sin(t * 1.1 + seed) : damp(h.lateral, 0, 2, dt);
    h.root.rotation.y = (gait > 0.5 ? -0.02 * amp * Math.cos(t * 1.1 + seed) : 0) + 0.2 * slip * Math.sin(incidentTime * 9);

    // in volo l'ombra di contatto si restringe e schiarisce, l'etichetta segue il cavallo
    const height = lift / JUMP_HEIGHT;
    h.contact.material.opacity = (0.18 - 0.06 * amp * Math.max(0, Math.cos(TAU * (cyc - 0.8)))) * (1 - 0.55 * height);
    h.contact.scale.set(1.7 * (1 - 0.25 * height), 0.7 * (1 - 0.25 * height), 1);
    h.label.position.y = 3.2 + 0.85 * lift - 0.9 * fall;
  }


  // ─── Polvere ───────────────────────────────────────────────────────────────
  function buildDust() {
    const N = 900;
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(N * 3);
    const life = new Float32Array(N);
    const seed = new Float32Array(N);
    for (let i = 0; i < N; i += 1) seed[i] = Math.random();
    const tint = new Float32Array(N);
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("aLife", new THREE.BufferAttribute(life, 1));
    geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
    geo.setAttribute("aTint", new THREE.BufferAttribute(tint, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        map: { value: makeSoftCircleTexture() },
        color: { value: new THREE.Color(0xd9bd88) },
        // gli spruzzi di acqua fangosa sono nuvole come la polvere, ma scure e più fitte
        mud: { value: new THREE.Color().setRGB(0.42, 0.33, 0.24) },
        pixelRatio: { value: 1 },
      },
      vertexShader: `
        attribute float aLife; attribute float aSeed; attribute float aTint;
        uniform float pixelRatio;
        varying float vAlpha; varying float vSeed; varying float vTint;
        void main() {
          vSeed = aSeed;
          vTint = aTint;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float grow = 1.0 - aLife;
          float size = (0.55 + grow * 2.1) * (0.8 + aSeed * 0.6);
          vAlpha = aLife <= 0.0 ? 0.0 : pow(aLife, 1.4) * (0.5 + 0.25 * aTint);
          gl_PointSize = size * pixelRatio * (320.0 / max(-mv.z, 1.0));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D map; uniform vec3 color; uniform vec3 mud;
        varying float vAlpha; varying float vSeed; varying float vTint;
        void main() {
          float a = texture2D(map, gl_PointCoord).a * vAlpha;
          if (a < 0.003) discard;
          vec3 c = mix(color, mud, vTint) * (0.9 + vSeed * 0.2);
          gl_FragColor = vec4(c, a);
        }`,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    S.scene.add(points);
    S.dust = { points, geo, positions, life, tint, vel: new Float32Array(N * 3), N, cursor: 0, mat };
  }

  // tint: 0 = polvere, 1 = spruzzo di fango
  function emitDust(x, y, z, speed, tint = 0) {
    const d = S.dust;
    const i = d.cursor;
    d.cursor = (d.cursor + 1) % d.N;
    d.positions[i * 3] = x + rand(-0.15, 0.15);
    d.positions[i * 3 + 1] = y;
    d.positions[i * 3 + 2] = z + rand(-0.2, 0.2);
    d.vel[i * 3] = -speed * 0.22 - 0.8 + rand(-1.2, 1.2);
    d.vel[i * 3 + 1] = rand(1.4, 3.2);
    d.vel[i * 3 + 2] = rand(-1.3, 1.3);
    d.life[i] = 1;
    d.tint[i] = tint;
  }

  function updateDust(dt) {
    const d = S.dust;
    for (let i = 0; i < d.N; i += 1) {
      if (d.life[i] <= 0) continue;
      d.life[i] -= dt / 1.1;
      d.vel[i * 3 + 1] -= 2.6 * dt;
      const drag = 1 - 1.9 * dt;
      d.vel[i * 3] *= drag;
      d.vel[i * 3 + 1] *= drag;
      d.vel[i * 3 + 2] *= drag;
      d.positions[i * 3] += d.vel[i * 3] * dt;
      d.positions[i * 3 + 1] += d.vel[i * 3 + 1] * dt;
      d.positions[i * 3 + 2] += d.vel[i * 3 + 2] * dt;
      if (d.positions[i * 3 + 1] < 0.05) d.positions[i * 3 + 1] = 0.05;
    }
    d.geo.attributes.position.needsUpdate = true;
    d.geo.attributes.aLife.needsUpdate = true;
    d.geo.attributes.aTint.needsUpdate = true;
  }

  // ─── Schizzi di fango ──────────────────────────────────────────────────────
  // Zolle e gocce: a differenza della polvere sono piccole, scure e opache, volano in parabola
  // e spariscono quando ricadono a terra
  function buildSplash() {
    const N = 3200;
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(N * 3);
    const life = new Float32Array(N);
    const seed = new Float32Array(N);
    const size = new Float32Array(N);
    for (let i = 0; i < N; i += 1) seed[i] = Math.random();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("aLife", new THREE.BufferAttribute(life, 1));
    geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
    geo.setAttribute("aSize", new THREE.BufferAttribute(size, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        // (colori già pronti per lo schermo: lo shader li scrive così come sono)
        dark: { value: new THREE.Color().setRGB(0.25, 0.17, 0.1) },
        light: { value: new THREE.Color().setRGB(0.5, 0.39, 0.27) },
        pixelRatio: { value: 1 },
      },
      vertexShader: `
        attribute float aLife; attribute float aSeed; attribute float aSize;
        uniform float pixelRatio;
        varying float vAlpha; varying float vSeed;
        void main() {
          vSeed = aSeed;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float size = aSize * (0.09 + 0.22 * aSeed * aSeed);
          vAlpha = aLife <= 0.0 ? 0.0 : min(1.0, aLife * 8.0);
          gl_PointSize = max(size * pixelRatio * (320.0 / max(-mv.z, 1.0)), 1.6 * pixelRatio);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform vec3 dark; uniform vec3 light;
        varying float vAlpha; varying float vSeed;
        void main() {
          // goccia allungata, girata a caso: ogni schizzo ha la sua forma
          vec2 p = gl_PointCoord - 0.5;
          float turn = vSeed * 37.7;
          p = vec2(cos(turn) * p.x - sin(turn) * p.y, sin(turn) * p.x + cos(turn) * p.y);
          p.y *= 1.0 + 1.5 * fract(vSeed * 11.0);
          float a = (1.0 - smoothstep(0.34, 0.5, length(p))) * vAlpha;
          if (a < 0.02) discard;
          // più chiara in alto, dove prende luce
          vec3 c = mix(dark, light, fract(vSeed * 7.0)) * (1.12 - 0.3 * gl_PointCoord.y);
          gl_FragColor = vec4(c, a);
        }`,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    S.scene.add(points);
    S.splash = { points, geo, positions, life, size, vel: new Float32Array(N * 3), N, cursor: 0, mat, active: false };
  }

  // size: 1 = schizzo di uno zoccolo; più grande per le zolle sollevate da chi cade
  function emitSplash(x, y, z, vx, vy, vz, size = 1) {
    const s = S.splash;
    const i = s.cursor;
    s.cursor = (s.cursor + 1) % s.N;
    s.positions[i * 3] = x;
    s.positions[i * 3 + 1] = y;
    s.positions[i * 3 + 2] = z;
    s.vel[i * 3] = vx;
    s.vel[i * 3 + 1] = vy;
    s.vel[i * 3 + 2] = vz;
    s.life[i] = 1;
    s.size[i] = size;
    s.active = true;
  }

  // (quando non vola niente, cioè quasi sempre, non c'è nulla da aggiornare)
  function updateSplash(dt) {
    const s = S.splash;
    if (!s.active) return;
    const drag = 1 - 0.7 * dt;
    let flying = 0;
    for (let i = 0; i < s.N; i += 1) {
      if (s.life[i] <= 0) continue;
      s.life[i] -= dt / 1.6;
      s.vel[i * 3] *= drag;
      s.vel[i * 3 + 1] = s.vel[i * 3 + 1] * drag - 11 * dt;
      s.vel[i * 3 + 2] *= drag;
      s.positions[i * 3] += s.vel[i * 3] * dt;
      s.positions[i * 3 + 1] += s.vel[i * 3 + 1] * dt;
      s.positions[i * 3 + 2] += s.vel[i * 3 + 2] * dt;
      if (s.positions[i * 3 + 1] < 0.03) s.life[i] = 0;
      if (s.life[i] > 0) flying += 1;
    }
    s.geo.attributes.position.needsUpdate = true;
    s.geo.attributes.aLife.needsUpdate = true;
    s.geo.attributes.aSize.needsUpdate = true;
    s.active = flying > 0;
  }

  // Ventata di fango in tutte le direzioni: forward spinge nel senso di corsa, spread allarga, up alza
  function splashBurst(x, z, count, forward, spread, up, size = 1) {
    for (let k = 0; k < count; k += 1) {
      const a = Math.random() * TAU;
      const r = spread * Math.sqrt(Math.random());
      emitSplash(x + rand(-0.3, 0.3), 0.06 + rand(0, 0.15), z + rand(-0.3, 0.3), forward * rand(0.3, 1.2) + Math.cos(a) * r, up * rand(0.35, 1), Math.sin(a) * r, size * rand(0.7, 1.3));
    }
  }

  // Sotto uno zoccolo: una corona di schizzi quando tocca terra, zolle all'indietro quando si stacca
  function hoofSplash(x, z, landing, speed) {
    const power = clamp(speed / 14, 0.25, 1);
    const count = Math.round((landing ? 8 : 9) * (0.4 + 0.6 * power));
    for (let k = 0; k < count; k += 1) {
      if (landing) {
        const a = Math.random() * TAU;
        const r = rand(0.8, 2.6) * power;
        emitSplash(x + rand(-0.06, 0.06), 0.06, z + rand(-0.06, 0.06), Math.cos(a) * r + 0.12 * speed, rand(1.4, 3.4) * power, Math.sin(a) * r);
      } else {
        emitSplash(x + rand(-0.06, 0.06), 0.06, z + rand(-0.06, 0.06), -rand(1, 4.5) * power, rand(2.2, 5.2) * power, rand(-1.3, 1.3));
      }
    }
  }

  // Quello che un cavallo solleva: polvere sull'asciutto, fango nelle pozzanghere
  function emitTrail(h, dt) {
    const z = h.root.position.z;
    const incident = h.runner.incident;
    const mud = mudAt(h.x) > 0.5;
    const fall = Boolean(incident) && incident.type === "fall";
    const lying = fall && incident.level > 0.55 && !incident.rising;

    // zoccoli, solo con le zampe a terra: polvere, oppure uno schizzo per ogni appoggio nel fango
    if (h.lift < 0.12) {
      if (h.speed > 4 && !mud) {
        const n = h.speed > 12 ? 3 : 2;
        for (let k = 0; k < n; k += 1) {
          const hind = k < 2;
          emitDust(h.x + (hind ? -0.72 : 0.6) + rand(-0.25, 0.25), 0.12, z + (k % 2 ? 0.22 : -0.22), h.speed);
        }
      }
      for (let k = 0; k < 4; k += 1) {
        const leg = h.legs[k];
        if (leg.step && mudZone(h.x + leg.stepX) >= 0) {
          hoofSplash(h.x + leg.stepX, z + (k % 2 ? 1 : -1) * (leg.front ? FRONT_Z : HIND_Z), leg.step === 1, h.speed);
        }
      }
    }

    // atterraggio dopo il salto: si atterra nella pozzanghera e si solleva una ventata di fango
    if (h.landed >= 0) {
      if (mudZone(h.x + 1.1) >= 0) {
        splashBurst(h.x + 1.1, z, 40, 0.3 * h.speed, 3.2, 6, 1.15);
        for (let k = 0; k < 6; k += 1) emitDust(h.x + 0.9 + rand(-0.4, 0.4), 0.12, z + rand(-0.3, 0.3), h.speed * 0.6, 1);
      }
      // attraversando le pozzanghere le zampe si sporcano, ogni volta un po' di più
      const dirt = (h.landed + 1) / OBSTACLE_X.length;
      if (dirt > h.mudSplash) {
        h.mudSplash = dirt;
        soilCoat(h);
      }
    }

    // scivolata e caduta
    if (incident && incident.type !== "slow") {
      if (mud) {
        if (lying) {
          if (!h.plunged) {
            // il tonfo: il cavallo finisce nel fango e ne esce coperto
            h.plunged = true;
            h.mudFall = 1;
            h.mudSide = incident.side < 0 ? -1 : 1;
            h.drip = 5;
            soilCoat(h);
            splashBurst(h.x + 0.4, z, 150, 0.45 * h.speed, 5.5, 7.5, 1.5);
            for (let k = 0; k < 22; k += 1) emitDust(h.x + rand(-0.6, 1.4), 0.2, z + rand(-0.6, 0.6), h.speed * 0.5 + 3, 1);
          }
          // finché striscia solleva un'onda di fango davanti e ai lati
          if (h.speed > 0.8) {
            h.spray += dt * 22 * h.speed;
            while (h.spray >= 1) {
              h.spray -= 1;
              const side = Math.random() < 0.5 ? -1 : 1;
              emitSplash(h.x + rand(0.2, 1.3), 0.08, z + side * rand(0.1, 0.5), h.speed * rand(0.5, 1.1), rand(1.2, 4), side * rand(0.8, 4), 1.3);
              if (Math.random() < 0.2) emitDust(h.x + rand(-0.5, 1.2), 0.16, z + rand(-0.5, 0.5), h.speed * 0.5 + 2, 1);
            }
          }
        } else if (!fall && incident.level > 0.15 && h.speed > 0.8) {
          // nella scivolata i posteriori partono di lato e sollevano fango
          h.spray += dt * 110;
          while (h.spray >= 1) {
            h.spray -= 1;
            emitSplash(h.x - 0.6 + rand(-0.3, 0.3), 0.06, z + rand(-0.3, 0.3), 0.25 * h.speed - rand(0, 3), rand(1.5, 3.8), rand(-3.5, 3.5));
          }
        }
      } else if (incident.time < (fall ? 1.1 : 0.5) && h.speed > 0.8) {
        for (let k = 0; k < 3; k += 1) emitDust(h.x + rand(-0.9, 0.9), 0.14, z + rand(-0.4, 0.4), h.speed * 0.5 + 3);
      }
    }
    if (!fall) h.plunged = false;

    // chi è caduto nel fango gocciola per qualche secondo, mentre si rialza e riparte
    if (h.drip > 0 && !lying) {
      h.drip -= dt;
      h.spray += dt * 9 * h.drip;
      while (h.spray >= 1) {
        h.spray -= 1;
        emitSplash(h.x + rand(-0.8, 0.9), h.body.position.y + rand(0.95, 1.4), z + rand(-0.25, 0.25), h.speed * rand(0.6, 0.95), rand(-0.6, 0.4), rand(-0.5, 0.5), 0.7);
      }
    }
  }

  // ─── Luci ──────────────────────────────────────────────────────────────────
  function buildLights() {
    S.hemi = new THREE.HemisphereLight(0xcfe4ff, 0x6f9a48, 0.75);
    S.scene.add(S.hemi);
    const sun = new THREE.DirectionalLight(0xfff1d6, 1.45);
    sun.castShadow = true;
    sun.shadow.mapSize.set(2048, 2048);
    sun.shadow.camera.near = 5;
    sun.shadow.camera.far = 260;
    sun.shadow.camera.left = -55;
    sun.shadow.camera.right = 55;
    sun.shadow.camera.top = 55;
    sun.shadow.camera.bottom = -55;
    sun.shadow.bias = -0.0006;
    sun.shadow.normalBias = 0.02;
    S.scene.add(sun);
    S.scene.add(sun.target);
    S.sun = sun;
  }

  function updateSun(focusX) {
    const t = S.sun.target.position;
    t.set(focusX, 0, 0);
    S.sun.position.copy(SUN_DIR).multiplyScalar(110).add(t);
    S.sun.target.updateMatrixWorld();
  }

  // ─── Telecamera ────────────────────────────────────────────────────────────
  /*
   * Inseguimento: la camera sta dietro e sopra il primo cavallo e lo guarda dall'alto, così chi gli
   * corre vicino non lo copre. Dopo il suo arrivo segue chi deve ancora tagliare il traguardo, e
   * alla fine l'ultimo arrivato: è lui che conta.
   *
   * Niente salti da un cavallo all'altro. Chi sta addosso al primo conta quasi quanto lui (il peso
   * cala con il distacco): con la testa della corsa contesa la camera si mette in mezzo e si
   * allontana quanto serve per tenerli tutti in campo, poi stringe su chi prende il largo. Al via,
   * con tutti alla pari, parte quindi da un campo largo dietro i cancelletti. Verso il traguardo
   * si allarga di nuovo e si mette dietro al gruppo: gli arrivi si susseguono in pochi decimi, e
   * così si vedono tutti senza passare da uno all'altro. Se il cavallo da seguire non è in campo
   * (chi è rimasto molto indietro dopo una caduta) non lo si va a cercare in volo: si stacca.
   *
   * L'inclinazione è fissa: la camera sale in proporzione alla distanza da cui inquadra.
   */
  const CHASE_BACK = 9.5; // metri dietro il cavallo seguito, a campo stretto
  const CHASE_BACK_MAX = 24; // …e a campo largo; su uno schermo più alto che largo, fino a una volta e mezza
  const CHASE_TILT = 0.36; // metri di altezza per ogni metro di distanza
  const CHASE_AHEAD = 0.42; // il punto guardato è oltre il cavallo, di questa frazione della distanza
  const CHASE_SIDE = 0.4; // quanto la camera resta verso il centro della pista rispetto al cavallo
  const CHASE_REACH = 1.3; // metri di distacco dopo i quali un inseguitore conta molto meno del primo
  const CHASE_PACK = [16, 24]; // nel finale fa gruppo chi è entro 16 m dal primo ancora in gara; oltre i 24 non conta
  const CHASE_RATE = 3; // prontezza della camera: assorbe un cambio d'inquadratura in circa un secondo
  const CHASE_LOST = 1.5; // quanto può uscire dal campo il cavallo seguito prima che si stacchi su di lui
  const BANNER_CLEAR = 3.1; // altezza a cui si passa sotto lo striscione d'arrivo (comincia a 3,7 m)
  const BANNER_GATE = FINISH_X - 1.5; // finché è più alta di così, la camera si ferma qui davanti
  const chasePoint = new THREE.Vector3();
  const labelPoint = new THREE.Vector3();
  const labelSubject = new THREE.Vector3();
  const chaseProbe = new THREE.PerspectiveCamera();

  // Quanto è fuori campo un cavallo per una camera: fino a 1 è dentro l'inquadratura, 1 è il bordo;
  // infinito se le sta alle spalle
  function chaseMiss(camera, h) {
    camera.updateMatrixWorld();
    chasePoint.set(h.x, 1.2, h.root.position.z).project(camera);
    return chasePoint.z > 1 ? Infinity : Math.max(Math.abs(chasePoint.x), Math.abs(chasePoint.y));
  }

  // Dove sta la camera e dove guarda, date posizione lungo la pista, distanza da cui inquadra,
  // centro di traverso e quanto si è abbassata per passare sotto lo striscione (da 0 a 1)
  const chaseDistance = (far) => clamp(far, CHASE_BACK * 0.8, 60);
  // l'ultimo cavallo taglia il traguardo con la camera già bassa, che passa sotto lo striscione con lui
  const chaseHeight = (far, low) => lerp(1.3 + CHASE_TILT * chaseDistance(far), BANNER_CLEAR, clamp(low, 0, 1));
  const chaseTooHigh = (far, low) => chaseHeight(far, low) > BANNER_CLEAR + 0.15;

  function chasePlace(along, far, across, low, pos, look) {
    const distance = chaseDistance(far);
    const height = chaseHeight(far, low);
    let x = along;
    if (chaseTooHigh(far, low)) x = Math.min(x, BANNER_GATE); // (mai attraverso lo striscione)
    const z = clamp(across * (1 - CHASE_SIDE), -(HALF_W - 2.5), HALF_W - 2.5);
    pos.set(x, height, z);
    // guarda lungo la linea che dalla camera passa per il centro dell'inquadratura, più avanti
    look.set(x + (1 + CHASE_AHEAD) * distance, 1.3, across + (across - z) * CHASE_AHEAD);
  }

  // Cosa inquadrare: dove mettere la camera lungo la pista (x), da che distanza inquadra, il centro
  // di traverso (z) e il cavallo che non deve mai uscire dal campo
  function chaseTarget() {
    const horses = S.horses;
    const racing = horses.filter((h) => !h.runner.finished);
    if (!racing.length) {
      let last = horses[0];
      horses.forEach((h) => {
        if ((h.runner.finishMs || 0) > (last.runner.finishMs || 0)) last = h;
      });
      return { subject: last, x: last.x - CHASE_BACK, distance: CHASE_BACK, z: last.root.position.z, low: 1 };
    }
    // larghezza del campo per ogni metro di distanza, e distanza da cui resta in campo, con un po'
    // di margine, chi è a halfWidth metri dal centro
    const halfView = Math.tan(THREE.MathUtils.degToRad(S.camera.fov / 2)) * S.camera.aspect;
    const fit = (halfWidth) => (halfWidth + 1.6) / (0.8 * halfView);
    // (su uno schermo verticale tutta la pista non entra da 24 metri: lì ci si può allontanare di più)
    const backMax = CHASE_BACK_MAX * clamp(1 / S.camera.aspect, 1, 1.5);

    let first = racing[0];
    let leaderX = -Infinity;
    racing.forEach((h) => {
      if (h.x > first.x) first = h;
    });
    horses.forEach((h) => {
      leaderX = Math.max(leaderX, h.x);
    });
    // (chi sta rimontando conta già da più lontano: fra un attimo sarà lui il primo. Quando il
    // primo cade, la camera si allarga su chi arriva prima ancora che lo superino)
    const weight = (h) => Math.exp(-(first.x - h.x) / (CHASE_REACH + 0.8 * Math.max(h.speed - first.speed, 0)));
    let total = 0;
    let z = 0;
    racing.forEach((h) => {
      total += weight(h);
      z += weight(h) * h.root.position.z;
    });
    z /= total;
    // (il primo pesa 1: la sua distanza dal centro non supera mai spread, quindi resta in campo,
    // finché lo schermo è abbastanza largo da non dover fermare la camera alla distanza massima)
    let spread = 0;
    racing.forEach((h) => {
      spread = Math.max(spread, weight(h) * Math.abs(h.root.position.z - z));
    });
    let distance = clamp(fit(spread), CHASE_BACK, backMax);
    let x = first.x - distance;

    // finale: dagli ultimi metri del primo in poi la camera si mette dietro a tutto il gruppo
    const finale = smoothstep(leaderX, FINISH_X - 36, FINISH_X - 14);
    if (finale > 0) {
      const member = (h) => 1 - smoothstep(first.x - h.x, CHASE_PACK[0], CHASE_PACK[1]);
      let depth = 0; // quanto è lungo il gruppo, dal primo all'ultimo
      let members = 0;
      let centre = 0;
      racing.forEach((h) => {
        depth = Math.max(depth, member(h) * (first.x - h.x));
        members += member(h);
        centre += member(h) * h.root.position.z;
      });
      centre /= members;
      // dietro l'ultimo del gruppo quanto basta perché resti in campo: in basso (con questa
      // inclinazione il bordo inferiore tocca terra a una distanza proporzionale all'altezza)…
      const floor = Math.tan(Math.atan(CHASE_TILT / (1 + CHASE_AHEAD)) + THREE.MathUtils.degToRad(S.camera.fov * 0.4));
      let behind = Math.max(CHASE_BACK, (1.3 + 0.5 * CHASE_TILT * depth) / (floor - CHASE_TILT));
      // …e ai lati (chi è più avanti è più lontano dalla camera, e ha più campo intorno)
      racing.forEach((h) => {
        const ahead = Math.max(depth - (first.x - h.x), 0);
        behind = Math.max(behind, member(h) * (fit(Math.abs(h.root.position.z - centre)) - ahead));
      });
      behind = Math.min(behind, backMax);
      x = lerp(x, first.x - depth - behind, finale);
      distance = lerp(distance, behind + 0.5 * depth, finale);
      z = lerp(z, centre, finale);
    }
    // l'ultimo rimasto in gara, negli ultimi metri: la camera comincia a scendere, così arriva al
    // traguardo già alla quota a cui si passa sotto lo striscione
    const low = racing.length === 1 ? smoothstep(first.x, FINISH_X - 16, FINISH_X - 4) : 0;
    return { subject: first, x, distance, z, low };
  }

  // Calcola posizione e punto guardato dell'inseguimento; restituisce true se bisogna staccare
  function chaseView(dt, pos, look) {
    if (!S.horses.length) {
      pos.set(START_X - CHASE_BACK, 1.3 + CHASE_TILT * CHASE_BACK, 0);
      look.set(START_X + CHASE_AHEAD * CHASE_BACK, 1.3, 0);
      return false;
    }
    const target = chaseTarget();
    const subject = target.subject;
    const c = S.chase;
    c.subject = subject;
    // Dov'è il cavallo da seguire, visto da dove si trova adesso la camera? Se è alle sue spalle o
    // ben fuori dal campo si stacca su di lui; se è appena fuori, come quando il primo cade e passa
    // in testa chi correva più in là, lo si raggiunge con una panoramica. Si stacca solo se serve:
    // su uno schermo stretto, con la testa della corsa contesa da un lato all'altro della pista, il
    // cavallo resterebbe fuori anche dalla nuova inquadratura, e si staccherebbe a ogni fotogramma
    let cut = false;
    if (c.live && !S.snapCamera && chaseMiss(S.camera, subject) > CHASE_LOST) {
      chasePlace(target.x, target.distance, target.z, target.low, pos, look);
      chaseProbe.copy(S.camera);
      chaseProbe.position.copy(pos);
      chaseProbe.lookAt(look);
      cut = chaseMiss(chaseProbe, subject) <= 1;
    }
    if (!c.live || cut || S.snapCamera) {
      c.live = true;
      c.x.p = target.x;
      c.x.v = subject.speed;
      [[c.z, target.z], [c.far, target.distance], [c.low, target.low]].forEach(([spring, value]) => {
        spring.p = value;
        spring.v = 0;
      });
    } else {
      // (la camera corre con il cavallo: la molla lavora solo sugli scarti, e a regime non resta indietro)
      // Posizione e distanza cambiano con lo stesso passo: a metà strada fra due inquadrature
      // l'altezza resta quella giusta per il punto in cui si trova la camera. Quando invece c'è
      // da stringere la camera scende più in fretta: da più in basso il cavallo vicino resta in campo
      springTo(c.far, target.distance, 0, target.distance < c.far.p ? 1.8 * CHASE_RATE : CHASE_RATE, dt);
      springTo(c.z, target.z, 0, CHASE_RATE, dt);
      springTo(c.low, target.low, 0, 7, dt);
      // Se all'ultimo arrivo la camera è ancora alta (due cavalli arrivati insieme, da un campo
      // largo) rallenta e aspetta davanti allo striscione; appena è scesa riparte e lo raggiunge.
      // Il vincolo sta nella molla, non solo nella posizione: così non c'è scatto quando si libera
      const held = chaseTooHigh(c.far.p, c.low.p) && target.x > BANNER_GATE;
      springTo(c.x, held ? BANNER_GATE : target.x, held ? 0 : subject.speed, CHASE_RATE, dt);
      if (chaseTooHigh(c.far.p, c.low.p) && c.x.p > BANNER_GATE) {
        c.x.p = BANNER_GATE;
        c.x.v = Math.min(c.x.v, 0);
      }
    }
    chasePlace(c.x.p, c.far.p, c.z.p, c.low.p, pos, look);
    return cut;
  }

  function computeCamera(dt, realDt) {
    const horses = S.horses;
    let leaderX = START_X;
    let meanX = START_X;
    // chi è ancora in gara: dopo il primo arrivo la regia torna su di loro, perché conta l'arrivo dell'ultimo
    let racingCount = 0;
    let racingSum = 0;
    let racingLeadX = -Infinity;
    if (horses.length) {
      let sum = 0;
      horses.forEach((h) => {
        sum += h.x;
        leaderX = Math.max(leaderX, h.x);
        if (!h.runner.finished) {
          racingCount += 1;
          racingSum += h.x;
          racingLeadX = Math.max(racingLeadX, h.x);
        }
      });
      meanX = sum / horses.length;
    }
    const waitingForLast = S.phase === "racing" && racingCount > 0 && racingCount < horses.length;

    // scivolata o caduta appena successa: per un paio di secondi la regia allarga un po' il campo
    // e si sposta verso chi è rimasto indietro, così l'imprevisto si vede bene; poi torna sul gruppo
    let drama = 0;
    let dramaX = 0;
    horses.forEach((h) => {
      const incident = h.runner.incident;
      if (!incident || incident.type === "slow") return;
      const weight = (incident.type === "fall" ? 1 : 0.35) * (1 - smoothstep(incident.time, 1.5, 2.1));
      if (weight > drama) {
        drama = weight;
        dramaX = h.x;
      }
    });
    S.wide = S.snapCamera ? drama : damp(S.wide, drama, 3.5, dt);
    const wide = S.wide;

    const pos = new THREE.Vector3();
    const look = new THREE.Vector3();
    let rate = 3.2;
    let shot = S.cameraMode; // l'inquadratura di questo fotogramma
    let cut = false;
    const t = S.time;

    if (S.cameraMode === "free" && S.freePos) {
      pos.copy(S.freePos);
      look.copy(S.freeLook);
      rate = 8;
    } else if (S.phase === "idle") {
      shot = "idle";
      // lenta orbita davanti ai cancelletti, da frontale a tre quarti
      const theta = -0.62 - 0.42 * Math.sin(t * 0.16);
      const radius = 14.5;
      pos.set(START_X + 0.8 + Math.cos(theta) * radius, 3.7 + Math.sin(t * 0.11) * 0.25, Math.sin(theta) * radius);
      look.set(START_X + 0.6, 1.55, 0.2);
      rate = 1.4;
      S.trackX = START_X;
    } else if (S.phase === "countdown") {
      shot = "countdown";
      const push = Math.min(S.phaseTime * 0.55, 2.6);
      pos.set(START_X + 11 - push * 0.45, 2.6 - push * 0.08, -9.5 + push * 0.5);
      look.set(START_X + 1.2, 1.5, 0.4);
      rate = 2.2;
      S.trackX = START_X;
    } else {
      // con qualcuno già arrivato l'inquadratura resta sul traguardo e segue chi deve ancora tagliarlo
      let focus = leaderX * 0.55 + meanX * 0.45 + 2.5;
      if (waitingForLast) focus = Math.min(racingLeadX * 0.5 + (racingSum / racingCount) * 0.5 + 2.5, FINISH_X - 2);
      else if (drama > 0) focus = lerp(focus, dramaX + 2.5, 0.8 * drama);
      const target = clamp(focus, START_X - 4, TRACK_X1 - 22);
      S.trackX = S.snapCamera ? target : damp(S.trackX, target, S.phase === "finished" ? 2.2 : 3.4, dt);
      const tx = S.trackX;
      if (S.cameraMode === "free" && S.freePos) {
        pos.copy(S.freePos);
        look.copy(S.freeLook);
        rate = 8;
      } else if (S.phase === "finished" && S.winnerHorse && S.allStopped) {
        shot = "lap";
        // giro d'onore: lenta panoramica intorno al vincitore fermo, solo dal lato siepe
        // (mai attraverso gli altri cavalli fermi nelle corsie vicine)
        const w = S.winnerHorse.root.position;
        const theta = -1.25 + 0.65 * Math.sin(t * 0.2);
        pos.set(w.x + Math.cos(theta) * 11, 3.4 + Math.sin(t * 0.3) * 0.3, w.z + Math.sin(theta) * 11);
        look.set(w.x, 1.3, w.z);
        rate = 1.6;
      } else if (S.cameraMode === "heli") {
        pos.set(tx - 11, 15.5 + 2.5 * wide, -19 - 3 * wide);
        look.set(tx + 6, 0.6, 1.2);
      } else if (S.cameraMode === "chase") {
        // (con il tempo vero del fotogramma: i cavalli avanzano con l'orologio anche quando i
        // fotogrammi sono pochi e il passo dell'animazione è limitato, e la camera resterebbe indietro)
        cut = chaseView(Math.min(realDt, 0.4), pos, look);
        rate = 14;
      } else {
        pos.set(tx - 5.5, 5.9 + 1.2 * wide, -23.5 - 4.5 * wide);
        look.set(tx + 5, 1.5, 0.8);
      }
      // (a corsa finita la camera ondeggia appena; non quella che insegue, che ha la sua traiettoria
      // sotto lo striscione)
      if (S.phase === "finished" && shot !== "chase") {
        pos.x += Math.sin(t * 0.3) * 0.8;
        pos.y += Math.sin(t * 0.22) * 0.25;
      }
    }

    // Da e verso l'inseguimento si stacca, come quando la regia cambia telecamera: il punto di vista
    // è troppo diverso per arrivarci in volo (al via si passerebbe attraverso i cancelletti)
    if (shot !== "chase") {
      S.chase.live = false;
      S.chase.subject = null;
    }
    if (S.shot !== shot && (S.shot === "chase" || shot === "chase")) cut = true;
    S.shot = shot;
    if (S.camPos.lengthSq() === 0 || S.snapCamera || cut) {
      S.camPos.copy(pos);
      S.camLook.copy(look);
    }
    const k = 1 - Math.exp(-rate * dt);
    S.camPos.lerp(pos, k);
    S.camLook.lerp(look, k);
    S.camera.position.copy(S.camPos);
    S.camera.lookAt(S.camLook);
    return { leaderX, meanX };
  }

  // ─── Loop ──────────────────────────────────────────────────────────────────
  function tick() {
    // clamp generoso: a frame rate bassi la telecamera deve comunque stare al passo dei cavalli
    const rawDt = S.clock.getDelta();
    update(Math.min(rawDt, 0.12), rawDt);
    S.renderer.render(S.scene, S.camera);
  }

  function update(dt, realDt) {
    // tab nascosta o lungo stallo: si riallinea di colpo invece di rincorrere
    S.snapCamera = realDt > 0.4;
    S.time += dt;
    S.phaseTime += dt;
    const t = S.time;

    // cancelletti
    const gateTarget = S.gatesOpen ? 1 : 0;
    if (S.gate && S.gateAnim !== gateTarget) {
      S.gateAnim = clamp(S.gateAnim + (gateTarget ? dt / 0.32 : -dt / 0.5), 0, 1);
      const eased = 1 - Math.pow(1 - S.gateAnim, 3);
      S.gate.doors.forEach((hinge) => {
        hinge.rotation.y = hinge.userData.openSign * eased * 1.8;
      });
    }

    // cavalli
    let leader = null;
    let leaderProgress = 0;
    S.horses.forEach((h, i) => {
      const runner = h.runner;
      const progress = runner.progress || 0;
      const targetX = START_X + progress * TRACK_LENGTH;
      if (!runner.finished) {
        h.x = Math.max(h.x, targetX);
        h.coolSpeed = null;
      } else {
        // oltre il traguardo il fantino lo riprende: frena deciso finché è lanciato, poi sempre più
        // dolcemente, passando dal galoppo al trotto e al passo prima di fermarsi
        if (h.coolSpeed === null) {
          h.coolSpeed = clamp(h.speed, 6, 24);
          // (chi risulta arrivato è sul traguardo, anche se l'arrivo è stato deciso mentre la scheda
          // era nascosta e sulla scena era rimasto indietro: altrimenti si fermerebbe a metà pista)
          if (targetX - h.x > 1 + 30 * dt) h.x = targetX;
        }
        h.coolSpeed = Math.max(0, h.coolSpeed - dt * (3 + 4 * smoothstep(h.coolSpeed, 2, 9)));
        h.x += h.coolSpeed * dt;
      }
      // velocità stimata sul tempo reale trascorso (non su dt clampato), così un frame lungo non la gonfia;
      // l'accelerazione che ne deriva guida la postura (frenata, spinta)
      const instSpeed = realDt > 0.001 ? clamp((h.x - h.prevX) / realDt, 0, 40) : h.speed;
      const previousSpeed = h.speed;
      h.speed = damp(h.speed, instSpeed, 8, dt);
      h.accel = dt > 0 ? damp(h.accel, (h.speed - previousSpeed) / dt, 6, dt) : h.accel;
      h.prevX = h.x;
      animateHorse(h, dt, t);
      h.root.position.set(h.x, 0, laneZ(i, S.horses.length) + h.lateral);
      if (progress > leaderProgress) {
        leaderProgress = progress;
        leader = runner;
      }
      if (S.dust && S.splash) emitTrail(h, dt);
    });
    if (S.dust) updateDust(dt);
    if (S.splash) updateSplash(dt);
    S.allStopped = S.horses.length > 0 && S.horses.every((h) => h.runner.finished && h.coolSpeed === 0);

    // telecamera & sole
    const { leaderX } = computeCamera(dt, realDt);
    updateSun(S.phase === "idle" || S.phase === "countdown" ? START_X + 4 : S.trackX + 4);

    // etichette: sfumano quando sono troppo vicine alla camera. In inseguimento quelle dei cavalli
    // più vicini rimpiccioliscono, così sullo schermo sono tutte grandi uguali, e quella che finisce
    // davanti al cavallo seguito si fa quasi trasparente finché non si è spostata
    const subject = S.shot === "chase" ? S.chase.subject : null;
    if (subject) {
      S.camera.updateMatrixWorld();
      // (il cavallo seguito visto dalla camera: a destra, in alto, e a che distanza davanti)
      labelPoint.set(subject.x, 1.3, subject.root.position.z).applyMatrix4(S.camera.matrixWorldInverse);
      labelSubject.set(labelPoint.x, labelPoint.y, -labelPoint.z);
    }
    S.horses.forEach((h) => {
      const d = S.camera.position.distanceTo(h.root.position);
      const size = S.shot === "chase" ? clamp(d / 18, 0.4, 1) : 1;
      let clear = 1;
      if (subject && h !== subject) {
        labelPoint.set(h.x, h.label.position.y, h.root.position.z).applyMatrix4(S.camera.matrixWorldInverse);
        const depth = -labelPoint.z;
        // il cavallo seguito, riportato alla distanza dell'etichetta: le sta dietro? (Solo a campo
        // stretto: nei campi larghi del via e dell'arrivo le etichette sono piccole, il cavallo
        // seguito cambia di continuo e i nomi servono tutti)
        if (depth > 0.5 && depth < labelSubject.z && labelSubject.z < 22) {
          const k = depth / labelSubject.z;
          const aside = Math.abs(labelSubject.x * k - labelPoint.x) - (1.7 * size + 0.7 * k);
          const above = labelSubject.y * k - k - (labelPoint.y + 0.85 * size);
          const below = labelPoint.y - (labelSubject.y * k + k);
          if (aside < 0 && above < 0 && below < 0) clear = 0.2;
        }
      }
      h.labelClear = damp(h.labelClear === undefined ? 1 : h.labelClear, clear, 10, dt);
      h.label.material.opacity = smoothstep(d, 3.5, 9) * h.labelClear;
      h.label.scale.set(3.4 * size, 0.85 * size, 1);
    });

    // tabellone
    if (S.board) {
      if (S.phase === "racing" && leader) {
        S.board.update("IN TESTA", leader.name.toUpperCase(), leader.color.base);
      } else if (S.phase === "countdown") {
        S.board.update("AI CANCELLETTI", "PARTENZA IMMINENTE");
      } else if (S.phase === "idle") {
        S.board.update("CORSA DEI CAVALLI", "Pronti al via");
      }
    }

    // bandiere
    S.flags.forEach((flag) => {
      const attr = flag.geometry.attributes.position;
      const base = flag.userData.base;
      const ph = flag.userData.phase;
      for (let i = 0; i < attr.count; i += 1) {
        const x = base[i * 3];
        const w = x / 1.35;
        attr.array[i * 3 + 2] = Math.sin(x * 4.2 - t * 7 + ph) * 0.09 * w + Math.sin(x * 9 - t * 11 + ph) * 0.03 * w;
        attr.array[i * 3 + 1] = base[i * 3 + 1] + Math.sin(x * 3 - t * 5 + ph) * 0.03 * w;
      }
      attr.needsUpdate = true;
      flag.geometry.computeVertexNormals();
    });

    // nuvole & uccelli
    S.clouds.forEach((c) => {
      c.position.x += c.userData.speed * dt;
      if (c.position.x > 700) c.position.x = -700;
    });
    S.birds.forEach((b) => {
      const u = b.userData;
      u.angle += u.speed * dt;
      u.flap += dt * 9;
      b.position.set(u.cx + Math.cos(u.angle) * u.radius, u.y + Math.sin(u.angle * 2) * 3, u.cz + Math.sin(u.angle) * u.radius * 0.5);
      b.scale.y = 1.1 * (0.55 + 0.45 * Math.abs(Math.sin(u.flap)));
    });

    // pubblico
    let excitement = 0;
    if (S.phase === "racing") excitement = 0.25 + 0.75 * clamp((leaderX - START_X) / TRACK_LENGTH, 0, 1);
    else if (S.phase === "finished") excitement = clamp(1 - S.phaseTime / 6, 0, 0.9);
    else if (S.phase === "countdown") excitement = 0.12;
    if (S.crowd) {
      const { seats, bodies, heads, m, p, sc } = S.crowd;
      const anyMotion = excitement > 0.02;
      for (let i = 0; i < seats.length; i += 1) {
        const s = seats[i];
        let dy = 0;
        if (anyMotion && s.jumper) dy = Math.max(0, Math.sin(t * s.freq + s.phase)) * 0.38 * excitement;
        else if (anyMotion) dy = Math.sin(t * s.freq * 0.5 + s.phase) * 0.04 * excitement;
        p.set(s.x, s.y + dy, s.z);
        sc.set(s.scale, s.scale, s.scale);
        m.compose(p, s.q, sc);
        bodies.setMatrixAt(i, m);
        heads.setMatrixAt(i, m);
      }
      bodies.instanceMatrix.needsUpdate = true;
      heads.instanceMatrix.needsUpdate = true;
    }
    S.flashes.forEach((f) => {
      f.userData.next -= dt;
      if (f.visible && f.userData.next <= 0) {
        f.visible = false;
        f.userData.next = rand(0.3, 2.6) / Math.max(excitement, 0.05);
      } else if (!f.visible && excitement > 0.15 && f.userData.next <= 0) {
        f.visible = true;
        f.userData.next = 0.07;
      }
    });

    // luce flash traguardo
    if (S.finishLight && S.finishLight.intensity > 0) {
      S.finishLight.intensity = Math.max(0, S.finishLight.intensity - dt * 22);
    }
  }

  function resize() {
    const w = S.container.clientWidth;
    const h = S.container.clientHeight;
    if (!w || !h) return;
    S.renderer.setSize(w, h, false);
    S.camera.aspect = w / h;
    S.camera.updateProjectionMatrix();
  }

  // ─── API pubblica ──────────────────────────────────────────────────────────
  const Race3D = {
    // Percorso di gara: lunghezza in metri, ostacoli e punto di atterraggio in frazione di pista
    course: {
      length: TRACK_LENGTH,
      obstacles: OBSTACLE_PROGRESS.slice(),
      landing: JUMP_LANDING / TRACK_LENGTH,
    },

    init(container) {
      S.container = container;
      const canvas = document.createElement("canvas");
      canvas.className = "race-canvas";
      container.prepend(canvas);
      const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.75));
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFSoftShadowMap;
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.02;
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      renderer.useLegacyLights = true;
      S.renderer = renderer;
      S.maxAniso = renderer.capabilities.getMaxAnisotropy();

      S.scene = new THREE.Scene();
      S.scene.fog = new THREE.Fog(0xd6e9fb, 160, 720);
      S.camera = new THREE.PerspectiveCamera(42, 16 / 9, 0.5, 3000);
      S.clock = new THREE.Clock();
      S.horsesGroup = new THREE.Group();
      S.scene.add(S.horsesGroup);

      buildLights();
      buildSky();
      buildClouds();
      buildBirds();
      buildGround();
      buildTrack();
      buildFinish();
      buildObstacles();
      buildMud();
      buildBoard();
      buildGrandstand();
      buildTrees();
      buildDust();
      buildSplash();
      S.dust.mat.uniforms.pixelRatio.value = renderer.getPixelRatio();
      S.splash.mat.uniforms.pixelRatio.value = renderer.getPixelRatio();

      resize();
      if (typeof ResizeObserver !== "undefined") {
        new ResizeObserver(resize).observe(container);
      } else {
        window.addEventListener("resize", resize);
      }
      renderer.setAnimationLoop(tick);
      return Race3D;
    },

    setRunners(runners) {
      S.runners = runners;
      S.horses.forEach((h) => {
        S.horsesGroup.remove(h.root);
        disposeObject(h.root);
      });
      S.horses = runners.map((runner) => {
        const h = createHorse(runner);
        h.root.position.set(START_X, 0, laneZ(runner.index, runners.length));
        S.horsesGroup.add(h.root);
        return h;
      });
      buildGate(runners);
      buildLaneLines(runners.length);
      S.chase.live = false;
      S.chase.subject = null;
      if (S.dust) S.dust.life.fill(0);
      if (S.splash) {
        S.splash.life.fill(0);
        S.splash.active = true; // un ultimo aggiornamento, per far sparire gli schizzi rimasti
      }
    },

    updateName(index, name) {
      const h = S.horses[index];
      if (!h) return;
      const old = h.label.material.map;
      h.label.material.map = makeLabelTexture(h.runner.id, name, h.runner.color.base);
      h.label.material.needsUpdate = true;
      if (old) old.dispose();
    },

    setPhase(phase, data = {}) {
      if (S.phase !== phase) S.phaseTime = 0;
      S.phase = phase;
      if (phase === "finished" && data.winner) {
        if (S.board) S.board.update("VINCE", data.winner.name.toUpperCase(), data.winner.color.base);
        S.winnerHorse = S.horses.find((h) => h.runner === data.winner) || null;
      } else if (phase !== "finished") {
        S.winnerHorse = null;
      }
      if (phase === "idle" || phase === "countdown") {
        S.gatesOpen = false;
      }
    },

    // Avanza la simulazione di dt secondi (test/regia manuale); render opzionale
    step(dt, render = true) {
      update(Math.min(dt, 0.12), dt);
      if (render) S.renderer.render(S.scene, S.camera);
    },

    openGates() {
      S.gatesOpen = true;
    },

    resetGates() {
      S.gatesOpen = false;
    },

    flashFinish() {
      if (S.finishLight) S.finishLight.intensity = 9;
    },

    setCameraMode(mode) {
      if (["tv", "heli", "chase", "free"].includes(mode)) S.cameraMode = mode;
    },

    // Camera libera (debug/regia manuale): posizione e punto osservato in coordinate mondo
    setFreeCamera(pos, look) {
      S.freePos = new THREE.Vector3().fromArray(pos);
      S.freeLook = new THREE.Vector3().fromArray(look);
      S.cameraMode = "free";
    },

    get phase() {
      return S.phase;
    },

    debug() {
      return S;
    },
  };

  global.Race3D = Race3D;
})(window);
