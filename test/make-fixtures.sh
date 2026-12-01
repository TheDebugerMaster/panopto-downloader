#!/usr/bin/env bash
# Generates fake Panopto media for the local test server (needs ffmpeg + openssl).
set -euo pipefail
cd "$(dirname "$0")" && mkdir -p media/{cam,camlow,scr,enc} && cd media
ff() { ffmpeg -loglevel error -y "$@"; }
ff -f lavfi -i testsrc=size=640x360:rate=25 -f lavfi -i sine=f=440 -t 20 -c:v libx264 -pix_fmt yuv420p -g 50 -c:a aac -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename 'cam/seg%03d.ts' cam/index.m3u8
ff -f lavfi -i testsrc=size=320x180:rate=25 -f lavfi -i sine=f=440 -t 20 -c:v libx264 -pix_fmt yuv420p -g 50 -c:a aac -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_filename 'camlow/seg%03d.ts' camlow/index.m3u8
printf '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180\n../camlow/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360\nindex.m3u8\n' > cam/master.m3u8
ff -f lavfi -i mandelbrot=size=800x450:rate=25 -f lavfi -i sine=f=880 -t 18 -c:v libx264 -pix_fmt yuv420p -g 50 -c:a aac -f hls -hls_time 4 -hls_playlist_type vod -hls_segment_type fmp4 -hls_flags single_file scr/index.m3u8
openssl rand 16 > enc/key.bin && printf 'key.bin\nenc/key.bin\n%s\n' "$(openssl rand -hex 16)" > keyinfo.txt
ff -f lavfi -i smptebars=size=640x360:rate=25 -f lavfi -i sine=f=330 -t 16 -c:v libx264 -pix_fmt yuv420p -g 50 -c:a aac -f hls -hls_time 4 -hls_playlist_type vod -hls_key_info_file keyinfo.txt -hls_segment_filename 'enc/seg%03d.ts' enc/index.m3u8
ff -f lavfi -i rgbtestsrc=size=480x270:rate=25 -f lavfi -i sine=f=550 -t 12 -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart direct.mp4
ff -f lavfi -i testsrc2=size=640x360:rate=25 -f lavfi -i sine=f=660 -t 20 -c:v libx264 -pix_fmt yuv420p -c:a aac -movflags +faststart podcast.mp4
echo "fixtures ready"
