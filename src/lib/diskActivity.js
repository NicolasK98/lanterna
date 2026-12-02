// Attività dei dischi fisici: quando hanno lavorato, chi li ha usati e se l'HDD è in standby.
//
// Una volta al minuto si leggono file del kernel che stanno in memoria (nessun accesso ai dischi):
//   - /host/proc/diskstats: operazioni e settori letti/scritti per disco;
//   - io.stat dei cgroup v2 (/host/sys/fs/cgroup): byte letti/scritti su ogni disco da ciascun
//     container Docker e servizio di sistema. Si leggono solo se nel minuto un disco ha lavorato.
// Il traffico non attribuito a nessun cgroup (journal del filesystem, writeback del kernel)
// risulta come "Sistema (kernel)".
//
// Per gli HDD si controlla anche lo stato di alimentazione con "hdparm -C", che non risveglia
// il disco, e solo quando è fermo da almeno 5 minuti (se lavora è per forza acceso).
//
// Si conserva solo il minimo: fasce da 10 minuti per 24 ore, chi ha usato i dischi ora per ora,
// i risvegli dell'HDD e qualche valore SMART per contare le accensioni. Tutto in
// /data/disks.json (qualche KB, sovrascritto una volta all'ora): il file non cresce.
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');
const config = require('../config');
const { request } = require('./unixHttp');

const host = (...p) => path.join(config.hostRoot, ...p);
const file = path.join(config.dataDir, 'disks.json');

const MIN = 60 * 1000;
const SAMPLE_MS = MIN;
const SLOT_MS = 10 * MIN;
const DAY_MS = 24 * 60 * MIN;
const HOUR_MS = 60 * MIN;
const WAKE_IDLE_MS = 10 * MIN;    // attività dopo almeno 10 minuti di quiete = risveglio
const POWER_CHECK_MS = 5 * MIN;   // stato di alimentazione degli HDD fermi
const SMART_IDLE_MS = 10 * MIN;   // HDD fermo da più di così: niente comandi SMART (lo terrebbero sveglio)
const KERNEL = 'Sistema (kernel)';

const tryRead = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };
const hourStart = t => { const d = new Date(t); d.setMinutes(0, 0, 0); return d.getTime(); };

// ---- Dischi fisici -------------------------------------------------------------

const SKIP_RE = /^(loop|ram|zram|sr|dm-|md|fd|nbd)/;
let disksCache = { at: 0, list: [] };
function physicalDisks() {
  if (Date.now() - disksCache.at < 10 * MIN) return disksCache.list;
  let list = [];
  try {
    list = fs.readdirSync(host('sys/block'))
      .filter(n => !SKIP_RE.test(n) && fs.existsSync(host('sys/block', n, 'device')))
      .map(n => ({
        name: n,
        dev: (tryRead(host('sys/block', n, 'dev')) || '').trim(),             // "8:16"
        rotational: (tryRead(host('sys/block', n, 'queue/rotational')) || '').trim() === '1',
        model: (tryRead(host('sys/block', n, 'device/model')) || '').trim() || null,
      }))
      .filter(d => d.dev);
  } catch { /* /host non montato */ }
  disksCache = { at: Date.now(), list };
  return list;
}

function readDiskstats() {
  const out = new Map();
  const txt = tryRead(host('proc/diskstats'));
  if (!txt) return out;
  for (const line of txt.split('\n')) {
    const f = line.trim().split(/\s+/);
    if (f.length < 14) continue;
    const n = f.slice(3).map(Number);
    out.set(f[2], { ios: n[0] + n[4], r: n[2] * 512, w: n[6] * 512 });
  }
  return out;
}

// ---- Cgroup: chi ha usato i dischi -------------------------------------------

const cgRoot = () => host('sys/fs/cgroup');

// Elenco dei gruppi da leggere: i figli di system.slice (servizi e container con systemd),
// i figli di "docker" (container con driver cgroupfs) e gli altri gruppi di primo livello.
function cgroupDirs() {
  const dirs = [];
  let top;
  try { top = fs.readdirSync(cgRoot(), { withFileTypes: true }).filter(d => d.isDirectory()).map(d => d.name); } catch { return dirs; }
  for (const t of top) {
    if (t === 'system.slice' || t === 'docker') {
      try {
        fs.readdirSync(path.join(cgRoot(), t), { withFileTypes: true })
          .filter(d => d.isDirectory()).forEach(d => dirs.push(`${t}/${d.name}`));
      } catch { /* ignorato */ }
    } else dirs.push(t);
  }
  return dirs;
}

