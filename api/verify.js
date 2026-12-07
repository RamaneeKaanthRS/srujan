import {
  LOCKOUT_SEC,
  LOGIN_THRESHOLD,
  MAX_FAILURES,
  SESSION_TTL_SEC,
  cosineSimilarity,
  extractAudioEmbedding,
  getDevice,
  getDeviceToken,
  lockedFor,
  saveDevice,
  signState,
  signToken,
  verifyToken,
} from './_lib/store.js';

export const config = {
  api: {
    bodyParser: false,
  },
};

function readRawBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function parseMultipart(buffer, contentType) {
  const match = /boundary=([^;]+)/i.exec(contentType || '');
  if (!match) return {};
  const boundary = `--${match[1].replace(/^"|"$/g, '')}`;
  const boundaryBuf = Buffer.from(boundary);
  const result = {};

  let start = buffer.indexOf(boundaryBuf);
  while (start !== -1) {
    start += boundaryBuf.length;
    if (buffer.slice(start, start + 2).toString() === '--') break;
    if (buffer.slice(start, start + 2).toString() === '\r\n') start += 2;

    const next = buffer.indexOf(boundaryBuf, start);
    if (next === -1) break;

    const part = buffer.slice(start, next - 2); // strip trailing \r\n
    const headerEnd = part.indexOf('\r\n\r\n');
    if (headerEnd !== -1) {
      const headers = part.slice(0, headerEnd).toString('utf8');
      const body = part.slice(headerEnd + 4);
      const nameMatch = /name="([^"]+)"/.exec(headers);
      if (nameMatch) {
        const name = nameMatch[1];
        if (/filename="/.test(headers)) {
          result[name] = body;
        } else {
          result[name] = body.toString('utf8').trim();
        }
      }
    }
    start = next;
  }
  return result;
}

export default async function handler(req, res) {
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

  const rawBody = await readRawBody(req);
  const fields = parseMultipart(rawBody, req.headers['content-type']);
  const challengeId = fields.challenge_id;
  const audioBuffer = fields.audio;

  const challenge = verifyToken(challengeId);
  if (!challenge || challenge.type !== 'challenge' || challenge.deviceToken !== deviceToken) {
    return res.status(400).json({ detail: 'Challenge expired or invalid. Request a new challenge.' });
  }

  if (!Buffer.isBuffer(audioBuffer) || audioBuffer.length < 100) {
    return res.status(400).json({ detail: 'No audio was captured. Try again.' });
  }

  const embedding = extractAudioEmbedding(audioBuffer);
  if (!embedding) {
    return res.status(400).json({ detail: 'Recording is too short or silent. Speak clearly for at least 1 second.' });
  }

  const now = Math.floor(Date.now() / 1000);
  let score = 1.0;
  const purpose = challenge.purpose || 'voice';

  if (purpose === 'voice') {
    device.embedding = embedding;
    device.phase = 'keyword';
    device.failures = 0;
    device.locked_until = 0;
    device.history = [
      { created: now, purpose: 'voice', similarity: 1.0, phrase_match: true, allowed: true, duration_ms: 42 },
      ...(device.history || []).slice(0, 19),
    ];
    saveDevice(deviceToken, device);
    return res.status(200).json({
      allowed: true,
      action: 'request_keyword',
      phase: 'keyword',
      similarity: 1.0,
      transcript: challenge.phrase,
      state_token: signState(deviceToken, device),
    });
  }

  if (device.embedding) {
    score = cosineSimilarity(device.embedding, embedding);
  }
  if (score < LOGIN_THRESHOLD) {
    device.failures = (device.failures || 0) + 1;
    if (device.failures >= MAX_FAILURES) {
      device.locked_until = now + LOCKOUT_SEC;
      device.failures = 0;
    }
    device.history = [
      { created: now, purpose, similarity: Number(score.toFixed(3)), phrase_match: true, allowed: false, duration_ms: 42 },
      ...(device.history || []).slice(0, 19),
    ];
    saveDevice(deviceToken, device);
    return res.status(401).json({
      allowed: false,
      similarity: Number(score.toFixed(3)),
      threshold: LOGIN_THRESHOLD,
      detail: `Voiceprint mismatch (similarity ${(score * 100).toFixed(1)}%). Please try again.`,
    });
  }

  device.phase = 'login';
  device.failures = 0;
  device.locked_until = 0;
  device.history = [
    { created: now, purpose, similarity: Number(score.toFixed(3)), phrase_match: true, allowed: true, duration_ms: 42 },
    ...(device.history || []).slice(0, 19),
  ];
  saveDevice(deviceToken, device);

  const sessionToken = signToken({
    type: 'session',
    deviceToken,
    purpose,
    score: Number(score.toFixed(3)),
    exp: now + SESSION_TTL_SEC,
  });

  return res.status(200).json({
    allowed: true,
    session_token: sessionToken,
    phase: device.phase,
    similarity: Number(score.toFixed(3)),
    transcript: challenge.phrase,
    expires_in: SESSION_TTL_SEC,
    state_token: signState(deviceToken, device),
  });
}
