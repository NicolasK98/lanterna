// Versioni dei container e aggiornamento all'ultima immagine disponibile.
//
// Il controllo confronta il digest dell'immagine in uso con quello pubblicato sul
// registro per lo stesso tag (Docker Engine API /distribution, nessun download).
// L'aggiornamento segue lo stesso schema di Watchtower: scarica l'immagine, ricrea il
// container con la stessa configurazione e, se qualcosa va storto, ripristina il vecchio.
const crypto = require('crypto');
const config = require('../config');
const { request } = require('./unixHttp');

const docker = opts => request(config.dockerSocket, opts);
const enc = encodeURIComponent;

// ---- Riferimenti immagine ------------------------------------------------------
const REF_RE = /^[a-z0-9][a-z0-9._\-/:]*$/i;

// "lscr.io/linuxserver/qbittorrent:4.6" -> { repo, tag }; null se non aggiornabile
function parseRef(ref) {
  if (!ref || ref.includes('@') || ref.startsWith('sha256:') || !REF_RE.test(ref)) return null;
  const slash = ref.lastIndexOf('/');
  const colon = ref.lastIndexOf(':');
  if (colon > slash) return { repo: ref.slice(0, colon), tag: ref.slice(colon + 1) };
  return { repo: ref, tag: 'latest' };
}

const digestsOf = image => (image.RepoDigests || []).map(d => d.split('@')[1]).filter(Boolean);

async function inspectContainer(id) {
  const { status, data } = await docker({ path: `/containers/${enc(id)}/json` });
  if (status !== 200) throw new Error(`Container non trovato (${status})`);
  return data;
}

async function inspectImage(idOrRef) {
  const { status, data } = await docker({ path: `/images/${enc(idOrRef)}/json` });
  return status === 200 ? data : null;
}

// ---- Controllo aggiornamenti -------------------------------------------------
const CHECK_TTL_MS = 60 * 60 * 1000; // 1 ora: evita di interrogare troppo i registri
const remoteCache = new Map();         // "repo:tag" -> { at, digest, error }

async function remoteDigest(ref, force = false) {
  const cached = remoteCache.get(ref);
  if (!force && cached && Date.now() - cached.at < CHECK_TTL_MS) return cached;
  let entry;
  try {
    const { status, data } = await docker({ path: `/distribution/${ref}/json`, timeout: 15000 });
    entry = status === 200 && data && data.Descriptor
      ? { at: Date.now(), digest: data.Descriptor.digest, error: null }
      : { at: Date.now(), digest: null, error: (data && data.message) || `Registro non raggiungibile (${status})` };
  } catch (err) {
    entry = { at: Date.now(), digest: null, error: err.message };
  }
  remoteCache.set(ref, entry);
  return entry;
}

// Stato già noto senza interrogare il registro (per i badge nella lista)
const containerState = new Map(); // id container -> true | false

