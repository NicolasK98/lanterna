// Fuso orario del processo: lo stesso dell'host, salvo diversa indicazione.
//
// Il container non eredita il fuso dell'host e senza TZ partirebbe in UTC: gli orari
// della programmazione e dei log sarebbero sfalsati. Ordine di scelta:
//   1. variabile TZ, se impostata (permette di forzare un fuso diverso)
//   2. /etc/timezone dell'host (Debian, Ubuntu, Raspberry Pi OS)
//   3. destinazione del collegamento /etc/localtime dell'host (systemd, Fedora, Arch...)
//   4. UTC
const fs = require('fs');
const path = require('path');

function valid(tz) {
  if (!tz) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function fromTimezoneFile(root) {
  try {
    const tz = fs.readFileSync(path.join(root, 'etc/timezone'), 'utf8').trim();
    return valid(tz) ? tz : null;
  } catch {
    return null;
  }
}

function fromLocaltimeLink(root) {
  try {
    // readlink non segue il collegamento: basta il testo, es. "/usr/share/zoneinfo/Europe/Rome"
    const target = fs.readlinkSync(path.join(root, 'etc/localtime'));
    const m = target.match(/zoneinfo\/(?:posix\/|right\/)?(.+)$/);
    return m && valid(m[1]) ? m[1] : null;
  } catch {
    return null;
  }
}

function detect(root, envTz) {
  if (envTz && valid(envTz)) return { tz: envTz, source: 'TZ' };
  const host = fromTimezoneFile(root) || fromLocaltimeLink(root);
  if (host) return { tz: host, source: 'host' };
  return { tz: 'UTC', source: 'default' };
}

// Imposta TZ per tutto il processo. Va chiamata all'avvio, prima di usare le date.
function apply(root) {
  const envTz = (process.env.TZ || '').trim();
  const { tz, source } = detect(root, envTz);
  process.env.TZ = tz;
  const note = { TZ: 'dalla variabile TZ', host: "dall'host", default: 'non rilevato, uso UTC' }[source];
  if (envTz && source !== 'TZ') console.warn(`TZ="${envTz}" non valido, lo ignoro`);
  console.log(`Fuso orario: ${tz} (${note})`);
  return { tz, source };
}

module.exports = { apply, detect };
