import {
  CHALLENGE_TTL_SEC,
  getDevice,
  getDeviceToken,
  lockedFor,
  pickChallengeWords,
  saveDevice,
  signToken,
} from './_lib/store.js';

export default function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ detail: 'Method not allowed.' });
  }
  const deviceToken = getDeviceToken(req);
  if (!deviceToken) {
    return res.status(400).json({ detail: 'Missing or invalid X-Device-Token.' });
  }

  const device = getDevice(deviceToken);
  const rem = lockedFor(device);
  if (rem > 0) {
    return res.status(429).json({
      detail: `Too many failed attempts. Try again in ${rem}s.`,
    });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const mode = device.phase === 'enrolled' ? 'login' : 'enroll';

  let keyword = device.keyword;
  if (mode === 'enroll') {
    const rawKw = typeof body.keyword === 'string' ? body.keyword.trim() : '';
    if (!rawKw || rawKw.length < 2) {
      return res.status(400).json({ detail: 'Please provide a secret keyword (at least 2 characters).' });
    }
    keyword = rawKw.toLowerCase();
    device.keyword = keyword;
    saveDevice(deviceToken, device);
  }

  const words = pickChallengeWords(3);
  const phrase = mode === 'enroll'
    ? `[your keyword] ${words.join(' ')}`
    : `${keyword} ${words.join(' ')}`;

  const exp = Math.floor(Date.now() / 1000) + CHALLENGE_TTL_SEC;
  const challengeId = signToken({
    type: 'challenge',
    deviceToken,
    mode,
    keyword,
    words,
    phrase,
    exp,
  });

  return res.status(200).json({
    challenge_id: challengeId,
    phrase,
    mode,
    expires_in: CHALLENGE_TTL_SEC,
  });
}
