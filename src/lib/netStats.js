// Scheda di rete dell'host e conteggio del traffico.
//
// Lanterna ha una rete sua, quindi legge le schede vere dell'host dalla root montata
// in /host: /host/proc/1/net/* è la rete del processo 1 dell'host (non quella del
// container) e /host/sys/class/net/<scheda>/* ne descrive velocità, MTU, MAC...
//
// Traffico: una volta al minuto si leggono i contatori byte ricevuti/inviati del kernel
// (aggiornati comunque dal kernel: nessuna cattura di pacchetti) e si somma la differenza.
//   - ultimi 30 minuti: un valore al minuto, solo in RAM;
//   - ultime 24 ore: un totale per ora;
//   - ultimi 12 mesi: un totale per mese di calendario.
// Ore e mesi sono salvati in /data/traffic.json (pochi KB, sovrascritto una volta all'ora
// e allo spegnimento). Insieme ai totali si salva l'ultimo valore dei contatori e il
// boot id del kernel: se Lanterna si riavvia ma il server no, il traffico avvenuto nel
// frattempo viene comunque conteggiato.
const fs = require('fs');
const path = require('path');
const config = require('../config');

const host = (...p) => path.join(config.hostRoot, ...p);
const file = path.join(config.dataDir, 'traffic.json');

const SAMPLE_MS = 60 * 1000;
const MINUTES = 30;
const HOURS = 24;
const MONTHS = 12;
const HOUR_MS = 60 * 60 * 1000;

const read = p => fs.readFileSync(p, 'utf8');
const tryRead = p => { try { return read(p).trim(); } catch { return null; } };

// Indirizzi IPv4 in /proc/net/route: esadecimale little-endian ("0101A8C0" = 192.168.1.1)
const hexIp = h => { const n = parseInt(h, 16); return [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, n >>> 24].join('.'); };
const ipNum = ip => ip.split('.').reduce((a, b) => (a * 256) + Number(b), 0);
const maskBits = h => { let n = parseInt(h, 16) >>> 0, c = 0; while (n) { c += n & 1; n >>>= 1; } return c; };

function routes() {
  return read(host('proc/1/net/route')).trim().split('\n').slice(1).map(l => {
    const f = l.trim().split(/\s+/);
    return { iface: f[0], dest: f[1], gateway: f[2], flags: parseInt(f[3], 16), metric: Number(f[6]), mask: f[7] };
  }).filter(r => r.flags & 1); // RTF_UP
}

// Scheda principale = quella con la rotta predefinita (verso Internet) di metrica minore.
// In mancanza, la prima scheda fisica (con un dispositivo hardware dietro).
function primaryIface() {
  const def = routes().filter(r => r.dest === '00000000').sort((a, b) => a.metric - b.metric)[0];
  if (def) return def.iface;
  const phys = fs.readdirSync(host('sys/class/net')).filter(n => fs.existsSync(host('sys/class/net', n, 'device')));
  if (phys.length) return phys.sort()[0];
  throw new Error('Nessuna scheda di rete trovata');
}

function counters(iface) {
  const line = read(host('proc/1/net/dev')).split('\n').find(l => l.trim().startsWith(iface + ':'));
  if (!line) throw new Error(`Scheda ${iface} non trovata`);
  const f = line.split(':')[1].trim().split(/\s+/).map(Number);
  return { rx: f[0], tx: f[8] };
}

const bootId = () => tryRead(host('proc/sys/kernel/random/boot_id')) || 'unknown';

// IPv4 locali dell'host: in fib_trie sono le voci "/32 host LOCAL"
function localIps() {
  const lines = read(host('proc/1/net/fib_trie')).split('\n');
  const ips = new Set();
  lines.forEach((l, i) => {
    if (/\/32 host LOCAL/.test(l)) {
      const m = /([\d.]+)\s*$/.exec(lines[i - 1] || '');
      if (m && !m[1].startsWith('127.')) ips.add(m[1]);
    }
  });
  return [...ips];
}

function compressV6(hex) {
  const groups = hex.match(/.{4}/g).map(g => g.replace(/^0+(?=.)/, ''));
  let best = [-1, 0];
  for (let i = 0; i < 8;) {
    if (groups[i] !== '0') { i++; continue; }
    let j = i; while (j < 8 && groups[j] === '0') j++;
    if (j - i > best[1]) best = [i, j - i];
    i = j;
  }
  if (best[1] < 2) return groups.join(':');
  return `${groups.slice(0, best[0]).join(':')}::${groups.slice(best[0] + best[1]).join(':')}`;
}

function ipv6(iface) {
  const txt = tryRead(host('proc/1/net/if_inet6'));
  if (!txt) return [];
  return txt.split('\n').map(l => l.trim().split(/\s+/))
    .filter(f => f[5] === iface && f[3] === '00') // solo indirizzi globali
    .map(f => `${compressV6(f[0])}/${parseInt(f[2], 16)}`);
}

