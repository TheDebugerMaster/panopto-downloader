import { isHls, safeName } from './lib/panopto.js';
import { planHls, downloadSegments, fetchWithRetry } from './lib/hls.js';
import { mergeToMkv } from './lib/merge.js';

const jobsEl = document.getElementById('jobs');
const banner = document.getElementById('banner');
let running = 0;

window.addEventListener('beforeunload', (e) => {
  if (running > 0) { e.preventDefault(); e.returnValue = ''; }
});

function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  Object.assign(e, props);
  for (const k of kids) e.append(k);
  return e;
}

function fmtBytes(n) {
  if (!n) return '0 MB';
  if (n > 1e9) return (n / 1e9).toFixed(2) + ' GB';
  return (n / 1e6).toFixed(1) + ' MB';
}

function fmtTime(sec) {
  const h = Math.floor(sec / 3600), m = Math.floor((sec % 3600) / 60), s = (sec % 60).toFixed(1);
  return (h ? h + ':' + String(m).padStart(2, '0') : m) + ':' + String(s).padStart(4, '0');
}

// Chrome (or another installed download extension) sometimes ignores the
// filename we pass and saves blobs under a random id. Claim our own downloads
// here and insist on the intended name.
const wantedNames = new Map(); // url -> filename
chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  const name = wantedNames.get(item.url) || wantedNames.get(item.finalUrl);
  if (!name) return false;
  suggest({ filename: name, conflictAction: 'uniquify' });
  return false;
});

function chromeDownload(url, filename, onProgress) {
  wantedNames.set(url, filename);
  return new Promise((resolve, reject) => {
    chrome.downloads.download({ url, filename, conflictAction: 'uniquify', saveAs: false }, (id) => {
      if (chrome.runtime.lastError || id === undefined) {
        reject(new Error(chrome.runtime.lastError ? chrome.runtime.lastError.message : 'Download refused'));
        return;
      }
      const timer = setInterval(async () => {
        const [d] = await chrome.downloads.search({ id });
        if (!d) return;
        if (onProgress) onProgress(d);
        if (d.state === 'complete') { clearInterval(timer); resolve(d); }
        else if (d.state === 'interrupted') { clearInterval(timer); reject(new Error('Download stopped: ' + (d.error || 'unknown'))); }
      }, 600);
    });
  });
}

// Downloads/Panopto/<course>/ when Panopto tells us the course (folder) name.
function baseDir(job) {
  return job.course ? `Panopto/${job.course}` : 'Panopto';
}

// A non-text MIME type stops Chrome from renaming .srt to .txt.
function srtBlob(text) {
  return new Blob([text], { type: 'application/x-subrip' });
}

function makeRow(label) {
  const name = el('span', { className: 'name', textContent: label });
  const state = el('span', { className: 'state', textContent: 'Waiting' });
  const fill = el('div');
  const row = el('div', { className: 'dl' }, el('div', { className: 'top' }, name, state), el('div', { className: 'bar' }, fill));
  return {
    row,
    set(text, frac, isErr = false) {
      state.textContent = text;
      state.className = 'state' + (isErr ? ' err' : '');
      if (frac != null) fill.style.width = Math.max(0, Math.min(1, frac)) * 100 + '%';
    },
  };
}

