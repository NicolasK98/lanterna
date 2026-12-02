// Stato SMART reale dei dischi fisici tramite smartctl (output JSON).
// Si usa execFile (senza shell) e i percorsi dei device vengono validati.
const { execFile } = require('child_process');
const activity = require('./diskActivity');

const CACHE_MS = 5 * 60 * 1000;
const cache = new Map(); // disco -> { at, value }

function run(cmd, args) {
  return new Promise(resolve => {
    execFile(cmd, args, { timeout: 15000 }, (err, stdout) => {
      // smartctl restituisce exit code != 0 anche quando legge correttamente: usiamo comunque stdout
      resolve(stdout || '');
    });
  });
}

const DEVICE_RE = /^\/dev\/[A-Za-z0-9/_.-]+$/;
const DISK_RE = /^\/dev\/(sd[a-z]+|hd[a-z]+|vd[a-z]+|nvme\d+n\d+|mmcblk\d+)$/;

// La relazione partizione -> disco cambia raramente: la ricalcoliamo ogni 10 minuti
const PARENT_CACHE_MS = 10 * 60 * 1000;
const parentCache = new Map(); // device -> { at, disk }

async function parentDisk(device) {
  const cached = parentCache.get(device);
  if (cached && Date.now() - cached.at < PARENT_CACHE_MS) return cached.disk;
  const disk = await resolveParentDisk(device);
  parentCache.set(device, { at: Date.now(), disk });
  return disk;
}

// Risale dalla partizione/LVM al disco fisico: /dev/mapper/vg-root -> /dev/sda
async function resolveParentDisk(device) {
  if (!device || !DEVICE_RE.test(device)) return null;
  const out = await run('lsblk', ['-J', '-s', '-p', '-o', 'NAME,TYPE', device]);
  try {
    const json = JSON.parse(out);
    const walk = nodes => {
      for (const n of nodes || []) {
        if (n.type === 'disk') return n.name;
        const found = walk(n.children);
        if (found) return found;
      }
      return null;
    };
    const disk = walk(json.blockdevices);
    return disk && DISK_RE.test(disk) ? disk : null;
  } catch {
    return null;
  }
}

// Valori SMART di usura (accensioni del motore, ore, vita dell'SSD)
function parseWear(j) {
  const attrs = (j.ata_smart_attributes && j.ata_smart_attributes.table) || [];
  const attr = test => attrs.find(a => (typeof test === 'number' ? a.id === test : test.test(a.name || '')));
  const raw = test => { const a = attr(test); return a && a.raw && typeof a.raw.value === 'number' ? a.raw.value : null; };
  const devstat = name => {
    for (const page of (j.ata_device_statistics && j.ata_device_statistics.pages) || []) {
      const e = (page.table || []).find(x => x.name === name);
      if (e && typeof e.value === 'number') return e.value;
    }
    return null;
  };
  const nvme = j.nvme_smart_health_information_log || null;

  let usedPct = nvme ? nvme.percentage_used : devstat('Percentage Used Endurance Indicator');
  if (usedPct == null) {
    const life = attr(/Percent_Lifetime_Remain|SSD_Life_Left|Wear_Leveling_Count|Media_Wearout_Indicator/);
    if (life && typeof life.value === 'number') usedPct = 100 - life.value;
  }
  let written = nvme ? nvme.data_units_written * 512000 : null;
  if (written == null) { const s = devstat('Logical Sectors Written'); if (s != null) written = s * 512; }
  if (written == null) { const s = raw(/Total_LBAs_Written|Host_Writes_LBA/); if (s != null) written = s * 512; }

  return {
    powerOnHours: (j.power_on_time && j.power_on_time.hours) ?? raw(9),
    startStop: raw(4),           // accensioni del motore (HDD)
    loadCycle: raw(193),         // parcheggi delle testine (HDD)
    usedPct,                     // vita consumata (SSD)
    written,                     // byte scritti da sempre (SSD)
    // Segnali che anticipano un guasto: sopra zero, e soprattutto se aumentano, il disco
    // sta perdendo settori. Su NVMe l'equivalente è il numero di errori del supporto.
    reallocated: nvme ? null : raw(5),     // settori sostituiti con quelli di riserva
    pending: nvme ? null : raw(197),       // settori illeggibili in attesa di sostituzione
    uncorrectable: nvme ? null : raw(198), // settori non recuperabili
    mediaErrors: nvme ? nvme.media_errors ?? null : null,
  };
}

// Mai svegliare un HDD:
//   - "-n standby": se il disco è in standby smartctl esce senza inviargli comandi;
//   - un HDD fermo da più di 10 minuti non viene interrogato (alcuni dischi considerano i
//     comandi SMART come attività e non andrebbero mai in standby): resta l'ultimo valore noto.
async function readSmart(disk) {
  const name = disk.replace('/dev/', '');
  const cached = cache.get(disk);
  if (cached && Date.now() - cached.at < CACHE_MS) return cached.value;
  const prev = cached ? cached.value : { health: null, temp: null, wear: null };

  if (!activity.canQuery(name)) return { ...prev, temp: null, idle: true };

  const out = await run('smartctl', ['-j', '-n', 'standby', '-H', '-A', '-l', 'devstat', disk]);
  let value = { health: null, temp: null, wear: null };
  try {
    const j = JSON.parse(out);
    if (!j.smart_status && /STANDBY|SLEEP/i.test(out)) {
      // In standby: si conserva l'ultimo valore noto e si ricontrolla alla prossima richiesta
      // (finché resta in standby canQuery() blocca ogni comando, quindi non si lancia smartctl).
      activity.setPower(name, 'standby');
      cache.set(disk, { at: 0, value: prev });
      return { ...prev, temp: null, standby: true };
    } else {
      if (j.smart_status && typeof j.smart_status.passed === 'boolean') {
        value.health = j.smart_status.passed ? 'PASSED' : 'FAILED';
      }
      if (j.temperature && typeof j.temperature.current === 'number') {
        value.temp = j.temperature.current;
      }
      value.wear = parseWear(j);
      const w = value.wear;
      activity.recordSmart(name, {
        startStop: w.startStop, loadCycle: w.loadCycle, powerOnHours: w.powerOnHours,
        reallocated: w.reallocated, pending: w.pending, uncorrectable: w.uncorrectable, mediaErrors: w.mediaErrors,
      });
    }
  } catch { /* smartctl non disponibile o disco non supportato */ }

  cache.set(disk, { at: Date.now(), value });
  return value;
}

// Il disco mostra segni di degrado (settori sostituiti, illeggibili o errori del supporto)?
function healthWarning(wear) {
  if (!wear) return false;
  return ['reallocated', 'pending', 'uncorrectable', 'mediaErrors'].some(k => wear[k] > 0);
}

// Ultimi valori di usura noti per un disco (senza interrogarlo)
function wearFor(name) {
  const c = cache.get(`/dev/${name}`);
  return c && c.value.wear ? c.value.wear : null;
}

async function smartForDevice(device) {
  const disk = await parentDisk(device);
  if (!disk) return { disk: null, health: null, temp: null };
  return { disk, ...(await readSmart(disk)) };
}

module.exports = { smartForDevice, wearFor, healthWarning };
