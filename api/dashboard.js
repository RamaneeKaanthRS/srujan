import { getDevice, getDeviceToken, requireSession } from './_lib/store.js';

export default function handler(req, res) {
  if (req.method !== 'GET') {
    return res.status(405).json({ detail: 'Method not allowed.' });
  }
  const deviceToken = getDeviceToken(req);
  if (!deviceToken) {
    return res.status(400).json({ detail: 'Missing or invalid X-Device-Token.' });
  }
  const sess = requireSession(req, deviceToken);
  if (!sess) {
    return res.status(401).json({ detail: 'Session expired or invalid.' });
  }
  const device = getDevice(deviceToken, req);
  return res.status(200).json({
    status: 'authenticated',
    phase: device.phase,
    keyword_set: Boolean(device.keyword),
    history: device.history || [],
    session_expires_in: Math.max(0, Math.floor(sess.exp - Date.now() / 1000)),
  });
}
