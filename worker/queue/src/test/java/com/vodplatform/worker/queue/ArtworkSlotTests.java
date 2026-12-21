package com.vodplatform.worker.queue;

import static java.util.concurrent.TimeUnit.SECONDS;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicInteger;
import org.junit.jupiter.api.Test;

class ArtworkSlotTests {
    @Test
    void twelveEncodesAndImagesShareOneTurnByDefault() throws Exception {
        var slot = new MediaSlot();
        var active = new AtomicInteger();
        var maximum = new AtomicInteger();
        var completed = new CountDownLatch(24);
        Runnable run = () -> {
            maximum.accumulateAndGet(active.incrementAndGet(), Math::max);
            Thread.yield();
            active.decrementAndGet();
            completed.countDown();
        };
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            for (int i = 0; i < 12; i++) {
                pool.submit(() -> slot.encode(run));
                pool.submit(() -> slot.sandbox(() -> {
                    run.run();
                    return true;
                }));
            }
            assertThat(completed.await(5, SECONDS)).isTrue();
            assertThat(maximum.get()).isOne();
        }
    }

    @Test
    void isolatedSecondSlotStillSerializesImages() throws Exception {
        var slot = MediaSlot.isolatedQualificationFixture();
        var overlap = new CountDownLatch(2);
        var release = new CountDownLatch(1);
        Runnable wait = () -> {
            overlap.countDown();
            try {
                if (!release.await(5, SECONDS)) throw new AssertionError();
            } catch (InterruptedException stopped) {
                throw new AssertionError(stopped);
            }
        };
        try (var pool = Executors.newVirtualThreadPerTaskExecutor()) {
            var encode = pool.submit(() -> slot.encode(wait));
            var first = pool.submit(() -> slot.sandbox(() -> {
                wait.run();
                return true;
            }));
            try {
                assertThat(overlap.await(2, SECONDS)).isTrue();
                var second = pool.submit(() -> slot.sandbox(() -> true));
                assertThatThrownBy(() -> second.get(100, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                release.countDown();
                assertThat(second.get(2, SECONDS)).isTrue();
            } finally {
                release.countDown();
            }
            encode.get();
            first.get();
        }
    }
}
