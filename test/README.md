# Tests

An end-to-end test against a fake Panopto server, in a real (headful) Chromium.

```bash
./test/make-fixtures.sh                 # needs ffmpeg + openssl
node test/server.js &                   # fake Panopto on http://localhost:8765
# copy the extension and allow localhost for the test
rm -rf /tmp/ext && cp -r extension /tmp/ext
node -e "const f='/tmp/ext/manifest.json',m=require(f);m.host_permissions.push('http://localhost/*','http://127.0.0.1/*');require('fs').writeFileSync(f,JSON.stringify(m,null,2))"
CHROME=/path/to/chrome xvfb-run -a node test/e2e_cdp.js /tmp/ext "http://localhost:8765/Panopto/Pages/Viewer.aspx?id=abc-123" merge     # or: separate
```

Files land in `test/downloads/`. `http://localhost:8765/lms` embeds the player in an iframe, the way Canvas or Moodle do. The test drives Chrome over raw CDP instead of Playwright, because Playwright replaces download file names.
