#!/usr/bin/env bash
# Installs ffmpeg and ffprobe for the loopzero-sdk-tools media suites
# (packages/sdk-tools/tests/media-delivery.integration.test.ts and
# narration-mix.integration.test.ts), which run the real binaries and fail, never skip, when they
# are missing.
#
# Unlike bubblewrap, ffmpeg pulls in dozens of shared libraries, so a pinned .deb is not an option
# and apt has to resolve them. Both apt calls are bounded with `timeout`, and the calling step
# carries `timeout-minutes` as the backstop. On Ubuntu 24.04 this is FFmpeg 6.1, the version the
# subtitle-track workaround in packages/sdk-tools/src/mp4-subtitle-track.ts was written against.
set -euo pipefail

if command -v ffmpeg >/dev/null 2>&1 && command -v ffprobe >/dev/null 2>&1; then
  echo "ffmpeg already present, nothing to install"
else
  sudo timeout 180 apt-get update
  sudo timeout 300 apt-get install -y --no-install-recommends ffmpeg
fi

ffmpeg -hide_banner -version | head -n 1
ffprobe -hide_banner -version | head -n 1