function ifaceInfo() {
  const iface = primaryIface();
  const sys = n => tryRead(host('sys/class/net', iface, n));
  const rts = routes();

  // IPv4: l'IP locale che cade in una delle subnet collegate direttamente alla scheda
  let ipv4 = null;
  const subnets = rts.filter(r => r.iface === iface && r.dest !== '00000000' && r.gateway === '00000000');
  for (const ip of localIps()) {
    const s = subnets.find(r => (ipNum(ip) & ipNum(hexIp(r.mask))) >>> 0 === ipNum(hexIp(r.dest)) >>> 0);
    if (s) { ipv4 = `${ip}/${maskBits(s.mask)}`; break; }
  }
  const def = rts.filter(r => r.iface === iface && r.dest === '00000000').sort((a, b) => a.metric - b.metric)[0];
  const speed = Number(sys('speed'));

  return {
    iface,
    type: fs.existsSync(host('sys/class/net', iface, 'wireless')) ? 'wifi'
      : fs.existsSync(host('sys/class/net', iface, 'device')) ? 'ethernet' : 'virtual',
    state: sys('operstate'),               // up, down, dormant...
    speed: speed > 0 ? speed : null,       // Mbps; non disponibile su Wi-Fi e schede virtuali
    duplex: sys('duplex'),
    mtu: Number(sys('mtu')) || null,
    mac: sys('address'),
    ipv4,
    gateway: def ? hexIp(def.gateway) : null,
    ipv6: ipv6(iface),
  };
}

// ---- Conteggio del traffico --------------------------------------------------

let state = { last: null, hours: [], months: {} };
let minutes = [];          // [{ t, rx, tx }] solo in RAM
let rate = null;           // byte/s dell'ultimo minuto
let savedHour = null;
let timer = null;

const hourStart = t => { const d = new Date(t); d.setMinutes(0, 0, 0); return d.getTime(); };
const monthKey = t => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`; };

function load() {
  try {
    const s = JSON.parse(read(file));
    state = { last: s.last || null, hours: Array.isArray(s.hours) ? s.hours : [], months: s.months || {} };
  } catch { /* primo avvio o file non valido: si riparte da zero */ }
}

function save() {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(state));
    fs.renameSync(tmp, file);
    savedHour = hourStart(Date.now());
  } catch (err) {
    console.warn('Impossibile salvare traffic.json:', err.message);
  }
}

function add(t, rx, tx) {
  const h = hourStart(t);
  let bucket = state.hours.find(b => b.t === h);
  if (!bucket) state.hours.push(bucket = { t: h, rx: 0, tx: 0 });
  bucket.rx += rx; bucket.tx += tx;
  state.hours = state.hours.filter(b => b.t > h - HOURS * HOUR_MS);

  const k = monthKey(t);
  const m = state.months[k] || (state.months[k] = { rx: 0, tx: 0 });
  m.rx += rx; m.tx += tx;
  Object.keys(state.months).sort().slice(0, -MONTHS).forEach(old => delete state.months[old]);
}

function sample() {
  const now = Date.now();
  let iface, cur;
  try {
    iface = primaryIface();
    cur = counters(iface);
  } catch {
    return; // host non leggibile (es. /host non montato): niente conteggio
  }
  const boot = bootId();
  const last = state.last;
  let delta = null;
  if (last && last.boot !== boot) delta = cur;                 // server riavviato: traffico dall'accensione
  else if (last && last.iface === iface) {
    delta = cur.rx >= last.rx && cur.tx >= last.tx
      ? { rx: cur.rx - last.rx, tx: cur.tx - last.tx }
      : cur;                                                   // contatori azzerati (scheda reinizializzata)
  }
  // primo avvio o scheda cambiata: si prende solo il punto di partenza

  if (delta) {
    add(now, delta.rx, delta.tx);
    const gap = last && last.boot === boot ? now - last.at : Infinity;
    if (gap <= 2.5 * SAMPLE_MS) {
      // Grafico dei 30 minuti e velocità attuale solo per campioni consecutivi:
      // il traffico accumulato mentre Lanterna era spenta va solo in ore e mesi.
      const t = Math.floor(now / SAMPLE_MS) * SAMPLE_MS;
      minutes.push({ t, rx: delta.rx, tx: delta.tx });
      minutes = minutes.filter(m => m.t > t - MINUTES * SAMPLE_MS);
      rate = { rx: delta.rx / (gap / 1000), tx: delta.tx / (gap / 1000) };
    } else {
      rate = null;
    }
  }
  state.last = { boot, iface, rx: cur.rx, tx: cur.tx, at: now };
  if (hourStart(now) !== savedHour) save();
}

function start() {
  load();
  sample();
  timer = setInterval(sample, SAMPLE_MS);
  timer.unref();
}

// Allo spegnimento di Lanterna: ultimo campione e salvataggio
function stop() {
  clearInterval(timer);
  sample();
  save();
}

function traffic() {
  const now = Date.now();
  const curMin = Math.floor(now / SAMPLE_MS) * SAMPLE_MS;
  const curHour = hourStart(now);
  const slots = (n, step, end, list) => Array.from({ length: n }, (_, i) => {
    const t = end - (n - 1 - i) * step;
    const e = list.find(x => x.t === t);
    return e ? { t, rx: e.rx, tx: e.tx } : { t, rx: null, tx: null };
  });
  const months = { ...state.months };
  if (!months[monthKey(now)]) months[monthKey(now)] = { rx: 0, tx: 0 };
  return {
    rate,
    minutes: slots(MINUTES, SAMPLE_MS, curMin, minutes),
    // Ore: le ore passate senza dati sono 0 (Lanterna spenta o nessun traffico registrato)
    hours: slots(HOURS, HOUR_MS, curHour, state.hours),
    months: Object.keys(months).sort().slice(-MONTHS).map(k => ({ month: k, ...months[k] })),
  };
}

module.exports = { start, stop, ifaceInfo, traffic, getRate: () => rate };
