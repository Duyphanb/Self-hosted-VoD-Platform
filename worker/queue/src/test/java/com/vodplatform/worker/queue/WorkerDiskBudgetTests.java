package com.vodplatform.worker.queue;

import static com.vodplatform.worker.probe.WorkerFailureCode.INSUFFICIENT_DISK;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.vodplatform.worker.probe.WorkerFailureException;
import com.vodplatform.worker.transcode.EncodeByteBudget;
import java.nio.file.Path;
import java.time.Duration;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import org.junit.jupiter.api.Test;

class WorkerDiskBudgetTests {
    private static final long MIB = 1024L * 1024;
    private static final Path JOB = Path.of("job");

    @Test
    void finalReservationCoversBothEncodeAndStoredOutputIncludingPostEncodeBudget() {
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            var duration = Duration.ofNanos(1_000_000_001L);
            long output = 16 * MIB + 625_001;
            assertThat(disk.finalReservation(300 * MIB, 0, duration)).isEqualTo(300 * MIB + output);
            assertThat(disk.splitReservation(MIB, 2)).isEqualTo(578 * MIB);
            assertThat(disk.finalReservation(1, MIB, duration)).isEqualTo(2 * (output + 65 * MIB));
            assertThat(disk.finalReservation(1, 0, duration)).isEqualTo(2 * (output + 64 * MIB));
        }
    }

    @Test
    void splitAllocationAndHeadroomFailuresAreBothDiskShortages() {
        var used = new AtomicLong(101);
        var free = new AtomicLong(MIB);
        try (var disk = new WorkerDiskBudget(new EncodeByteBudget(5000), 1, 0, ignored -> free.get(),
                ignored -> used.get())) {
            for (int i = 0; i < 2; i++) {
                try (var watch = disk.watchSplit(JOB, 100)) {
                    assertThatThrownBy(watch::check).isInstanceOfSatisfying(WorkerFailureException.class,
                            failure -> assertThat(failure.code()).isEqualTo(INSUFFICIENT_DISK));
                }
                assertThatThrownBy(() -> disk.afterSplit(JOB, 100)).isInstanceOfSatisfying(WorkerFailureException.class,
                        failure -> assertThat(failure.code()).isEqualTo(INSUFFICIENT_DISK));
                used.set(100);
                free.decrementAndGet();
            }
        }
    }

    @Test
    void encodeSizeLimitIncludesSourceAndOverheadAndFreeSpaceWins() {
        var budget = new EncodeByteBudget(5000);
        Duration duration = Duration.ofSeconds(20);
        long limit = 123 + budget.totalBytes(duration) + 17 * MIB;
        var used = new AtomicLong(limit);
        var free = new AtomicLong(MIB);
        try (var disk = new WorkerDiskBudget(budget, 1, 17 * MIB, ignored -> free.get(), ignored -> used.get())) {
            try (var watch = disk.watchEncode(JOB, 123, duration)) {
                watch.check();
            }
            used.incrementAndGet();
            try (var watch = disk.watchEncode(JOB, 123, duration)) {
                assertThatThrownBy(watch::check).isInstanceOfSatisfying(WorkerFailureException.class,
                        failure -> assertThat(failure.code().name()).isEqualTo("MEDIA_LIMIT_EXCEEDED"));
            }
            free.decrementAndGet();
            try (var watch = disk.watchEncode(JOB, 123, duration)) {
                assertThatThrownBy(watch::check).isInstanceOfSatisfying(WorkerFailureException.class,
                        failure -> assertThat(failure.code()).isEqualTo(INSUFFICIENT_DISK));
            }
        }
    }

    @Test
    void tripsWhileAnOperationIsRunningWhenSpaceDropsBelowTheReserve() throws InterruptedException {
        var free = new AtomicLong(2 * MIB);
        var cancelled = new CountDownLatch(1);
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> free.get());
                var watch = disk.watchUpload(JOB, 0, Duration.ofSeconds(1), cancelled::countDown)) {
            assertThat(watch.failed()).isFalse();
            free.set(MIB - 1);
            assertThat(cancelled.await(3, TimeUnit.SECONDS)).isTrue();
            assertThatThrownBy(watch::check).isInstanceOfSatisfying(WorkerFailureException.class,
                    failure -> assertThat(failure.code()).isEqualTo(INSUFFICIENT_DISK));
        }
    }
}