async function downloadStream(item, job, base, ui, signal) {
  if (!isHls(item.url)) {
    const ext = (item.url.split('?')[0].match(/\.(mp4|m4v|mov|webm|mp3|m4a)$/i) || [, 'mp4'])[1].toLowerCase();
    ui.set('Starting…', 0);
    const d = await chromeDownload(item.url, `${base}.${ext}`, (d) => {
      const frac = d.totalBytes > 0 ? d.bytesReceived / d.totalBytes : null;
      ui.set(`${fmtBytes(d.bytesReceived)}${d.totalBytes > 0 ? ' of ' + fmtBytes(d.totalBytes) : ''}`, frac);
    });
    return d.filename;
  }
  ui.set('Reading playlist…', 0);
  const plan = await planHls(item.url, { quality: job.quality, signal });
  const q = plan.info ? ` (${plan.info})` : '';
  if (plan.type === 'single') {
    const d = await chromeDownload(plan.url, `${base}.${plan.ext}`, (d) => {
      const frac = d.totalBytes > 0 ? d.bytesReceived / d.totalBytes : null;
      ui.set(`${fmtBytes(d.bytesReceived)}${d.totalBytes > 0 ? ' of ' + fmtBytes(d.totalBytes) : ''}${q}`, frac);
    });
    return d.filename;
  }
  const result = await downloadSegments(plan, {
    signal,
    concurrency: 6,
    onProgress: ({ done, total, bytes }) => ui.set(`${fmtBytes(bytes)} · ${Math.round((done / total) * 100)}%${q}`, done / total),
  });
  let saved;
  if (result.ext === 'ts') {
    // Turn the joined .ts pieces into a normal .mp4 (no re-encoding).
    const tmp = `ts-${Date.now()}-${Math.random().toString(36).slice(2)}.mp4`;
    try {
      ui.set('Converting to MP4…', 1);
      const dir = await opfsDir();
      const fh = await dir.getFileHandle(tmp, { create: true });
      await mergeToMkv({ inputs: [{ blob: result.blob, label: item.label, offset: 0 }], writable: await fh.createWritable(), format: 'mp4', signal });
      saved = await saveBlob(await fh.getFile(), `${base}.mp4`, ui);
    } catch (e) {
      if (e.name === 'AbortError') throw e;
      console.warn('MP4 conversion failed, saving .ts instead', e);
      saved = await saveBlob(result.blob, `${base}.ts`, ui);
    } finally {
      setTimeout(async () => { try { await (await opfsDir()).removeEntry(tmp); } catch (e) { /* ignore */ } }, 30_000);
    }
  } else {
    saved = await saveBlob(result.blob, `${base}.${result.ext}`, ui);
  }
  if (plan.audioUrl) {
    ui.set('Downloading separate audio track…', 1);
    const aplan = await planHls(plan.audioUrl, { signal });
    if (aplan.type === 'single') await chromeDownload(aplan.url, `${base} (audio).${aplan.ext === 'mp4' ? 'm4a' : aplan.ext}`);
    else {
      const a = await downloadSegments(aplan, { signal });
      await saveBlob(a.blob, `${base} (audio).${a.ext === 'mp4' ? 'm4a' : 'aac'}`, ui);
    }
  }
  return saved;
}

async function saveBlob(blob, filename, ui) {
  ui && ui.set('Saving…', 1);
  const url = URL.createObjectURL(blob);
  try {
    const d = await chromeDownload(url, filename);
    return d.filename;
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
  }
}

function infoText(job, results) {
  const lines = [
    job.title,
    '',
    `Panopto page: ${job.pageUrl}`,
    `Downloaded: ${new Date().toLocaleString()}`,
    job.duration ? `Session length: ${fmtTime(job.duration)}` : '',
    '',
    'Files and where each one starts on the session timeline:',
  ];
  for (const r of results) {
    if (r.item.kind === 'captions') continue;
    const when = r.item.start ? `starts ${fmtTime(r.item.start)} into the session` : 'starts at 0:00';
    lines.push(`  ${r.item.label}: ${when}${r.ok ? '' : '  (FAILED: ' + r.error + ')'}`);
  }
  lines.push('', 'Streams that start later than 0:00 began recording after the main one. To watch two files side by side in sync, start the later one that many seconds after the first.');
  return lines.filter((l, i, a) => !(l === '' && a[i - 1] === '')).join('\n');
}

async function runJob(job) {
  const box = el('section', { className: 'job' });
  box.append(el('h2', { textContent: job.title }));
  box.append(el('p', { className: 'sub', textContent: `Saving to Downloads/${baseDir(job)}/${job.folder}/` }));
  jobsEl.append(box);

  const controller = new AbortController();
  const dir = `${baseDir(job)}/${job.folder}`;
  const results = [];
  const tasks = job.items.map((item, i) => {
    const fileLabel = `${job.folder} - ${safeName(item.kind === 'captions' ? 'Captions' : item.label, 60)}`;
    const ui = makeRow(item.label);
    box.append(ui.row);
    const res = { item, fileLabel, ok: false, error: null };
    results.push(res);
    const exec = async () => {
      try {
        if (item.kind === 'captions') {
          if (!item.text) throw new Error(item.error || 'Captions unavailable');
          await saveBlob(srtBlob(item.text), `${dir}/${fileLabel}.srt`);
        } else {
          await downloadStream(item, job, `${dir}/${fileLabel}`, ui, controller.signal);
        }
        res.ok = true;
        res.error = null;
        ui.set('Saved ✓', 1);
      } catch (e) {
        res.ok = false;
        res.error = e.name === 'AbortError' ? 'Cancelled' : e.message;
        ui.set(res.error, null, true);
      }
    };
    res.exec = exec;
    return exec;
  });

  const actions = el('div', { className: 'actions' });
  const cancel = el('button', { className: 'secondary', textContent: 'Cancel' });
  cancel.onclick = () => controller.abort();
  actions.append(cancel);
  box.append(actions);

  running++;
  // Run up to 3 files at the same time; each HLS file also fetches 6 pieces in parallel.
  const queue = [...tasks];
  await Promise.all(Array.from({ length: 3 }, async () => {
    while (queue.length) await queue.shift()();
  }));
  running--;

  try {
    await saveBlob(new Blob([infoText(job, results)], { type: 'text/plain' }), `${dir}/${job.folder} - About these files.txt`);
  } catch (e) { /* not essential */ }

  actions.replaceChildren();
  const failed = results.filter((r) => !r.ok);
  if (failed.length && !controller.signal.aborted) {
    const retry = el('button', { textContent: `Retry ${failed.length} failed` });
    retry.onclick = async () => {
      retry.disabled = true;
      running++;
      for (const r of failed) await r.exec();
      running--;
      retry.remove();
      updateBanner();
    };
    actions.append(retry);
  }
  const show = el('button', { className: 'secondary', textContent: 'Show in folder' });
  show.onclick = async () => {
    const [d] = await chrome.downloads.search({ filenameRegex: job.folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), limit: 1, orderBy: ['-startTime'] });
    if (d) chrome.downloads.show(d.id); else chrome.downloads.showDefaultFolder();
  };
  actions.append(show);
  chrome.storage.local.remove('job:' + job.id);
  updateBanner(failed.length);
}


