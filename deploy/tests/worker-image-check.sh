#!/bin/sh
# Issue 5.8 (ADR-010 D25): checks a built worker runtime image.
#   sh deploy/tests/worker-image-check.sh <image>
# - the default user is not root (id -u);
# - the installed ffmpeg is at least the floor recorded in worker/Dockerfile (dpkg --compare-versions);
# - logs the installed ffmpeg, ffprobe and OpenJDK versions for the pull request record.
# It runs only local tools inside the image, with no network.

set -eu

image="${1:?usage: worker-image-check.sh <image>}"
root="$(CDPATH= cd -- "$(dirname -- "$0")/../.." && pwd)"

floor="$(sed -n 's/^ARG FFMPEG_MIN_VERSION=\([^[:space:]]*\)[[:space:]]*$/\1/p' "$root/worker/Dockerfile")"
case "$floor" in
  ''|*' '*) printf '%s\n' "FAIL worker/Dockerfile records no single FFMPEG_MIN_VERSION" >&2; exit 1 ;;
esac

uid="$(docker run --rm --network none --entrypoint id "$image" -u)"
gid="$(docker run --rm --network none --entrypoint id "$image" -g)"
if [ "$uid" = "0" ] || [ "$gid" = "0" ]; then
  printf '%s\n' "FAIL worker image runs as root (uid $uid, gid $gid)" >&2
  exit 1
fi
printf '%s\n' "PASS worker image default user is non-root (uid $uid, gid $gid)"

installed="$(docker run --rm --network none --entrypoint dpkg-query "$image" -W -f='${Version}' ffmpeg)"
if docker run --rm --network none --entrypoint dpkg "$image" --compare-versions "$installed" ge "$floor"; then
  printf '%s\n' "PASS ffmpeg $installed is at least the recorded floor $floor"
else
  printf '%s\n' "FAIL ffmpeg $installed is below the recorded floor $floor" >&2
  exit 1
fi

docker run --rm --network none --entrypoint dpkg-query "$image" -W ffmpeg openjdk-21-jre-headless
docker run --rm --network none --entrypoint sh "$image" -c 'ffmpeg -version | head -n 1 && ffprobe -version | head -n 1'

# D9 runs on the deployed FFprobe ABI. Prove it under the real runtime UID on both native CI
# architectures. A missing or incompatible preload can be ignored by the dynamic loader.
docker run --rm --network none --read-only --cap-drop ALL --tmpfs /tmp:rw,size=8m,mode=1777 \
  --entrypoint sh "$image" -ec '
  shim=/opt/worker/inventory.so
  test -r "$shim" && test ! -w "$shim" || exit 1
  test -z "${LD_PRELOAD:-}"
  ffmpeg -nostdin -v error -f lavfi -i color=s=48x32:r=1:d=1 -threads 1 -c:v libx264 /tmp/test.mkv
  set -- ffprobe -v error -nofind_stream_info -protocol_whitelist file -codec_whitelist none \
    -max_streams 32 -f matroska -show_entries stream=codec_name -of csv=p=0 file:/tmp/test.mkv
  for bad in /tmp/missing.so /tmp/test.mkv; do
    if LD_PRELOAD="$bad" "$@" >/dev/null 2>/tmp/negative; then exit 1; fi
    grep -q "not on whitelist" /tmp/negative
  done
  codec=$(prlimit --fsize=0 --core=0 --as=1073741824 --cpu=15 -- env LD_PRELOAD="$shim" "$@")
  test "$codec" = h264
  frames=$(ffprobe -v error -protocol_whitelist file -codec_whitelist h264 -f matroska \
    -count_frames -show_entries stream=nb_read_frames -of csv=p=0 file:/tmp/test.mkv)
  test "$frames" = 1
  echo "PASS inventory shim, whitelist fallback and independent H.264 decode on $(uname -m)"
'