async function containerInfo(id, { force = false } = {}) {
  const c = await inspectContainer(id);
  const ref = c.Config.Image;
  const image = await inspectImage(c.Image) || {};
  const labels = (image.Config && image.Config.Labels) || {};
  const parsed = parseRef(ref);

  const info = {
    id: c.Id,
    name: c.Name.replace(/^\//, ''),
    image: ref,
    tag: parsed ? parsed.tag : null,
    version: labels['org.opencontainers.image.version'] || labels.version || null,
    created: image.Created || null,
    digest: digestsOf(image)[0] || null,
    size: image.Size || null,
    compose: c.Config.Labels && c.Config.Labels['com.docker.compose.project']
      ? `${c.Config.Labels['com.docker.compose.project']} / ${c.Config.Labels['com.docker.compose.service']}`
      : null,
    update: { available: null, reason: null, checkedAt: null },
  };

  if (!parsed) {
    info.update.reason = 'Immagine fissata a un digest o creata in locale: non verificabile';
    return info;
  }
  if (!digestsOf(image).length) {
    info.update.reason = 'Immagine creata in locale (build): non verificabile';
    return info;
  }
  const remote = await remoteDigest(`${parsed.repo}:${parsed.tag}`, force);
  info.update.checkedAt = new Date(remote.at).toISOString();
  if (!remote.digest) {
    info.update.reason = `Impossibile contattare il registro: ${remote.error}`;
    return info;
  }
  info.update.available = !digestsOf(image).includes(remote.digest);
  containerState.set(c.Id, info.update.available);
  return info;
}

// ---- Ricreazione del container -----------------------------------------------
const deepEqual = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// Copia la configurazione del vecchio container togliendo i valori che arrivavano
// dall'immagine vecchia, così la nuova immagine può applicare i suoi (es. variabili VERSION)
function buildConfig(old, oldImageConfig, ref) {
  const cfg = JSON.parse(JSON.stringify(old.Config));
  const img = oldImageConfig || {};

  if (Array.isArray(cfg.Env) && Array.isArray(img.Env)) cfg.Env = cfg.Env.filter(e => !img.Env.includes(e));
  if (cfg.Labels && img.Labels) {
    for (const [k, v] of Object.entries(img.Labels)) if (cfg.Labels[k] === v) delete cfg.Labels[k];
  }
  for (const key of ['Cmd', 'Entrypoint', 'WorkingDir', 'User', 'Healthcheck', 'StopSignal', 'Shell', 'OnBuild']) {
    if (deepEqual(cfg[key], img[key])) delete cfg[key];
  }
  for (const key of ['ExposedPorts', 'Volumes']) {
    if (cfg[key] && img[key]) {
      for (const k of Object.keys(img[key])) delete cfg[key][k];
    }
  }
  // L'hostname predefinito è l'id breve del vecchio container: lo lasciamo rigenerare
  if (cfg.Hostname === old.Id.slice(0, 12)) delete cfg.Hostname;
  const netMode = old.HostConfig.NetworkMode || '';
  if (netMode === 'host' || netMode.startsWith('container:')) {
    delete cfg.Hostname;
    delete cfg.Domainname;
    if (netMode.startsWith('container:')) delete cfg.ExposedPorts;
  }
  cfg.Image = ref;
  return cfg;
}

// Mantiene i volumi anonimi del vecchio container (altrimenti si perderebbero i dati)
function hostConfigWithAnonVolumes(old) {
  const hc = JSON.parse(JSON.stringify(old.HostConfig));
  const declared = new Set([
    ...(hc.Binds || []).map(b => b.split(':')[1]),
    ...(hc.Mounts || []).map(m => m.Target),
  ]);
  const anon = (old.Mounts || []).filter(m => m.Type === 'volume' && /^[0-9a-f]{64}$/.test(m.Name) && !declared.has(m.Destination));
  if (anon.length) {
    hc.Mounts = [...(hc.Mounts || []), ...anon.map(m => ({ Type: 'volume', Source: m.Name, Target: m.Destination, ReadOnly: !m.RW }))];
  }
  return hc;
}

function endpointConfig(ep, oldId) {
  return {
    IPAMConfig: ep.IPAMConfig || undefined,
    Links: ep.Links || undefined,
    Aliases: (ep.Aliases || []).filter(a => a !== oldId.slice(0, 12)),
    DriverOpts: ep.DriverOpts || undefined,
  };
}

async function expectOk(promise, what) {
  const { status, data } = await promise;
  if (status >= 200 && status < 300 || status === 304) return data;
  throw new Error(`${what}: ${(data && data.message) || `errore ${status}`}`);
}

async function pullImage(repo, tag) {
  const { status, data } = await docker({
    method: 'POST',
    path: `/images/create?fromImage=${enc(repo)}&tag=${enc(tag)}`,
    timeout: 5 * 60 * 1000, // tempo massimo di inattività durante il download
  });
  const text = typeof data === 'string' ? data : JSON.stringify(data || '');
  const errLine = text.split('\n').map(l => { try { return JSON.parse(l); } catch { return null; } })
    .find(l => l && (l.error || l.errorDetail));
  if (status !== 200 || errLine) throw new Error(`Download immagine: ${errLine ? errLine.error || errLine.errorDetail.message : `errore ${status}`}`);
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

// Attende che il nuovo container sia operativo: healthcheck "healthy", oppure (senza
// healthcheck) ancora in esecuzione dopo 15 secondi.
async function waitHealthy(id, step, timeoutMs = 2 * 60 * 1000) {
  const start = Date.now();
  step('Attendo che il nuovo container sia operativo...');
  while (Date.now() - start < timeoutMs) {
    await sleep(3000);
    const c = await inspectContainer(id);
    if (!c.State.Running) throw new Error(`Il nuovo container si è fermato (codice ${c.State.ExitCode})`);
    const health = c.State.Health && c.State.Health.Status;
    if (health === 'healthy') return;
    if (health === 'unhealthy') throw new Error('Il nuovo container non risponde (healthcheck fallito)');
    if (!health && Date.now() - start > 15000) return;
  }
  throw new Error('Il nuovo container non è diventato operativo entro 2 minuti');
}

// opzioni: pull = scarica l'immagine (false se già scaricata, come nell'autoaggiornamento);
//          waitHealthy = ripristina il vecchio container se il nuovo non diventa operativo.
async function recreate(id, step, { pull = true, waitHealthy: mustBeHealthy = false } = {}) {
  const old = await inspectContainer(id);
  const ref = old.Config.Image;
  const parsed = parseRef(ref);
  if (!parsed) throw new Error('Questa immagine non può essere aggiornata automaticamente');
  const name = old.Name.replace(/^\//, '');

  // Container che usano la rete di questo (network_mode: container:...) resterebbero
  // agganciati al vecchio container eliminato: meglio non procedere
  const { data: all } = await docker({ path: '/containers/json?all=1' });
  const dependents = (Array.isArray(all) ? all : []).filter(c => {
    const mode = (c.HostConfig && c.HostConfig.NetworkMode) || '';
    return mode === `container:${old.Id}` || mode === `container:${name}`;
  });
  if (dependents.length) {
    const names = dependents.map(c => (c.Names[0] || '').replace(/^\//, '')).join(', ');
    throw new Error(`Altri container usano la sua rete (${names}): aggiornalo con docker compose`);
  }

  if (pull) {
    step(`Scarico ${parsed.repo}:${parsed.tag}...`);
    await pullImage(parsed.repo, parsed.tag);
  }

  const newImage = await inspectImage(ref);
  if (!newImage) throw new Error('Immagine scaricata non trovata');
  if (newImage.Id === old.Image) return { updated: false };

  const oldImage = await inspectImage(old.Image);
  const body = {
    ...buildConfig(old, oldImage && oldImage.Config, ref),
    HostConfig: hostConfigWithAnonVolumes(old),
  };
  const nets = Object.entries((old.NetworkSettings && old.NetworkSettings.Networks) || {});
  const netMode = old.HostConfig.NetworkMode || '';
  const ownNetworks = !(netMode === 'host' || netMode === 'none' || netMode.startsWith('container:'));
  if (ownNetworks && nets.length) {
    const [firstName, firstEp] = nets[0];
    body.NetworkingConfig = { EndpointsConfig: { [firstName]: endpointConfig(firstEp, old.Id) } };
  }

  const wasRunning = old.State.Running;
  const backupName = `${name}-lanterna-old-${crypto.randomBytes(3).toString('hex')}`;
  let newId = null;

  step('Fermo il container...');
  if (wasRunning) await expectOk(docker({ method: 'POST', path: `/containers/${enc(old.Id)}/stop?t=30`, timeout: 60000 }), 'Stop');
  await expectOk(docker({ method: 'POST', path: `/containers/${enc(old.Id)}/rename?name=${enc(backupName)}` }), 'Rinomina');

  try {
    step('Ricreo il container con la nuova immagine...');
    const created = await expectOk(docker({ method: 'POST', path: `/containers/create?name=${enc(name)}`, body, timeout: 60000 }), 'Creazione');
    newId = created.Id;
    if (ownNetworks) {
      for (const [netName, ep] of nets.slice(1)) {
        await expectOk(docker({
          method: 'POST', path: `/networks/${enc(netName)}/connect`,
          body: { Container: newId, EndpointConfig: endpointConfig(ep, old.Id) },
        }), `Collegamento rete ${netName}`);
      }
    }
    if (wasRunning) {
      step('Avvio...');
      await expectOk(docker({ method: 'POST', path: `/containers/${enc(newId)}/start`, timeout: 60000 }), 'Avvio');
      if (mustBeHealthy) await waitHealthy(newId, step);
    }
  } catch (err) {
    // Ripristino: torna il vecchio container esattamente com'era
    step('Errore, ripristino il container precedente...');
    if (newId) await docker({ method: 'DELETE', path: `/containers/${enc(newId)}?force=true` }).catch(() => {});
    await docker({ method: 'POST', path: `/containers/${enc(old.Id)}/rename?name=${enc(name)}` }).catch(() => {});
    if (wasRunning) await docker({ method: 'POST', path: `/containers/${enc(old.Id)}/start`, timeout: 60000 }).catch(() => {});
    throw err;
  }

  // Volumi (v=false) mai cancellati: rimuoviamo solo il vecchio container
  await docker({ method: 'DELETE', path: `/containers/${enc(old.Id)}?v=false` }).catch(() => {});
  remoteCache.delete(`${parsed.repo}:${parsed.tag}`);
  containerState.delete(old.Id);
  containerState.set(newId, false);

  step('Pulizia delle immagini inutilizzate...');
  let reclaimed = 0;
  try {
    const pruned = await expectOk(docker({
      method: 'POST', path: `/images/prune?filters=${enc(JSON.stringify({ dangling: ['true'] }))}`, timeout: 120000,
    }), 'Pulizia');
    reclaimed = (pruned && pruned.SpaceReclaimed) || 0;
  } catch (err) {
    console.warn('Pulizia immagini non riuscita:', err.message);
  }
  return { updated: true, newId, reclaimed };
}

// ---- Job di aggiornamento ----------------------------------------------------
// Un aggiornamento alla volta; i job conclusi restano consultabili per 1 ora.
const jobs = new Map();
let running = null;

function startUpdate(containerId, containerName) {
  if (running) throw new Error(`È già in corso l'aggiornamento di "${running.name}"`);
  for (const [k, j] of jobs) if (j.finishedAt && Date.now() - j.finishedAt > 60 * 60 * 1000) jobs.delete(k);

  const job = { id: crypto.randomBytes(6).toString('hex'), containerId, name: containerName, status: 'running', step: 'Avvio...', result: null, error: null, finishedAt: null };
  jobs.set(job.id, job);
  running = job;
  console.log(`Aggiornamento container "${containerName}" avviato`);

  recreate(containerId, s => { job.step = s; })
    .then(result => {
      job.status = 'done';
      job.result = result;
      job.step = result.updated ? 'Aggiornato' : 'Era già aggiornato';
      console.log(`Aggiornamento "${containerName}": ${job.step}`);
    })
    .catch(err => {
      job.status = 'error';
      job.error = err.message;
      console.error(`Aggiornamento "${containerName}" fallito:`, err.message);
    })
    .finally(() => {
      job.finishedAt = Date.now();
      running = null;
    });
  return job;
}

module.exports = {
  containerInfo, containerState, startUpdate, getJob: id => jobs.get(id) || null,
  // usati dall'autoaggiornamento di Lanterna (lib/selfUpdate.js e updater.js)
  recreate, parseRef, inspectContainer, inspectImage, pullImage, docker,
};
