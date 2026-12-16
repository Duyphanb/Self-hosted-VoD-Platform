package com.vodplatform.worker.queue;

import static com.vodplatform.worker.queue.SandboxExchange.*;
import static java.util.concurrent.TimeUnit.SECONDS;

import java.io.IOException;
import java.nio.file.Path;
import java.util.UUID;

/** Separate JVM invocations simulate a worker-only restart on the same small test tmpfs. */
public final class SandboxFenceSmoke {
    private SandboxFenceSmoke() {}

    public static void main(String[] args) throws Exception {
        UUID job = UUID.fromString(args[1]);
        try (var files = new SandboxExchange(Path.of(args[0]))) {
            var sandbox = new MediaSandbox(new MediaSlot(), files, SECONDS.toNanos(2), 0);
            sandbox.recover();
            if ("dispatch".equals(args[2])) {
                try {
                    sandbox.checkFrame(job, new byte[SandboxOperation.INPUT_BYTES]);
                    throw new AssertionError("Unexpected result without supervisor");
                } catch (IOException expected) {
                    if (!files.published(job, REQUEST)) throw expected;
                }
            }
            if ("recovered".equals(args[2])) {
                if (!sandbox.health().getStatus().getCode().equals("UP") || !files.jobs().isEmpty()) {
                    throw new AssertionError("Restart did not recover");
                }
                return;
            }
            if (!sandbox.health().getStatus().getCode().equals("DOWN") || !files.exists(job, INPUT)) {
                throw new AssertionError("Dispatch fence lost");
            }
            try {
                sandbox.checkFrame(UUID.randomUUID(), new byte[SandboxOperation.INPUT_BYTES]);
                throw new AssertionError("Sandbox admitted another job");
            } catch (IOException refused) {
                if (!"Media sandbox fenced".equals(refused.getMessage())) throw refused;
            }
        }
    }
}
