const BASE = 'https://api.ng-gta5.com/v1/ext';
const cache = new Map();
const CACHE_MS = 45_000;

function apiKey() {
  const value = process.env.NG_API_KEY;
  if (!value || /your_|_here|вставь/i.test(value)) return null;
  return value.trim();
}

function serverId() {
  const value = String(process.env.NG_SERVER_ID || 'ua01').trim().toLowerCase();
  return value === 'ge01' ? 'ge01' : 'ua01';
}

function familyId() {
  const value = String(process.env.NG_FAMILY_ID || '200').trim();
  return /^\d+$/.test(value) ? value : '200';
}

function familyTag() {
  const value = String(process.env.NG_FAMILY_TAG || 'NMRF').trim();
  return value || 'NMRF';
}

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_MS) {
    cache.delete(key);
    return null;
  }
  return hit.data;
}

function cacheSet(key, data) {
  cache.set(key, { at: Date.now(), data });
}

async function ngGet(path, query = {}) {
  const key = apiKey();
  if (!key) {
    const err = new Error('NG_API_KEY не заданий');
    err.code = 'NO_API_KEY';
    throw err;
  }

  const url = new URL(`${BASE}${path}`);
  for (const [name, value] of Object.entries(query)) {
    if (value == null || value === '') continue;
    url.searchParams.set(name, String(value));
  }

  const cacheKey = url.toString();
  const cached = cacheGet(cacheKey);
  if (cached) return cached;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10_000);

  try {
    const response = await fetch(url, {
      method: 'GET',
      headers: {
        'X-API-KEY': key,
        'X-LANGUAGE': 'uk',
        Accept: 'application/json',
      },
      signal: controller.signal,
    });

    const text = await response.text();
    let body = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = { message: text.slice(0, 200) };
    }

    if (!response.ok) {
      const err = new Error(body?.message || `API ${response.status}`);
      err.code = body?.error || `HTTP_${response.status}`;
      err.status = response.status;
      err.retryAfter = Number(response.headers.get('Retry-After') || 0) || null;
      throw err;
    }

    cacheSet(cacheKey, body);
    return body;
  } catch (error) {
    if (error.name === 'AbortError') {
      const err = new Error('API не відповів вчасно');
      err.code = 'TIMEOUT';
      throw err;
    }
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function apiErrorText(error) {
  if (!error) return 'помилка API';
  if (error.code === 'NO_API_KEY') return 'на хості немає NG_API_KEY';
  if (error.code === 'TIMEOUT') return 'API NG не відповів вчасно';
  if (error.status === 401) return 'ключ API недійсний або відкликаний';
  if (error.status === 403) return 'доступ до API закритий';
  if (error.status === 404) return 'сім\'ю або сервер не знайдено';
  if (error.status === 429) {
    return error.retryAfter
      ? `ліміт API · зачекай ${error.retryAfter} с`
      : 'ліміт API · зачекай хвилину';
  }
  if (error.status === 503) return 'API NG тимчасово недоступний';
  return error.message || 'помилка API';
}

async function getFamilyCard() {
  const sid = serverId();
  const id = familyId();
  const tag = familyTag();
  try {
    return await ngGet(`/family/${sid}`, { id });
  } catch (error) {
    if (error.status === 404 && tag) {
      return ngGet(`/family/${sid}`, { tag });
    }
    throw error;
  }
}

async function getFamilyRating() {
  return ngGet(`/family-rating/${serverId()}`);
}

module.exports = {
  apiKey,
  serverId,
  familyId,
  familyTag,
  ngGet,
  apiErrorText,
  getFamilyCard,
  getFamilyRating,
};
