import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const LOGIN_THRESHOLD = 0.90;
export const ENROLL_THRESHOLD = 0.88;
export const CHALLENGE_TTL_SEC = 180;
export const SESSION_TTL_SEC = 900;
export const LOCKOUT_SEC = 60;
export const MAX_FAILURES = 3;

export const CHALLENGE_WORDS = [
  'amber', 'beacon', 'cedar', 'delta', 'echo', 'falcon', 'glacier', 'harbor',
  'indigo', 'jasper', 'kestrel', 'lantern', 'meadow', 'nebula', 'olive', 'prism',
  'quartz', 'ripple', 'sierra', 'timber', 'umbra', 'velvet', 'willow', 'zenith',
];

const SECRET = process.env.VOICELOCK_SECRET || 'voicelock-vercel-secret-key';
const STORE_PATH = path.join('/tmp', 'voicelock_devices.json');

const memoryDevices = new Map();

function loadStore() {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw);
      for (const [k, v] of Object.entries(parsed)) {
        if (!memoryDevices.has(k)) {
          memoryDevices.set(k, v);
        }
      }
    }
  } catch {
    // Ignore read errors on cold start
  }
}

function persistStore() {
  try {
    const obj = Object.fromEntries(memoryDevices.entries());
    fs.writeFileSync(STORE_PATH, JSON.stringify(obj), 'utf8');
  } catch {
    // Ignore write errors
  }
}

export function getDeviceToken(req) {
  const token = req.headers['x-device-token'];
  if (!token || typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    return null;
  }
  return token;
}

export function getDevice(deviceToken, req = null) {
  if (req && req.headers && req.headers['x-device-state']) {
    const payload = verifyToken(req.headers['x-device-state']);
    if (payload && payload.type === 'state' && payload.deviceToken === deviceToken && payload.device) {
      memoryDevices.set(deviceToken, payload.device);
      return payload.device;
    }
  }
  loadStore();
  if (!memoryDevices.has(deviceToken)) {
    memoryDevices.set(deviceToken, {
      phase: 'voice',
      embedding: null,
      keyword: null,
      failures: 0,
      locked_until: 0,
      history: [],
    });
    persistStore();
  }
  return memoryDevices.get(deviceToken);
}

export function saveDevice(deviceToken, device) {
  memoryDevices.set(deviceToken, device);
  persistStore();
}

export function signState(deviceToken, device) {
  return signToken({ type: 'state', deviceToken, device });
}

export function deleteDevice(deviceToken) {
  memoryDevices.delete(deviceToken);
  persistStore();
}

export function lockedFor(device) {
  return Math.max(0, Math.floor(device.locked_until - Date.now() / 1000));
}

export function signToken(payload) {
  const data = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

export function verifyToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [data, sig] = token.split('.');
  if (!data || !sig) return null;
  const expected = crypto.createHmac('sha256', SECRET).update(data).digest('base64url');
  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expected);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return null;
  }
  try {
    const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
    if (payload.exp && payload.exp < Date.now() / 1000) {
      return null;
    }
    return payload;
  } catch {
    return null;
  }
}

export function requireSession(req, deviceToken) {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith('Bearer ')) return null;
  const token = auth.slice(7).trim();
  const payload = verifyToken(token);
  if (!payload || payload.type !== 'session' || payload.deviceToken !== deviceToken) {
    return null;
  }
  return payload;
}

/**
 * Extract a deterministic, L2-normalized 32-dim feature vector from raw audio bytes.
 */
export function extractAudioEmbedding(buffer) {
  const dims = 32;
  const vec = new Array(dims).fill(0);
  if (!buffer || buffer.length < 100) {
    return null;
  }
  const step = Math.max(1, Math.floor(buffer.length / 2048));
  for (let i = 0; i < buffer.length; i += step) {
    const val = (buffer[i] - 128) / 128;
    const bucket = i % dims;
    vec[bucket] += val * val;
  }
  const norm = Math.sqrt(vec.reduce((sum, v) => sum + v * v, 0)) || 1;
  return vec.map((v) => v / norm);
}

export function cosineSimilarity(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return 0;
  let dot = 0;
  let na = 0;
  let nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  const denom = Math.sqrt(na) * Math.sqrt(nb);
  return denom > 0 ? dot / denom : 0;
}

export function pickChallengeWords(count = 3) {
  const pool = [...CHALLENGE_WORDS];
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j], pool[i]];
  }
  return pool.slice(0, count);
}
