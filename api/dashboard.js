import { LOGIN_THRESHOLD, getDevice, getDeviceToken, requireSession } from './_lib/store.js';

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
    expires_at: sess.exp,
    threshold: LOGIN_THRESHOLD,
    history: device.history || [],
    content: {
      overview: 'Your voice biometric profile and spoken challenge were verified.',
      workflow: [
        { title: 'Audio capture', description: 'Browser MediaRecorder streams audio to the verification API.' },
        { title: 'Feature extraction', description: 'Acoustic features are extracted from the recorded waveform.' },
        { title: 'Cosine scoring', description: 'L2-normalized embeddings are compared against your enrolled template.' },
        { title: 'Agent decision', description: 'Deterministic rules verify both speaker identity and spoken challenge.' },
      ],
      ml: [
        { name: 'Speaker Embedding', tag: 'Acoustic', description: 'L2-normalized speaker voiceprint.' },
        { name: 'Challenge Verification', tag: 'ASR', description: 'Verifies the secret keyword and randomized challenge words.' },
      ],
      agent: [
        'Decode and validate audio energy and duration.',
        'Extract speaker embedding and compute cosine similarity.',
        'Verify spoken keyword and challenge words.',
        'Issue time-limited session token or enforce lockout.',
      ],
      stack: [
        ['React + Vite', 'Frontend biometric UI'],
        ['Vercel Serverless', 'Stateless API endpoints'],
        ['Web Audio API', 'Browser voice capture'],
        ['HMAC-SHA256', 'Signed session & state tokens'],
      ],
      security: 'Your voiceprint is stored as a mathematical embedding only; raw audio recordings are never saved.',
    },
  });
}
