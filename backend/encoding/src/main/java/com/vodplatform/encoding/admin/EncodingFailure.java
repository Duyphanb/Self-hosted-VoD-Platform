package com.vodplatform.encoding.admin;

/** The public, fixed translations of ADR-010 D28. Never expose arbitrary persisted diagnostics. */
enum EncodingFailure {
    PROBE_FAILED("The file could not be read as a video. Check that it is a complete, valid video file, then upload it again."),
    PROBE_TIMEOUT("Reading the file's metadata took too long. Try again; if it fails again, re-encode the source file."),
    UNSUPPORTED_MEDIA("The file has no usable video stream, or contains a stream that is not supported, such as bitmap subtitles or an unsupported codec. Remux it without those streams, then upload it again."),
    MEDIA_LIMIT_EXCEEDED("The video exceeds a configured limit: duration, resolution, stream count, subtitle track size or encoded output size. Upload a version within the limits."),
    ENCODE_FAILED("Encoding failed or produced incomplete output. Try again; if it fails again, re-encode the source file."),
    ENCODE_TIMEOUT("Encoding exceeded its time limit. Try again when the server is less busy."),
    INSUFFICIENT_DISK("The server did not have enough free disk space. Free some space, then try again."),
    STORAGE_ERROR("Object storage was unavailable during processing. Try again."),
    WORKER_INTERRUPTED("The worker stopped while processing this video. Try again."),
    INTERNAL_ERROR("An unexpected processing error occurred. Try again; if it persists, check the worker logs for this asset.");

    private final String reason;

    EncodingFailure(String reason) {
        this.reason = reason;
    }

    String reason() {
        return reason;
    }

    static EncodingFailure fromStorage(String code) {
        for (var failure : values()) {
            if (failure.name().equals(code)) return failure;
        }
        return INTERNAL_ERROR;
    }
}
