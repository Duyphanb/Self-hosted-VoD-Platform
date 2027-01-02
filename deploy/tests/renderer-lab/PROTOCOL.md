# Synthetic renderer trial · #248 and 10.11 · round 2

Short follow-up to 7bf7ee4c. Keep its separate long runs. Reset the libpgs previous-index
cache via an empty timestamp before painting the first active PCS, then use the same mapped time.
Repaint WebVTT at loadeddata. Use the first observed destination mask and record both bounds.
A straddled timestamp cannot prove compliance. Include timeout state and filtered fault categories.

Use separate hosted VMs for short, ASS, PGS, VTT and HARD. Repeat the initial trial with
the fixture clock validated at all 13 PCS events and the smaller packaged JASSUB WASM build.
Prefetch within the test grant. Repaint on ready, load, play and seek. Cancel frame loops,
release the video and avoid a SUP blob copy. Browser routing disables normal HTTP cache.
Track responses and worker requests separately from resource timing. Score consecutive
screenshots until detection or 750 ms and report acquisition bounds plus scoring cost.
Seek checks require both band masks to change after seeked. Review synthetic images for
content. CPU uses a common 1.3 s window after image sampling. Report raw peak samples and
post-cleanup RSS at 250 and 1250 ms alongside PSS/private rollup coverage. Keep the limits
below. This trial alone cannot certify the application Player.

Lab only, no shipping renderer. The two temporary origins bind to loopback in GitHub-hosted Ubuntu.
Only a random HttpOnly test grant unlocks allowlisted resources. The bridge rechecks current
authorized playback before supplying the exact attempt's SUP or the authored ASS. The browser
does not receive backend credentials. PGS is never served by the HLS proxy. No production account,
external fonts, application-wide policy changes, production writes or publication of dependencies.

Capture the hosted CPU, memory, browser versions and commit. Test the same 24 s HLS timeline
in Chromium and Firefox with COOP/COEP absent or same-origin/require-corp. Three fresh profiles
per browser/policy with rotated mode order. For each mode measure its first mount and an immediate
remount. The app, origin and common runtime are shared within a profile. This is a cold renderer
mount, not an empty network cache per mode. Compare with approved synthetic VTT tracks and the same
picture rendered with hard subtitles. The original ASS text uses DejaVu Sans, explicitly supplied
with the image's copyright notice. Remote and local font discovery are disabled. PGS uses rasterized
text from the same font. The reference fixtures contain a test pattern and single test tone.

Record the delay to loaded data, renderer readiness and first observed caption pixels separately.
Use top and bottom bands outside the test pattern. Require both bands above 80 bright pixels at
960×540 on each captioned observation, and neither above that limit in the gap. Confirm labels,
layering and diacritics visually. Bound the first positive observation by successive screenshot
intervals. Allow at most 500 ms after loaded data for both bands and 200 ms to restore a paused
seek within a cue. For a straddled bound report uncertainty and remeasure. Missing required text,
stale pixels, wrong account or cut, unverified redistribution rights and unprotected reads block
adoption regardless of performance. No automatic fallback to missing text.

Record paused seeks, gaps, rate change, resize and fullscreen evidence. PiP API detection is
capability evidence only. Unsupported manual or composite paths remain open. Compare 3 paired
runs by median and worst case. Flag over 1% dropped frames, more than 50 percentage points of
additional one-core CPU or 192 MiB added browser RSS over VTT in the short tests. Linux /proc
samples include browser children, count shared RSS repeatedly and cannot isolate WASM allocation.
Long trials loop the 24 s timeline and alternate with HARD for 24 minutes wall time. Check remaining
canvas/worker counts, stale signs, and drift exceeding 64 MiB between the first and last five
settled post-teardown medians. Long trials use one VM per mode. Avoid interpreting these
as individual CPU costs or an uninterrupted 24 minute encode. Malformed, revoked and expiry
routes test the bridge fail-closed path. Full account-change, adversarial and final Player checks
remain distinct. All thresholds are trial criteria, not amendments to application contracts.
