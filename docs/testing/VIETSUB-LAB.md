# Vietsub lab · local timing and renderer trials

Design evidence for [ADR-019](../architecture/adr/ADR-019.md) on base `246b5f9`.
Windows 10.0.22621, Core i5-10400F (12 logical CPUs), 15.93 GiB RAM. One host.
No application build, HLS, broker, production media, system installation or external transcription.
The tools ran outside the repository. No project dependency or adoption is authorized here.

## FFsubsync on Japanese audio

Reference audio from [こうしす！ episode 2, © 2016 OPAP-JP contributors](https://opap.jp/contributors/kosys_ep02)
([contributors](https://opap.jp/contributors), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
Only timing data derived for these tests. The authorized local WebM SHA-256 was
`b797f1e04fea98d798db6655e768c796099e74d8e6f3e56a512264794c6d59c5`.
Each invocation decoded the first 1,440 continuous seconds of the 1,584.188 s file, including
music and gaps. Each log reached 1,440 s. No precomputed VAD cache or concatenation.

[FFsubsync 0.5.1](https://pypi.org/project/ffsubsync/0.5.1/) by Stephen Macke, MIT, wheel
SHA-256 `a312ea5d3c7e3e15a13565b2327022e2568ed6f12104b3ecf940ec4566d9ab4e`.
Checked project metadata, wheel entry points and dependency manifests against PyPI hashes.
Extracted locally with no install hooks. Python 3.14, NumPy 2.5.5, srt 3.5.3 from source,
webrtcvad-wheels 2.0.14.post1, imageio-ffmpeg 0.8.2 with separate GPLv3+ FFmpeg 9.0.2
Windows binary. The optional auditok code path (GPLv3) was unused. No ffprobe binary was
available. The duration probe warned and fell back to streaming. Confirmed input-side time limit,
audio processing progress and output IDs. See [upstream algorithm](https://github.com/smacke/ffsubsync).

Equivalent invocation with the isolated console entry point and local paths substituted.

```text
ffs kosys.webm -i fixture.srt -o result.srt --max-duration-seconds 1440 --vad webrtc --encoding utf-8 --ffmpeg-path <local-ffmpeg.exe> --no-fix-framerate
```

Remove the last switch only in auto-rate rows. One process per row. Wall time includes interpreter,
imports, decoding, VAD, alignment and writing output. It excludes prior ASR and manual preparation.
Sampled the Python process and descendants every 25 ms using psutil 7.2.2. CPU seconds are the
sum of last observed user and kernel counters. Peak RSS is maximum sampled sum of working sets.
Short peaks can be missed and shared pages counted twice.

### Recovery of injected errors

The exact source has no embedded text. No independently verified matching subtitle clock was
found. Use the previous Japanese Whisper small timestamps, never the dialogue, as a reproducible
proxy. Assign synthetic IDs. Of 470 segments exclude the first (early shift would cross zero) and
two over 10 seconds. Compare 467 IDs against their own original timings. Mean absolute error
(MAE) covers both endpoints in ms. Count a cue only when **both** endpoints are within 300 ms.
This tests recovery of a known perturbation. It cannot establish accurate Vietnamese subtitles.

| Input perturbation | Applied shift (s) | MAE before → after (ms) | Within 300 ms before → after | Worst after (ms) | Wall s | CPU s | Peak MiB |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| None | +0.14 | 0 → 140 | 467 → 467 | 140 | 7.50 | 12.95 | 85.3 |
| Early 3 s | +3.14 | 3000 → 140 | 0 → 467 | 140 | 8.35 | 13.77 | 102.5 |
| Late 3 s | −2.86 | 3000 → 140 | 0 → 467 | 140 | 8.12 | 13.27 | 102.3 |
| Clock ×1.003 | −2.37 | 2159 → 894 | 19 → 73 | 2349 | 7.26 | 11.94 | 98.8 |
| +5 s from minute 12 | −4.83 | 2291 → 2695 | 253 → 214 | 4830 | 7.26 | 11.77 | 102.5 |
| Clock ×1.001, auto-rate | +0.14 | 720 → 139 | 57 → 467 | 140 | 7.74 | 12.11 | 109.7 |
| Clock ×1.003, auto-rate | −1.33 | 2159 → 576 | 19 → 145 | 1438 | 7.73 | 12.11 | 109.6 |

Auto-rate selected a reported factor of 0.999 for both cases. The unchanged control lost all
467 matches at a tighter 100 ms threshold. In an earlier 469-ID trial the default 10 s cue cap
shortened two long ASR segments, including one spanning 69.48–155.52 s. Its end moved by
75.90 s even on the control. Inspect outliers before alignment. Never replace a file blindly.

### Negative controls and costs

The original Commons file returned no matching TimedText pages. The
[revised Japanese track](https://commons.wikimedia.org/w/index.php?oldid=1144232874)
is labelled v1.1-8-gdee1231. Use only its timing pairs as an alternate edition, without assuming
identical edits. The 398 complete cues in the window produced +0.04 s (7.02 s wall, 11.31 CPU s,
102.5 MiB). Even 12 unrelated ASR cues from a short [Morevna episode 3 Japanese voice sample,
Irina Shkurina](https://morevnaproject.org/2017/01/09/japanese-voicing-sample-morevna-episode-3/)
(CC BY 4.0, timestamps only) produced +20.03 s (7.18 s wall, 11.80 CPU s, 85.5 MiB).
Neither has a defensible same-cut error denominator. The unrelated clip is a mismatch probe,
not a second full episode. The controlled cut test above is synthetic.

Across these nine trials median wall time was 7.50 s, median CPU 12.11 s and highest sampled
RSS 109.7 MiB. At that median, 12 sequential episodes would take about 90 s of machine time
before review. Admin time, energy and deployment cost are unmeasured. Keep any tool external
and optional. Only test a proposed offset against actual scenes.

## WebVTT and ASS

[Upstream JASSUB](https://github.com/ThaUnknown/jassub) and
[npm metadata](https://registry.npmjs.org/jassub/2.5.38) identify version 2.5.38 by thaunknown.
Verified SHA-512 against npm metadata for each tarball before use. Main integrity value
`sha512-JlWOEobmIPLlAquiD3kEdzkyNVh8HH9nFnMhBKHmh7ORPLuqBW9VPFpUDub0rwI7KvHXHF01t7EOWo96YfWsvg==`.
Manually extracted minimum declared versions. No npm install, Docker build or package scripts.
The wrapper LICENSE is MIT but the package expression also includes LGPL-2.1-or-later,
FTL or GPL-2.0-or-later, MIT-Modern-Variant, ISC, NTP, Zlib and BSL-1.0.
Dependencies include abslink 1.3.1 (Apache-2.0), throughput 1.0.2 (MIT),
[lfa-ponyfill 1.1.1](https://registry.npmjs.org/lfa-ponyfill/1.1.1) (MIT, skipped postinstall
that fetches Google Fonts metadata) and [rvfc-polyfill 1.0.8](https://registry.npmjs.org/rvfc-polyfill/1.0.8)
(declared GPL-3.0, imported by the entry point). Review actual distributed code, notices, source,
relinking obligations and font redistribution rights before adoption. No licence clearance inferred.

Generated silent 12 s VP8 WebM, 1280×720 at 30 fps. Chrome 159.0.8154.108 headless,
Node 24.16.0, existing Playwright and esbuild 0.25.12. Loopback only, fresh browser per trial,
sandbox enabled, browser route restricted to the harness, local Arial, remote font lookup disabled.
The harness allowed same-origin worker and WASM compilation via `'wasm-unsafe-eval'`, without
cross-origin isolation (one libass thread). The current Nginx image policy alone cannot establish
a safe worker policy. Validate stricter CSP on page and worker before considering adoption.
Do not add general script eval, external font URLs or cross-origin isolation implicitly.
Worker isolation does not bound malicious fonts, glyph count or CPU. Require explicit memory,
time and input limits, cancellation, renderer fallback and teardown tests.

Each case ran three times in rotated order. The video was loaded before subtitle setup.
WebVTT used a local Blob, hidden native parser and text overlay. ASS used modern WASM, a worker
and the same Vietnamese line per second. The stress case added ten simultaneous moving signs
with blur, rotation, scaling, fades and karaoke. It is intentionally heavier, not feature parity.
Uncompressed ASS requests totalled 3,480,579 bytes including 1,045,960 bytes of local font.
The reference overlay is a harness, not the production renderer or a test of authenticated delivery.

| Case | Median ready ms | CPU % of one core | Working set delta MiB | Dropped / total video frames | Median seeked ms | Median refresh ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| WebVTT | 2.9 | 16.8 | 45.7 | 0 / 450 | 13.4 | 18.8 |
| ASS dialogue | 200.4 | 26.5 | 85.4 | 0 / 450 | 12.4 | 22.9 |
| ASS stress | 206.5 | 41.4 | 95.0 | 3 / 451 | 16.4 | 24.1 |

Ready measures track load or JASSUB ready after dynamic import. Chrome process CPU counters cover
five seconds of playback per run. Working set delta compares the post-seek snapshot to pre-init,
including Chrome processes and screenshot overhead, not peak heap or VRAM. Seek from pause to
8.25, 1.25 and 6.25 s. Refresh measures through animation frames and a manual ASS repaint request,
not a guaranteed pixel deadline. Video quality counters do not count missed subtitle draws.

Checked the dialogue region after all 27 seeks. Sampled Vietnamese accents and the animated
sign fixture visually. Five of six initial ASS screenshots lacked dialogue despite ready.
A second three-run-per-mode series without the pre-init memory sampling delay polled screenshot
pixels on pause. The first positive capture completed at median 839 / 1067 / 975 ms respectively.
These include driver, capture and startup contention. In that series ASS ready itself varied from
641 to 849 ms. Do not treat readiness as first visible text or infer a universal latency.
Test first paint, seek correctness, resize, devices, Firefox, actual HLS, long sessions,
font fallback, repeated teardown and private delivery separately before closing #248.
Keep reviewed WebVTT as the baseline. Do not flatten meaningful styling or signs silently.
