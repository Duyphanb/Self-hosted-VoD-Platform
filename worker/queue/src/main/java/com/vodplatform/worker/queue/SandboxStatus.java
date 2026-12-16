package com.vodplatform.worker.queue;

import static java.nio.charset.StandardCharsets.US_ASCII;

import java.io.IOException;
import java.util.Arrays;

enum SandboxStatus {
    DONE, FAILED, CANCELLED;

    byte[] bytes() {
        return ("{\"status\":\"" + name() + "\"}").getBytes(US_ASCII);
    }

    static SandboxStatus parse(byte[] bytes) throws IOException {
        for (var status : values()) {
            if (Arrays.equals(status.bytes(), bytes)) return status;
        }
        throw new IOException("Invalid sandbox status");
    }
}
