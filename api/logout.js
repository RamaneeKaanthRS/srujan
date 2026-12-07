import { getDeviceToken, requireSession } from './_lib/store.js';

export default function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ detail: 'Method not allowed.' });
  }
  const deviceToken = getDeviceToken(req);
  if (!deviceToken) {
    return res.status(400).json({ detail: 'Missing or invalid X-Device-Token.' });
  }
  // Stateless session: client clears sessionStorage; acknowledge logout.
  requireSession(req, deviceToken);
  return res.status(200).json({ ok: true });
}
