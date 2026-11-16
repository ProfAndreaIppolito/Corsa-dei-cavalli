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
    board: null,
    finishLight: null,
    phase: "idle",
    phaseTime: 0,
    cameraMode: "tv",
    camPos: new THREE.Vector3(),
    camLook: new THREE.Vector3(),
    trackX: START_X,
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

  // Superficie liscia ottenuta "sfilando" sezioni ellittiche lungo +X (loft).
  // u corre attorno alla sezione (0 = dorso), v lungo la lunghezza.
  function loftGeometry(sections, radial = 18) {
    const rings = sections.length;
    const positions = new Float32Array(rings * radial * 3);
    const uvs = new Float32Array(rings * radial * 2);
    const indices = [];
    let p = 0;
    let q = 0;
    for (let s = 0; s < rings; s += 1) {
      const sec = sections[s];
      const tilt = sec.tilt || 0;
      const ct = Math.cos(tilt);
      const st = Math.sin(tilt);
      for (let i = 0; i < radial; i += 1) {
        const a = (i / radial) * Math.PI * 2;
        const ly = sec.ry * Math.cos(a);
        const lz = sec.rx * Math.sin(a);
        positions[p++] = sec.x - ly * st;
        positions[p++] = sec.y + ly * ct;
        positions[p++] = (sec.z || 0) + lz;
        uvs[q++] = i / radial;
        uvs[q++] = s / (rings - 1);
      }
    }
    for (let s = 0; s < rings - 1; s += 1) {
      for (let i = 0; i < radial; i += 1) {
        const a = s * radial + i;
        const a1 = s * radial + ((i + 1) % radial);
        const b = a + radial;
        const b1 = a1 + radial;
        indices.push(a, a1, b, a1, b1, b);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return geo;
  }

  // Segmento affusolato (arto, orecchio): costruito lungo +X e ruotato a pendere verso -Y
  function limbSegment(length, r0, r1, material, { bulge = 0, flat = 1 } = {}) {
    const sections = [];
    const steps = 5;
    for (let i = 0; i <= steps; i += 1) {
      const u = i / steps;
      const r = lerp(r0, r1, u) * (1 + bulge * Math.sin(Math.PI * u) * (1 - u));
      sections.push({ x: length * u, y: 0, rx: r, ry: r * flat });
    }
    const m = mesh(loftGeometry(sections, 12), material);
    m.rotation.z = -Math.PI / 2;
    return m;
  }

  function makeJoint(parent, x, y, z) {
    const joint = new THREE.Group();
    joint.position.set(x, y, z);
    parent.add(joint);
    return joint;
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

  function makeCoatTexture(baseHex, dapple = 0) {
    const size = 256;
    const c = makeCanvas(size, size);
    const ctx = c.getContext("2d");
    ctx.fillStyle = `#${new THREE.Color(baseHex).getHexString()}`;
    ctx.fillRect(0, 0, size, size);
    // dorso leggermente più scuro (u≈0 e u≈1), ventre più chiaro (u≈0.5)
    const grad = ctx.createLinearGradient(0, 0, size, 0);
    grad.addColorStop(0, "rgba(0,0,0,0.20)");
    grad.addColorStop(0.5, "rgba(255,255,255,0.10)");
    grad.addColorStop(1, "rgba(0,0,0,0.20)");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
    for (let i = 0; i < 2200; i += 1) {
      ctx.fillStyle = Math.random() < 0.5 ? "rgba(0,0,0,0.07)" : "rgba(255,255,255,0.06)";
      ctx.fillRect(Math.random() * size, Math.random() * size, 1 + Math.random() * 2, 1 + Math.random() * 3);
    }
    if (dapple > 0) {
      for (let i = 0; i < 70; i += 1) {
        ctx.fillStyle = `rgba(255,255,255,${0.1 * dapple})`;
        ctx.beginPath();
        ctx.arc(Math.random() * size, Math.random() * size, 5 + Math.random() * 9, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    return finishTexture(new THREE.CanvasTexture(c), true);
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

    const coatMat = new THREE.MeshPhysicalMaterial({
      map: makeCoatTexture(coat.body, coat.dapple),
      roughness: 0.55,
      metalness: 0,
      clearcoat: 0.25,
      clearcoatRoughness: 0.6,
    });
    const pointsMat = std(coat.points, { roughness: 0.7 });
    const muzzleMat = std(coat.muzzle, { roughness: 0.85 });
    const hairMat = new THREE.MeshStandardMaterial({ map: makeHairTexture(coat.mane), alphaTest: 0.5, side: THREE.DoubleSide, roughness: 0.95 });
    const tailMat = std(coat.mane, { roughness: 0.95 });
    const hoofMat = std(0x2a2421, { roughness: 0.45 });
    const whiteMat = std(0xf3efe7, { roughness: 0.8 });
    const eyeMat = std(0x120d0b, { roughness: 0.15 });
    const silkMat = std(laneColor.getHex(), { roughness: 0.5 });
    const skinMat = std(SKINS[(rnd() * SKINS.length) | 0], { roughness: 0.8 });
    const breechesMat = std(0xf4f2ec, { roughness: 0.85 });
    const leatherMat = std(0x3d2414, { roughness: 0.6 });
    const metalMat = std(0xd8d8d2, { roughness: 0.3, metalness: 0.7 });
    const darkMat = std(0x141414, { roughness: 0.5 });

    const root = new THREE.Group();
    const body = new THREE.Group();
    body.position.y = 0.02;
    root.add(body);

    // tronco: dal petto alla groppa
    body.add(mesh(loftGeometry([
      { x: 1.04, y: 1.22, rx: 0.06, ry: 0.1 },
      { x: 0.96, y: 1.22, rx: 0.19, ry: 0.3 },
      { x: 0.8, y: 1.19, rx: 0.3, ry: 0.42 },
      { x: 0.58, y: 1.17, rx: 0.36, ry: 0.49 },
      { x: 0.3, y: 1.13, rx: 0.38, ry: 0.5 },
      { x: -0.05, y: 1.11, rx: 0.38, ry: 0.48 },
      { x: -0.4, y: 1.12, rx: 0.39, ry: 0.47 },
      { x: -0.72, y: 1.16, rx: 0.4, ry: 0.46 },
      { x: -0.95, y: 1.2, rx: 0.32, ry: 0.38 },
      { x: -1.1, y: 1.24, rx: 0.16, ry: 0.22 },
      { x: -1.17, y: 1.26, rx: 0.04, ry: 0.06 },
    ], 22), coatMat));
    const withers = mesh(new THREE.SphereGeometry(0.2, 12, 10), coatMat);
    withers.position.set(0.5, 1.6, 0);
    withers.scale.set(1.5, 0.55, 0.9);
    body.add(withers);

    // collo
    const neck = new THREE.Group();
    neck.position.set(0.78, 1.44, 0);
    neck.rotation.z = 0.95;
    neck.add(mesh(loftGeometry([
      { x: 0, y: 0, rx: 0.2, ry: 0.32 },
      { x: 0.22, y: 0.02, rx: 0.19, ry: 0.29 },
      { x: 0.48, y: 0.03, rx: 0.16, ry: 0.23 },
      { x: 0.74, y: 0.03, rx: 0.13, ry: 0.17 },
      { x: 0.95, y: 0.02, rx: 0.11, ry: 0.14 },
    ], 18), coatMat));
    // criniera: nastro di ciocche che ricade su un lato
    const maneTilt = new THREE.Group();
    maneTilt.position.set(0.5, 0.2, 0.12);
    maneTilt.rotation.z = -0.18;
    const maneGeo = new THREE.PlaneGeometry(0.86, 0.3, 12, 3);
    const mane = new THREE.Mesh(maneGeo, hairMat);
    mane.castShadow = true;
    mane.rotation.x = -1.27;
    mane.userData.base = maneGeo.attributes.position.array.slice();
    maneTilt.add(mane);
    neck.add(maneTilt);

    // testa
    const head = new THREE.Group();
    head.position.set(0.95, 0.02, 0);
    head.rotation.z = -1.3;
    head.add(mesh(loftGeometry([
      { x: -0.04, y: 0, rx: 0.1, ry: 0.12 },
      { x: 0.08, y: 0, rx: 0.135, ry: 0.175 },
      { x: 0.22, y: -0.01, rx: 0.125, ry: 0.165 },
      { x: 0.36, y: -0.03, rx: 0.1, ry: 0.135 },
      { x: 0.5, y: -0.05, rx: 0.088, ry: 0.115 },
      { x: 0.6, y: -0.06, rx: 0.082, ry: 0.1 },
      { x: 0.66, y: -0.07, rx: 0.045, ry: 0.06 },
    ], 18), coatMat));
    const jaw = mesh(new THREE.SphereGeometry(0.12, 12, 10), coatMat);
    jaw.position.set(0.12, -0.1, 0);
    jaw.scale.set(1.25, 0.9, 0.95);
    head.add(jaw);
    const muzzle = mesh(new THREE.SphereGeometry(0.09, 12, 10), muzzleMat);
    muzzle.position.set(0.62, -0.075, 0);
    muzzle.scale.set(1, 0.85, 0.92);
    head.add(muzzle);
    const ears = [];
    const bits = [];
    [-1, 1].forEach((side) => {
      const nostril = mesh(new THREE.SphereGeometry(0.022, 8, 6), darkMat, { shadow: false });
      nostril.position.set(0.665, -0.03, side * 0.05);
      nostril.scale.set(1, 1.4, 0.8);
      head.add(nostril);
      const eye = mesh(new THREE.SphereGeometry(0.032, 10, 8), eyeMat, { shadow: false });
      eye.position.set(0.17, 0.075, side * 0.128);
      head.add(eye);
      const ear = new THREE.Group();
      ear.position.set(0, 0.16, side * 0.062);
      ear.rotation.x = side * 0.22;
      const earMesh = limbSegment(0.17, 0.045, 0.008, coatMat);
      earMesh.rotation.z = Math.PI / 2;
      ear.add(earMesh);
      ear.userData.rest = 0.15;
      ear.rotation.z = 0.15;
      head.add(ear);
      ears.push(ear);
      // montanti della briglia e anelli del morso
      head.add(limb(v(0.45, -0.06, side * 0.1), v(0.05, 0.06, side * 0.13), 0.008, leatherMat));
      const ring = mesh(new THREE.TorusGeometry(0.03, 0.006, 6, 14), metalMat, { shadow: false });
      ring.position.set(0.56, -0.1, side * 0.1);
      head.add(ring);
      bits.push(ring);
    });
    if (rnd() < 0.5) {
      const blaze = mesh(new THREE.SphereGeometry(0.06, 10, 8), whiteMat, { shadow: false });
      blaze.position.set(0.3, 0.13, 0);
      blaze.scale.set(rnd() < 0.5 ? 3.2 : 1.2, 0.35, 0.8);
      head.add(blaze);
    }
    const forelock = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.14, 2, 2), hairMat);
    forelock.position.set(0.1, 0.165, 0);
    forelock.rotation.x = Math.PI / 2;
    head.add(forelock);
    const noseband = mesh(new THREE.TorusGeometry(0.108, 0.011, 6, 20), leatherMat, { shadow: false });
    noseband.position.set(0.48, -0.045, 0);
    noseband.rotation.y = Math.PI / 2;
    noseband.scale.set(0.82, 1, 1);
    head.add(noseband);
    const browband = mesh(new THREE.TorusGeometry(0.14, 0.009, 6, 20), leatherMat, { shadow: false });
    browband.position.set(0.03, 0.02, 0);
    browband.rotation.y = Math.PI / 2;
    browband.scale.set(0.85, 1, 1);
    head.add(browband);
    neck.add(head);
    body.add(neck);

    // zampe: anteriori a 3 snodi (spalla, ginocchio, nodello), posteriori a 4 (anca, grassella, garretto, nodello)
    const socks = [0, 1, 2, 3].map(() => rnd() < 0.3);
    function buildFrontLeg(z, sock) {
      const lowerMat = sock ? whiteMat : pointsMat;
      const shoulder = makeJoint(body, 0.6, 1.2, z);
      const cap = mesh(new THREE.SphereGeometry(0.16, 12, 10), coatMat);
      cap.position.set(0, -0.02, 0);
      cap.scale.set(1.2, 1.35, 0.85);
      shoulder.add(cap);
      shoulder.add(limbSegment(0.55, 0.115, 0.07, coatMat, { bulge: 0.2 }));
      const knee = makeJoint(shoulder, 0, -0.55, 0);
      knee.add(mesh(new THREE.SphereGeometry(0.072, 10, 8), lowerMat));
      knee.add(limbSegment(0.42, 0.062, 0.056, lowerMat));
      const fetlock = makeJoint(knee, 0, -0.42, 0);
      fetlock.add(mesh(new THREE.SphereGeometry(0.06, 10, 8), lowerMat));
      const pastern = limbSegment(0.13, 0.052, 0.05, lowerMat);
      pastern.rotation.z = -Math.PI / 2 + 0.3;
      fetlock.add(pastern);
      const hoof = mesh(new THREE.CylinderGeometry(0.075, 0.095, 0.1, 12), hoofMat);
      hoof.position.set(0.04, -0.17, 0);
      fetlock.add(hoof);
      return { front: true, hip: shoulder, knee, fetlock, rest: { hip: 0, knee: -0.04, fetlock: 0 } };
    }
    function buildHindLeg(z, sock) {
      const lowerMat = sock ? whiteMat : pointsMat;
      const hip = makeJoint(body, -0.7, 1.24, z);
      hip.rotation.z = 0.5;
      const quarter = mesh(new THREE.SphereGeometry(0.23, 12, 10), coatMat);
      quarter.position.set(0, -0.08, 0);
      quarter.scale.set(1.05, 1.3, 0.8);
      hip.add(quarter);
      hip.add(limbSegment(0.4, 0.15, 0.095, coatMat, { bulge: 0.2, flat: 1.15 }));
      const stifle = makeJoint(hip, 0, -0.4, 0);
      stifle.rotation.z = -1.05;
      stifle.add(mesh(new THREE.SphereGeometry(0.095, 10, 8), coatMat));
      stifle.add(limbSegment(0.44, 0.092, 0.058, coatMat, { bulge: 0.12 }));
      const hock = makeJoint(stifle, 0, -0.44, 0);
      hock.rotation.z = 0.6;
      hock.add(mesh(new THREE.SphereGeometry(0.068, 10, 8), lowerMat));
      hock.add(limbSegment(0.34, 0.058, 0.054, lowerMat));
      const fetlock = makeJoint(hock, 0, -0.34, 0);
      fetlock.add(mesh(new THREE.SphereGeometry(0.058, 10, 8), lowerMat));
      const pastern = limbSegment(0.11, 0.05, 0.048, lowerMat);
      pastern.rotation.z = -Math.PI / 2 + 0.3;
      fetlock.add(pastern);
      const hoof = mesh(new THREE.CylinderGeometry(0.072, 0.09, 0.1, 12), hoofMat);
      hoof.position.set(0.035, -0.15, 0);
      fetlock.add(hoof);
      return { front: false, hip, stifle, hock, fetlock, rest: { hip: 0.5, stifle: -1.05, hock: 0.6, fetlock: 0 } };
    }
    const legs = [buildFrontLeg(-0.2, socks[0]), buildFrontLeg(0.2, socks[1]), buildHindLeg(-0.22, socks[2]), buildHindLeg(0.22, socks[3])];

    // coda
    const tail = new THREE.Group();
    tail.position.set(-1.14, 1.28, 0);
    const tailInner = new THREE.Group();
    tailInner.rotation.y = Math.PI;
    tail.add(tailInner);
    tailInner.add(mesh(loftGeometry([
      { x: 0, y: 0, rx: 0.05, ry: 0.05 },
      { x: 0.16, y: -0.06, rx: 0.075, ry: 0.085 },
      { x: 0.38, y: -0.26, rx: 0.07, ry: 0.08 },
      { x: 0.58, y: -0.52, rx: 0.055, ry: 0.06 },
      { x: 0.72, y: -0.8, rx: 0.035, ry: 0.04 },
      { x: 0.8, y: -1, rx: 0.01, ry: 0.012 },
    ], 12), tailMat));
    [-1, 1].forEach((side) => {
      const strand = new THREE.Mesh(new THREE.PlaneGeometry(0.16, 0.9, 1, 3), hairMat);
      strand.position.set(0.42, -0.55, side * 0.05);
      strand.rotation.set(0, side * 0.5, 0.45);
      tailInner.add(strand);
    });
    body.add(tail);

    // finimenti: sottosella numerato, sella, sottopancia
    const cloth = box(0.74, 0.03, 0.9, silkMat);
    cloth.position.set(0.1, 1.615, 0);
    body.add(cloth);
    const clothMat = std(0xffffff, { map: makeNumberTexture(runner.id, runner.color.base), roughness: 0.85 });
    [1, -1].forEach((side) => {
      const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.62, 0.42), clothMat);
      panel.position.set(0.1, 1.36, side * 0.4);
      panel.rotation.y = side > 0 ? 0 : Math.PI;
      panel.castShadow = true;
      body.add(panel);
    });
    const saddle = mesh(new THREE.SphereGeometry(0.3, 14, 10), leatherMat);
    saddle.position.set(0.12, 1.64, 0);
    saddle.scale.set(1.05, 0.28, 0.85);
    body.add(saddle);
    const pommel = mesh(new THREE.SphereGeometry(0.09, 10, 8), leatherMat);
    pommel.position.set(0.36, 1.7, 0);
    pommel.scale.set(0.8, 0.7, 1);
    body.add(pommel);
    const cantle = mesh(new THREE.SphereGeometry(0.1, 10, 8), leatherMat);
    cantle.position.set(-0.14, 1.7, 0);
    cantle.scale.set(0.7, 0.7, 1.1);
    body.add(cantle);
    const girth = mesh(new THREE.TorusGeometry(0.5, 0.022, 6, 28), leatherMat, { shadow: false });
    girth.position.set(0.14, 1.13, 0);
    girth.rotation.y = Math.PI / 2;
    girth.scale.set(0.8, 1, 1);
    body.add(girth);

    // fantino in posizione da corsa: busto proteso, ginocchia alte, mani sul collo
    const jockey = new THREE.Group();
    jockey.position.set(0.14, 1.68, 0);
    body.add(jockey);
    const pelvis = mesh(new THREE.SphereGeometry(0.11, 12, 10), breechesMat);
    pelvis.scale.set(1, 0.75, 1.2);
    jockey.add(pelvis);
    const torso = new THREE.Group();
    jockey.add(torso);
    torso.add(limb(v(0.02, 0.05, 0), v(0.33, 0.22, 0), 0.12, silkMat));
    const shoulders = mesh(new THREE.SphereGeometry(0.1, 10, 8), silkMat);
    shoulders.position.set(0.32, 0.22, 0);
    shoulders.scale.set(0.85, 0.75, 1.55);
    torso.add(shoulders);
    const sash = mesh(new THREE.TorusGeometry(0.128, 0.022, 6, 18), breechesMat, { shadow: false });
    sash.position.set(0.19, 0.145, 0);
    sash.quaternion.setFromUnitVectors(_zAxis, _dir.set(0.31, 0.17, 0).normalize());
    torso.add(sash);
    const headJ = mesh(new THREE.SphereGeometry(0.11, 12, 10), skinMat);
    headJ.position.set(0.44, 0.36, 0);
    torso.add(headJ);
    const helmet = mesh(new THREE.SphereGeometry(0.13, 14, 12, 0, Math.PI * 2, 0, Math.PI * 0.6), silkMat);
    helmet.position.set(0.435, 0.375, 0);
    helmet.rotation.z = -0.35;
    torso.add(helmet);
    const peak = mesh(new THREE.BoxGeometry(0.11, 0.018, 0.16), silkMat, { shadow: false });
    peak.position.set(0.55, 0.37, 0);
    peak.rotation.z = -0.35;
    torso.add(peak);
    const goggles = mesh(new THREE.BoxGeometry(0.05, 0.045, 0.19), darkMat, { shadow: false });
    goggles.position.set(0.535, 0.345, 0);
    torso.add(goggles);
    const hands = [];
    let whip = null;
    [-1, 1].forEach((side) => {
      const sh = v(0.31, 0.19, side * 0.15);
      const el = v(0.5, 0.02, side * 0.17);
      const hd = v(0.68, -0.04, side * 0.11);
      torso.add(limb(sh, el, 0.042, silkMat));
      torso.add(limb(el, hd, 0.036, silkMat));
      const hand = mesh(new THREE.SphereGeometry(0.045, 8, 6), skinMat, { shadow: false });
      hand.position.copy(hd);
      torso.add(hand);
      hands.push(hand);
      if (side > 0) {
        whip = new THREE.Group();
        whip.position.copy(hd);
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
      const knee = v(0.3, 0.08, side * 0.3);
      const ankle = v(0.14, -0.3, side * 0.43);
      jockey.add(limb(hip, knee, 0.06, breechesMat));
      jockey.add(limb(knee, ankle, 0.045, darkMat));
      const boot = mesh(new THREE.BoxGeometry(0.16, 0.05, 0.07), darkMat);
      boot.position.set(ankle.x + 0.04, ankle.y - 0.02, ankle.z);
      jockey.add(boot);
      const stirrup = mesh(new THREE.TorusGeometry(0.045, 0.006, 6, 12), metalMat, { shadow: false });
      stirrup.position.set(ankle.x, ankle.y - 0.03, ankle.z);
      stirrup.rotation.y = Math.PI / 2;
      jockey.add(stirrup);
      jockey.add(limb(v(0.1, -0.06, side * 0.2), v(ankle.x, ankle.y + 0.02, ankle.z - side * 0.02), 0.01, leatherMat));
    });

    // redini (riposizionate ogni frame tra anelli del morso e mani)
    const reins = [0, 1].map(() => {
      const rein = mesh(new THREE.CylinderGeometry(0.009, 0.009, 1, 6), leatherMat, { shadow: false });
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
    contact.scale.set(1.6, 0.75, 1);
    root.add(contact);

    return {
      runner,
      root, body, neck, head, ears, legs, tail, mane, jockey, jockeyTorso: torso, hands, bits, reins, whip, label, contact,
      phase: rnd(),
      seed: rnd() * 10,
      x: START_X,
      prevX: START_X,
      speed: 0,
      coolSpeed: null,
      lateral: 0,
    };
  }

  // Ciclo di un arto: appoggio (38% del ciclo, la zampa spazza indietro) e sospensione (torna avanti flettendosi)
  function legCycle(p) {
    const phase = ((p % 1) + 1) % 1;
    const STANCE = 0.38;
    if (phase < STANCE) {
      const s = phase / STANCE;
      return { swing: 1 - 2 * s, flex: 0.06 + 0.08 * Math.sin(Math.PI * s), load: Math.sin(Math.PI * s) };
    }
    const s = (phase - STANCE) / (1 - STANCE);
    const eased = s * s * (3 - 2 * s);
    return { swing: -1 + 2 * eased, flex: Math.sin(Math.PI * s), load: 0 };
  }

  // Appoggi del galoppo trasverso (frazione di ciclo): anteriore sx, anteriore dx, posteriore sx, posteriore dx
  const FOOTFALL = [0.45, 0.58, 0, 0.12];

  function updateReins(h) {
    for (let side = 0; side < 2; side += 1) {
      h.bits[side].getWorldPosition(_v1);
      h.hands[side].getWorldPosition(_v2);
      h.body.worldToLocal(_v1);
      h.body.worldToLocal(_v2);
      poseCylinder(h.reins[side], _v1, _v2);
    }
  }

  function animateHorse(h, dt, t) {
    const moving = h.speed > 0.35;
    const amp = clamp(h.speed / 16, 0, 1);
    const stride = h.runner.strideScale || 1;
    const freq = moving ? clamp(h.speed / (7.2 * stride), 0.6, 2.7) : 0;
    h.phase += dt * freq;
    const cyc = ((h.phase % 1) + 1) % 1;
    const seed = h.seed;
    const TAU = Math.PI * 2;

    h.legs.forEach((leg, i) => {
      const c = legCycle(h.phase - FOOTFALL[i]);
      const rest = leg.rest;
      if (moving) {
        if (leg.front) {
          leg.hip.rotation.z = c.swing * (0.3 + 0.32 * amp);
          leg.knee.rotation.z = rest.knee - c.flex * (0.3 + 1.05 * amp);
          leg.fetlock.rotation.z = -c.load * 0.32 * amp + c.flex * 0.28 * amp;
        } else {
          leg.hip.rotation.z = rest.hip + c.swing * (0.26 + 0.3 * amp);
          leg.stifle.rotation.z = rest.stifle - c.flex * (0.22 + 0.5 * amp);
          leg.hock.rotation.z = rest.hock + c.flex * (0.28 + 0.75 * amp);
          leg.fetlock.rotation.z = -c.load * 0.26 * amp + c.flex * 0.2 * amp;
        }
      } else {
        const shift = leg.front ? 0.04 * Math.sin(t * 0.7 + seed + i * 1.7) : 0;
        leg.hip.rotation.z = damp(leg.hip.rotation.z, rest.hip + shift, 3, dt);
        if (leg.front) {
          leg.knee.rotation.z = damp(leg.knee.rotation.z, rest.knee, 3, dt);
        } else {
          leg.stifle.rotation.z = damp(leg.stifle.rotation.z, rest.stifle, 3, dt);
          leg.hock.rotation.z = damp(leg.hock.rotation.z, rest.hock, 3, dt);
        }
        leg.fetlock.rotation.z = damp(leg.fetlock.rotation.z, 0, 3, dt);
      }
    });

    // tronco: fase di sospensione e beccheggio
    h.body.position.y = 0.02 + (moving ? 0.065 * amp * Math.sin(TAU * (cyc - 0.6)) : 0.006 * Math.sin(t * 1.7 + seed));
    h.body.rotation.z = moving ? -0.05 * amp * Math.cos(TAU * (cyc - 0.5)) : 0;

    // collo e testa: si allungano con la velocità e oscillano con la falcata
    const neckRest = lerp(0.95, 0.6, amp);
    const headRest = lerp(-1.3, -0.8, amp);
    h.neck.rotation.z = neckRest + (moving ? 0.07 * amp * Math.cos(TAU * (cyc - 0.5)) : 0.05 * Math.sin(t * 0.6 + seed));
    h.neck.rotation.y = moving ? damp(h.neck.rotation.y, 0, 3, dt) : 0.15 * Math.sin(t * 0.45 + seed * 2);
    h.head.rotation.z = headRest + (moving ? 0.05 * Math.sin(TAU * cyc) : 0.03 * Math.sin(t * 1.1 + seed));
    h.ears.forEach((ear, k) => {
      const flick = moving ? 0 : 0.35 * Math.max(0, Math.sin(t * 2.6 + seed * 3 + k * 2.1) - 0.7);
      ear.rotation.z = ear.userData.rest - 0.55 * amp + flick;
    });

    // coda: si alza e sventola in corsa
    h.tail.rotation.z = -0.55 * amp + 0.05 * Math.sin(TAU * cyc * 0.5 + seed);
    h.tail.rotation.x = 0.3 * Math.sin(t * 2.3 + seed) * (moving ? 0.45 : 1);

    // criniera al vento
    const attr = h.mane.geometry.attributes.position;
    const base = h.mane.userData.base;
    for (let i = 0; i < attr.count; i += 1) {
      const x = base[i * 3];
      const w = (0.15 - base[i * 3 + 1]) / 0.3;
      attr.array[i * 3 + 2] = base[i * 3 + 2] + w * (0.012 + 0.05 * amp) * Math.sin(x * 8 - t * (3 + 9 * amp) + seed);
    }
    attr.needsUpdate = true;

    // fantino: assorbe con le gambe, il busto resta quasi fermo; frustino nel finale
    h.jockey.position.y = 1.68 + (moving ? 0.028 * amp * Math.sin(TAU * (cyc - 0.65)) : 0);
    h.jockeyTorso.rotation.z = moving ? -0.05 * amp * Math.cos(TAU * (cyc - 0.5)) : 0.08;
    if (h.whip) h.whip.rotation.z = 0.6 + (amp > 0.6 ? 0.7 * Math.max(0, Math.sin(t * 3.3 + seed * 3) - 0.3) : 0);

    updateReins(h);

    // leggera deriva in corsia
    h.lateral = moving ? 0.1 * amp * Math.sin(t * 1.1 + seed) : damp(h.lateral, 0, 2, dt);
    h.root.rotation.y = moving ? -0.02 * amp * Math.cos(t * 1.1 + seed) : 0;
    h.contact.material.opacity = 0.18 - 0.06 * amp * Math.max(0, Math.sin(TAU * (cyc - 0.6)));
  }


  // ─── Polvere ───────────────────────────────────────────────────────────────
  function buildDust() {
    const N = 900;
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(N * 3);
    const life = new Float32Array(N);
    const seed = new Float32Array(N);
    for (let i = 0; i < N; i += 1) seed[i] = Math.random();
    geo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
    geo.setAttribute("aLife", new THREE.BufferAttribute(life, 1));
    geo.setAttribute("aSeed", new THREE.BufferAttribute(seed, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        map: { value: makeSoftCircleTexture() },
        color: { value: new THREE.Color(0xd9bd88) },
        pixelRatio: { value: 1 },
      },
      vertexShader: `
        attribute float aLife; attribute float aSeed;
        uniform float pixelRatio;
        varying float vAlpha; varying float vSeed;
        void main() {
          vSeed = aSeed;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          float grow = 1.0 - aLife;
          float size = (0.55 + grow * 2.1) * (0.8 + aSeed * 0.6);
          vAlpha = aLife <= 0.0 ? 0.0 : pow(aLife, 1.4) * 0.5;
          gl_PointSize = size * pixelRatio * (320.0 / max(-mv.z, 1.0));
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D map; uniform vec3 color;
        varying float vAlpha; varying float vSeed;
        void main() {
          float a = texture2D(map, gl_PointCoord).a * vAlpha;
          if (a < 0.003) discard;
          vec3 c = color * (0.9 + vSeed * 0.2);
          gl_FragColor = vec4(c, a);
        }`,
    });
    const points = new THREE.Points(geo, mat);
    points.frustumCulled = false;
    S.scene.add(points);
    S.dust = { points, geo, positions, life, vel: new Float32Array(N * 3), N, cursor: 0, mat };
  }

  function emitDust(x, y, z, speed) {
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
  function computeCamera(dt) {
    const horses = S.horses;
    let leaderX = START_X;
    let meanX = START_X;
    let leaderZ = 0;
    if (horses.length) {
      let sum = 0;
      horses.forEach((h) => {
        sum += h.x;
        if (h.x > leaderX) {
          leaderX = h.x;
          leaderZ = h.root.position.z;
        }
      });
      meanX = sum / horses.length;
    }

    const pos = new THREE.Vector3();
    const look = new THREE.Vector3();
    let rate = 3.2;
    const t = S.time;

    if (S.cameraMode === "free" && S.freePos) {
      pos.copy(S.freePos);
      look.copy(S.freeLook);
      rate = 8;
    } else if (S.phase === "idle") {
      // lenta orbita davanti ai cancelletti, da frontale a tre quarti
      const theta = -0.62 - 0.42 * Math.sin(t * 0.16);
      const radius = 14.5;
      pos.set(START_X + 0.8 + Math.cos(theta) * radius, 3.7 + Math.sin(t * 0.11) * 0.25, Math.sin(theta) * radius);
      look.set(START_X + 0.6, 1.55, 0.2);
      rate = 1.4;
      S.trackX = START_X;
    } else if (S.phase === "countdown") {
      const push = Math.min(S.phaseTime * 0.55, 2.6);
      pos.set(START_X + 11 - push * 0.45, 2.6 - push * 0.08, -9.5 + push * 0.5);
      look.set(START_X + 1.2, 1.5, 0.4);
      rate = 2.2;
      S.trackX = START_X;
    } else {
      const target = clamp(leaderX * 0.55 + meanX * 0.45 + 2.5, START_X - 4, TRACK_X1 - 22);
      S.trackX = S.snapCamera ? target : damp(S.trackX, target, S.phase === "finished" ? 2.2 : 3.4, dt);
      const tx = S.trackX;
      if (S.cameraMode === "free" && S.freePos) {
        pos.copy(S.freePos);
        look.copy(S.freeLook);
        rate = 8;
      } else if (S.phase === "finished" && S.winnerHorse && S.allStopped) {
        // giro d'onore: lenta panoramica intorno al vincitore fermo, solo dal lato siepe
        // (mai attraverso gli altri cavalli fermi nelle corsie vicine)
        const w = S.winnerHorse.root.position;
        const theta = -1.25 + 0.65 * Math.sin(t * 0.2);
        pos.set(w.x + Math.cos(theta) * 11, 3.4 + Math.sin(t * 0.3) * 0.3, w.z + Math.sin(theta) * 11);
        look.set(w.x, 1.3, w.z);
        rate = 1.6;
      } else if (S.cameraMode === "heli") {
        pos.set(tx - 11, 15.5, -19);
        look.set(tx + 6, 0.6, 1.2);
      } else if (S.cameraMode === "chase") {
        const lz = damp(S.camLook.z, leaderZ, 2.5, dt);
        pos.set(leaderX - 10.5, 3.9, lz - 4.2);
        look.set(leaderX + 7, 1.2, lz + 0.6);
        rate = 4.5;
      } else {
        pos.set(tx - 5.5, 5.9, -23.5);
        look.set(tx + 5, 1.5, 0.8);
      }
      if (S.phase === "finished") {
        pos.x += Math.sin(t * 0.3) * 0.8;
        pos.y += Math.sin(t * 0.22) * 0.25;
      }
    }

    if (S.camPos.lengthSq() === 0 || S.snapCamera) {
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
        // oltre il traguardo il cavallo rallenta gradualmente fino a fermarsi nella zona di decelerazione
        if (h.coolSpeed === null) h.coolSpeed = clamp(h.speed, 6, 24);
        h.coolSpeed = Math.max(0, h.coolSpeed - dt * 7);
        h.x += h.coolSpeed * dt;
      }
      // velocità stimata sul tempo reale trascorso (non su dt clampato), così un frame lungo non la gonfia
      const instSpeed = realDt > 0.001 ? clamp((h.x - h.prevX) / realDt, 0, 40) : h.speed;
      h.speed = damp(h.speed, instSpeed, 8, dt);
      h.prevX = h.x;
      animateHorse(h, dt, t);
      h.root.position.set(h.x, 0, laneZ(i, S.horses.length) + h.lateral);
      if (progress > leaderProgress) {
        leaderProgress = progress;
        leader = runner;
      }
      if (h.speed > 4 && S.dust) {
        const n = h.speed > 12 ? 3 : 2;
        for (let k = 0; k < n; k += 1) {
          const hind = k < 2;
          emitDust(h.x + (hind ? -0.72 : 0.6) + rand(-0.25, 0.25), 0.12, h.root.position.z + (k % 2 ? 0.22 : -0.22), h.speed);
        }
      }
    });
    if (S.dust) updateDust(dt);
    S.allStopped = S.horses.length > 0 && S.horses.every((h) => h.runner.finished && h.coolSpeed === 0);

    // telecamera & sole
    const { leaderX } = computeCamera(dt);
    updateSun(S.phase === "idle" || S.phase === "countdown" ? START_X + 4 : S.trackX + 4);

    // etichette: sfumano quando sono troppo vicine alla camera (inseguimento)
    S.horses.forEach((h) => {
      const d = S.camera.position.distanceTo(h.root.position);
      h.label.material.opacity = smoothstep(d, 3.5, 9);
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

    S.renderer.render(S.scene, S.camera);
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
      buildBoard();
      buildGrandstand();
      buildTrees();
      buildDust();
      S.dust.mat.uniforms.pixelRatio.value = renderer.getPixelRatio();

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
      if (S.dust) S.dust.life.fill(0);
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
