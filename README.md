# Panopto Multi-Stream Downloader

A Chrome extension that downloads **every stream** of a Panopto lecture: the camera, the screen or slides, and any extra cameras. You can save them all in **one .mkv file**, where you switch between camera and screen in VLC, or as separate MP4 files. It also saves the captions, and can save Panopto's combined "mix" video.

It runs inside your own browser while you are signed in to Panopto, so it can only get videos you can already watch.

## Install (about 1 minute)

1. On this page, click **Code → Download ZIP** and unzip it. Inside is a folder called `extension`. Put it somewhere it will stay, such as your Documents folder. Chrome loads it from there each time.
2. In Chrome, go to `chrome://extensions`.
3. Turn on **Developer mode** (the switch in the top right).
4. Click **Load unpacked** and choose the `extension` folder.
5. Click the puzzle-piece icon in the toolbar and pin **Panopto Multi-Stream Downloader**.

It also works in Edge, Brave and Arc, which use the same steps (in Edge, go to `edge://extensions`).

## Use

1. Open the lecture in Panopto, either on its own page or embedded in Canvas, Moodle or Blackboard.
2. Click the extension icon. It lists every stream it found, for example *Camera*, *Screen*, *Video 2* and *Captions*.
3. Untick anything you don't want and choose how to save it:
   * **One file with every stream (.mkv)**, the default. You get a single file named after the lecture, for example `Downloads/Panopto/<course>/Week 3 Lecture.mkv`. Open it in **VLC**, then:
     * **Video → Video Track** switches between Camera, Screen and so on.
     * **Audio → Audio Track** picks whose sound you hear.
     * **Subtitle → Sub Track** turns captions on.
     All tracks are lined up on the lecture's timeline, so switching keeps your place. A matching `.srt` is saved next to the file as well. IINA, mpv and MPC-HC handle this file too. QuickTime can't open .mkv.
   * **Separate MP4 files**: one MP4 per stream, which plays in any player.
4. Pick **Best quality** or **Smallest files**, then click **Download**.
5. A progress tab opens. Keep it open until it says it's done. You can use other tabs while you wait.

With **Separate MP4 files**, they are saved to:

```
Downloads/Panopto/<course>/Week 3 Lecture/
  Week 3 Lecture - Camera.mp4
  Week 3 Lecture - Screen.mp4
  Week 3 Lecture - Captions.srt
  Week 3 Lecture - About these files.txt   ← when each stream starts on the timeline
```

If Chrome asks where to save every file, turn off **Settings → Downloads → Ask where to save each file before downloading**.

## How it works

* It reads the same stream list that the Panopto player uses (`DeliveryInfo.aspx`), using your Panopto sign-in. That list has one entry for each recorded source.
* For each stream it picks the fastest way to download:
  * **Direct MP4**: Chrome downloads the file directly.
  * **Newer Panopto encodes** (HLS stored in one `fragmented.mp4` file): the whole file is downloaded in one go, with no stitching needed.
  * **Older encodes** (HLS split into `.ts` pieces): it downloads the pieces 6 at a time and joins them in order.
  * AES-128 encrypted playlists are decrypted automatically.
* Up to 3 streams download at the same time. Large single files are fetched in 8 MB pieces, 4 at a time.
* Files are combined or converted inside the browser by [Mediabunny](https://mediabunny.dev) without re-encoding, so it's fast and there's no loss in quality. You don't need ffmpeg. In the one-file mode, each stream is shifted by the start time Panopto reports for it, so the tracks stay in sync.

## Troubleshooting

| Problem | Fix |
| --- | --- |
| "No Panopto video found" | Open the lecture page itself, or the page where it is embedded, and wait for the player to load. Then click the icon again. |
| Your university's Panopto has its own web address (not `*.panopto.com` or `*.panopto.eu`) | Click **"My school uses its own Panopto address: allow it"** in the popup and accept the prompt. |
| "You must sign in" or similar | Sign in to Panopto, reload the page and try again. |
| VLC shows only one picture | That's normal. Use **Video → Video Track** to choose which stream you see. |
| Files have random names (like `3f2a9c…`) | Another download-manager extension may be renaming them. Turn it off on `chrome://extensions` and try again. |
| A file failed partway | Click **Retry** in the progress tab. If it still fails, reload the Panopto page and start again, because download links expire after a while. |
| Playlist page (`?pid=`) | Open one video from the playlist first. |

## Notes

* Streams can start at different times. For example, the screen recording may start 40 seconds after the camera. The "About these files" text file lists each offset so you can line them up.
* While it works, the extension keeps temporary copies in Chrome's own storage and deletes them afterwards. For a long 1080p lecture, allow free disk space of about 3 times the final file size.
* Only download recordings you are allowed to keep. Check your institution's policy.

## Contributing

Issues and pull requests are welcome. The extension is plain JavaScript, with no build step: edit the files, then click reload on `chrome://extensions`. To run the end-to-end test against a fake Panopto server, see [test/README.md](test/README.md).

## Files

```
extension/
  manifest.json      Chrome extension manifest (MV3)
  popup.html/.js     the toolbar popup: finds the session and lists its streams
  manager.html/.js   the progress tab that does the downloading
  lib/panopto.js     reads Panopto's stream list
  lib/hls.js         HLS downloader (parallel, byte ranges, AES-128)
  lib/merge.js       combines streams into one MKV (or turns .ts into .mp4)
  vendor/mediabunny.min.mjs  Mediabunny 1.65.2 (MPL-2.0), the media muxing library
```

## License

MIT, see [LICENSE](LICENSE). The bundled `extension/vendor/mediabunny.min.mjs` is [Mediabunny](https://github.com/Vanilagy/mediabunny), under the MPL-2.0 (see `extension/vendor/mediabunny-LICENSE`).

This project has no connection to Panopto and is not endorsed by Panopto. "Panopto" is a trademark of its owner.
