import { deleteDevice, getDeviceToken } from './_lib/store.js';

export default function handler(req, res) {
  if (req.method !== 'DELETE') {
    return res.status(405).json({ detail: 'Method not allowed.' });
  }
  const deviceToken = getDeviceToken(req);
  if (!deviceToken) {
    return res.status(400).json({ detail: 'Missing or invalid X-Device-Token.' });
  }
  deleteDevice(deviceToken);
  return res.status(200).json({ ok: true, phase: 'voice' });
}
