// Stato Tailscale tramite LocalAPI sul socket di tailscaled (non serve la CLI nell'immagine).
const express = require('express');
const config = require('../config');
const { request } = require('../lib/unixHttp');

const router = express.Router();

// Peer con traffico recente verso questo server ("Active" nella LocalAPI):
// sono i dispositivi che in questo momento stanno usando la connessione.
function activePeers(data) {
  const users = data.User || {};
  return Object.values(data.Peer || {})
    .filter(p => p.Online && p.Active)
    .map(p => {
      const user = users[p.UserID];
      const tags = (p.Tags || []).map(t => t.replace(/^tag:/, ''));
      return {
        name: p.HostName || (p.DNSName || '').split('.')[0] || 'sconosciuto',
        os: p.OS || null,
        user: tags.length ? null : (user && (user.DisplayName || user.LoginName)) || null,
        login: tags.length ? null : (user && user.LoginName) || null,
        tags,
        ip: (p.TailscaleIPs || [])[0] || null,
        // CurAddr valorizzato = connessione diretta; altrimenti passa da un relay DERP
        direct: Boolean(p.CurAddr),
        relay: p.CurAddr ? null : p.Relay || null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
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
      peers: data.BackendState === 'Running' ? activePeers(data) : [],
      online: Object.values(data.Peer || {}).filter(p => p.Online).length,
    });
  } catch (err) {
    res.json({ available: false, running: false, state: 'Unavailable' });
  }
});

module.exports = router;
