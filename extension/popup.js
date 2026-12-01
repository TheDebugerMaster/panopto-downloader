import { probePanoptoFrame, fetchCaptionsInFrame, listItems, captionLanguages, safeName } from './lib/panopto.js';

const main = document.getElementById('main');
let tab = null;

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const k of kids) e.append(k);
  return e;
}

function showMessage(html, { grant = false } = {}) {
  main.replaceChildren();
  const p = el('p');
  p.innerHTML = html;
  main.append(p);
  if (grant) {
    const b = el('button', { className: 'secondary', textContent: 'My school uses its own Panopto address: allow it' });
    b.onclick = async () => {
      const ok = await chrome.permissions.request({ origins: ['https://*/*', 'http://*/*'] });
      if (ok) run();
    };
    main.append(b);
    main.append(el('p', { className: 'hint', textContent: 'Only needed if your Panopto site is not on panopto.com or panopto.eu (for example lecturecapture.myuni.edu). It lets the extension read the Panopto player wherever it is embedded.' }));
  }
}

async function probe() {
  const results = await chrome.scripting.executeScript({
    target: { tabId: tab.id, allFrames: true },
    func: probePanoptoFrame,
  }).catch((e) => {
    throw new Error(e.message);
  });
  return results.filter((r) => r && r.result).map((r) => ({ ...r.result, frameId: r.frameId }));
}

async function run() {
  const forced = new URLSearchParams(location.search).get('tabId'); // used by the automated test
  [tab] = forced ? [await chrome.tabs.get(Number(forced))] : await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || (tab.url && !/^https?:/.test(tab.url))) {
    showMessage('Open a Panopto lecture in this tab (the page where the video plays), then click this icon again.');
    return;
  }
  let found;
  try {
    found = await probe();
  } catch (e) {
    showMessage(`Could not read this page: ${e.message}`, { grant: true });
    return;
  }
  const good = found.filter((f) => f.data && f.data.Delivery);
  if (!good.length) {
    const withErr = found.find((f) => f.error || (f.data && f.data.ErrorMessage));
    if (withErr) {
      const msg = withErr.error || withErr.data.ErrorMessage;
      showMessage(`<span class="error">${escapeHtml(msg)}</span><br><br>If you are not signed in to Panopto, sign in, reload the page and try again.`);
    } else {
      showMessage('No Panopto video found on this page.<br><br>Open the lecture so it is playing (or ready to play), then click this icon again. If the video is embedded inside Canvas, Moodle or Blackboard, it should still be found.', { grant: true });
    }
    return;
  }
  render(good[0]);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

function fmtDur(sec) {
  if (!sec) return '';
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = Math.round(sec % 60);
  return h ? `${h}h ${m}m` : `${m}m ${s}s`;
}

function render(found) {
  const d = found.data.Delivery;
  const items = listItems(d);
  const langs = captionLanguages(d);
  if (langs.length) {
    items.push({ kind: 'captions', key: 'captions', label: 'Captions', selected: true, language: langs[0] });
  }
  const streamCount = items.filter((i) => i.kind === 'stream').length;

  main.replaceChildren();
  main.append(el('p', { className: 'title', textContent: d.SessionName || 'Panopto video' }));
  main.append(el('p', { className: 'sub', textContent: [
    streamCount === 1 ? '1 video stream' : `${streamCount} video streams`,
    fmtDur(d.Duration),
    d.SessionGroupLongName || '',
  ].filter(Boolean).join(' · ') }));

  const list = el('ul', { className: 'items' });
  for (const it of items) {
    const cb = el('input', { type: 'checkbox', checked: it.selected });
    cb.onchange = () => { it.selected = cb.checked; update(); };
    const tag = it.kind === 'stream' && it.start > 1 ? `starts at ${fmtDur(it.start)}` : it.kind === 'podcast' ? 'one file, as Panopto mixes it' : '';
    list.append(el('li', {}, el('label', {}, cb, el('span', { textContent: it.label })), el('span', { className: 'tag', textContent: tag })));
  }
  main.append(list);

  const mode = el('select', {},
    el('option', { value: 'merge', textContent: 'One file with every stream (.mkv)' }),
    el('option', { value: 'separate', textContent: 'Separate MP4 files' }));
  try { if (localStorage.mode) mode.value = localStorage.mode; } catch (e) { /* ignore */ }
  main.append(el('div', { className: 'row' }, el('label', { textContent: 'Save as' }), mode));
  const quality = el('select', {}, el('option', { value: 'best', textContent: 'Best quality' }), el('option', { value: 'small', textContent: 'Smallest files' }));
  main.append(el('div', { className: 'row' }, el('label', { textContent: 'Quality' }), quality));

  const go = el('button', { textContent: 'Download' });
  main.append(go);
  const hint = el('p', { className: 'hint' });
  main.append(hint);

  function update() {
    const n = items.filter((i) => i.selected).length;
    const merge = mode.value === 'merge';
    const videos = items.filter((i) => i.selected && i.kind !== 'captions').length;
    go.disabled = n === 0 || (merge && videos === 0);
    go.textContent = !n ? 'Download' : merge ? 'Download as one file' : `Download ${n} file${n > 1 ? 's' : ''}`;
    hint.textContent = merge
      ? 'Saves one .mkv named after the lecture, in Downloads/Panopto/<course>/. Open it in VLC and switch between camera and screen with Video > Video Track (captions are under Subtitle). A progress tab opens; keep it open until it says done.'
      : 'Files are named after the lecture, in Downloads/Panopto/<course>/<lecture>/. A progress tab opens; keep it open until it says done.';
  }
  mode.onchange = () => { try { localStorage.mode = mode.value; } catch (e) { /* ignore */ } update(); };
  update();

  go.onclick = async () => {
    go.disabled = true;
    go.textContent = 'Starting…';
    const chosen = items.filter((i) => i.selected);
    const cap = chosen.find((i) => i.kind === 'captions');
    if (cap) {
      const [r] = await chrome.scripting.executeScript({
        target: { tabId: tab.id, frameIds: [found.frameId] },
        func: fetchCaptionsInFrame,
        args: [found.id, cap.language],
      });
      if (r && r.result && r.result.text) cap.text = r.result.text;
      else cap.error = (r && r.result && r.result.error) || 'Captions unavailable';
    }
    const job = {
      id: String(Date.now()),
      title: d.SessionName || 'Panopto video',
      folder: safeName(d.SessionName, 100),
      course: d.SessionGroupLongName ? safeName(d.SessionGroupLongName, 60) : '',
      origin: found.origin,
      pageUrl: found.url,
      deliveryId: found.id,
      duration: d.Duration,
      quality: quality.value,
      mode: mode.value,
      items: chosen,
      created: new Date().toISOString(),
    };
    await chrome.storage.local.set({ ['job:' + job.id]: job });
    await chrome.tabs.create({ url: chrome.runtime.getURL('manager.html?job=' + job.id), index: tab.index + 1 });
    window.close();
  };
}

run();
