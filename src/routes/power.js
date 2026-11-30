// Riavvio / spegnimento dell'host tramite systemd-logind su D-Bus.
// Non serve più montare la root dell'host in scrittura né usare chroot.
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

  console.warn(`Richiesto ${req.params.action} dell'host da ${req.ip}`);
  res.json({ success: true });
  setTimeout(() => {
    logind(method).catch(err => console.error(`Errore ${req.params.action}:`, err.message));
  }, 1000);
});

module.exports = router;
