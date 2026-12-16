package com.vodplatform.worker.queue;

import java.io.IOException;
import java.util.concurrent.locks.ReentrantLock;
import org.springframework.stereotype.Component;

/** D6. A capacity wait belongs to the same turn as the media operation that follows it. */
@Component
final class MediaSlot {
    private final ReentrantLock turn = new ReentrantLock(true);

    void encode(Runnable work) {
        turn.lock();
        try {
            work.run();
        } finally {
            turn.unlock();
        }
    }

    <T> T sandbox(SandboxWork<T> work) throws IOException, InterruptedException {
        turn.lockInterruptibly();
        try {
            return work.run();
        } finally {
            turn.unlock();
        }
    }

    @FunctionalInterface
    interface SandboxWork<T> {
        T run() throws IOException, InterruptedException;
    }
}
