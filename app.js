// La pista 3D (race3d.js) è costruita per 8 corsie: l'intera classe sta nel registro e a ogni
// corsa vengono estratti a sorte al massimo 8 partenti tra gli alunni ancora in gioco.
const MIN_RUNNERS = 2;
const MAX_RUNNERS = 8;
const DEFAULT_RUNNERS = 8;
const MAX_NAME_LENGTH = 28;

const HORSE_COLORS = [
  { base: "#ef3838" },
  { base: "#3b82f6" },
  { base: "#56a646" },
  { base: "#f5b300" },
  { base: "#8a58dd" },
  { base: "#1aa6d1" },
  { base: "#ff7a45" },
  { base: "#13b58f" },
];

// Nomi dei cavalli che aspettano ai cancelletti finché l'estrazione non assegna gli alunni
const DEFAULT_NAMES = [
  "Fulmine",
  "Tempesta",
  "Zefiro",
  "Brio",
  "Saetta",
  "Pegaso",
  "Aurora",
  "Vortice",
];

const state = {
  runnersPerRace: DEFAULT_RUNNERS,
  roster: [],
  editingRoster: false,
  view: "waiting", // "waiting" (cavalli in attesa dell'estrazione) | "racing" | "finished"
  poolSize: 0,
  results: [],
  runners: [],
  raceFrame: null,
  raceTimeout: null,
  countdownTimeouts: [],
  countdownOverlay: null,
  noticeTimeout: null,
  raceStartTime: 0,
  raceDuration: 0,
  isRacing: false,
};

const refs = {
  countValue: document.querySelector("#participant-count"),
  decreaseCount: document.querySelector("#decrease-count"),
  increaseCount: document.querySelector("#increase-count"),
  rosterEdit: document.querySelector("#roster-edit"),
  rosterSummary: document.querySelector("#roster-summary"),
  rosterHint: document.querySelector("#roster-hint"),
  rosterEditor: document.querySelector("#roster-editor"),
  rosterInput: document.querySelector("#roster-input"),
  rosterSave: document.querySelector("#roster-save"),
  rosterCancel: document.querySelector("#roster-cancel"),
  rosterList: document.querySelector("#roster-list"),
  rosterNotice: document.querySelector("#roster-notice"),
  resetRound: document.querySelector("#reset-round"),
  startButton: document.querySelector("#start-race"),
  startHint: document.querySelector("#start-hint"),
  trackScenery: document.querySelector("#race-stage"),
  finishFlash: document.querySelector("#finish-flash"),
  raceTicker: document.querySelector("#race-ticker"),
  cameraButtons: Array.from(document.querySelectorAll(".camera-button")),
  resultsTitle: document.querySelector("#results-title"),
  resultsGrid: document.querySelector("#results-grid"),
  resultsMeta: document.querySelector("#results-meta"),
  interrogationPopover: document.querySelector("#interrogation-popover"),
  interrogationMessage: document.querySelector("#interrogation-message"),
  closeInterrogation: document.querySelector("#close-interrogation"),
  raceLive: document.querySelector("#race-live"),
  rosterRowTemplate: document.querySelector("#roster-row-template"),
  resultTemplate: document.querySelector("#result-template"),
};

const STORAGE_KEY_INTERROGATI = "corsa-cavalli:interrogati";
const STORAGE_KEY_CAMERA = "corsa-cavalli:camera";
const STORAGE_KEY_CLASSE = "corsa-cavalli:classe";
const STORAGE_KEY_ASSENTI = "corsa-cavalli:assenti";
const STORAGE_KEY_CAVALLI = "corsa-cavalli:cavalli-in-pista";

const race3d = window.Race3D || null;

// Percorso: tre ostacoli da saltare (frazione di pista) e punto di atterraggio dopo ciascuno
const COURSE = (race3d && race3d.course) || { obstacles: [0.3, 0.54, 0.78], landing: 3 / 130 };

/*
 * Imprevisti dopo un salto: si atterra in una pozzanghera di fango e lì il cavallo può rallentare,
 * scivolare o cadere. A ogni ostacolo le probabilità sono identiche per tutti i cavalli, quindi
 * l'ordine d'arrivo resta un sorteggio alla pari: ogni partente ha la stessa probabilità di
 * arrivare ultimo. (Il fango è solo scena: lo disegna race3d.js e non cambia i tempi.)
 */
const INCIDENT_CHANCE = { slow: 0.05, slip: 0.03, fall: 0.015 };
// Forma degli imprevisti leggeri: quanta velocità si perde (depth) e in quanti secondi il cavallo
// cala, resta al minimo e recupera. I tempi sono lunghi perché un cavallo lanciato ha inerzia:
// non frena né riparte di colpo (nel rallentamento la frenata resta intorno ai 4-5 m/s²,
// nella scivolata, più improvvisa, intorno ai 10).
const INCIDENT_SHAPES = {
  slow: { depth: 0.26, attack: 1.5, hold: 0.2, release: 2.0 },
  slip: { depth: 0.36, attack: 1.0, hold: 0.25, release: 2.2 },
};
const INCIDENT_VERBS = { slow: "rallenta nel fango", slip: "scivola nel fango", fall: "cade nel fango" };
const INCIDENT_NOTES = { slow: "Rallentamento nel fango", slip: "Scivolata nel fango", fall: "Caduta nel fango" };
const MIN_FINISH_GAP = 0.12; // secondi tra due arrivi consecutivi, perché l'ordine si legga a occhio
const MAX_PROFILE_SAMPLES = 120 * 40;

function normalizeName(name) {
  return (name ?? "").trim().toLowerCase();
}

function readStored(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

function writeStored(key, value) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
}

function readStringList(value) {
  return Array.isArray(value) ? value.filter((item) => typeof item === "string") : [];
}

