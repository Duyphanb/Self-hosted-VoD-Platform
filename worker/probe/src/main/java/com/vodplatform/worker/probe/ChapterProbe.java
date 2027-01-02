package com.vodplatform.worker.probe;

import com.vodplatform.worker.probe.process.CappedOutput;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import java.io.IOException;
import java.time.Duration;
import java.util.List;
import java.util.concurrent.CancellationException;
import java.util.function.BooleanSupplier;

public final class ChapterProbe {
    public static final int INPUT_LIMIT = 256 * 1024;
    public record Result(String status, byte[] payload) {}

    private ChapterProbe() {}

    static Result run(MediaProcessRunner runner, List<String> command, BooleanSupplier cancelled) {
        var json = new CappedOutput(INPUT_LIMIT);
        var errors = new CappedOutput(4096);
        BooleanSupplier overflow = () -> json.overflowed() || errors.overflowed();
        try {
            var result = runner.runExclusive(command, Duration.ofSeconds(3), json, errors,
                    () -> cancelled.getAsBoolean() || overflow.getAsBoolean());
            if (overflow.getAsBoolean()) return new Result("LIMIT", null);
            if (result.timedOut()) return new Result("TIMEOUT", null);
            if (!result.succeeded() || errors.totalBytes() != 0) return new Result("INVALID", null);
            return new Result(null, json.bytes());
        } catch (CancellationException stopped) {
            if (cancelled.getAsBoolean() || !overflow.getAsBoolean()) throw stopped;
            return new Result("LIMIT", null);
        } catch (MediaProcessRunner.ProcessDidNotStop fatal) {
            throw new StreamSelector.WriterDidNotStop();
        } catch (InterruptedException stopped) {
            Thread.currentThread().interrupt();
            throw new WorkerFailureException(WorkerFailureCode.WORKER_INTERRUPTED, "Chapter probe interrupted", stopped);
        } catch (IOException unavailable) {
            return new Result("UNAVAILABLE", null);
        }
    }
}
