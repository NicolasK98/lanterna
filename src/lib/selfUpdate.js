// Autoaggiornamento di Lanterna.
//
// Lanterna non può ricreare il proprio container: fermandolo fermerebbe anche se stessa a
// metà del lavoro. Quindi (come fa Watchtower con sé stesso):
//   1. Lanterna scarica la nuova immagine e controlla che sia la versione annunciata;
//   2. avvia un container "aiutante" temporaneo dalla NUOVA immagine (src/updater.js) con
//      accesso a Docker e alla cartella dei dati;
//   3. l'aiutante ferma Lanterna, la ricrea con la stessa configurazione, attende che sia
//      operativa (healthcheck) e, se qualcosa va storto, rimette in funzione la vecchia;
//   4. l'aiutante scrive l'esito in /data/self-update.json e si elimina da solo.
const fs = require('fs');
const os = require('os');
const path = require('path');
const config = require('../config');
const { version } = require('../../package.json');
const updates = require('./containerUpdate');

const statusFile = path.join(config.dataDir, 'self-update.json');
const PINNED_RE = /^v?\d+\.\d+\.\d+$/; // tag fissato a una versione precisa (es. 0.4.0)
const enc = encodeURIComponent;

let busy = false;

function writeStatus(s) {
  try {
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(statusFile, JSON.stringify({ ...s, at: new Date().toISOString() }));
  } catch (err) {
    console.warn('Impossibile salvare self-update.json:', err.message);
  }
}

function readStatus() {
  try { return JSON.parse(fs.readFileSync(statusFile, 'utf8')); } catch { return null; }
}

async function selfContainer() {
  try {
    return await updates.inspectContainer(os.hostname());
  } catch {
    return null;
  }
}

// L'autoaggiornamento è possibile? Il risultato dipende dal compose, quindi si tiene 10 minuti.
// Se invece Docker non ha risposto (intoppo momentaneo) non si tiene: altrimenti per 10 minuti
// la pagina mostrerebbe l'avviso al posto del pulsante anche a problema risolto.
let supportCache = { at: 0, value: null };
let lastReason = null;
async function support() {
  if (supportCache.value && Date.now() - supportCache.at < 10 * 60 * 1000) return supportCache.value;
  let value;
  let transient = false;
  const self = await selfContainer();
  if (!self) {
    value = { supported: false, reason: 'Lanterna non riesce a trovare il proprio container' };
    transient = true;
  } else {
    const parsed = updates.parseRef(self.Config.Image);
    if (!parsed) value = { supported: false, reason: 'Immagine fissata a un digest o creata in locale' };
    else if (PINNED_RE.test(parsed.tag)) value = { supported: false, reason: `Nel compose la versione è fissata (:${parsed.tag})` };
    else value = { supported: true, reason: null };
  }
  supportCache = transient ? { at: 0, value: null } : { at: Date.now(), value };
  // Nei log una volta sola per motivo, così "docker logs lanterna" spiega l'assenza del pulsante
  if (value.reason !== lastReason) {
    if (value.reason) console.warn(`Autoaggiornamento non disponibile: ${value.reason}`);
    lastReason = value.reason;
  }
  return value;
}

// Percorso sull'host di un mount del container (per passarlo all'aiutante)
function hostBind(self, destination) {
  const m = (self.Mounts || []).find(x => x.Destination === destination);
  if (!m) return null;
  return m.Type === 'volume' ? `${m.Name}:${destination}` : `${m.Source}:${destination}`;
}

async function prepare(latest) {
  const self = await selfContainer();
  if (!self) throw new Error('Lanterna non riesce a trovare il proprio container');
  const ref = self.Config.Image;
  const parsed = updates.parseRef(ref);
  if (!parsed || PINNED_RE.test(parsed.tag)) throw new Error((await support()).reason || 'Autoaggiornamento non disponibile');

  const { data: others } = await updates.docker({
    path: `/containers/json?filters=${enc(JSON.stringify({ label: ['lanterna.updater'] }))}`,
  });
  if (Array.isArray(others) && others.length) throw new Error('Un aggiornamento è già in corso');

  writeStatus({ state: 'pulling', step: `Scarico ${parsed.repo}:${parsed.tag}...`, from: version, to: latest });
  await updates.pullImage(parsed.repo, parsed.tag);

  const image = await updates.inspectImage(ref);
  if (!image) throw new Error('Immagine scaricata non trovata');
  const labels = (image.Config && image.Config.Labels) || {};
  const newVersion = labels['org.opencontainers.image.version'] || null;
  // Il tag su GitHub arriva qualche minuto prima che l'immagine sia pronta sul registro
  if (image.Id === self.Image || (latest && newVersion && newVersion !== latest)) {
    throw new Error(`L'immagine v${latest} non è ancora disponibile sul registro: riprova tra qualche minuto`);
  }

  const dockerBind = hostBind(self, config.dockerSocket);
  const dataBind = hostBind(self, config.dataDir);
  if (!dockerBind) throw new Error('Socket di Docker non montato');

  writeStatus({ state: 'restarting', step: 'Riavvio con la nuova versione...', from: version, to: newVersion || latest });
  const created = await updates.docker({
    method: 'POST',
    path: `/containers/create?name=${enc(`lanterna-updater-${Date.now().toString(36)}`)}`,
    body: {
      Image: image.Id,
      Cmd: ['node', 'src/updater.js'],
      Env: [
        `LANTERNA_TARGET=${self.Id}`,
        `LANTERNA_FROM=${version}`,
        `LANTERNA_TO=${newVersion || latest || ''}`,
        `DOCKER_SOCKET=${config.dockerSocket}`,
        `DATA_DIR=${config.dataDir}`,
        ...(process.env.TZ ? [`TZ=${process.env.TZ}`] : []),
      ],
      Labels: { 'lanterna.updater': '1' },
      Healthcheck: { Test: ['NONE'] },
      HostConfig: {
        Binds: [dockerBind, ...(dataBind ? [dataBind] : [])],
        AutoRemove: true,
        NetworkMode: 'none',
        Init: true,
      },
    },
    timeout: 60000,
  });
  if (created.status !== 201) throw new Error(`Creazione dell'aiutante: ${(created.data && created.data.message) || created.status}`);
  const started = await updates.docker({ method: 'POST', path: `/containers/${enc(created.data.Id)}/start`, timeout: 60000 });
  if (started.status !== 204) throw new Error(`Avvio dell'aiutante: ${(started.data && started.data.message) || started.status}`);
  console.log(`Autoaggiornamento a v${newVersion || latest} avviato: Lanterna si riavvierà tra pochi secondi`);
}

// Avvia l'aggiornamento in background; la pagina segue lo stato con status()
function start(latest) {
  if (busy) throw new Error('Un aggiornamento è già in corso');
  busy = true;
  prepare(latest)
    .catch(err => {
      console.error('Autoaggiornamento non riuscito:', err.message);
      writeStatus({ state: 'error', error: err.message, from: version, to: latest, rolledBack: false });
    })
    .finally(() => { busy = false; });
}

module.exports = { support, start, status: readStatus };
