// Scheda di rete principale dell'host e traffico (vedi lib/netStats.js).
const express = require('express');
const net = require('../lib/netStats');

const router = express.Router();

// Le informazioni sulla scheda cambiano di rado: piccola cache per non rileggere
// i file del kernel a ogni richiesta (più schede aperte, più dispositivi...).
let cache = { at: 0, data: null };

router.get('/network', (req, res) => {
  if (Date.now() - cache.at > 10 * 1000) {
    try {
      cache = { at: Date.now(), data: { available: true, ...net.ifaceInfo() } };
    } catch (err) {
      cache = { at: Date.now(), data: { available: false } };
    }
  }
  res.json({ ...cache.data, rate: net.getRate() });
});

router.get('/network/traffic', (req, res) => res.json(net.traffic()));

module.exports = router;
