package com.vodplatform.worker.queue;

import static com.vodplatform.worker.queue.WorkerDiskLedger.Decision.GRANTED;
import static com.vodplatform.worker.queue.WorkerDiskLedger.Decision.PAUSED;
import static com.vodplatform.worker.queue.WorkerDiskLedger.Decision.SHORT;
import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.doThrow;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;
import org.mockito.ArgumentCaptor;

class WorkerDiskAdmissionTests {
    private final AtomicLong now = new AtomicLong();
    private final WorkerDiskLedger ledger = mock(WorkerDiskLedger.class);
    private final UUID job = UUID.randomUUID();

    private WorkerDiskAdmission admission() {
        return new WorkerDiskAdmission(ledger, 35, now::get, now::addAndGet);
    }

    @Test
    void sandboxRetriesWithOneIdAndSharesTheLiveRegistryThroughTheStorageTail() throws Exception {
        when(ledger.reserveSandbox(any(), eq(job), eq(200L)))
                .thenThrow(new SQLException("lost reply"))
                .thenReturn(GRANTED);
        try (var admission = admission()) {
            var encode = admission.begin(UUID.randomUUID(), () -> {});
            var image = admission.beginSandbox(job, () -> {});
            assertThat(image.admit(200, true)).isTrue();
            verify(ledger, times(2)).reserveSandbox(image.reservationId(), job, 200L);
            image.uploading();
            image.stored(80);
            image.storageEnded();
            image.release();
            doAnswer(call -> {
                java.util.function.Supplier<UUID[]> snapshot = call.getArgument(0);
                assertThat(snapshot.get()).containsExactlyInAnyOrder(encode.reservationId(), image.reservationId());
                return null;
            }).when(ledger).reconcile(any());
            now.addAndGet(SECONDS.toNanos(15) - 1);
            admission.maintain();
            verify(ledger).reconcile(any());
            verify(ledger, never()).releaseSandbox(any());
            doAnswer(call -> {
                java.util.function.Supplier<UUID[]> snapshot = call.getArgument(0);
                assertThat(snapshot.get()).containsExactly(encode.reservationId());
                return null;
            }).when(ledger).reconcile(any());
            now.incrementAndGet();
            admission.maintain();
            verify(ledger).releaseSandbox(image.reservationId());
            verify(ledger, never()).release(any(), eq(true));
        }
    }

    @Test
    void registrationWaitsFromStartupForThePredecessorsTail() throws Exception {
        try (var admission = admission()) {
            now.set(SECONDS.toNanos(4));
            doAnswer(call -> {
                assertThat(now).hasValue(SECONDS.toNanos(15));
                return null;
            }).when(ledger).register();
            admission.register();
            verify(ledger).register();
        }
    }

    @Test
    void pausedPollsDoNotExhaustARefusedStepsWaitAndTheSameIdSurvivesLostCommits() throws Exception {
        when(ledger.reserve(any(), eq(job), eq(20L), eq(false)))
                .thenThrow(new SQLException("fixture"))
                .thenReturn(SHORT, PAUSED, PAUSED, SHORT, GRANTED);
        try (var admission = admission()) {
            var reservation = admission.begin(job, () -> {});
            assertThat(reservation.admit(20, false)).isTrue();
            assertThat(now).hasValue(SECONDS.toNanos(120) + 100_000_000);
            reservation.release();
            var id = ArgumentCaptor.forClass(UUID.class);
            verify(ledger, times(6)).reserve(id.capture(), eq(job), eq(20L), eq(false));
            assertThat(id.getAllValues()).containsOnly(id.getValue());
            verify(ledger).release(id.getValue(), true);
        }
    }

    @Test
    void finalCheckAtDeadlineReleasesTheProvisionalHoldAfterAnOutage() throws Exception {
        when(ledger.reserve(any(), eq(job), eq(20L), eq(false))).thenReturn(SHORT);
        doThrow(new SQLException("fixture")).doNothing().when(ledger).release(any(), eq(true));
        try (var admission = admission()) {
            var reservation = admission.begin(job, () -> {});
            assertThat(reservation.admit(20, false)).isFalse();
            assertThat(now).hasValue(SECONDS.toNanos(35));
            verify(ledger, times(3)).reserve(any(), eq(job), eq(20L), eq(false));
            reservation.release();
            verify(ledger, times(2)).release(any(), eq(true));
        }
    }

    @Test
    void splitPollsReportOnlyRawUntilTheClosedOutputHandoff() throws Exception {
        try (var admission = admission()) {
            var reservation = admission.begin(job, () -> {});
            reservation.report(30);
            reservation.splitting();
            for (int tick = 1; tick <= 3; tick++) {
                now.addAndGet(SECONDS.toNanos(5));
                admission.maintain();
                verify(ledger, times(tick + 1)).report(any(), eq(30L));
            }
            reservation.report(12);
            admission.maintain();
            verify(ledger, times(4)).report(any(), eq(30L));
            verify(ledger).report(any(), eq(12L));
            reservation.beforeWorkspaceRemoval();
            admission.maintain();
            verify(ledger).report(any(), eq(0L));
        }
    }

    @Test
    void onlyStableFilesCountAndRetryingOldTailsNeverClearsANewerJobsHold(@TempDir Path directory) throws Exception {
        when(ledger.reserve(any(), eq(job), eq(100L), eq(true))).thenReturn(GRANTED);
        doThrow(new SQLException("fixture")).doNothing().when(ledger).release(any(), eq(false));
        try (var admission = admission()) {
            var reservation = admission.begin(job, () -> {});
            reservation.report(10);
            assertThat(reservation.admit(100, true)).isTrue();
            reservation.encoding(directory);
            Files.write(directory.resolve("seg_00000.ts"), new byte[8]);
            Files.write(directory.resolve(".hls-put"), new byte[4]);
            admission.maintain();
            verify(ledger).report(any(), eq(18L));
            reservation.report(8);
            reservation.uploading();
            reservation.stored(8);
            admission.maintain();
            verify(ledger).report(any(), eq(16L));
            reservation.storageEnded();
            reservation.beforeWorkspaceRemoval();
            verify(ledger, times(2)).report(any(), eq(8L));
            reservation.report(0);
            now.set(SECONDS.toNanos(3));
            reservation.storageEnded();
            reservation.release();
            now.set(SECONDS.toNanos(18) - 1);
            admission.maintain();
            verify(ledger, never()).release(any(), eq(false));
            now.incrementAndGet();
            admission.maintain();
            verify(ledger).release(any(), eq(false));
            admission.maintain();
            admission.maintain();
            verify(ledger, times(2)).release(any(), eq(false));
            verify(ledger, never()).release(any(), eq(true));
        }
    }
}
