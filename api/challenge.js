import {
  CHALLENGE_TTL_SEC,
  getDevice,
  getDeviceToken,
  lockedFor,
  pickChallengeWords,
  saveDevice,
  signState,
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

  const device = getDevice(deviceToken, req);
  const rem = lockedFor(device);
  if (rem > 0) {
    return res.status(429).json({
      detail: `Too many failed attempts. Try again in ${rem}s.`,
    });
  }

  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : (req.body || {});
  const purpose = device.phase || 'voice';

  let keyword = device.keyword;
  if (purpose === 'keyword') {
    const rawKw = typeof body.keyword === 'string' ? body.keyword.trim() : '';
    if (!rawKw || rawKw.length < 3) {
      return res.status(400).json({ detail: 'Please provide a secret keyword (3–24 letters).' });
    }
    keyword = rawKw.toLowerCase();
    device.keyword = keyword;
    saveDevice(deviceToken, device);
  }

  const wordList = pickChallengeWords(3);
  const words = wordList.join(' ');
  const phrase =
    purpose === 'voice'
      ? words
      : purpose === 'keyword'
        ? `${keyword} ${words}`
        : `[your keyword] ${words}`;

  const exp = Math.floor(Date.now() / 1000) + CHALLENGE_TTL_SEC;
  const challengeId = signToken({
    type: 'challenge',
    deviceToken,
    purpose,
    keyword,
    words,
    phrase,
    exp,
  });

  return res.status(200).json({
    challenge_id: challengeId,
    phrase,
    words,
    purpose,
    expires_in: CHALLENGE_TTL_SEC,
    state_token: signState(deviceToken, device),
  });
}
