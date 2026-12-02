// Attività dei dischi fisici nelle ultime 24 ore (vedi lib/diskActivity.js).
const express = require('express');
const activity = require('../lib/diskActivity');
const { wearFor } = require('../lib/smart');

const router = express.Router();

router.get('/disks/activity', (req, res) => {
  res.json(activity.activity().map(d => ({ ...d, wear: wearFor(d.name) })));
});

module.exports = router;
