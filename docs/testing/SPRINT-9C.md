# S5 release checks and recovery for #371

Ship C01, C02, C03 and B09 together after the [catalog and draft release](https://github.com/Duyphanb/Self-hosted-VoD-Platform/pull/396).
This is a maintenance-window change. The rehearsals below used disposable resources and synthetic video.
They grant no production access. Keep #358 and #137 as independent operational prerequisites.
See [ADR-013](../architecture/adr/ADR-013.md#d7-activation-s5), [ADR-019](../architecture/adr/ADR-019.md#s5-handoff)
and [R4](../architecture/SECURITY.md#first-availability-postgresql-privileges-adr-015-r4).

## Fence and restore first

1. Record the source SHA and image digests, non-secret settings, schema history, service identities,
   space for all copies and recovery, and the observation time. Confirm retention rights and authorization.
   Block new admission, finish accepted bodies, close ingress, drain relay and consumers, and stop every
   writer, including admin tools, editors, activation, progress, image jobs and worker recovery.
   Reconcile pending dispatch, claims, disk holders and reservations. Check all queues and dead letters
   for ready and unacknowledged work. Resolve uncertain commits from durable state. Verify remaining
   connections. A quiet health check cannot replace a drain. Stop if any state is unexplained.
2. Preserve a consistent PostgreSQL backup, object inventory and the corresponding private bytes.
   Include originals, HLS, frames, artwork, subtitle payloads, QA, provenance, history, catalog versions,
   draft slots and tombstones. Protect account data and secrets separately. Retain the broker configuration
   and evidence of the empty queues. Keep the recovery set outside Git. Never print tokens or payloads.
3. Restore to an independent, network-isolated stack with the old builds and matching roles. Compare
   grants, schema, table counts and SHA-256 for each object. Check both directions of the mapping of
   episodes to actual current and released media. Include a title without a winner, a later CANCELLED row,
   missing historical media and a pending replacement. Exercise authenticated Viewer and Preview playlists
   and every segment of the selected version. Check private drafts from fresh sessions and a different
   account. Resolve any missing selected object before cutover. Missing historical objects never qualify
   a different version. **No verified recovery means no migration.**
4. The V35 rehearsal used a real upload and replacement, 49 application/schema tables and 13 objects
   (two originals, nine HLS objects and two images). Both readers retrieved five selected segments
   on restore. A separate account could not read the saved draft. Restore verification took about
   131 seconds on the local fixture. This is not a production recovery objective.

## Upgrade and reopen

- Run the normal Flyway service with the runtime callback and bounded DDL lock waits on a fenced copy.
  Keep both old and new application writers stopped. V36 stages the V35 view in an owned ordinary
  table within the transaction. No TEMP privilege is required. Progress without a historical winner
  aborts. Verify a fresh timeline and generation one per winner, zero and no pointer otherwise,
  retired historical losers, zero historical candidates, exact progress timelines and unchanged
  release visibility. Preserve the review evidence, V34 versions, V35 slots, tombstones and markers.
- For shipped V18 and V28, V36 removes the READY observation and old worker function. V37 preserves
  prior markers. A damaged partial P24a installation must fail. A separate hypothetical ordering
  exercises V36 without V18 or V28, then observes existing eligible media once at V37 as LEGACY.
  Never omit historical migrations on a deployed system.
- Verify the callback as each runtime role, including after rotation. Confirm the retired function is
  absent, catalog access denied to the worker, and partial or stale READY pairs rejected. Confirm no
  temporary staging relation and no extra privilege. Compare schema with the checked snapshot.
  Check HLS and private object hashes again.
- Before any S5 startup, an interrupted migration warrants inspection of each transaction and callback
  in Flyway history. A failed V37 does not undo V36. Keep the fence closed. Correct the cause, complete
  the matching migrations and repeat verification, or restore the entire verified recovery set with
  the old images and validate it independently. Never reverse individual ALTERs or edit applied files.
- From the first S5 startup, even before the edge reopens, fence again on failure, preserve new state,
  reconcile commits, capture a new consistent backup and roll forward with compatible binaries and
  migrations. Never start a newest-READY reader against activated data or overwrite new writes with
  the old dump. Start the matched backend, worker and frontend. Open Nginx last. Probe the exact
  active playback, private Preview, saved position, QA and marker IDs before admitting general traffic.
  Follow the [manual retirement procedure](../deployment/README.md#media-purge-and-orphan-audit)
  for any later separately authorized object removal.

## Repeatable evidence

Run from the repository root with the project's Java, Node, Docker and Flyway versions.
Use unique empty project names on loopback, never an existing deployment.

| Group | Exercise | Expected evidence |
| --- | --- | --- |
| C01 | `python3 deploy/tests/catalog-revisions-migration-smoke.py` then `python3 deploy/tests/activation-migration-smoke.py` | V33–V35, rollback mid V36, interruption after V36, incomplete legacy schema, callback rejection and recovery, fresh V37 and rotation |
| C01 | `python3 deploy/tests/worker-dependency-smoke.py --project s5w6-371-local` and repeat with a separate project and `--before-p24a` | Actual worker JDBC finish and Silo, claim and pair checks, no worker marker, single LEGACY observation on the alternate order |
| C01 | Service identity smoke, schema snapshot and worker Maven verify | Restricted roles and negative writes, exact DDL, completion readback and reservations |
| C02 | Backend Maven verify and frontend player Vitest | First and existing saves race activation in both orders, stale generation after A → B → A, independent history generation, SAME resume and NEW zero |
| C03 | ActivationIntegrationTests and VietsubIntegrationTests | Both orders of publication and selection, failure at commit, real 40P01 exhaustion, exact review binding, carry, rights, HARD overlay and sample validation |
| B09 | ReleaseApi Vitest and S5 shell Playwright case | Explicit choice across inventory pages, 35 selected across two pages, blocked row, one success, one unknown and 32 unsent. GET reconciliation never authorizes replay |
| Integration | Catalog and worker stack smoke, Newman Sprint 3, 6 and 7 | Real API through Nginx, authenticated HLS, trickle and error cases covered by the respective suites. Keep the V25 upgrade fixture separate |

Run `mvn -B -ntp verify` separately in backend and worker. Run `npm run lint`, `npm test`,
`npm run build` and `npm run test:e2e` in frontend. Keep the PostgreSQL contexts enabled.
Browser protocol tests use controlled responses. They supplement the real video rehearsal.

## Runtime observations to compare

- Upload A, wait for worker READY, review it, explicitly select NEW, confirm the draft stays hidden,
  then publish. Verify the authenticated playlists, all segments, a real progress save and Home.
  Upload and review B while A remains active. Compare versions, Preview and review against Studio
  screens 13–15. Pause A at seven seconds and switch to B. Read B's actual media time before
  seeking again. Check the reverse switch at four seconds, clamp A's 22 seconds inside the shorter
  B, then exit and verify a new Preview starts at zero. Require one video, no Viewer requests or
  writes from Preview, no layout overflow at 320, 390, 768, 1024 and 1440 CSS pixels.
- With A public, open B directly. Import dialogue from SRT and signs from VTT with explicit rights
  and cut confirmation. Check the binding, file and cue readback for B and unchanged Viewer state
  for A. Fail Preview and verify cleanup and shared withdrawal against fresh metadata, including
  PENDING and blocked tracks. No media is needed. Reject changed revisions, generation or lost role.
  A retired asset has management controls only. Recheck on a narrow viewport and at 200% zoom.
- For RC-2, include three eligible similar movies so the row can appear. Complete A as another
  viewer. Compare the two callers' recommendation snapshots, progress and watch history before and
  after Admin Preview. Require a watched seed only for the completed viewer. Test 401 and 403 on
  the private routes and 404 for Viewer requests to private versions. Check no-store and opening audit.
- Discard one activation response and read the current selection and Preview binding. Do not credit
  the caller from the observed state or retry automatically. Confirm B SAME retains seven seconds,
  then A NEW starts at zero with generation three. Reject the stale save even after the return to A.
  Compare Home markers and canonical playback at each step. Drain, restart matched builds and verify
  all new state survives.
- In a separate destructive fixture keep A active, B retained and C a newer candidate. Commit B's
  retirement, interrupt deletion and inspect storage again. The rehearsal removed exactly five HLS
  objects from the approved fixture prefix. RAW, images, active and candidate hashes, metadata and
  QA survived. This result authorizes no cleanup elsewhere.

Marker controls, external source ingestion, production rollout, device certification and the deferred Sprint 9
performance and accessibility gates are outside this rehearsal. Record actual runs and limits on the PR.
