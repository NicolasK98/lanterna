// Gestione container tramite Docker Engine API (socket), senza CLI né shell.
const express = require('express');
const os = require('os');
const si = require('systeminformation');
const config = require('../config');
const { request } = require('../lib/unixHttp');
const updates = require('../lib/containerUpdate');

const router = express.Router();
const docker = opts => request(config.dockerSocket, opts);

const ACTIONS = new Set(['start', 'stop', 'restart']);
// Id del container in cui gira Lanterna (l'hostname di default è l'id breve)
const selfId = os.hostname();

async function listContainers() {
  const { status, data } = await docker({ path: '/containers/json?all=1' });
  if (status !== 200 || !Array.isArray(data)) throw new Error('Risposta Docker non valida');
  return data.map(c => ({
    id: c.Id,
    name: (c.Names && c.Names[0] || '').replace(/^\//, ''),
    image: c.Image,
    state: c.State,        // running, exited, restarting, paused...
    status: c.Status,      // es. "Up 3 hours"
    running: c.State === 'running',
    self: c.Id.startsWith(selfId),
    // Esito dell'ultimo controllo aggiornamenti (null = mai controllato)
    update: updates.containerState.has(c.Id) ? updates.containerState.get(c.Id) : null,
  })).sort((a, b) => a.name.localeCompare(b.name));
}

router.get('/containers', async (req, res) => {
  try {
    res.json(await listContainers());
  } catch (err) {
    console.error('Errore lista container:', err.message);
    res.status(502).json({ error: 'Impossibile contattare Docker' });
  }
});

// RAM usata da un container, calcolata come fa "docker stats" (esclusa la page cache)
async function containerMemory(id) {
  try {
    const { status, data } = await docker({
      path: `/containers/${encodeURIComponent(id)}/stats?stream=false&one-shot=true`,
      timeout: 5000,
    });
    if (status !== 200 || !data || !data.memory_stats) return null;
    const m = data.memory_stats;
    const s = m.stats || {};
    const cache = s.inactive_file ?? s.total_inactive_file ?? 0; // cgroup v2 / v1
    return typeof m.usage === 'number' ? Math.max(0, m.usage - cache) : null;
  } catch {
    return null;
  }
}

router.get('/containers/memory', async (req, res) => {
  try {
    const [containers, mem] = await Promise.all([listContainers(), si.mem()]);
    const running = containers.filter(c => c.running);
    const usages = await Promise.all(running.map(c => containerMemory(c.id)));
    res.json({
      total: mem.total,
      used: mem.active, // RAM usata dall'intero host
      containers: running
        .map((c, i) => ({ id: c.id, name: c.name, usage: usages[i] }))
        .filter(c => c.usage !== null),
    });
  } catch (err) {
    console.error('Errore memoria container:', err.message);
    res.status(502).json({ error: 'Impossibile leggere la memoria dei container' });
  }
});

// ---- Versioni e aggiornamenti ---------------------------------------------------
async function findContainer(idOrName) {
  const containers = await listContainers();
  return containers.find(c => c.id === idOrName || c.name === idOrName) || null;
}

// Controlla tutti i container uno alla volta (per non sovraccaricare i registri)
router.post('/containers/check-updates', async (req, res) => {
  try {
    const containers = await listContainers();
    const result = {};
    for (const c of containers) {
      try {
        const info = await updates.containerInfo(c.id, { force: true });
        result[c.id] = info.update.available;
      } catch {
        result[c.id] = null;
      }
    }
    res.json(result);
  } catch (err) {
    console.error('Errore controllo aggiornamenti:', err.message);
    res.status(502).json({ error: 'Impossibile contattare Docker' });
  }
});

router.get('/containers/jobs/:jobId', (req, res) => {
  const job = updates.getJob(req.params.jobId);
  if (!job) return res.status(404).json({ error: 'Operazione non trovata' });
  res.json(job);
});

router.get('/containers/:id/info', async (req, res) => {
  try {
    const target = await findContainer(req.params.id);
    if (!target) return res.status(404).json({ error: 'Container non trovato' });
    const info = await updates.containerInfo(target.id, { force: req.query.force === '1' });
    res.json({ ...info, self: target.self });
  } catch (err) {
    console.error('Errore info container:', err.message);
    res.status(502).json({ error: 'Impossibile leggere le informazioni del container' });
  }
});

router.post('/containers/:id/update', async (req, res) => {
  try {
    const target = await findContainer(req.params.id);
    if (!target) return res.status(404).json({ error: 'Container non trovato' });
    if (target.self) {
      return res.status(400).json({ error: 'Lanterna si aggiorna dal pulsante in alto quando esce una nuova versione' });
    }
    res.json(updates.startUpdate(target.id, target.name));
  } catch (err) {
    res.status(409).json({ error: err.message });
  }
});

router.post('/containers/:id/:action', async (req, res) => {
  const { id, action } = req.params;
  if (!ACTIONS.has(action)) return res.status(400).json({ error: 'Azione non valida' });

  try {
    // Accettiamo solo container che esistono davvero (per id o nome)
    const containers = await listContainers();
    const target = containers.find(c => c.id === id || c.name === id);
    if (!target) return res.status(404).json({ error: 'Container non trovato' });
    if (target.self && action === 'stop') {
      return res.status(400).json({ error: 'Lanterna non può fermare se stessa' });
    }
    // Riavviando se stessa Lanterna verrebbe fermata prima di poter rispondere ("Failed to fetch"):
    // si risponde subito e il riavvio parte un attimo dopo. La pagina attende che torni online.
    if (target.self && action === 'restart') {
      res.json({ success: true, self: true });
      setTimeout(() => {
        docker({ method: 'POST', path: `/containers/${encodeURIComponent(target.id)}/restart`, timeout: 60000 })
          .catch(err => console.error('Errore riavvio di Lanterna:', err.message));
      }, 500);
      return;
    }

    const { status, data } = await docker({
      method: 'POST',
      path: `/containers/${encodeURIComponent(target.id)}/${action}`,
      timeout: 60000,
    });
    // 204 = ok, 304 = già nello stato richiesto
    if (status === 204 || status === 304) return res.json({ success: true });
    res.status(502).json({ error: (data && data.message) || `Docker ha risposto ${status}` });
  } catch (err) {
    console.error(`Errore ${action} container:`, err.message);
    res.status(502).json({ error: 'Impossibile contattare Docker' });
  }
});

module.exports = router;
