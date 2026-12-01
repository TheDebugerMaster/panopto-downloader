const http = require('http'), fs = require('fs'), path = require('path');
const MEDIA = path.join(__dirname, 'media');
const P = 'http://localhost:8765';
const delivery = {
  Delivery: {
    SessionName: 'Week 3: Test Lecture / Intro?', Duration: 20, HasCaptions: true, AvailableCaptions: [{ Language: 0, ShowDisclaimer: false }],
    SessionGroupLongName: 'TEST101',
    Streams: [
      { Tag: 'DV', StreamUrl: P + '/media/cam/master.m3u8?x=1', StreamHttpUrl: P + '/media/cam/master.m3u8?x=1', RelativeStart: 0, RelativeEnd: 20 },
      { Tag: 'SCREEN', StreamUrl: P + '/media/scr/index.m3u8', StreamHttpUrl: null, RelativeStart: 2.5, RelativeEnd: 20.5 },
      { Tag: 'OBJECT', StreamUrl: P + '/media/enc/index.m3u8', StreamHttpUrl: null, RelativeStart: 4, RelativeEnd: 20 },
      { Tag: 'OBJECT', StreamUrl: P + '/media/direct.mp4', StreamHttpUrl: null, RelativeStart: 0, RelativeEnd: 12 },
    ],
    PodcastStreams: [{ StreamUrl: P + '/media/podcast.mp4', StreamHttpUrl: '' }],
  },
};
const types = { '.m3u8': 'application/vnd.apple.mpegurl', '.ts': 'video/mp2t', '.m4s': 'video/iso.segment', '.mp4': 'video/mp4', '.bin': 'application/octet-stream' };
http.createServer((req, res) => {
  const u = new URL(req.url, P);
  const cookie = req.headers.cookie || '';
  if (u.pathname === '/Panopto/Pages/Viewer.aspx' || u.pathname === '/Panopto/Pages/Embed.aspx') {
    res.setHeader('Set-Cookie', 'auth=ok; Path=/; SameSite=None; Secure');
    res.end('<html><head><title>Viewer</title></head><body><h1>Fake Panopto viewer</h1></body></html>');
  } else if (u.pathname === '/Panopto/Pages/Viewer/DeliveryInfo.aspx' && req.method === 'POST') {
    let body = ''; req.on('data', (c) => body += c); req.on('end', () => {
      const p = new URLSearchParams(body);
      res.setHeader('Content-Type', 'application/json');
      if (!cookie.includes('auth=ok')) return res.end(JSON.stringify({ ErrorCode: 1, ErrorMessage: 'You must sign in' }));
      if (p.get('deliveryId') !== 'abc-123') return res.end(JSON.stringify({ ErrorCode: 2, ErrorMessage: 'bad id' }));
      res.end(JSON.stringify(delivery));
    });
  } else if (u.pathname === '/Panopto/Pages/Transcription/GenerateSRT.ashx') {
    res.end(cookie.includes('auth=ok') ? '1\n00:00:00,000 --> 00:00:02,000\nHello class\n' : 'denied');
  } else if (u.pathname === '/lms') {
    res.end(`<html><body>LMS<iframe src="http://127.0.0.2:8765/other" width=100 height=100></iframe><iframe src="${P}/Panopto/Pages/Embed.aspx?id=abc-123" width=600 height=400></iframe></body></html>`);
  } else if (u.pathname.startsWith('/media/')) {
    const f = path.join(MEDIA, u.pathname.slice(7));
    if (!f.startsWith(MEDIA) || !fs.existsSync(f)) { res.statusCode = 404; return res.end(); }
    const size = fs.statSync(f).size;
    res.setHeader('Content-Type', types[path.extname(f)] || 'application/octet-stream');
    res.setHeader('Accept-Ranges', 'bytes');
    const m = /bytes=(\d+)-(\d+)/.exec(req.headers.range || '');
    if (m) {
      const s = +m[1], e = Math.min(+m[2], size - 1);
      res.statusCode = 206; res.setHeader('Content-Range', `bytes ${s}-${e}/${size}`); res.setHeader('Content-Length', e - s + 1);
      fs.createReadStream(f, { start: s, end: e }).pipe(res);
    } else { res.setHeader('Content-Length', size); fs.createReadStream(f).pipe(res); }
  } else if (u.pathname === '/other') { res.end('<p>other tool</p>'); } else { res.statusCode = 404; res.end(); }
}).listen(8765, () => console.log('mock on 8765'));