// ---------- "one file" mode: download into browser storage, then combine ----------

async function opfsDir() {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle('panopto-tmp', { create: true });
}

async function cleanupOpfs(prefix) {
  try {
    const dir = await opfsDir();
    for await (const name of dir.keys()) {
      if (!prefix || name.startsWith(prefix)) await dir.removeEntry(name).catch(() => {});
    }
  } catch (e) { /* ignore */ }
}

// Fetch a big file into browser storage, several byte ranges at a time.
async function fetchToOpfs(url, name, ui, signal, note = '') {
  const dir = await opfsDir();
  const fh = await dir.getFileHandle(name, { create: true });
  const w = await fh.createWritable();
  const CHUNK = 8 * 2 ** 20;
  try {
    const firstResp = await fetchWithRetry(url, { headers: { Range: `bytes=0-${CHUNK - 1}` }, signal });
    const total = Number(((firstResp.headers.get('Content-Range') || '').split('/')[1]) || 0);
    let got = 0;
    const report = () => ui.set(`${fmtBytes(got)}${total ? ' of ' + fmtBytes(total) : ''}${note}`, total ? got / total : null);
    if (firstResp.status === 206 && total) {
      const buf = await firstResp.arrayBuffer();
      await w.write({ type: 'write', position: 0, data: buf });
      got += buf.byteLength;
      report();
      const starts = [];
      for (let s = CHUNK; s < total; s += CHUNK) starts.push(s);
      await Promise.all(Array.from({ length: 4 }, async () => {
        while (starts.length) {
          const s = starts.shift();
          const e = Math.min(total, s + CHUNK) - 1;
          const r = await fetchWithRetry(url, { headers: { Range: `bytes=${s}-${e}` }, signal });
          const b = await r.arrayBuffer();
          if (b.byteLength !== e - s + 1) throw new Error('Incomplete piece from server');
          await w.write({ type: 'write', position: s, data: b });
          got += b.byteLength;
          report();
        }
      }));
    } else {
      // No range support: stream the whole body.
      const reader = firstResp.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        await w.write(value);
        got += value.byteLength;
        report();
      }
    }
    await w.close();
  } catch (e) {
    await w.abort().catch(() => {});
    throw e;
  }
  return fh.getFile();
}

async function acquireStream(item, job, ui, signal, tmpName) {
  let url = item.url;
  let note = '';
  if (isHls(url)) {
    ui.set('Reading playlist…', 0);
    const plan = await planHls(url, { quality: job.quality, signal });
    note = plan.info ? ` (${plan.info})` : '';
    if (plan.type === 'segments') {
      const r = await downloadSegments(plan, {
        signal,
        concurrency: 6,
        onProgress: ({ done, total, bytes }) => ui.set(`${fmtBytes(bytes)} · ${Math.round((done / total) * 100)}%${note}`, done / total),
      });
      return r.blob;
    }
    url = plan.url;
  }
  return fetchToOpfs(url, tmpName, ui, signal, note);
}

