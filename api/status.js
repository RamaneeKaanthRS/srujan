import { getDevice, getDeviceToken, lockedFor } from './_lib/store.js';

export default function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ detail: 'Method not allowed.' });
  }
  const deviceToken = getDeviceToken(req);
  if (!deviceToken) {
    return res.status(400).json({ detail: 'Missing or invalid X-Device-Token.' });
  }
  const device = getDevice(deviceToken, req);
  return res.status(200).json({
    phase: device.phase,
    locked_for: lockedFor(device),
  });
}