// ─── Interrogati: restano esclusi dal sorteggio finché non si ricomincia il giro ───

function getInterrogati() {
  return readStringList(readStored(STORAGE_KEY_INTERROGATI, []));
}

function setInterrogato(name, called) {
  const key = normalizeName(name);
  if (!key) return;
  const list = getInterrogati().filter((item) => item !== key);
  if (called) list.push(key);
  writeStored(STORAGE_KEY_INTERROGATI, list);
}

function clearInterrogati() {
  try {
    localStorage.removeItem(STORAGE_KEY_INTERROGATI);
  } catch {}
}

// ─── Assenti: valgono solo per la data in cui vengono segnati ───

function todayKey() {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, "0");
  const day = String(now.getDate()).padStart(2, "0");
  return `${now.getFullYear()}-${month}-${day}`;
}

function getAssenti() {
  const stored = readStored(STORAGE_KEY_ASSENTI, null);
  if (!stored || stored.date !== todayKey()) return [];
  return readStringList(stored.names);
}

function setAssente(name, absent) {
  const key = normalizeName(name);
  if (!key) return;
  const list = getAssenti().filter((item) => item !== key);
  if (absent) list.push(key);
  writeStored(STORAGE_KEY_ASSENTI, { date: todayKey(), names: list });
}

function getStatusSets() {
  return { called: new Set(getInterrogati()), absent: new Set(getAssenti()) };
}

// ─── Registro di classe ───

function loadRoster() {
  return readStringList(readStored(STORAGE_KEY_CLASSE, []))
    .map((name) => name.trim())
    .filter(Boolean);
}

function loadRunnersPerRace() {
  const value = Number(readStored(STORAGE_KEY_CAVALLI, DEFAULT_RUNNERS));
  return Number.isFinite(value) ? clamp(Math.round(value), MIN_RUNNERS, MAX_RUNNERS) : DEFAULT_RUNNERS;
}

function toTitleCase(name) {
  return name
    .toLowerCase()
    .replace(/(^|[\s'’-])(\p{L})/gu, (match, separator, letter) => separator + letter.toUpperCase());
}

const ACCENTED_VOWELS = { a: "à", e: "è", i: "ì", o: "ò", u: "ù" };

// Nei registri in maiuscolo le vocali accentate finali sono scritte con l'apostrofo: NICOLO' → Nicolò
function restoreFinalAccents(name) {
  return name.replace(/(\p{L})([aeiou])['’](?=\s|$)/giu, (match, before, vowel) => {
    const accented = ACCENTED_VOWELS[vowel.toLowerCase()];
    return before + (vowel === vowel.toUpperCase() ? accented.toUpperCase() : accented);
  });
}

function cleanName(raw) {
  let name = raw
    .replace(/\t+/g, " ")
    .replace(/^\s*(?:\d+\s*[.):-]\s*|\d+\s+|[-•*·]\s+)/, "")
    .replace(/\s+/g, " ")
    .trim();
  // gli elenchi copiati dal registro elettronico sono spesso tutti in maiuscolo
  if (name === name.toUpperCase() || name === name.toLowerCase()) {
    name = restoreFinalAccents(toTitleCase(name));
  }
  return name;
}

// Riga che contiene solo una data, come la data di nascita sotto il nome nelle presenze di ClasseViva
const DATE_ONLY_LINE = /^\s*\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2})\s*$/;

/*
 * Testo copiato da una pagina del registro (es. le presenze di ClasseViva): per ogni alunno il
 * nome sta sulla riga subito sopra la data di nascita, seguita da sigle, stato del giorno e appunti.
 * Si tengono solo il nome e l'eventuale stato «assente»: date, sigle e appunti vengono scartati.
 */
function extractRegisterEntries(lines) {
  const dateIndexes = [];
  lines.forEach((line, index) => {
    if (DATE_ONLY_LINE.test(line)) dateIndexes.push(index);
  });
  if (dateIndexes.length < 2) return null;

  return dateIndexes
    .map((dateIndex, position) => {
      let nameIndex = dateIndex - 1;
      while (nameIndex >= 0 && !lines[nameIndex].trim()) nameIndex -= 1;
      const details = lines.slice(dateIndex + 1, dateIndexes[position + 1] ?? lines.length);
      return {
        name: nameIndex >= 0 ? lines[nameIndex] : "",
        absent: details.some((line) => line.trim().toLowerCase() === "assente"),
      };
    })
    .filter((entry) => /\p{L}.*\p{L}/u.test(entry.name) && !/\d/.test(entry.name));
}

function parseRoster(text) {
  const registerEntries = extractRegisterEntries(text.split(/\r?\n/));
  // altrimenti un nome per riga; se è tutto su una riga si accettano anche virgole e punti e virgola
  const entries =
    registerEntries ??
    (/\n/.test(text) ? text.split(/\r?\n|;/) : text.split(/[;,]/)).map((chunk) => ({ name: chunk, absent: false }));
  const seen = new Set();
  const names = [];
  const absentNames = [];
  let duplicates = 0;
  let shortened = 0;

  entries.forEach((entry) => {
    let name = cleanName(entry.name);
    if (!name) return;
    if (name.length > MAX_NAME_LENGTH) {
      name = name.slice(0, MAX_NAME_LENGTH).trim();
      shortened += 1;
    }
    const key = normalizeName(name);
    if (seen.has(key)) {
      duplicates += 1;
      return;
    }
    seen.add(key);
    names.push(name);
    if (entry.absent) absentNames.push(name);
  });

  return { names, absentNames, duplicates, shortened, fromRegister: Boolean(registerEntries) };
}

function getEligibleNames() {
  const { called, absent } = getStatusSets();
  return state.roster.filter((name) => {
    const key = normalizeName(name);
    return !called.has(key) && !absent.has(key);
  });
}

