// Aiutante dell'autoaggiornamento: gira in un container temporaneo creato dalla NUOVA
// immagine di Lanterna (vedi lib/selfUpdate.js) e si elimina da solo alla fine.
//
// Ferma la vecchia Lanterna, la ricrea con la stessa configurazione e la nuova immagine,
// attende che l'healthcheck dica "healthy"; in caso di problemi rimette in funzione la
// vecchia. L'esito finisce in /data/self-update.json, che la pagina legge al ricaricamento.
const fs = require('fs');
const path = require('path');
const config = require('./config');
const updates = require('./lib/containerUpdate');

const target = process.env.LANTERNA_TARGET;
const from = process.env.LANTERNA_FROM || null;
const to = process.env.LANTERNA_TO || null;
const statusFile = path.join(config.dataDir, 'self-update.json');

function write(s) {
  try {
    fs.writeFileSync(statusFile, JSON.stringify({ ...s, from, to, at: new Date().toISOString() }));
  } catch { /* cartella dati non montata: resta solo il log */ }
}

async function main() {
  if (!target) throw new Error('LANTERNA_TARGET mancante');
  // Lascia a Lanterna il tempo di rispondere alla pagina prima di essere fermata
  await new Promise(r => setTimeout(r, 2000));
  const step = s => {
    console.log(s);
    write({ state: 'restarting', step: s });
  };
  const result = await updates.recreate(target, step, { pull: false, waitHealthy: true });
  write({ state: 'done', updated: result.updated, reclaimed: result.reclaimed || 0 });
  console.log(result.updated ? `Lanterna aggiornata a v${to}` : 'Lanterna era già aggiornata');
}

main().catch(err => {
  // recreate() ha già rimesso in funzione la vecchia Lanterna
  console.error('Aggiornamento non riuscito:', err.message);
  write({ state: 'error', error: err.message, rolledBack: true });
  process.exitCode = 1;
});
