# Sprint 9D · Markers and chapters

The [editor contract](../architecture/adr/ADR-019.md#d6-sprint-9-markers-and-chapters) follows S5.
Keep #377 and #378 in order in the same PR. Use synthetic uploads and disposable projects.

## Admin and worker checkpoint (#377)

- Run `mvn -f backend/pom.xml -pl common -am -Dtest=ActivationIntegrationTests,MarkerTimesTest,VietsubIntegrationTests -Dsurefire.failIfNoSpecifiedTests=false test`
  with PostgreSQL Testcontainers. Check both bindings, current admin session, no-store, draft and
  confirmed revisions, competing edit and activation in both orders, double confirmation on an
  active title, rollback after carry and SAME and NEW with stale carry under an explicit empty OWN.
- Run `python deploy/tests/activation-migration-smoke.py` with Docker for the
  [cutover](../deployment/README.md#marker-and-chapter-cutover-v38). Check V37 restore, zero seeded
  sets, clean and upgraded V38, disabled guard rejection, runtime roles and a separate V38 restore.
- Run `python deploy/tests/worker-dependency-smoke.py --project s5w7-markers-01` with a fresh name.
  Verify a wrong chapter job rolls back the READY pair. The retry owns the result, including
  an optional timeout, even after a late finish. Run a fresh project with `--before-p24a`
  for the historical READY contract. That fixture has no chapter column.
- On Linux run `mvn -f worker/pom.xml -pl queue -am -Dtest=ChapterDataTests,ChapterStageTests,MediaSandboxTests,SandboxExchangeTests,WorkerPipelineProcessorTests -Dsurefire.failIfNoSpecifiedTests=false test`.
  Check rational times, malformed replies, 200 and 201 chapters, timeout, cancellation and restart.
- From `frontend`, use `npm test -- src/features/movies/markers src/features/movies/release`
  and the hosted shell and Chrome smoke workflows. Check keyboard entry, composition,
  zoom, forced colors, axe, narrow and wide views and preservation of unsaved work.
  Use authenticated HLS for the frame test. Compare the captured time to the presented frame
  after a seek, save, reread and discard. Count only one Preview open.

## Fixture observations

Use six synthetic chapter starts at 0, 3000, 6000, 10000, 15000 and 20000 ms with unique Unicode
labels. Compare every point and label against the source and the verified EXTINF sum. Check that
Preview requires authentication and retrieve the first, middle and last media segments. The READY
attempt and job must match the database result. No candidate may automatically create a draft.

| Local disposable stack input | Observed outcome |
| --- | --- |
| MP4 with front and tail metadata, and variable frame rate | Six unchanged points for each input |
| MP4 of 2,146,384,535 bytes, tail moov at 2,146,351,062, multipart body 2,146,384,676 bytes | Six unchanged points within the 2048 MiB envelope |
| MKV with PGS, SubRip and ASS, first video packet at 21 ms | Six points starting at zero. PGS preserved privately, both text streams reported as dropped |
| No chapters, invalid label and late origin | NONE, INVALID and UNMAPPED respectively. All three reached READY |
| Same timing source without the sandbox overlay | UNAVAILABLE. Manual save and confirmation worked with no publication, QA or viewer progress |

One earlier cold exchange timed out. Without terminal evidence the fence kept later dispatches
unavailable. The supervisor now loads the bounded parser before advertising readiness and the worker
reserves 650 ms of the existing five seconds for cancellation. The four small boundary cases passed
on a fresh stack after this change. The near-limit upload was measured before this startup adjustment.
A separate bounded demux on that input produced 8,277 bytes in 394 ms. Throughput varies by host.
The text inventory contains no extracted subtitle payloads. Adoption and source storage belong to 9.11.

## Viewer checkpoint (#378)

The [editor checkpoint](https://github.com/Duyphanb/Self-hosted-VoD-Platform/commit/210744e327f11ee0c43a64b953ea6d38860131f9)
precedes the playback projection and controls. An [authenticated Chrome Preview run](https://github.com/Duyphanb/Self-hosted-VoD-Platform/actions/runs/53304847128)
reported one open, 2,208 ms presented and 2,208 ms captured. Use the final PR checks for the whole chain.
The automated composition events do not exercise an operating system IME.

- PostgreSQL and MockMvc in `ActivationIntegrationTests` check the active attempt only. Keep a newer
  draft while carrying confirmed data. Switch back to an explicit empty set and verify generation,
  revision and absence of private fields. Compare the actual response when unset to an empty confirmation.
- In `frontend`, run `npm test -- src/features/player`. Cover both control modes. Observe seek, seeked,
  progress and ended in order. A paused seek can open the manual card without a real ended event.
  Only a real ended after playback queues completion. Neither a click nor the 90 percent history threshold
  authorizes navigation. After a seek require observed forward playback before automatic advance.
- The hosted M05 shell case uses held segments and simulated media events. Check both boundaries at ±1 ms,
  chapter keyboard access and Escape, the active label, axe, always-on WebVTT, 200 percent text and widths
  320, 390, 768, 1024 and 1440. After initial load, two explicit seeks and a stale click require three current
  episode reads. The stale click changes no position. Opening the menu alone sends no request.
  For attempt 1 the new fields add 35 bytes when unset and 76 bytes for an empty confirmation at revision 1.
  With revision 1, a 2–12 s opening, a 12–15.5 s ending and one “Chuyến tàu” chapter at 4.125 s, the
  increase is 197 bytes. These are compact UTF-8 JSON sizes before compression, excluding HTTP headers.
- Chrome playback smoke uses synthetic media and real HLS. Confirm OP, ED and one chapter on the selected
  published version, then use the viewer buttons to reach 4.125 s, 12 s and 15.5 s while paused. Leave the
  remaining credits reachable. Seek to the actual end and wait longer than three seconds. Check the manual
  choice and the next episode without controls for absent markers. Later seek short of the end, play through
  it in video fullscreen and verify one advance after the card becomes visible.
- Video-only system fullscreen and native PiP can exclude DOM controls. Keep external navigation available
  in the page. Physical keyboard and device checks, system-wide restore and post-Sprint 9 acceptance remain
  separate. The isolated ASS and PGS trials did not enable either renderer.
