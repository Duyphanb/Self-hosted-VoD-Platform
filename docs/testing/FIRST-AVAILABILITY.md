# First availability rehearsal (P24a, #305)

Run only on disposable PostgreSQL 16 with the project images. The migration and orchestration scripts own their
containers, volumes and test data. Keep the broker, media store, Maven cache and temporary files on the test disk.

## Checks

- `python deploy/tests/schema-snapshot.py` compares a fresh Flyway database with the committed snapshot.
- `python deploy/tests/episode-cutover-migration-smoke.py` exercises the restricted owner and runtime roles.
  From V17 it verifies the migration interlock, a restored dump, late failure, callback rerun, legacy ties and
  exclusions, failed marker writes, forged and superseded attempts, grouped publication and replay. Each race
  holds one transaction until PostgreSQL identifies it as the blocker of the other. Check both commit orders
  and abort each winner in turn. The series fixtures cover the published state enabled by [S4](SERIES.md).
- `python deploy/tests/service-identity-smoke.py --project vod-auth-audit-p24a` starts from bootstrap-owned V17,
  provisions the restricted owner, checks exact column rights, definer and transition controls and exercises
  the actual logins. Older-version grants are also checked by the populated upgrade.
- `python deploy/tests/worker-dependency-smoke.py --project s5w6-p24a` exercises JDBC and object storage.
- `python deploy/tests/worker-orchestration-smoke.py --project s5w7-p24a` exercises a real worker, broker,
  database and Silo. A test-only job-before-title inversion forces the worker to be the first deadlock waiter.
  The test drops a COMMIT before delivery to PostgreSQL between deadlocks and refuses connections, then checks
  the exhausted state past the storage tail. A separate case drops the response after a successful COMMIT.

## Locks and failure handling

The catalog path takes the search advisory lock (261) where applicable, locks franchise rows in order,
then the title. Episode publication resolves only the immutable parent ID before locking title then episode.
Both services issue status updates in their existing transaction. The invoker triggers on status changes run
after those updates. A title publication locks unmarked published episodes in UUID order. Inserts have no
playable asset. Reorder takes the title before changing ordinals. The non-movie publication guard applied through V18. [S4](SERIES.md) removes it.

The worker resolves IDs, then locks title and episode FOR NO KEY UPDATE, asset FOR UPDATE and job FOR UPDATE.
The asset blocks a new attempt's FK check. The job trigger observes both writes before COMMIT. Each predicate
uses a new READ COMMITTED statement and the canonical view. Only newly eligible episodes enter the batch.
The pre-S5 worker never needs the advisory lock. Claim, failure, ambiguous readback and recovery use asset then
job. The transaction-local failed-stream inventory is data for the P09 failure transition only. Only the
schema-owner context can enter READY through an update.

Upload and future retry take episode before media rows and never acquire a title lock afterwards. Raw PUT,
encoding, HLS upload and cleanup run outside the transactions. Pre-S5 progress reads without a row lock and
its episode FK key-share is compatible with NO KEY UPDATE. The disk ledger locks its domain in an independent
transaction. Retaining the reservation holds no database locks. Purge remains offline according to the
[deployment guide](../deployment/README.md). The rehearsal checks its read-only selection with writers fenced.

## Cutover and recovery boundary

Follow [ADR-013 D13](../architecture/adr/ADR-013.md#d13-migration-cutover-and-rollback). Drain ingress, stop the
edge and backend, drain broker deliveries and processing jobs, stop workers and prevent old images restarting.
Fence all writer identities including activation where applicable. Check there are no remaining writer sessions.
Back up and restore once in isolation before migration. V18 refuses conflicting locks at entry. That interlock
cannot exclude reconnecting clients after COMMIT. Keep the external fence through migration, role callback,
schema comparison, marker and grant checks. Only the matching backend and worker may start before reopening.
Restore the verified backup with the old images only before the first new writer runs. Afterwards preserve the
markers, update groups, queue and objects and roll forward with marker-aware images.

On READY deadlock exhaustion, keep the worker alive and fence new work. Inspect the job, asset, attempt, HLS
prefix and reservation before any intervention. Do not ack, purge, release, start another worker or automate
a restart. Resolve the contention and coordinate a fenced stop and existing orphan recovery with the operator.
An outage alone retains the completion for retry. An uncertain COMMIT requires readback first.

## S5 boundary

The S5 SQL in `first_availability.py` is a test model only. It switches the view, seeds pointers, replaces
worker rights and exercises expected-generation updates. For S5 first, it applies only the catalog portion
of V18 against the active reader on populated and fresh fixtures. For P24a first, it retires the READY hook
and verifies marker preservation. The injected activation aborts and discarded response model client behavior.
The actual S5 migration, direct worker finish, activation endpoint, timeline carry, retirement, progress locks,
preview readback and retry controller require their own release and tests. Rehearse both images together then.
Production also requires the D25 follow-up (#358) and disk layout and headroom verification (#137).
