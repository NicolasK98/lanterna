// Riavvio / spegnimento dell'host tramite systemd-logind su D-Bus.
// Non serve più montare la root dell'host in scrittura né usare chroot.
const fs = require('fs');
const path = require('path');
const express = require('express');
const { execFile } = require('child_process');
const config = require('../config');
const scheduler = require('../lib/powerSchedule');

const router = express.Router();

const METHODS = { reboot: 'Reboot', poweroff: 'PowerOff' };

function logind(method) {
  return new Promise((resolve, reject) => {
    execFile('dbus-send', [
      '--system', '--print-reply',
      '--dest=org.freedesktop.login1',
      '/org/freedesktop/login1',
      `org.freedesktop.login1.Manager.${method}`,
      'boolean:false',
    ], { timeout: 10000 }, (err, stdout, stderr) => (err ? reject(new Error(stderr || err.message)) : resolve(stdout)));
  });
}

// Le programmazioni partono solo se le azioni di alimentazione sono abilitate
if (config.powerEnabled) scheduler.init(action => logind(METHODS[action]));

router.get('/power', (req, res) => res.json({ enabled: config.powerEnabled }));

// ---- Stato: boot id e "riavvio consigliato" -------------------------------------
const host = (...p) => path.join(config.hostRoot, ...p);
const read = p => { try { return fs.readFileSync(p, 'utf8'); } catch { return null; } };

// Su Debian/Ubuntu gli aggiornamenti che richiedono un riavvio (kernel, libc...) creano
// /run/reboot-required. /var/run è un collegamento a /run: si legge direttamente /run dell'host.
function rebootRequired() {
  let since;
  try { since = fs.statSync(host('run/reboot-required')).mtime.toISOString(); } catch { return null; }
  const pkgs = [...new Set((read(host('run/reboot-required.pkgs')) || '').split('\n').map(s => s.trim()).filter(Boolean))];
  return { since, pkgs };
}

// Il boot id cambia a ogni avvio dell'host: la pagina lo usa per capire quando un riavvio è concluso
router.get('/power/status', (req, res) => res.json({
  bootId: (read(host('proc/sys/kernel/random/boot_id')) || '').trim() || null,
  rebootRequired: rebootRequired(),
}));

// ---- Programmazione ------------------------------------------------------------
router.get('/power/schedule', (req, res) => res.json(scheduler.get()));

router.post('/power/schedule', (req, res) => {
  if (!config.powerEnabled) return res.status(403).json({ error: 'Azioni di alimentazione disabilitate' });
  try {
    const { action, time, repeat } = req.body || {};
    const result = scheduler.set({ action, time, repeat });
    console.warn(`Programmazione impostata da ${req.ip}`);
    res.json(result);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.delete('/power/schedule', (req, res) => {
  scheduler.cancel();
  res.json(scheduler.get());
});

// ---- Azione immediata ------------------------------------------------------------
router.post('/power/:action', (req, res) => {
  const method = METHODS[req.params.action];
  if (!method) return res.status(400).json({ error: 'Azione non valida' });
  if (!config.powerEnabled) return res.status(403).json({ error: 'Azioni di alimentazione disabilitate' });
  // Conferma esplicita: il body deve ripetere l'azione
  if (!req.body || req.body.confirm !== req.params.action) {
    return res.status(400).json({ error: 'Conferma mancante' });
  }

  const by = (req.device && req.device.name) || req.ip;
  console.warn(`Richiesto ${req.params.action} dell'host da ${by}`);
  res.json({ success: true });
  setTimeout(() => {
    logind(method).catch(err => console.error(`Errore ${req.params.action}:`, err.message));
  }, 1000);
});

module.exports = router;