async function runMergeJob(job) {
  const box = el('section', { className: 'job' });
  box.append(el('h2', { textContent: job.title }));
  box.append(el('p', { className: 'sub', textContent: `Saving one file to Downloads/${baseDir(job)}/${job.folder}.mkv` }));
  jobsEl.append(box);
  const controller = new AbortController();
  const actions = el('div', { className: 'actions' });
  const cancel = el('button', { className: 'secondary', textContent: 'Cancel' });
  cancel.onclick = () => controller.abort();
  const prefix = `job${job.id}-`;
  const streams = job.items.filter((i) => i.kind !== 'captions');
  const cap = job.items.find((i) => i.kind === 'captions');
  const rows = streams.map((it) => { const ui = makeRow(it.label); box.append(ui.row); return ui; });
  const capUi = cap ? makeRow('Captions (subtitle track)') : null;
  if (capUi) box.append(capUi.row);
  const mergeUi = makeRow('Combine into one file');
  box.append(mergeUi.row);
  box.append(actions);
  actions.append(cancel);

  running++;
  let ok = false;
  try {
    await cleanupOpfs(prefix);
    const blobs = new Array(streams.length);
    const errors = [];
    const queue = streams.map((_, i) => i);
    await Promise.all(Array.from({ length: 3 }, async () => {
      while (queue.length) {
        const i = queue.shift();
        try {
          blobs[i] = await acquireStream(streams[i], job, rows[i], controller.signal, `${prefix}${i}`);
          rows[i].set('Downloaded ✓', 1);
        } catch (e) {
          const msg = e.name === 'AbortError' ? 'Cancelled' : e.message;
          rows[i].set(msg, null, true);
          errors.push(`${streams[i].label}: ${msg}`);
          if (e.name === 'AbortError') throw e;
        }
      }
    }));
    if (capUi) {
      if (cap.text) capUi.set('Ready ✓', 1); else capUi.set(cap.error || 'Captions unavailable (skipped)', null, true);
    }
    const inputs = streams.map((it, i) => ({ blob: blobs[i], label: it.label, offset: it.start || 0 })).filter((x) => x.blob);
    if (!inputs.length) throw new Error('Nothing downloaded');
    if (errors.length) mergeUi.set(`Combining what downloaded (${errors.length} failed)…`, 0);
    else mergeUi.set('Combining…', 0);

    const dir = await opfsDir();
    const outHandle = await dir.getFileHandle(`${prefix}out.mkv`, { create: true });
    const writable = await outHandle.createWritable();
    await mergeToMkv({
      inputs,
      captionsSrt: cap && cap.text,
      writable,
      duration: job.duration,
      signal: controller.signal,
      onProgress: (f) => mergeUi.set(`Combining… ${Math.round(f * 100)}%`, f),
    });
    const outFile = await outHandle.getFile();
    mergeUi.set(`Saving ${fmtBytes(outFile.size)}…`, 1);
    await saveBlob(outFile, `${baseDir(job)}/${job.folder}.mkv`);
    // Same-named .srt next to the .mkv: VLC loads it automatically too.
    if (cap && cap.text) await saveBlob(srtBlob(cap.text), `${baseDir(job)}/${job.folder}.srt`).catch(() => {});
    mergeUi.set(errors.length ? `Saved, without: ${errors.join('; ')}` : 'Saved ✓', 1, errors.length > 0);
    ok = !errors.length;
  } catch (e) {
    mergeUi.set(e.name === 'AbortError' ? 'Cancelled' : e.message, null, true);
  } finally {
    running--;
    // Give Chrome a moment to finish copying before freeing the temporary files.
    setTimeout(() => cleanupOpfs(prefix), 30_000);
  }
  actions.replaceChildren();
  const show = el('button', { className: 'secondary', textContent: 'Show in folder' });
  show.onclick = async () => {
    const [d] = await chrome.downloads.search({ filenameRegex: job.folder.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\.mkv$', limit: 1, orderBy: ['-startTime'] });
    if (d) chrome.downloads.show(d.id); else chrome.downloads.showDefaultFolder();
  };
  actions.append(show);
  chrome.storage.local.remove('job:' + job.id);
  banner.innerHTML = ok
    ? 'All done. Open the .mkv in VLC and use <b>Video → Video Track</b> to switch between camera and screen, and <b>Subtitle</b> for captions.'
    : 'Finished with problems (see above). Reload the Panopto page and try again, or try “Separate MP4 files”.';
}

function updateBanner(failedCount = 0) {
  if (running > 0) return;
  banner.innerHTML = failedCount
    ? `Finished, but ${failedCount} file(s) failed. Use <b>Retry</b>, or reload the Panopto page and start again (links expire after a while).`
    : 'All done. You can close this tab.';
}

async function start() {
  const id = new URLSearchParams(location.search).get('job');
  const key = 'job:' + id;
  const store = await chrome.storage.local.get(key);
  const job = store[key];
  if (!job) {
    banner.textContent = 'Nothing to download here. Start from the extension icon on a Panopto video page.';
    return;
  }
  document.title = `Downloading: ${job.title}`;
  // Clear temporary files left by a closed tab, unless another download tab is still running.
  if (chrome.extension.getViews({ type: 'tab' }).length <= 1) await cleanupOpfs();
  if (job.mode === 'merge') await runMergeJob(job);
  else await runJob(job);
  document.title = `Done: ${job.title}`;
}

start();
