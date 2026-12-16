package com.vodplatform.worker.queue;

import java.nio.file.Path;
import java.util.UUID;

/** Test-only entry point for deploy/tests/media-sandbox-smoke.py, running as the worker uid. */
public final class SandboxClientSmoke {
    private SandboxClientSmoke() {}

    public static void main(String[] args) throws Exception {
        var slot = new MediaSlot();
        try (var sandbox = MediaSandbox.initialize(slot, Path.of(args[0]), Integer.parseInt(args[1]))) {
            byte[] rgb = new byte[SandboxOperation.INPUT_BYTES];
            rgb[0] = 42;
            UUID retry = UUID.randomUUID();
            for (int index = 0; index < 4; index++) {
                byte[] bmp = sandbox.checkFrame(index < 2 ? retry : UUID.randomUUID(), rgb);
                // 24-bit BMP is bottom-up and BGR.
                if (bmp[54 + 15 * 16 * 3 + 2] != 42) throw new AssertionError("Unexpected pixel");
            }
        }
    }
}
