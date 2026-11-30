// Spegnimento/riavvio programmato dell'host.
// La programmazione è salvata in /data/schedule.json e sopravvive ai riavvii di Lanterna.
//
// Regola di sicurezza: un orario passato mentre Lanterna (o il server) era spento NON
// viene eseguito in ritardo. Altrimenti, dopo una riaccensione, il server potrebbe
// spegnersi subito di nuovo.
const fs = require('fs');
const path = require('path');
const config = require('../config');

const file = path.join(config.dataDir, 'schedule.json');
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const ACTIONS = new Set(['poweroff', 'reboot']);
const REPEATS = new Set(['once', 'daily']);
const LATE_TOLERANCE_MS = 5 * 60 * 1000; // oltre 5 minuti di ritardo l'esecuzione è considerata persa
const MAX_TIMER_MS = 60 * 60 * 1000;     // il timer si ricontrolla almeno ogni ora (cambi d'ora, orologio)

let schedule = null; // { action, time: "HH:MM", repeat, nextAt: ISO, createdAt }
let timer = null;
let runAction = null;

// Prossima occorrenza di HH:MM nell'ora locale del server, strettamente dopo "from"
function nextOccurrence(time, from = new Date()) {
  const [h, m] = time.split(':').map(Number);
  const d = new Date(from);
  d.setHours(h, m, 0, 0);
  if (d <= from) d.setDate(d.getDate() + 1);
  return d;
}

function save() {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    if (!schedule) {
      fs.rmSync(file, { force: true });
      return;
    }
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(schedule, null, 2));
    fs.renameSync(tmp, file);
  } catch (err) {
    console.error('Impossibile salvare la programmazione:', err.message);
  }
}

function load() {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!s || !TIME_RE.test(s.time) || !ACTIONS.has(s.action) || !REPEATS.has(s.repeat)) return null;
    return s;
  } catch {
    return null;
  }
}

const label = s => `${s.action === 'reboot' ? 'riavvio' : 'spegnimento'} alle ${s.time}${s.repeat === 'daily' ? ' (ogni giorno)' : ''}`;

function arm() {
  clearTimeout(timer);
  timer = null;
  if (!schedule) return;

  const delay = new Date(schedule.nextAt).getTime() - Date.now();
  if (delay <= 0) {
    if (-delay > LATE_TOLERANCE_MS) return missed();
    return fire();
  }
  timer = setTimeout(arm, Math.min(delay, MAX_TIMER_MS));
}

function missed() {
  console.warn(`Programmazione saltata (${label(schedule)}): l'orario è passato mentre Lanterna non era attiva`);
  if (schedule.repeat === 'once') schedule = null;
  else schedule.nextAt = nextOccurrence(schedule.time).toISOString();
  save();
  arm();
}

function fire() {
  const s = schedule;
  // Prima si aggiorna/cancella la programmazione, POI si spegne: così al riavvio non si ripete
  if (s.repeat === 'once') schedule = null;
  else schedule.nextAt = nextOccurrence(s.time, new Date(Date.now() + 60 * 1000)).toISOString();
  save();
  arm();
  console.warn(`Esecuzione programmata: ${label(s)}`);
  Promise.resolve(runAction(s.action)).catch(err => console.error('Errore esecuzione programmata:', err.message));
}

function init(run) {
  runAction = run;
  const s = load();
  if (!s) return;
  schedule = s;
  if (new Date(s.nextAt).getTime() <= Date.now()) {
    // Orario già passato al momento dell'avvio: mai eseguire in ritardo dopo un boot
    missed();
  } else {
    console.log(`Programmazione attiva: ${label(s)}`);
    arm();
  }
}

function set({ action, time, repeat }) {
  if (!ACTIONS.has(action)) throw new Error('Azione non valida');
  if (!TIME_RE.test(time || '')) throw new Error('Orario non valido (formato HH:MM)');
  if (!REPEATS.has(repeat)) throw new Error('Ripetizione non valida');
  schedule = { action, time, repeat, nextAt: nextOccurrence(time).toISOString(), createdAt: new Date().toISOString() };
  save();
  arm();
  console.log(`Programmato ${label(schedule)}`);
  return get();
}

function cancel() {
  if (schedule) console.log(`Annullato ${label(schedule)}`);
  schedule = null;
  save();
  arm();
}

function get() {
  return {
    schedule: schedule ? { ...schedule } : null,
    serverTime: new Date().toISOString(),
    timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  };
}

module.exports = { init, set, cancel, get, nextOccurrence };
