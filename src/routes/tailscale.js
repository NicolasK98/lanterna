// Stato Tailscale tramite LocalAPI sul socket di tailscaled (non serve la CLI nell'immagine).
const express = require('express');
const config = require('../config');
const { request } = require('../lib/unixHttp');

const router = express.Router();

// Dispositivi online della tailnet. Per ciascuno si indica se in questo momento scambia
// traffico con il server ("in uso"). Il solo campo "Active" della LocalAPI non basta: resta
// falso per un dispositivo collegato ma fermo e a volte anche durante brevi pause del
// traffico, quindi si guardano anche i byte scambiati e l'ultimo handshake WireGuard.
const HANDSHAKE_RECENT_MS = 3 * 60 * 1000;
const lastBytes = new Map(); // id del peer -> rx + tx alla richiesta precedente

function peers(data) {
  const users = data.User || {};
  const now = Date.now();
  const seen = new Set();
  const list = Object.values(data.Peer || {}).map(p => {
    const id = p.PublicKey || p.ID || p.HostName;
    seen.add(id);
    const bytes = (p.RxBytes || 0) + (p.TxBytes || 0);
    const prev = lastBytes.get(id);
    lastBytes.set(id, bytes);
    const hs = p.LastHandshake ? Date.parse(p.LastHandshake) : NaN;
    const inUse = Boolean(p.Active)
      || (prev != null && bytes > prev)
      || (Number.isFinite(hs) && hs > 0 && now - hs < HANDSHAKE_RECENT_MS);
    return { p, inUse };
  })
    // Online, oppure con traffico in corso. Esclusi i nodi di uscita Mullvad (hanno "Location"),
    // che sono centinaia e sempre online, a meno che non siano in uso.
    .filter(({ p, inUse }) => inUse || (p.Online && !p.Location))
    .map(({ p, inUse }) => {
      const user = users[p.UserID];
      const tags = (p.Tags || []).map(t => t.replace(/^tag:/, ''));
      return {
        name: p.HostName || (p.DNSName || '').split('.')[0] || 'sconosciuto',
        os: p.OS || null,
        user: tags.length ? null : (user && (user.DisplayName || user.LoginName)) || null,
        login: tags.length ? null : (user && user.LoginName) || null,
        tags,
        ip: (p.TailscaleIPs || [])[0] || null,
        inUse,
        // CurAddr valorizzato = connessione diretta; altrimenti passa da un relay DERP
        direct: Boolean(p.CurAddr),
        relay: p.CurAddr ? null : p.Relay || null,
      };
    })
    .sort((a, b) => (b.inUse - a.inUse) || a.name.localeCompare(b.name));
  for (const id of lastBytes.keys()) if (!seen.has(id)) lastBytes.delete(id);
  return list;
}

router.get('/tailscale', async (req, res) => {
  try {
    const { status, data } = await request(config.tailscaleSocket, {
      path: '/localapi/v0/status',
      headers: { Host: 'local-tailscaled.sock' },
    });
    if (status !== 200 || !data) throw new Error(`LocalAPI ha risposto ${status}`);
    res.json({
      available: true,
      running: data.BackendState === 'Running',
      state: data.BackendState,
      hostname: data.Self ? data.Self.HostName : null,
      ips: data.Self ? data.Self.TailscaleIPs || [] : [],
      peers: data.BackendState === 'Running' ? peers(data) : [],
    });
  } catch (err) {
    res.json({ available: false, running: false, state: 'Unavailable' });
  }
});

module.exports = router;