function isEditingRoster() {
  return state.editingRoster || state.roster.length === 0;
}

function getCameraMode() {
  try {
    const mode = localStorage.getItem(STORAGE_KEY_CAMERA);
    return ["tv", "heli", "chase"].includes(mode) ? mode : "tv";
  } catch {
    return "tv";
  }
}

function setCameraMode(mode) {
  try {
    localStorage.setItem(STORAGE_KEY_CAMERA, mode);
  } catch {}
  if (race3d) race3d.setCameraMode(mode);
  refs.cameraButtons.forEach((button) => {
    button.classList.toggle("is-active", button.dataset.camera === mode);
    button.setAttribute("aria-pressed", String(button.dataset.camera === mode));
  });
}

const podiumIcons = ["1°", "2°", "3°"];
const cupColors = ["#d8a516", "#9aa6b8", "#b86d32"];

const clamp = (value, min, max) => Math.min(Math.max(value, min), max);
const randomBetween = (min, max) => min + Math.random() * (max - min);

function smoothStep(start, end, value) {
  const normalized = clamp((value - start) / (end - start), 0, 1);
  return normalized * normalized * (3 - 2 * normalized);
}

// Campana a coseno rialzato: 1 al centro, 0 oltre ±width
function bump(value, center, width) {
  const distance = Math.abs(value - center);
  if (distance >= width) return 0;
  return 0.5 * (1 + Math.cos((Math.PI * distance) / width));
}

// Stile tattico: chi vince tende a venire da dietro, chi perde tende a partire forte e calare.
function pickRaceStyle(normalizedRank) {
  const roll = Math.random();
  if (normalizedRank < 0.34) return roll < 0.5 ? "closer" : roll < 0.8 ? "stalker" : "front";
  if (normalizedRank < 0.67) return roll < 0.45 ? "stalker" : roll < 0.75 ? "front" : "closer";
  return roll < 0.55 ? "front" : roll < 0.85 ? "stalker" : "closer";
}

// Inviluppo attacco–tenuta–rilascio tra 0 e 1
function pulse(time, attack, hold, release) {
  if (time <= 0) return 0;
  if (time < attack) return smoothStep(0, attack, time);
  if (time < attack + hold) return 1;
  return 1 - smoothStep(attack + hold, attack + hold + release, time);
}

// Sorteggia gli imprevisti di un cavallo, ostacolo per ostacolo (al massimo una caduta a testa)
function drawIncidents() {
  const incidents = [];
  let fallen = false;
  COURSE.obstacles.forEach((position, obstacle) => {
    const roll = Math.random();
    let type = null;
    if (roll < INCIDENT_CHANCE.fall) type = fallen ? "slip" : "fall";
    else if (roll < INCIDENT_CHANCE.fall + INCIDENT_CHANCE.slip) type = "slip";
    else if (roll < INCIDENT_CHANCE.fall + INCIDENT_CHANCE.slip + INCIDENT_CHANCE.slow) type = "slow";
    if (!type) return;
    fallen = fallen || type === "fall";

    const incident = {
      type,
      obstacle,
      position: position + COURSE.landing, // comincia all'atterraggio
      landTime: Infinity, // istante dell'atterraggio, noto solo dopo aver simulato la corsa
      side: Math.random() < 0.5 ? -1 : 1,
      announced: false,
    };
    if (type === "fall") {
      // va giù e scivola per inerzia fino a fermarsi, resta a terra, si rialza e riparte da fermo
      Object.assign(incident, { down: 0.45, slide: 1.0, still: randomBetween(0.5, 0.8), rise: 0.8, restart: 3.2 });
      incident.duration = incident.slide + incident.still + incident.rise * 0.6 + incident.restart;
    } else {
      Object.assign(incident, INCIDENT_SHAPES[type]);
      incident.duration = incident.attack + incident.hold + incident.release;
    }
    incidents.push(incident);
  });
  return incidents;
}

// Quanto l'imprevisto si vede nella posa del cavallo: 0 = niente, 1 = al culmine
// (time = secondi dall'atterraggio). La scivolata è improvvisa; nella caduta il cavallo
// resta a terra per tutta la scivolata e la sosta.
function incidentLevel(incident, time) {
  if (incident.type === "fall") {
    return pulse(time, incident.down, incident.slide - incident.down + incident.still, incident.rise);
  }
  if (incident.type === "slip") return pulse(time, 0.18, 0.5, 0.9);
  return pulse(time, 0.6, 0.7, 1.4);
}

// Quanta andatura resta al cavallo: 1 = piena velocità, 0 = fermo
function incidentSpeedFactor(incident, time) {
  if (time <= 0) return 1;
  if (incident.type === "fall") {
    // perde velocità strisciando a terra; riparte, come dai cancelletti, quando ha quasi finito di rialzarsi
    if (time < incident.slide) return (1 - time / incident.slide) ** 1.6;
    const stopped = incident.slide + incident.still + incident.rise * 0.6;
    if (time < stopped) return 0;
    const s = (time - stopped) / incident.restart;
    return s >= 1 ? 1 : 1 - (1 - s) ** 1.7;
  }
  return 1 - incident.depth * pulse(time, incident.attack, incident.hold, incident.release);
}

/*
 * Profilo di velocità realistico: reazione al cancello, accelerazione progressiva fino
 * all'andatura di crociera, variazioni di ritmo lente e continue, una mossa tattica,
 * finale in progressione o in calo. La curva è normalizzata così che, senza imprevisti, il
 * cavallo tagli il traguardo esattamente a finishTime. Poi la corsa viene simulata passo
 * passo: quando il cavallo atterra dopo un ostacolo su cui ha un imprevisto, la sua velocità
 * cala (o si azzera, se cade) e il tempo finale si allunga di conseguenza.
 */