function readIoStat(rel) {
  const txt = tryRead(path.join(cgRoot(), rel, 'io.stat'));
  const out = new Map();
  if (!txt) return out;
  for (const line of txt.trim().split('\n')) {
    const [dev, ...kv] = line.trim().split(/\s+/);
    if (!dev) continue;
    const v = Object.fromEntries(kv.map(p => p.split('=')).map(([k, x]) => [k, Number(x)]));
    out.set(dev, { r: v.rbytes || 0, w: v.wbytes || 0 });
  }
  return out;
}

// Nome leggibile di un gruppo. I container vengono risolti col nome Docker.
const containerNames = new Map();
let namesFetchedAt = 0;
async function refreshContainerNames() {
  if (Date.now() - namesFetchedAt < MIN) return;
  namesFetchedAt = Date.now();
  try {
    const { status, data } = await request(config.dockerSocket, { path: '/containers/json?all=1', timeout: 5000 });
    if (status === 200 && Array.isArray(data)) {
      data.forEach(c => containerNames.set(c.Id, (c.Names && c.Names[0] || '').replace(/^\//, '') || c.Id.slice(0, 12)));
    }
  } catch { /* Docker non raggiungibile: resta l'id breve */ }
}
function containerId(rel) {
  const m = /^system\.slice\/docker-([0-9a-f]{64})\.scope$/.exec(rel) || /^docker\/([0-9a-f]{64})$/.exec(rel);
  return m ? m[1] : null;
}
function groupLabel(rel) {
  const id = containerId(rel);
  if (id) return { name: containerNames.get(id) || id.slice(0, 12), kind: 'container' };
  // systemd codifica alcuni caratteri nei nomi: "system-systemd\x2dfsck.slice" = systemd-fsck
  const leaf = rel.split('/').pop().replace(/\\x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
  if (leaf === 'user.slice') return { name: 'Sessioni utente', kind: 'user' };
  if (leaf === 'init.scope') return { name: 'systemd', kind: 'service' };
  // Le slice di systemd per le istanze di un servizio hanno il prefisso "system-"
  return { name: leaf.replace(/\.(service|scope|slice|mount)$/, '').replace(/^system-/, ''), kind: 'service' };
}

// ---- Stato ------------------------------------------------------------------------

let state = {
  slots: {},    // disco -> [{ t, r, w, act, sb }]  fasce da 10 min (act/sb = minuti attivi/in standby)
  users: {},    // disco -> [{ t, by: { nome: [letti, scritti, tipo] } }]  per ora
  wakes: [],    // [{ t, disk, standby, who: [[nome, letti, scritti]] }]
  lastIo: {},   // disco -> ultimo minuto con attività
  power: {},    // disco -> { state: 'active'|'standby', since, checkedAt }
  smart: {},    // disco -> [{ t, startStop, loadCycle, powerOnHours }]  per contare le accensioni in 24 ore
};
let prevDisk = null;          // ultimo diskstats letto
let prevCg = new Map();       // gruppo -> Map(dev -> {r, w})
let cgReady = false;          // false finché non c'è un primo punto di partenza dei cgroup
let savedHour = null;
let timer = null;
let startedAt = Date.now();

function load() {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const k of Object.keys(state)) if (s[k]) state[k] = s[k];
  } catch { /* primo avvio */ }
  // Lo stato di alimentazione salvato può essere vecchio: si ricontrolla da capo
  state.power = {};
}

function save() {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
    savedHour = hourStart(Date.now());
  } catch (err) {
    console.warn('Impossibile salvare disks.json:', err.message);
  }
}

function prune(now) {
  for (const d of Object.keys(state.slots)) state.slots[d] = state.slots[d].filter(s => s.t > now - DAY_MS);
  for (const d of Object.keys(state.users)) state.users[d] = state.users[d].filter(s => s.t > now - DAY_MS);
  state.wakes = state.wakes.filter(w => w.t > now - DAY_MS).slice(-200);
  for (const d of Object.keys(state.smart)) state.smart[d] = state.smart[d].filter(s => s.t > now - DAY_MS - HOUR_MS);
}

function slotFor(disk, now) {
  const t = Math.floor(now / SLOT_MS) * SLOT_MS;
  const list = state.slots[disk] || (state.slots[disk] = []);
  let s = list.find(x => x.t === t);
  if (!s) list.push(s = { t, r: 0, w: 0, act: 0, sb: 0 });
  return s;
}

function addUsers(disk, now, entries) {
  const t = hourStart(now);
  const list = state.users[disk] || (state.users[disk] = []);
  let h = list.find(x => x.t === t);
  if (!h) list.push(h = { t, by: {} });
  for (const [name, r, w, kind] of entries) {
    const cur = h.by[name] || (h.by[name] = [0, 0, kind]);
    cur[0] += r; cur[1] += w;
  }
}

// Byte per disco e per gruppo nell'ultimo minuto
function cgroupDeltas(devs) {
  const now = new Map();
  for (const rel of cgroupDirs()) now.set(rel, readIoStat(rel));
  const out = new Map(); // dev -> [[rel, r, w]]
  if (cgReady) {
    for (const [rel, stat] of now) {
      const before = prevCg.get(rel);
      for (const dev of devs) {
        const cur = stat.get(dev);
        if (!cur) continue;
        const old = before ? before.get(dev) : null;
        // Gruppo nuovo (es. container appena avviato): tutto il suo I/O è recente
        const r = old && cur.r >= old.r ? cur.r - old.r : old ? cur.r : cur.r;
        const w = old && cur.w >= old.w ? cur.w - old.w : old ? cur.w : cur.w;
        if (r || w) (out.get(dev) || out.set(dev, []).get(dev)).push([rel, r, w]);
      }
    }
  }
  prevCg = now;
  cgReady = true;
  return out;
}

async function sample() {
  const now = Date.now();
  const disks = physicalDisks();
  if (!disks.length) return;
  const stats = readDiskstats();
  const active = [];

  for (const d of disks) {
    const cur = stats.get(d.name);
    const old = prevDisk && prevDisk.get(d.name);
    if (!cur || !old) continue;
    const ios = cur.ios - old.ios, r = cur.r - old.r, w = cur.w - old.w;
    if (ios < 0 || r < 0 || w < 0) continue; // contatori azzerati
    const slot = slotFor(d.name, now);
    const p = state.power[d.name];
    if (ios > 0) {
      slot.r += r; slot.w += w; slot.act += 1;
      // Quiete misurata solo da quando Lanterna osserva il disco (non prima di un suo riavvio)
      active.push({ d, r, w, idleFor: now - Math.max(state.lastIo[d.name] || 0, startedAt), wasStandby: p && p.state === 'standby' });
    } else if (p && p.state === 'standby') {
      slot.sb += 1;
    }
  }
  prevDisk = stats;

  // I cgroup si leggono solo se qualche disco ha lavorato (altrimenti i loro contatori
  // sui dischi non sono cambiati); il primo giro serve da punto di partenza.
  if (active.length || !cgReady) {
    const byDev = cgroupDeltas(disks.map(d => d.dev));
    if (active.length) await refreshContainerNames();
    for (const a of active) {
      const rows = (byDev.get(a.d.dev) || []).map(([rel, r, w]) => {
        const g = groupLabel(rel);
        return [g.name, r, w, g.kind];
      });
      const sum = rows.reduce((acc, x) => [acc[0] + x[1], acc[1] + x[2]], [0, 0]);
      const kr = Math.max(0, a.r - sum[0]), kw = Math.max(0, a.w - sum[1]);
      if (kr || kw) rows.push([KERNEL, kr, kw, 'kernel']);
      addUsers(a.d.name, now, rows);

      if (a.d.rotational && (a.wasStandby || a.idleFor >= WAKE_IDLE_MS)) {
        const who = rows.sort((x, y) => (y[1] + y[2]) - (x[1] + x[2])).slice(0, 3).map(x => [x[0], x[1], x[2]]);
        state.wakes.push({ t: now, disk: a.d.name, standby: Boolean(a.wasStandby), who });
      }
      state.lastIo[a.d.name] = now;
      state.power[a.d.name] = { state: 'active', since: a.wasStandby ? now : (state.power[a.d.name] || {}).since || now, checkedAt: now };
    }
  }

  checkPower(disks, now);
  prune(now);
  if (hourStart(now) !== savedHour) save();
}

// Stato di alimentazione degli HDD fermi da almeno 5 minuti. "hdparm -C" invia CHECK POWER
// MODE, un comando che non fa ripartire il motore.
function checkPower(disks, now) {
  for (const d of disks.filter(x => x.rotational)) {
    const p = state.power[d.name] || {};
    if (now - (state.lastIo[d.name] || 0) < POWER_CHECK_MS) continue;
    if (now - (p.checkedAt || 0) < POWER_CHECK_MS) continue;
    if (!/^[a-z0-9]+$/.test(d.name)) continue;
    execFile('hdparm', ['-C', `/dev/${d.name}`], { timeout: 10000 }, (err, stdout) => {
      const m = /drive state is:\s*(\S+)/.exec(stdout || '');
      if (!m) return;
      const asleep = /standby|sleeping/.test(m[1]);
      setPower(d.name, asleep ? 'standby' : 'active');
    });
    state.power[d.name] = { ...p, checkedAt: now };
  }
}

function setPower(disk, value) {
  const p = state.power[disk] || {};
  state.power[disk] = { state: value, since: p.state === value && p.since ? p.since : Date.now(), checkedAt: Date.now() };
}

// Si possono mandare comandi SMART al disco senza tenerlo sveglio?
// SSD sempre; HDD solo se ha lavorato negli ultimi 10 minuti (quindi è comunque acceso).
function canQuery(disk) {
  const d = physicalDisks().find(x => x.name === disk);
  if (!d || !d.rotational) return true;
  const p = state.power[disk];
  if (p && p.state === 'standby') return false;
  const last = state.lastIo[disk];
  if (!last) return true; // primo avvio: smartctl usa comunque "-n standby"
  return Date.now() - last < SMART_IDLE_MS;
}

function recordSmart(disk, values) {
  const list = state.smart[disk] || (state.smart[disk] = []);
  const last = list[list.length - 1];
  if (last && Date.now() - last.t < HOUR_MS) { Object.assign(last, values); return; }
  list.push({ t: Date.now(), ...values });
}

function start() {
  startedAt = Date.now();
  load();
  sample();
  timer = setInterval(() => { sample().catch(() => {}); }, SAMPLE_MS);
  timer.unref();
}

function stop() {
  clearInterval(timer);
  save();
}

// Dati per la pagina
function activity() {
  const now = Date.now();
  const curSlot = Math.floor(now / SLOT_MS) * SLOT_MS;
  return physicalDisks().map(d => {
    const list = state.slots[d.name] || [];
    const slots = Array.from({ length: DAY_MS / SLOT_MS }, (_, i) => {
      const t = curSlot - (DAY_MS / SLOT_MS - 1 - i) * SLOT_MS;
      return list.find(s => s.t === t) || { t, r: null, w: null, act: null, sb: null };
    });
    const totals = {};
    for (const h of state.users[d.name] || []) {
      for (const [name, [r, w, kind]] of Object.entries(h.by)) {
        const t = totals[name] || (totals[name] = { name, kind, r: 0, w: 0 });
        t.r += r; t.w += w;
      }
    }
    const users = Object.values(totals).sort((a, b) => (b.r + b.w) - (a.r + a.w));
    const sm = state.smart[d.name] || [];
    const first = sm.find(s => s.t >= now - DAY_MS - HOUR_MS);
    const last = sm[sm.length - 1];
    const diff = k => (first && last && first !== last && last[k] != null && first[k] != null ? last[k] - first[k] : null);
    return {
      name: d.name,
      model: d.model,
      rotational: d.rotational,
      lastIo: state.lastIo[d.name] || null,
      power: d.rotational ? state.power[d.name] || null : null,
      slots,
      users,
      wakes: d.rotational ? state.wakes.filter(w => w.disk === d.name) : [],
      // Accensioni del motore e parcheggi delle testine nelle ultime ~24 ore (da SMART)
      spinUps24h: diff('startStop'),
      loadCycles24h: diff('loadCycle'),
      // Aumento nelle ultime ~24 ore dei settori danneggiati: il segnale più importante
      health24h: { reallocated: diff('reallocated'), pending: diff('pending'), uncorrectable: diff('uncorrectable'), mediaErrors: diff('mediaErrors') },
      smartSince: first ? first.t : null,
    };
  });
}

module.exports = { start, stop, activity, canQuery, setPower, recordSmart };
