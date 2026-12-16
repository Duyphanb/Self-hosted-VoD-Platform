# Stream selection on the D25 worker

Run `sh deploy/tests/worker-ffmpeg-tests.sh` on a Linux Docker host. Tests generate their own inputs.
The test stage shares the runtime FFmpeg libraries and the inventory shim. No third-party media is required.

The D25 test image was rebuilt with `--pull --no-cache` for
[DSA-6684-1](https://security-tracker.debian.org/tracker/DSA-6684-1). On amd64 the runtime stage
reported `ffmpeg 7:7.1.6-0+deb13u1` and `openjdk-21-jre-headless 21.0.13.1+2-1~deb13u1`.
The worker minimum now rejects older FFmpeg packages. The refreshed trixie-slim index is
`8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0`. Both the runtime and
test images were built without cache. See the [D25 reachability review](P09-D25.md) for open risks.

Run `sh deploy/tests/worker-image-check.sh <worker-image>` on the deployed image type. On amd64
it verified UID/GID 10001, the package floor and H.264 inventory under the shim, followed by a normal
decode in a fresh child. With a missing or invalid shim the empty whitelist rejected H.264 in both
negative controls. P09 requires the native arm64 worker workflow to pass on the final PR revision
before merge. That workflow runs this same check and the FFmpeg suites. A1 calibration stays in #137.

## Inventory and split

On Debian trixie amd64, FFmpeg 7.1.5-0+deb13u1, `-nofind_stream_info` skips the stream-info probe.
[FFprobe 7.1](https://ffmpeg.org/doxygen/7.1/ffprobe_8c_source.html#l03920) still looks up and opens a
decoder for each stream. A whitelist naming no decoder alone produced exit 1 for H.264/AAC.
The worker image builds `inventory.so` with the existing Maven image's assembler and linker.
Only the inventory process uses it. Its sole exported function returns no decoder for any ID.
The independent `-codec_whitelist none` remains in effect if the interposition stops working.
The strict probe, split and HLS encode use the ordinary D25 binary with the D26/D13 whitelist.

- `StreamSelectorFfmpegTests` covers an inventory with a late default among five usable tracks,
  a generated fansub with 29 font attachments at the 32-stream cap and one more beyond it, cover art,
  copy substitution, unsupported audio, silent video and lowered output limits.
- The 15-second local inventory deadline also sets the CPU limit. Address space is capped at 1 GiB,
  regular-file and core writes at zero and captured JSON at 64 KiB. Split uses the configured FFmpeg
  minimum deadline because D26 duration is available only after the split.
- For the peak RSS run, generate a 0.3 s lavfi testsrc2 + sine H.264/AAC source, then stream-copy it into
  Matroska, adding 30 copies of a 1 MiB zero-filled attachment with MIME type
  `application/x-truetype-font`. Run the exact `StreamSelector.inventoryCommand` under a fresh parent,
  drain JSON to a pipe and read Linux `getrusage(RUSAGE_CHILDREN).ru_maxrss` after waiting for that child.
  The 31,477,240-byte fixture returned all 32 streams and peaked at 141,856 KiB. A three-stream control
  (same clip, duplicate audio, no attachments) used 52,952 KiB. Repeating both with the same files on
  7.1.6-0+deb13u1 under UID 10001 gave 142,124 KiB and 54,084 KiB respectively. On the refreshed base
  the same command measured 142,436 KiB and 53,572 KiB respectively. These are child RSS
  measurements on Docker Desktop amd64. They exclude the worker JVM and do not predict a maximum for
  arbitrary attachments.
- A 1,024-byte Matroska `-fs` produced 18,114 bytes and exit 0 on the small clip. An 8-byte SUP limit
  produced 37 bytes and exit 0 on a generated display set. Both versions gave the same results.
  FFmpeg can finish a packet or trailer past the limit. The worker also uses RLIMIT_FSIZE for the
  seekable Matroska file. FFmpeg writes SUP to private job FIFOs, drained through a byte cap per file.
  The worker rejects a closed file that reaches its limit, including when FFmpeg exits successfully.
  The lowered-limit tests check exact content sizes.
  The split watchdog measures allocated blocks during the run and the worker checks them again with
  all outputs closed before shrinking the reservation. These samples do not bound transient ext4
  preallocation between checks. The per-file limits apply to logical bytes.
- `StreamCopyFfmpegTests` generates six-channel DTS and TrueHD, checks AAC stereo at 48 kHz and compares
  both preserved SUP files byte for byte. It compares decoded HLS pixel hashes to the no-copy encode
  for quarter turns, a vertical reflection, a reflected quarter turn and the legacy rotate tag.
  The D25 MOV/MP4 muxer rejects PGS on both 7.1.5 and 7.1.6. The tests force a copy of oriented MP4
  using cover art, then independently remux the same oriented source with PGS in Matroska.
  The tag-only case follows the Issue 5.5 Matroska fixture because the MP4 muxer does not retain a
  rotate-only stream tag. Before encoding, each muxed input is checked independently for the expected
  signed matrix entries or a tag without a matrix.
  These cases do not establish support for a native MP4 containing PGS.

## Split accounting and writer lifetime

D2 only credits closed files. Once R has been reported the worker refreshes R on its existing
five-second maintenance poll through the split. The MKV can still be rewritten and the SUP readers
keep their endpoints open until the child exits. After the join and size checks, the worker reports
S + G before deleting the raw copy, then shrinks the reservation. The handoff and polls are synchronized.
A cancelled split closes the anchors and joins the readers. A join timeout retains the reservation
and scratch for startup recovery. The same rule applies to FFmpeg writing the MKV directly, even
when there are no PGS pipes. A forced kill is only a request. If the tool or a tracked descendant
has not exited after the bounded wait, the worker stops before shrinking the reservation or deleting
the workspace. A simulated process survives a forced kill on timeout and cancellation in the runner
tests. A separate test covers a confirmed exit. No real kernel I/O hang is required.
Tests also cover cancellation with a pipe open, early child exit,
the fatal path, three maintenance ticks and the transition out of split.

A file reaching its logical cap fails with `MEDIA_LIMIT_EXCEEDED`. Physical allocation above the
split bound or free space below H fails with `INSUFFICIENT_DISK`, including the final sample before
shrinking. The D2 encode exception still applies to the HLS sink.

`SplitFootprintFfmpegTests` uses 4,096 generated display sets per track (151,552 bytes, matching
PTS and DTS), a silent video and a SUP limit 4,096 bytes above each expected output. Each sidecar
must match its input byte for byte. The test runs GNU du on the job during split and again after the
writers close. The following amd64 samples used an ext4 Docker volume, a 256 PID limit and FFmpeg
7.1.6. All figures except counts are bytes.

| PGS | Samples during split | Initial allocation | Peak sampled allocation | Split bound | Largest observed free-space drop |
|---:|---:|---:|---:|---:|---:|
| 1 | 21 | 204800 | 385024 | 67663702 | 180224 |
| 2 | 17 | 356352 | 688128 | 68122294 | 331776 |
| 8 | 44 | 1265664 | 2506752 | 70875760 | 1241088 |
| 31 | 141 | 4759552 | 9486336 | 81440108 | 4726784 |

Free space is shared with other writers. It is an observation, never a CI pass threshold. In these
samples peak allocation stayed inside the reservation without spending the 5,120 MiB headroom.
At most 31 SUP outputs plus one MKV can be open. Applying the D2 8 MiB per-open-file allowance
to 32 writers gives a planning estimate of 256 MiB before shared CPU reserves, block rounding,
metadata and other writers. The HLS proof assumes one flushed file and does not establish that bound
for split. Keep H unchanged. Verify transient allocation with larger files, concurrent service
activity and the actual A1 filesystem in #137 before production.

## Persistence and recovery

Run `python deploy/tests/episode-cutover-migration-smoke.py` for the populated V16 to V17 upgrade,
a constraint collision rolling back the column, runtime grants, the array cap and restoration of the
V16 dump into a separate database. For rollback after migration, stop writers and restore the pre-upgrade
V16 backup with the previous application versions. Do not modify Flyway history or old migrations.

Run `python deploy/tests/worker-dependency-smoke.py --project s5w6-stream-selection` and
`python deploy/tests/worker-orchestration-smoke.py --project s5w7-stream-selection` on an isolated
Docker test host. The former checks both terminal reports and a lost finish. The latter exercises
the queue, the reservation, the disposable raw copy and the private attempt objects together.
The admin report follows the newest upload even when an older READY asset supplies playback.
On FAILED, `ENCODED` identifies a selected track. Only a successful upload followed by READY can
publish `PRESERVED`. If the attempt fails after inventory, a recognized PGS stream is `DROPPED`
with `PGS_NOT_PRESERVED`. The failure code on the asset records the cause. Unsupported audio keeps
`UNSUPPORTED_CODEC` even in the same report. The worker clears stale reports on claim or refused claim.
