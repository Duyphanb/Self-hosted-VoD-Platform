package com.vodplatform.common.vietsub;

import com.vodplatform.shared.error.ApiException;
import jakarta.servlet.ReadListener;
import jakarta.servlet.ServletInputStream;
import jakarta.servlet.http.HttpServletRequest;
import java.io.IOException;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Function;
import org.springframework.http.HttpStatus;
import org.springframework.web.context.request.NativeWebRequest;
import org.springframework.web.context.request.async.DeferredResult;
import org.springframework.web.context.request.async.DeferredResultProcessingInterceptor;
import org.springframework.web.context.request.async.WebAsyncUtils;

/** Start nonblocking input only after MVC starts async processing and bearer authorization has succeeded. */
final class SubtitleBody implements ReadListener, DeferredResultProcessingInterceptor {
    private final SubtitleUpload.Multipart bytes;
    private final byte[] buffer = new byte[8192];
    private final DeferredResult<Object> response = new DeferredResult<>(15000L);
    private final AtomicBoolean finished = new AtomicBoolean();
    private final long deadline = System.nanoTime() + 15_000_000_000L;
    private final ServletInputStream input;
    private final Function<SubtitleUpload, Object> process;
    private final Semaphore slots;

    SubtitleBody(HttpServletRequest request, Semaphore slots, Function<SubtitleUpload, Object> process)
            throws IOException {
        if (request.getContentLengthLong() > SubtitleUpload.LIMIT) throw CueParser.large();
        bytes = new SubtitleUpload.Multipart(String.valueOf(request.getAttribute("subtitle.type")));
        this.input = request.getInputStream();
        this.slots = slots;
        this.process = process;
        if (!slots.tryAcquire()) throw new ApiException(HttpStatus.TOO_MANY_REQUESTS, "SUBTITLE_BUSY", "file");
        response.onTimeout(() -> fail(CueParser.invalid("body")));
        response.onCompletion(() -> {
            if (finished.compareAndSet(false, true)) slots.release();
        });
        WebAsyncUtils.getAsyncManager(request).registerDeferredResultInterceptor(this, this);
    }

    DeferredResult<Object> result() {
        return response;
    }

    @Override
    public <T> void preProcess(NativeWebRequest request, DeferredResult<T> result) {
        input.setReadListener(this);
    }

    @Override
    public void onDataAvailable() throws IOException {
        while (!finished.get() && input.isReady() && !input.isFinished()) {
            if (System.nanoTime() >= deadline) {
                fail(CueParser.invalid("body"));
                return;
            }
            int n = input.read(buffer, 0, Math.min(buffer.length, SubtitleUpload.LIMIT - bytes.size() + 1));
            if (n < 0) break;
            try {
                bytes.accept(buffer, n);
            } catch (ApiException error) {
                fail(error);
                return;
            }
        }
    }

    @Override
    public void onAllDataRead() {
        if (System.nanoTime() >= deadline) {
            fail(CueParser.invalid("body"));
            return;
        }
        if (!finished.compareAndSet(false, true)) return;
        try {
            response.setResult(process.apply(bytes.finish()));
        } catch (RuntimeException failure) {
            response.setErrorResult(failure);
        } finally {
            slots.release();
        }
    }

    @Override
    public void onError(Throwable failure) {
        fail(CueParser.invalid("body"));
    }

    private void fail(ApiException error) {
        if (finished.compareAndSet(false, true)) {
            slots.release();
            response.setErrorResult(error);
        }
    }
}