function createRaceProfile(rankIndex, totalRunners, finishTime, incidents = []) {
  const normalizedRank = totalRunners > 1 ? rankIndex / (totalRunners - 1) : 0;
  const style = pickRaceStyle(normalizedRank);
  const launchDelay = randomBetween(0.06, 0.3) + normalizedRank * randomBetween(0, 0.1);
  // uscita dai cancelletti: spinta forte nei primi balzi, poi sempre meno, fino all'andatura di
  // crociera dopo circa 3,5 s (0 → 45 km/h nei primi due secondi, come un purosangue vero)
  const accelTime = randomBetween(3.3, 3.9);
  const waves = [
    { amp: randomBetween(0.02, 0.04), period: randomBetween(2.8, 4.6), phase: Math.random() * Math.PI * 2 },
    { amp: randomBetween(0.008, 0.02), period: randomBetween(1.4, 2.2), phase: Math.random() * Math.PI * 2 },
  ];

  let early = 0;
  let mid = 0;
  let late = 0;
  if (style === "front") {
    early = randomBetween(0.05, 0.1);
    late = -randomBetween(0.04, 0.09);
  } else if (style === "stalker") {
    early = randomBetween(-0.02, 0.01);
    mid = randomBetween(0.04, 0.08);
    late = randomBetween(-0.02, 0.03);
  } else {
    early = -randomBetween(0.04, 0.08);
    late = randomBetween(0.08, 0.14);
  }
  const midAt = randomBetween(0.5, 0.7);
  const midWidth = randomBetween(0.12, 0.2);

  const step = 1 / 120;
  const speedAt = (t) => {
    const u = t / finishTime;
    let speed = 0;
    if (t >= launchDelay) {
      const s = clamp((t - launchDelay) / accelTime, 0, 1);
      speed = 1 - (1 - s) ** 1.6;
    }
    let modifier = 1;
    modifier += early * (1 - smoothStep(0.25, 0.55, u));
    modifier += mid * bump(u, midAt, midWidth);
    modifier += late * smoothStep(0.6, 0.9, u);
    waves.forEach((wave) => {
      modifier += wave.amp * Math.sin((Math.PI * 2 * t) / wave.period + wave.phase);
    });
    return speed * Math.max(0.6, modifier);
  };

  // scala: la distanza percorsa in finishTime senza imprevisti vale l'intera pista
  const fullSteps = Math.floor(finishTime / step);
  let cleanDistance = 0;
  let previous = speedAt(0);
  for (let i = 1; i <= fullSteps; i += 1) {
    const current = speedAt(i * step);
    cleanDistance += 0.5 * (previous + current) * step;
    previous = current;
  }
  cleanDistance += 0.5 * (previous + speedAt(finishTime)) * (finishTime - fullSteps * step);
  const scale = cleanDistance > 0 ? 1 / cleanDistance : 1;

  // simulazione con gli imprevisti: tabella della distanza percorsa a ogni passo
  const table = [0];
  let distance = 0;
  let duration = MAX_PROFILE_SAMPLES * step;
  previous = speedAt(0) * scale;
  for (let i = 1; i < MAX_PROFILE_SAMPLES; i += 1) {
    const t = i * step;
    let factor = 1;
    incidents.forEach((incident) => {
      if (t >= incident.landTime) factor *= incidentSpeedFactor(incident, t - incident.landTime);
    });
    const current = speedAt(t) * scale * factor;
    const before = distance;
    distance += 0.5 * (previous + current) * step;
    previous = current;
    incidents.forEach((incident) => {
      if (incident.landTime === Infinity && distance >= incident.position) incident.landTime = t;
    });
    if (distance >= 1) {
      duration = t - step * ((distance - 1) / Math.max(distance - before, 1e-9));
      break;
    }
    table.push(distance);
  }
  table.push(1);

  // stretch > 1 allunga l'intera corsa per distanziare due arrivi troppo vicini
  return { table: Float32Array.from(table), step, duration, stretch: 1, style, launchDelay };
}

function getRunnerProgress(runner, elapsedMs) {
  const profile = runner.profile;
  if (!profile) return 0;
  const t = elapsedMs / 1000 / profile.stretch;
  if (t >= profile.duration) return 1;
  const position = Math.max(t, 0) / profile.step;
  const index = Math.min(Math.floor(position), profile.table.length - 2);
  const fraction = position - index;
  const a = profile.table[index];
  const b = profile.table[index + 1];
  return clamp(a + (b - a) * fraction, 0, 1);
}

function createRunners(names) {
  return names.map((name, index) => ({
    id: index + 1,
    index,
    name,
    color: HORSE_COLORS[index % HORSE_COLORS.length],
    progress: 0,
    targetDuration: 0,
    profile: null,
    strideScale: 1,
    wobble: Math.random() * Math.PI * 2,
    finished: false,
    finishMs: 0,
    incidents: [], // imprevisti sorteggiati per la corsa
    incident: null, // imprevisto in corso, letto ogni fotogramma dalla scena 3D
  }));
}

function buildRaceView(names) {
  state.runners = createRunners(names);
  if (race3d) race3d.setRunners(state.runners);
}

function getWaitingCount() {
  const eligible = getEligibleNames().length;
  return eligible > 0 ? Math.min(state.runnersPerRace, eligible) : state.runnersPerRace;
}

// Cavalli in attesa ai cancelletti: gli alunni vengono assegnati solo quando parte la corsa
function showWaiting() {
  cancelRaceFrame();
  hideInterrogationPopover();
  state.view = "waiting";
  state.isRacing = false;
  state.results = [];
  clearTicker();
  buildRaceView(DEFAULT_NAMES.slice(0, getWaitingCount()));
  if (race3d) race3d.setPhase("idle");
  refs.raceLive.textContent = "Cavalli ai cancelletti: i partenti vengono estratti all'avvio";
  refreshRoster();
  renderResults();
}

