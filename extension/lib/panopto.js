// Helpers for reading Panopto's DeliveryInfo response.

const TAG_LABELS = {
  DV: 'Camera',
  SCREEN: 'Screen',
  OBJECT: 'Video',
  AUDIO: 'Audio',
};

// Runs inside the Panopto page (or its iframe) so the request carries the
// user's own Panopto sign-in, exactly like the player does. Must be
// self-contained: it is serialised and injected by chrome.scripting.
export async function probePanoptoFrame() {
  const m = location.pathname.match(/\/Panopto\/Pages\/(Viewer|Embed)\.aspx$/i);
  if (!m) return null;
  const params = new URLSearchParams(location.search);
  const id = params.get('id') || params.get('ID');
  if (!id) {
    return { origin: location.origin, url: location.href, error: params.get('pid')
      ? 'This is a playlist. Open one video from the playlist, then try again.'
      : 'Could not find the video id in this page address.' };
  }
  try {
    const body = new URLSearchParams({
      deliveryId: id,
      isEmbed: String(m[1].toLowerCase() === 'embed'),
      responseType: 'json',
    });
    const r = await fetch(location.origin + '/Panopto/Pages/Viewer/DeliveryInfo.aspx', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const data = await r.json();
    return { origin: location.origin, url: location.href, id, data };
  } catch (e) {
    return { origin: location.origin, url: location.href, id, error: 'Panopto did not answer: ' + e.message };
  }
}

// Also injected: fetch caption text with the page's sign-in.
export async function fetchCaptionsInFrame(id, language) {
  const url = `${location.origin}/Panopto/Pages/Transcription/GenerateSRT.ashx?id=${encodeURIComponent(id)}&language=${encodeURIComponent(language)}`;
  try {
    const r = await fetch(url, { credentials: 'include' });
    if (!r.ok) return { error: 'HTTP ' + r.status };
    const text = await r.text();
    if (!/-->/.test(text)) return { error: 'No captions returned' };
    return { text };
  } catch (e) {
    return { error: e.message };
  }
}

function pickUrl(s) {
  // Prefer a plain .mp4 when Panopto offers one, otherwise the HLS playlist.
  const http = s.StreamHttpUrl || '';
  if (/\.mp4(\?|$)/i.test(http)) return http;
  return s.StreamUrl || http;
}

export function isHls(url) {
  return /\.m3u8(\?|$)/i.test(url);
}

export function listItems(delivery) {
  const items = [];
  const streams = delivery.Streams || [];
  const totals = {};
  const seen = {};
  for (const s of streams) totals[s.Tag] = (totals[s.Tag] || 0) + 1;
  streams.forEach((s, i) => {
    const base = TAG_LABELS[s.Tag] || s.Tag || 'Stream';
    seen[s.Tag] = (seen[s.Tag] || 0) + 1;
    const label = totals[s.Tag] > 1 ? `${base} ${seen[s.Tag]}` : base;
    const url = pickUrl(s);
    if (!url) return;
    items.push({
      kind: 'stream',
      key: 'stream' + i,
      label,
      tag: s.Tag,
      url,
      start: typeof s.RelativeStart === 'number' ? s.RelativeStart : 0,
      end: typeof s.RelativeEnd === 'number' ? s.RelativeEnd : null,
      selected: true,
    });
  });
  const pod = (delivery.PodcastStreams || []).find((p) => p.StreamUrl || p.StreamHttpUrl);
  if (pod) {
    items.push({
      kind: 'podcast',
      key: 'podcast',
      label: 'Combined video (Panopto mix)',
      url: pickUrl(pod),
      start: 0,
      selected: streams.length === 0,
    });
  }
  return items;
}

export function captionLanguages(delivery) {
  // Panopto lists captions as [{ Language: 0, ... }] (0 = the default language).
  const langs = (delivery.AvailableCaptions || [])
    .map((c) => (c && typeof c === 'object' ? c.Language : c))
    .filter((l) => l !== undefined && l !== null);
  if (langs.length) return langs;
  return delivery.HasCaptions ? [0] : [];
}

export function safeName(s, max = 120) {
  return (s || 'Panopto video')
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[.\s]+|[.\s]+$/g, '')
    .slice(0, max) || 'Panopto video';
}
