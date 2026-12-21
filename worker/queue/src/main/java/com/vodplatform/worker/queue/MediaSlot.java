package com.vodplatform.worker.queue;

import java.io.IOException;
import java.util.concurrent.locks.ReentrantLock;
import org.springframework.stereotype.Component;

/** D6. A capacity wait belongs to the same turn as the media operation that follows it. */
@Component
final class MediaSlot {
    private final ReentrantLock turn = new ReentrantLock(true);

    private final ReentrantLock images;

    // The only runtime constructor stays serialized until #232/#233 qualification.
    public MediaSlot() {
        this(false);
    }

    private MediaSlot(boolean isolatedLane) {
        images = isolatedLane ? new ReentrantLock(true) : turn;
    }

    static MediaSlot isolatedQualificationFixture() {
        return new MediaSlot(true);
    }

    void encode(Runnable work) {
        turn.lock();
        try {
            work.run();
        } finally {
            turn.unlock();
        }
    }

    <T> T sandbox(SandboxWork<T> work) throws IOException, InterruptedException {
        images.lockInterruptibly();
        try {
            return work.run();
        } finally {
            images.unlock();
        }
    }

    @FunctionalInterface
    interface SandboxWork<T> {
        T run() throws IOException, InterruptedException;
    }
}