function setRunnersPerRace(nextCount) {
  if (state.isRacing) return;
  const value = clamp(nextCount, MIN_RUNNERS, MAX_RUNNERS);
  if (value === state.runnersPerRace) return;
  state.runnersPerRace = value;
  writeStored(STORAGE_KEY_CAVALLI, value);
  showWaiting();
  renderControls();
}

function getShuffledOrder(items) {
  const list = [...items];
  for (let i = list.length - 1; i > 0; i -= 1) {
    const j = Math.floor(Math.random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/*
 * Decide la corsa dei cavalli ai cancelletti e restituisce la durata in millisecondi.
 * Ogni cavallo riceve un tempo di base da un sorteggio (ordine casuale uniforme) e i propri
 * imprevisti, sorteggiati con le stesse probabilità per tutti: l'ordine d'arrivo è quello dei
 * tempi che ne risultano. Poiché nessun cavallo è trattato diversamente dagli altri, ognuno ha
 * la stessa probabilità di arrivare ultimo.
 */
function planRace() {
  const total = state.runners.length;
  const order = getShuffledOrder(state.runners.map((runner) => runner.id));
  // ~9 s per il vincitore: partenza da fermo e poi circa 17-18 m/s (63 km/h) sui 130 m,
  // la velocità reale di un purosangue; senza imprevisti il gruppo arriva entro 0.7-1.3 s
  // a seconda del numero di partecipanti
  const firstFinish = 8.8 + Math.random() * 0.6;
  const rankSpacing = (0.5 + 0.1 * total) / Math.max(total - 1, 1);

  state.runners.forEach((runner) => {
    const rankIndex = order.indexOf(runner.id);
    const baseTime = firstFinish + rankIndex * rankSpacing + Math.random() * rankSpacing * 0.35;
    runner.incidents = drawIncidents();
    runner.incident = null;
    runner.profile = createRaceProfile(rankIndex, total, baseTime, runner.incidents);
    runner.strideScale = randomBetween(0.93, 1.07);
  });

  // Due arrivi troppo vicini vengono distanziati senza cambiare l'ordine: chi segue corre
  // l'intera gara appena più lenta (pochi centesimi), così a occhio si vede chi è davanti
  let previous = -Infinity;
  [...state.runners]
    .sort((a, b) => a.profile.duration - b.profile.duration)
    .forEach((runner) => {
      const time = Math.max(runner.profile.duration, previous + MIN_FINISH_GAP);
      runner.profile.stretch = time / runner.profile.duration;
      runner.targetDuration = time * 1000;
      previous = time;
    });

  return Math.max(...state.runners.map((runner) => runner.targetDuration));
}

function prepareRace() {
  if (state.isRacing || isEditingRoster()) return;
  const eligible = getEligibleNames();
  if (!eligible.length) {
    renderControls();
    return;
  }

  cancelRaceFrame();
  hideInterrogationPopover();
  clearTicker();

  // Estrazione dei partenti: sottoinsieme casuale uniforme degli alunni in gioco.
  // Con N in gioco e k cavalli: k/N di partire × 1/k di arrivare ultimi = 1/N per ciascuno.
  const lineup = getShuffledOrder(eligible).slice(0, state.runnersPerRace);
  state.poolSize = eligible.length;
  state.results = [];
  buildRaceView(lineup);

  state.raceDuration = planRace() + 260;
  state.isRacing = true;
  state.view = "racing";
  refs.trackScenery.classList.add("is-racing");
  refs.raceLive.textContent = `Corsa in corso: ${lineup.join(", ")}`;

  refreshRoster();
  renderControls();
  renderResults();
  if (race3d) race3d.setPhase("countdown");
  startCountdownThenRace();
}

function startCountdownThenRace() {
  if (!refs.trackScenery) return;

  const overlay = document.createElement("div");
  overlay.className = "countdown-overlay";
  refs.trackScenery.append(overlay);
  state.countdownOverlay = overlay;

  const steps = ["3", "2", "1", "VIA!"];
  let stepIndex = 0;

  function showStep() {
    const digit = document.createElement("span");
    digit.className = "countdown-digit";
    digit.textContent = steps[stepIndex];
    overlay.innerHTML = "";
    overlay.append(digit);
    stepIndex += 1;

    if (stepIndex < steps.length) {
      state.countdownTimeouts.push(window.setTimeout(showStep, 1000));
    } else {
      state.raceStartTime = performance.now();
      state.raceTimeout = window.setTimeout(finishRaceFromTimeout, state.raceDuration + 1200);
      if (race3d) {
        race3d.openGates();
        race3d.setPhase("racing");
      }
      state.countdownTimeouts.push(window.setTimeout(() => {
        overlay.classList.add("is-fading");
        overlay.addEventListener("animationend", () => overlay.remove(), { once: true });
        state.countdownOverlay = null;
      }, 700));
      state.countdownTimeouts.push(window.setTimeout(runRaceFrame, 50));
    }
  }

  showStep();
}

function triggerFinishFlash() {
  if (race3d) race3d.flashFinish();
  if (!refs.finishFlash) return;
  refs.finishFlash.classList.remove("is-flashing");
  void refs.finishFlash.offsetWidth;
  refs.finishFlash.classList.add("is-flashing");
  refs.finishFlash.addEventListener("animationend", () => {
    refs.finishFlash.classList.remove("is-flashing");
  }, { once: true });
}

// Imprevisto in corso per un cavallo all'istante dato (tempo del suo profilo, in secondi)
function updateIncident(runner, time) {
  runner.incident = null;
  for (let i = runner.incidents.length - 1; i >= 0; i -= 1) {
    const incident = runner.incidents[i];
    const since = time - incident.landTime;
    if (since < 0) continue;
    if (!incident.announced) {
      incident.announced = true;
      announceIncident(runner, incident);
    }
    if (!runner.incident && since < incident.duration) {
      runner.incident = {
        type: incident.type,
        level: incidentLevel(incident, since),
        time: since,
        side: incident.side,
        rising: incident.type === "fall" && since > incident.slide + incident.still,
      };
    }
  }
}

// Porta tutti i cavalli all'istante dato dal via (in millisecondi) e conta quelli arrivati
function advanceRunners(elapsed) {
  let finishedCount = 0;

  state.runners.forEach((runner) => {
    if (!runner.finished && elapsed >= runner.targetDuration) {
      runner.finished = true;
      // il tempo ufficiale è quello previsto: due arrivi nello stesso fotogramma non si confondono
      runner.finishMs = runner.targetDuration;
      runner.progress = 1;
      runner.incident = null;
      triggerFinishFlash();
    }

    if (runner.finished) {
      finishedCount += 1;
      return;
    }

    runner.progress = Math.max(runner.progress, getRunnerProgress(runner, elapsed));
    updateIncident(runner, elapsed / 1000 / runner.profile.stretch);
  });

  return finishedCount;
}

function runRaceFrame() {
  const elapsed = performance.now() - state.raceStartTime;

  if (advanceRunners(elapsed) === state.runners.length) {
    completeRace();
    return;
  }

  state.raceFrame = requestAnimationFrame(runRaceFrame);
}

function announceIncident(runner, incident) {
  const text = `${runner.name} ${INCIDENT_VERBS[incident.type]} dopo il ${incident.obstacle + 1}° ostacolo`;
  refs.raceLive.textContent = text;
  showTicker(runner, incident.type === "slow" ? text : `${text}!`, incident.type);
}

// Avvisi in sovrimpressione sulla pista: al massimo tre, spariscono da soli
function showTicker(runner, text, type) {
  if (!refs.raceTicker) return;
  const item = document.createElement("div");
  item.className = `ticker-item is-${type}`;
  const badge = document.createElement("span");
  badge.className = "ticker-badge";
  badge.textContent = String(runner.id);
  badge.style.background = runner.color.base;
  const label = document.createElement("span");
  label.textContent = text;
  item.append(badge, label);
  refs.raceTicker.append(item);
  while (refs.raceTicker.children.length > 3) {
    refs.raceTicker.firstElementChild.remove();
  }
  window.setTimeout(() => item.remove(), 3400);
}

function clearTicker() {
  if (refs.raceTicker) refs.raceTicker.innerHTML = "";
}

function completeRace() {
  cancelRaceFrame();
  state.isRacing = false;
  state.view = "finished";
  refs.trackScenery.classList.remove("is-racing");

  const results = [...state.runners].sort((a, b) => a.finishMs - b.finishMs);
  state.results = results;

  const winner = results[0];
  const lastRunner = results[results.length - 1];

  if (race3d) race3d.setPhase("finished", { winner });

  setInterrogato(lastRunner.name, true);
  refs.raceLive.textContent = `${winner.name} vince la corsa. Tocca a ${lastRunner.name}.`;
  showInterrogationPopover(lastRunner);

  refreshRoster();
  renderControls();
  renderResults();
}

function finishRaceFromTimeout() {
  if (!state.isRacing) {
    return;
  }

  state.runners.forEach((runner) => {
    if (!runner.finished) {
      runner.finished = true;
      runner.finishMs = runner.targetDuration;
      runner.progress = 1;
      runner.incident = null;
    }
  });

  completeRace();
}

function describeLineup(count, pool) {
  if (count === 1) return "In pista l'ultimo alunno ancora in gioco";
  if (count === pool) return `In pista tutti i ${pool} alunni ancora in gioco`;
  return `${count} estratti a sorte tra ${pool} alunni in gioco`;
}

function describeFinish(count) {
  return count === 1 ? "Ultimo alunno in gioco" : `Ordine d'arrivo casuale su ${count} partenti`;
}

// Imprevisti capitati a un cavallo durante la corsa, per la classifica
function describeIncidents(runner) {
  return runner.incidents
    .filter((incident) => Number.isFinite(incident.landTime))
    .map((incident) => `${INCIDENT_NOTES[incident.type]} al ${incident.obstacle + 1}° ostacolo`);
}

function renderResults() {
  refs.resultsGrid.innerHTML = "";

  if (state.view === "waiting") {
    refs.resultsTitle.textContent = "Classifica";
    refs.resultsMeta.textContent = "Nessuna corsa avviata";
    const empty = document.createElement("p");
    empty.className = "results-empty";
    empty.textContent = state.roster.length
      ? "I partenti vengono estratti a sorte tra gli alunni in gioco quando avvii la corsa."
      : "Inserisci l'elenco della classe nel pannello a sinistra per iniziare.";
    refs.resultsGrid.append(empty);
    return;
  }

  const finished = state.view === "finished";
  const source = finished ? state.results : state.runners;
  const total = source.length;
  refs.resultsTitle.textContent = finished ? "Classifica" : "Partenti";
  refs.resultsMeta.textContent = finished ? describeFinish(total) : describeLineup(total, state.poolSize);

  source.forEach((runner, index) => {
    const fragment = refs.resultTemplate.content.cloneNode(true);
    const card = fragment.querySelector(".result-card");
    const cup = fragment.querySelector(".result-cup");
    const rank = fragment.querySelector(".result-rank");
    const tag = fragment.querySelector(".result-tag");
    const badge = fragment.querySelector(".result-badge");
    const name = fragment.querySelector(".result-name");
    const placement = index + 1;

    if (!finished) {
      // partenti: la posizione d'arrivo è ancora un mistero
      card.classList.add("is-lineup");
      rank.textContent = "?";
    } else if (placement === total) {
      card.dataset.rank = String(placement);
      card.classList.add("is-called");
      rank.textContent = `${placement}°`;
      tag.hidden = false;
    } else {
      card.dataset.rank = String(placement);
      rank.textContent = placement <= 3 ? podiumIcons[index] : `${placement}°`;
      if (placement <= 3) {
        card.classList.add("is-podium", "has-cup");
        cup.style.setProperty("--cup-color", cupColors[index]);
      }
    }

    badge.textContent = String(runner.id);
    badge.style.background = runner.color.base;
    name.textContent = runner.name;

    const notes = finished ? describeIncidents(runner) : [];
    if (notes.length) {
      const note = fragment.querySelector(".result-note");
      note.textContent = notes.join(" · ");
      note.hidden = false;
    }

    refs.resultsGrid.append(card);
  });
}

function showInterrogationPopover(runner) {
  if (!runner) {
    return;
  }

  refs.interrogationMessage.textContent = `${runner.name} sei interrogato!`;
  refs.interrogationPopover.style.setProperty("--loser-color", runner.color.base);
  refs.interrogationPopover.classList.remove("is-shaking");
  void refs.interrogationPopover.offsetWidth;
  refs.interrogationPopover.classList.add("is-shaking");
  refs.interrogationPopover.addEventListener("animationend", () => {
    refs.interrogationPopover.classList.remove("is-shaking");
  }, { once: true });
  refs.interrogationPopover.hidden = false;
}

function hideInterrogationPopover() {
  refs.interrogationPopover.hidden = true;
  refs.interrogationMessage.textContent = "";
}

function cancelRaceFrame() {
  if (state.raceFrame) {
    cancelAnimationFrame(state.raceFrame);
    state.raceFrame = null;
  }

  if (state.raceTimeout) {
    clearTimeout(state.raceTimeout);
    state.raceTimeout = null;
  }

  state.countdownTimeouts.forEach((id) => clearTimeout(id));
  state.countdownTimeouts = [];

  if (state.countdownOverlay) {
    state.countdownOverlay.remove();
    state.countdownOverlay = null;
  }

  refs.trackScenery.classList.remove("is-racing");
}

// ─── Pannello classe ───

function buildRosterRows() {
  refs.rosterList.innerHTML = "";

  state.roster.forEach((name) => {
    const fragment = refs.rosterRowTemplate.content.cloneNode(true);
    const row = fragment.querySelector(".roster-row");
    const label = fragment.querySelector(".roster-name");
    const check = fragment.querySelector(".roster-check");
    const absentButton = fragment.querySelector(".roster-absent");

    row.dataset.key = normalizeName(name);
    label.textContent = name;
    label.title = name;
    check.setAttribute("aria-label", `Interrogazione fatta: ${name}`);
    absentButton.setAttribute("aria-label", `Assente oggi: ${name}`);

    check.addEventListener("change", () => {
      setInterrogato(name, check.checked);
      handleEligibilityChange();
    });
    absentButton.addEventListener("click", () => {
      setAssente(name, absentButton.getAttribute("aria-pressed") !== "true");
      handleEligibilityChange();
    });

    refs.rosterList.append(fragment);
  });

  refreshRoster();
}

// Aggiorna gli stati delle righe senza ricostruirle (si conservano scroll e focus)
function refreshRoster() {
  const { called, absent } = getStatusSets();
  const inRace = new Map();
  if (state.view !== "waiting") {
    state.runners.forEach((runner) => inRace.set(normalizeName(runner.name), runner));
  }

  refs.rosterList.querySelectorAll(".roster-row").forEach((row) => {
    const key = row.dataset.key;
    const isCalled = called.has(key);
    const isAbsent = absent.has(key);
    const runner = inRace.get(key);
    const check = row.querySelector(".roster-check");
    const absentButton = row.querySelector(".roster-absent");
    const lane = row.querySelector(".roster-lane");

    row.classList.toggle("is-called", isCalled);
    row.classList.toggle("is-absent", isAbsent);
    check.checked = isCalled;
    check.disabled = state.isRacing;
    absentButton.setAttribute("aria-pressed", String(isAbsent));
    absentButton.disabled = state.isRacing;

    lane.hidden = !runner;
    if (runner) {
      lane.textContent = String(runner.id);
      lane.style.background = runner.color.base;
      lane.title = `In pista nella corsia ${runner.id}`;
    }
  });
}

function getStartHint({ total, editing, allCalled, eligible }) {
  if (total === 0) return "Inserisci l'elenco della classe per iniziare.";
  if (editing) return "Salva l'elenco per tornare alla corsa.";
  if (allCalled) return "Tutta la classe è stata interrogata: ricomincia il giro.";
  if (eligible.length === 0) return "Gli alunni ancora da interrogare sono tutti assenti oggi.";
  if (eligible.length === 1) return `Resta in gioco solo ${eligible[0]}.`;
  return `${eligible.length} alunni in gioco: ognuno ha 1 possibilità su ${eligible.length}.`;
}

function renderControls() {
  const { called, absent } = getStatusSets();
  const total = state.roster.length;
  const editing = isEditingRoster();
  const eligible = [];
  let calledCount = 0;
  let absentCount = 0;

  state.roster.forEach((name) => {
    const key = normalizeName(name);
    const isCalled = called.has(key);
    const isAbsent = absent.has(key);
    if (isCalled) calledCount += 1;
    if (isAbsent) absentCount += 1;
    if (!isCalled && !isAbsent) eligible.push(name);
  });
  const allCalled = total > 0 && calledCount === total;

  refs.countValue.textContent = String(state.runnersPerRace);
  refs.decreaseCount.disabled = state.isRacing || state.runnersPerRace <= MIN_RUNNERS;
  refs.increaseCount.disabled = state.isRacing || state.runnersPerRace >= MAX_RUNNERS;

  refs.rosterEditor.hidden = !editing;
  refs.rosterList.hidden = editing;
  refs.rosterEdit.hidden = editing;
  refs.rosterEdit.disabled = state.isRacing;
  refs.rosterCancel.hidden = total === 0;
  refs.rosterSummary.hidden = editing;
  refs.rosterHint.hidden = editing;
  refs.rosterSummary.textContent = `In gioco ${eligible.length} su ${total} · Interrogati ${calledCount} · Assenti ${absentCount}`;

  refs.resetRound.hidden = editing || calledCount === 0;
  refs.resetRound.disabled = state.isRacing;
  refs.resetRound.classList.toggle("is-highlighted", allCalled);

  refs.startButton.disabled = state.isRacing || editing || eligible.length === 0;
  refs.startHint.textContent = getStartHint({ total, editing, allCalled, eligible });
}

function handleEligibilityChange() {
  refreshRoster();
  renderControls();
  // in attesa, il numero di cavalli ai cancelletti segue quello della prossima corsa
  if (state.view === "waiting" && getWaitingCount() !== state.runners.length) {
    showWaiting();
  }
}

function showRosterNotice(text) {
  clearTimeout(state.noticeTimeout);
  refs.rosterNotice.textContent = text;
  refs.rosterNotice.hidden = false;
  state.noticeTimeout = window.setTimeout(hideRosterNotice, 12000);
}

function hideRosterNotice() {
  clearTimeout(state.noticeTimeout);
  refs.rosterNotice.hidden = true;
  refs.rosterNotice.textContent = "";
}

function openRosterEditor() {
  if (state.isRacing) return;
  state.editingRoster = true;
  refs.rosterInput.value = state.roster.join("\n");
  hideRosterNotice();
  renderControls();
  refs.rosterInput.focus();
}

function closeRosterEditor() {
  state.editingRoster = false;
  hideRosterNotice();
  renderControls();
}

function saveRosterFromEditor() {
  if (state.isRacing) return;
  const { names, absentNames, duplicates, shortened, fromRegister } = parseRoster(refs.rosterInput.value);

  if (!names.length) {
    if (!state.roster.length) {
      showRosterNotice("Scrivi almeno un nome.");
      refs.rosterInput.focus();
      return;
    }
    if (!window.confirm("Vuoi svuotare l'elenco della classe?")) return;
  }

  const isFirstRoster = state.roster.length === 0;
  state.roster = names;
  state.editingRoster = false;
  writeStored(STORAGE_KEY_CLASSE, names);
  // dalle presenze del registro: chi risulta assente viene escluso dal sorteggio di oggi
  absentNames.forEach((name) => setAssente(name, true));
  buildRosterRows();
  showWaiting();
  renderControls();

  if (!names.length) {
    hideRosterNotice();
    return;
  }

  const count = `${names.length} ${names.length === 1 ? "alunno" : "alunni"}`;
  const messages = [
    fromRegister
      ? `Elenco del registro riconosciuto: ${count}. Date di nascita, sigle e appunti non vengono salvati.`
      : `Classe salvata: ${count}.`,
  ];
  if (absentNames.length) {
    messages.push(
      absentNames.length === 1
        ? "Un alunno risulta assente oggi ed è già escluso dal sorteggio."
        : `${absentNames.length} alunni risultano assenti oggi e sono già esclusi dal sorteggio.`,
    );
  }
  if (duplicates) {
    messages.push(
      `${duplicates === 1 ? "Un nome doppio è stato ignorato" : `${duplicates} nomi doppi sono stati ignorati`}: per gli omonimi aggiungi l'iniziale del cognome.`,
    );
  }
  if (shortened) {
    messages.push(
      `${shortened === 1 ? "Un nome è stato accorciato" : `${shortened} nomi sono stati accorciati`} a ${MAX_NAME_LENGTH} caratteri.`,
    );
  }
  if (isFirstRoster) {
    const { called } = getStatusSets();
    const already = names.filter((name) => called.has(normalizeName(name))).length;
    if (already) {
      messages.push(
        `${already === 1 ? "Un alunno risulta già interrogato" : `${already} alunni risultano già interrogati`} da corse precedenti: usa «Ricomincia il giro» per azzerare.`,
      );
    }
  }
  showRosterNotice(messages.join(" "));
}

function resetRound() {
  if (state.isRacing) return;
  if (!window.confirm("Ricominciare il giro? Tutti gli alunni tornano in gioco.")) return;
  clearInterrogati();
  hideRosterNotice();
  handleEligibilityChange();
}

refs.decreaseCount.addEventListener("click", () => setRunnersPerRace(state.runnersPerRace - 1));
refs.increaseCount.addEventListener("click", () => setRunnersPerRace(state.runnersPerRace + 1));
refs.startButton.addEventListener("click", prepareRace);
refs.closeInterrogation.addEventListener("click", hideInterrogationPopover);
refs.rosterEdit.addEventListener("click", openRosterEditor);
refs.rosterSave.addEventListener("click", saveRosterFromEditor);
refs.rosterCancel.addEventListener("click", closeRosterEditor);
refs.rosterInput.addEventListener("keydown", (event) => {
  if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
    event.preventDefault();
    saveRosterFromEditor();
  }
});
refs.resetRound.addEventListener("click", resetRound);

refs.cameraButtons.forEach((button) => {
  button.addEventListener("click", () => setCameraMode(button.dataset.camera));
});

state.roster = loadRoster();
state.runnersPerRace = loadRunnersPerRace();

if (race3d) {
  race3d.init(refs.trackScenery);
} else {
  const notice = document.createElement("div");
  notice.className = "stage-notice";
  notice.textContent = "Impossibile avviare la scena 3D: verifica che il browser supporti WebGL.";
  refs.trackScenery.append(notice);
}

setCameraMode(getCameraMode());
buildRosterRows();
showWaiting();
renderControls();
