package com.vodplatform.common.storage;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.io.IOException;
import java.util.ArrayList;
import java.util.concurrent.CompletableFuture;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import okhttp3.Call;
import okhttp3.Protocol;
import okhttp3.Request;
import okhttp3.Response;
import okhttp3.ResponseBody;
import okio.Buffer;
import okio.ForwardingSource;
import okio.Okio;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class ImageReadsTests {
    private static final ImageReads.Manifest FILE = new ImageReads.Manifest("fixture", 1,
            "ca978112ca1bbdcafac231b39a23dc4da786eff8147c4e72b9807785afee48bb");

    @ParameterizedTest
    @ValueSource(booleans = {false, true})
    void disconnectAndDeadlineCannotReturnAPhysicalSlot(boolean stallInBody) throws Exception {
        var release = new Semaphore(0);
        var started = new CountDownLatch(16);
        var live = new AtomicInteger();
        var peak = new AtomicInteger();
        var count = new AtomicInteger();
        var calls = new ArrayList<Call>();
        for (int index = 0; index < 33; index++) {
            var call = mock(Call.class);
            calls.add(call);
            when(call.execute()).thenAnswer(ignored -> {
                int number = count.incrementAndGet();
                peak.accumulateAndGet(live.incrementAndGet(), Math::max);
                if (stallInBody) {
                    var source = new ForwardingSource(new Buffer().writeByte(97)) {
                        boolean first = true;

                        @Override
                        public long read(Buffer sink, long byteCount) throws IOException {
                            if (first) {
                                first = false;
                                started.countDown();
                                try {
                                    if (!release.tryAcquire(8, TimeUnit.SECONDS)) throw new IOException("stuck");
                                } catch (InterruptedException e) {
                                    Thread.currentThread().interrupt();
                                    throw new IOException(e);
                                }
                                if (number <= 8) throw new IOException("late body failure");
                            }
                            return super.read(sink, byteCount);
                        }

                        @Override
                        public void close() throws IOException {
                            super.close();
                            live.decrementAndGet();
                        }
                    };
                    return new Response.Builder().request(new Request.Builder().url("http://localhost").build())
                            .protocol(Protocol.HTTP_1_1).code(200).message("OK")
                            .body(ResponseBody.create(Okio.buffer(source), null, 1L)).build();
                }
                try {
                    started.countDown();
                    if (!release.tryAcquire(8, TimeUnit.SECONDS)) throw new AssertionError("stuck");
                    if (number <= 8) throw new IOException("late failure");
                    return new Response.Builder().request(new Request.Builder().url("http://localhost").build())
                            .protocol(Protocol.HTTP_1_1).code(200).message("OK")
                            .body(ResponseBody.create(new byte[]{97}, null)).build();
                } finally {
                    live.decrementAndGet();
                }
            });
        }
        var opened = new AtomicInteger();
        var reads = new ImageReads(key -> calls.get(opened.getAndIncrement()), 1000);
        try {
            var pending = new ArrayList<CompletableFuture<byte[]>>();
            for (int index = 0; index < 16; index++) pending.add(reads.fetch(FILE));
            assertThat(started.await(2, TimeUnit.SECONDS)).isTrue();
            pending.subList(0, 8).forEach(future -> future.cancel(false));
            CompletableFuture.allOf(pending.toArray(CompletableFuture[]::new))
                    .handle((ok, error) -> true).get(3, TimeUnit.SECONDS);
            assertThat(live.get()).isEqualTo(16);
            var waiting = new ArrayList<CompletableFuture<byte[]>>();
            for (int index = 0; index < 16; index++) waiting.add(reads.fetch(FILE));
            assertThat(reads.fetch(FILE)).isCompletedExceptionally();
            CompletableFuture.allOf(waiting.toArray(CompletableFuture[]::new))
                    .handle((ok, error) -> true).get(2, TimeUnit.SECONDS);
            assertThat(waiting).allMatch(CompletableFuture::isCompletedExceptionally);
            assertThat(count.get()).isEqualTo(16);
            var next = reads.fetch(FILE);
            Thread.sleep(55);
            assertThat(count.get()).isEqualTo(16);
            release.release();
            long until = System.nanoTime() + TimeUnit.MILLISECONDS.toNanos(180);
            while (count.get() < 17 && System.nanoTime() < until) Thread.sleep(1);
            assertThat(count.get()).isEqualTo(17);
            assertThat(live.get()).isEqualTo(16);
            release.release(16);
            assertThat(next.get(2, TimeUnit.SECONDS)).containsExactly(97);
            for (var call : calls.subList(0, 16)) verify(call).cancel();
            assertThat(pending).allMatch(CompletableFuture::isCompletedExceptionally);
            var recovered = new ArrayList<CompletableFuture<byte[]>>();
            for (int index = 0; index < 16; index++) recovered.add(reads.fetch(FILE));
            release.release(16);
            for (var result : recovered) assertThat(result.get(2, TimeUnit.SECONDS)).containsExactly(97);
            assertThat(peak.get()).isEqualTo(16);
            assertThat(live.get()).isZero();
        } finally {
            release.release(33);
            reads.close();
        }
    }
}
