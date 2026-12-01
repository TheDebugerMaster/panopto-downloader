// Minimal HLS (VOD) downloader: master/media playlist parsing, parallel
// segment download with retries, byte ranges and AES-128. Pieces are joined
// in order; .ts output is turned into MP4/MKV afterwards by lib/merge.js.

function attrs(line) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let m;
  while ((m = re.exec(line))) out[m[1]] = m[2].replace(/^"|"$/g, '');
  return out;
}

function lines(text) {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

export async function fetchWithRetry(url, opts = {}, tries = 5) {
  let lastErr;
  let credentials = 'include';
  for (let i = 0; i < tries; i++) {
    if (opts.signal && opts.signal.aborted) throw new DOMException('Cancelled', 'AbortError');
    try {
      const r = await fetch(url, { credentials, ...opts });
      if (r.ok || r.status === 206) return r;
      lastErr = new Error(`HTTP ${r.status} for ${url.split('?')[0]}`);
      if (r.status === 403 || r.status === 404) break;
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      lastErr = e;
      // Some CDNs reject cross-site requests that carry cookies; retry without.
      credentials = credentials === 'include' ? 'omit' : 'include';
    }
    await new Promise((res) => setTimeout(res, 500 * 2 ** i));
  }
  throw lastErr;
}

export async function getText(url, signal) {
  const r = await fetchWithRetry(url, { signal });
  return r.text();
}

export function parseMaster(text, baseUrl) {
  const ls = lines(text);
  const variants = [];
  const audio = [];
  for (let i = 0; i < ls.length; i++) {
    const l = ls[i];
    if (l.startsWith('#EXT-X-STREAM-INF:')) {
      const a = attrs(l.slice(18));
      let j = i + 1;
      while (j < ls.length && ls[j].startsWith('#')) j++;
      if (j < ls.length) {
        variants.push({
          bandwidth: parseInt(a.BANDWIDTH || '0', 10),
          resolution: a.RESOLUTION || '',
          audioGroup: a.AUDIO || null,
          url: new URL(ls[j], baseUrl).href,
        });
      }
      i = j;
    } else if (l.startsWith('#EXT-X-MEDIA:')) {
      const a = attrs(l.slice(13));
      if (a.TYPE === 'AUDIO' && a.URI) {
        audio.push({ group: a['GROUP-ID'], name: a.NAME, isDefault: a.DEFAULT === 'YES', url: new URL(a.URI, baseUrl).href });
      }
    }
  }
  return { variants, audio };
}

export function parseMedia(text, baseUrl) {
  const ls = lines(text);
  let key = null;
  let map = null;
  let seq = 0;
  let pendingRange = null;
  const lastEnd = {};
  const segments = [];
  let sawInf = false;
  for (const l of ls) {
    if (l.startsWith('#EXT-X-MEDIA-SEQUENCE:')) seq = parseInt(l.slice(22), 10) || 0;
    else if (l.startsWith('#EXT-X-KEY:')) {
      const a = attrs(l.slice(11));
      key = a.METHOD && a.METHOD !== 'NONE'
        ? { method: a.METHOD, url: a.URI ? new URL(a.URI, baseUrl).href : null, iv: a.IV || null }
        : null;
    } else if (l.startsWith('#EXT-X-MAP:')) {
      const a = attrs(l.slice(11));
      const url = new URL(a.URI, baseUrl).href;
      let range = null;
      if (a.BYTERANGE) {
        const [len, off] = a.BYTERANGE.split('@').map(Number);
        range = [off || 0, len];
      }
      map = { url, range };
    } else if (l.startsWith('#EXT-X-BYTERANGE:')) {
      const [len, off] = l.slice(17).split('@');
      pendingRange = { len: Number(len), off: off === undefined ? null : Number(off) };
    } else if (l.startsWith('#EXTINF')) {
      sawInf = true;
    } else if (!l.startsWith('#')) {
      const url = new URL(l, baseUrl).href;
      let range = null;
      if (pendingRange) {
        const off = pendingRange.off != null ? pendingRange.off : (lastEnd[url] || 0);
        range = [off, pendingRange.len];
        lastEnd[url] = off + pendingRange.len;
        pendingRange = null;
      }
      segments.push({ url, range, key, seq: seq++ });
    }
  }
  if (!sawInf && !segments.length) throw new Error('Not a media playlist');
  return { segments, map };
}

// Decide how to fetch a stream. Returns either
//   { type: 'single', url, ext }   one file holds the whole stream (download it directly)
//   { type: 'segments', media, ext, audioUrl? }
export async function planHls(url, { quality = 'best', signal } = {}) {
  let text = await getText(url, signal);
  let mediaUrl = url;
  let info = '';
  let audioUrl = null;
  if (/#EXT-X-STREAM-INF/.test(text)) {
    const { variants, audio } = parseMaster(text, url);
    if (!variants.length) throw new Error('No video variants in playlist');
    variants.sort((a, b) => a.bandwidth - b.bandwidth);
    const v = quality === 'small' ? variants[0] : variants[variants.length - 1];
    mediaUrl = v.url;
    info = v.resolution || Math.round(v.bandwidth / 1000) + ' kbps';
    if (v.audioGroup) {
      const groupTracks = audio.filter((a) => a.group === v.audioGroup);
      const a = groupTracks.find((t) => t.isDefault) || groupTracks[0];
      if (a && a.url !== v.url) audioUrl = a.url;
    }
    text = await getText(mediaUrl, signal);
  }
  const media = parseMedia(text, mediaUrl);
  if (!media.segments.length) throw new Error('Playlist has no segments');
  const first = media.segments[0];
  const oneFile = media.segments.every((s) => s.url === first.url && !s.key)
    && (!media.map || media.map.url === first.url);
  const isFmp4 = !!media.map || /\.(mp4|m4s|m4v)(\?|$)/i.test(first.url);
  if (oneFile && !audioUrl && (isFmp4 || !first.range)) {
    return { type: 'single', url: first.url, ext: isFmp4 ? 'mp4' : guessExt(first.url), info };
  }
  return { type: 'segments', media, isFmp4, audioUrl, ext: isFmp4 ? 'mp4' : 'ts', info };
}

function guessExt(url) {
  const m = url.split('?')[0].match(/\.([a-z0-9]{2,4})$/i);
  return m ? m[1].toLowerCase() : 'mp4';
}

function ivFor(seg) {
  const iv = new Uint8Array(16);
  if (seg.key.iv) {
    const hex = seg.key.iv.replace(/^0x/i, '').padStart(32, '0');
    for (let i = 0; i < 16; i++) iv[i] = parseInt(hex.substr(i * 2, 2), 16);
  } else {
    let n = seg.seq;
    for (let i = 15; i >= 12 && n > 0; i--) { iv[i] = n & 0xff; n = Math.floor(n / 256); }
  }
  return iv;
}

async function fetchBytes(url, range, signal) {
  const headers = {};
  if (range) headers.Range = `bytes=${range[0]}-${range[0] + range[1] - 1}`;
  const r = await fetchWithRetry(url, { headers, signal });
  const buf = await r.arrayBuffer();
  // Server ignored the Range header: cut the piece out ourselves.
  if (range && r.status === 200 && buf.byteLength > range[1]) return buf.slice(range[0], range[0] + range[1]);
  return buf;
}

// Download all segments (parallel, kept in order) and return a Blob.
// onProgress({done, total, bytes})
export async function downloadSegments(plan, { concurrency = 6, signal, onProgress } = {}) {
  const { media } = plan;
  const segs = media.segments;
  const keys = new Map();
  const getKey = async (k) => {
    if (!keys.has(k.url)) {
      keys.set(k.url, (async () => {
        if (k.method !== 'AES-128') throw new Error('Unsupported encryption: ' + k.method);
        const raw = await (await fetchWithRetry(k.url, { signal })).arrayBuffer();
        return crypto.subtle.importKey('raw', raw, 'AES-CBC', false, ['decrypt']);
      })());
    }
    return keys.get(k.url);
  };

  const parts = [];
  if (media.map) {
    parts.push(new Blob([await fetchBytes(media.map.url, media.map.range, signal)]));
  }

  const ready = new Map();
  let nextToEmit = 0;
  let nextToFetch = 0;
  let done = 0;
  let bytes = 0;
  const emit = () => {
    while (ready.has(nextToEmit)) {
      const buf = ready.get(nextToEmit);
      ready.delete(nextToEmit);
      parts.push(new Blob([buf]));
      nextToEmit++;
    }
  };

  const worker = async () => {
    while (nextToFetch < segs.length) {
      const i = nextToFetch++;
      const seg = segs[i];
      let buf = await fetchBytes(seg.url, seg.range, signal);
      if (seg.key) {
        const k = await getKey(seg.key);
        buf = await crypto.subtle.decrypt({ name: 'AES-CBC', iv: ivFor(seg) }, k, buf);
      }
      bytes += buf.byteLength;
      done++;
      ready.set(i, buf);
      emit();
      if (onProgress) onProgress({ done, total: segs.length, bytes });
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, segs.length) }, worker));
  emit();
  const ext = plan.isFmp4 ? 'mp4' : 'ts';
  return { blob: new Blob(parts, { type: ext === 'mp4' ? 'video/mp4' : 'video/mp2t' }), ext, bytes };
}
