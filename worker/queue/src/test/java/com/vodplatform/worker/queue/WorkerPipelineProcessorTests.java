package com.vodplatform.worker.queue;

import static com.vodplatform.worker.probe.WorkerFailureCode.ENCODE_FAILED;
import static com.vodplatform.worker.probe.WorkerFailureCode.INSUFFICIENT_DISK;
import static com.vodplatform.worker.probe.WorkerFailureCode.INTERNAL_ERROR;
import static com.vodplatform.worker.probe.WorkerFailureCode.MEDIA_LIMIT_EXCEEDED;
import static com.vodplatform.worker.probe.WorkerFailureCode.STORAGE_ERROR;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyBoolean;
import static org.mockito.ArgumentMatchers.anyLong;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.inOrder;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.mockConstruction;
import static org.mockito.Mockito.times;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.verifyNoInteractions;
import static org.mockito.Mockito.when;

import com.vodplatform.worker.cleanup.AttemptPrefixCleanup;
import com.vodplatform.worker.cleanup.JobWorkspace;
import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.probe.ProbeSettings;
import com.vodplatform.worker.probe.StreamSelection;
import com.vodplatform.worker.probe.StreamSelector;
import com.vodplatform.worker.probe.WorkerFailureException;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import com.vodplatform.worker.queue.messaging.EncodingJobMessage;
import com.vodplatform.worker.status.WorkerJobStatus;
import com.vodplatform.worker.status.WorkerJobStatus.Attempt;
import com.vodplatform.worker.status.WorkerJobStatus.Claim;
import com.vodplatform.worker.status.WorkerJobStatus.ClaimOutcome;
import com.vodplatform.worker.status.WorkerJobStatus.Failed;
import com.vodplatform.worker.status.WorkerJobStatus.Finish;
import com.vodplatform.worker.status.WorkerJobStatus.FinishOutcome;
import com.vodplatform.worker.status.WorkerJobStatus.HlsObject;
import com.vodplatform.worker.status.WorkerJobStatus.RawObject;
import com.vodplatform.worker.status.WorkerJobStatus.Ready;
import com.vodplatform.worker.storage.HlsUploadService;
import com.vodplatform.worker.storage.HlsUploadService.UploadedHls;
import com.vodplatform.worker.storage.WorkerObjectStorage;
import com.vodplatform.worker.transcode.EncodeByteBudget;
import com.vodplatform.worker.transcode.FfmpegHlsService;
import com.vodplatform.worker.transcode.HlsOutput;
import com.vodplatform.worker.transcode.FrameStage;
import com.vodplatform.worker.transcode.TranscodeSettings;
import com.vodplatform.worker.testsupport.MediaTools;
import java.io.IOException;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.SQLException;
import java.time.Duration;
import java.util.List;
import java.util.UUID;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.TimeoutException;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.jupiter.api.BeforeEach;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.junit.jupiter.api.io.TempDir;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;

class WorkerPipelineProcessorTests {
    private final WorkerJobStatus status = mock(WorkerJobStatus.class);
    private final WorkerObjectStorage storage = mock(WorkerObjectStorage.class);
    private final StreamSelection selection = mock(StreamSelection.class);
    private final StreamSelector probe = mock(StreamSelector.class);
    private final FfmpegHlsService transcode = mock(FfmpegHlsService.class);
    private final HlsUploadService upload = mock(HlsUploadService.class);
    private final AttemptPrefixCleanup cleanup = mock(AttemptPrefixCleanup.class);
    private final Attempt attempt = new Attempt(UUID.randomUUID(), UUID.randomUUID(), 1);
    private final EncodingJobMessage message = new EncodingJobMessage(attempt.jobId(), attempt.assetId(), 1);
    private final RawObject raw = new RawObject("vod-raw", "fixture.mp4");
    private final MediaMetadata metadata = new MediaMetadata(Duration.ofSeconds(1), 640, 360, 0, false, "h264", null);

    private final MediaSlot slot = new MediaSlot();
    private final WorkerDiskAdmission admission = mock(WorkerDiskAdmission.class);
    private final WorkerDiskAdmission.Reservation reservation = mock(WorkerDiskAdmission.Reservation.class);

    @TempDir
    Path temp;

    private Ready readyWithoutSandbox(HlsObject location) {
        String outcome = """
                {"jobId":"%s","attempt":"1","status":"UNAVAILABLE","chapters":[],"clock":null}
                """.formatted(attempt.jobId()).strip();
        return new Ready(location, metadata, null, null, outcome);
    }

    @BeforeEach
    void admitAttempt() throws Exception {
        when(transcode.frames(any(), any(), any(), any()))
                .thenReturn(new FrameStage.Result(null, null));
        when(status.nominated(attempt)).thenReturn(true);
        when(status.heartbeat(attempt)).thenReturn(WorkerJobStatus.Pulse.RUNNING);
        when(status.inspect(attempt)).thenReturn(new Claim(ClaimOutcome.RETRY, raw));
        when(probe.inventory(any(), any(), any())).thenReturn(selection);
        when(selection.report(anyBoolean())).thenReturn(null);
        when(admission.begin(eq(attempt.jobId()), any())).thenReturn(reservation);
        when(reservation.admit(anyLong(), anyBoolean())).thenReturn(true);
    }

    @Test
    @ExtendWith(OutputCaptureExtension.class)
    void removesRawBeforeUploadAndDoesNotRepeatMediaWhenFinishMustRetry(CapturedOutput output) throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var hls = mock(HlsOutput.class);
        String key = HlsUploadService.attemptPrefix(attempt.assetId(), 1) + "master.m3u8";
        var location = new HlsObject("vod-hls", key);
        var expected = readyWithoutSandbox(location);
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.ACQUIRED, raw));
        when(storage.rawSize(raw.objectKey())).thenReturn(3L);
        when(storage.downloadRaw(eq(raw.objectKey()), any())).thenAnswer(call -> {
            call.<OutputStream>getArgument(1).write(new byte[3]);
            return 3L;
        });
        when(probe.probe(any(), eq("mp4"), any(), eq(selection))).thenReturn(metadata);
        when(transcode.transcode(any(), any(), eq("mp4"), eq(metadata), any())).thenReturn(hls);
        when(upload.upload(eq(attempt.assetId()), eq(1), eq(hls), eq(List.of()), any(), any())).thenAnswer(call -> {
            try (var children = Files.list(workspace.root())) {
                Path job = children.findFirst().orElseThrow();
                assertThat(Files.notExists(job.resolve("source"))).isTrue();
            }
            return new UploadedHls(location.bucket(), location.masterKey());
        });
        when(status.finish(attempt, expected)).thenThrow(new SQLException("rollback", "40P01"))
                .thenThrow(new SQLException("fixture outage"))
                .thenThrow(new SQLException("rollback", "40P01"))
                .thenReturn(new Finish(FinishOutcome.COMPLETED, location));

        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }

        verify(transcode).transcode(any(), any(), eq("mp4"), eq(metadata), any());
        verify(upload).upload(eq(attempt.assetId()), eq(1), eq(hls), eq(List.of()), any(), any());
        var order = inOrder(reservation, status, storage);
        order.verify(status).inspect(attempt);
        order.verify(storage).rawSize(raw.objectKey());
        order.verify(reservation).admit(3, false);
        order.verify(status).claim(attempt);
        order.verify(storage).downloadRaw(eq(raw.objectKey()), any());
        order.verify(reservation).report(3);
        order.verify(reservation).admit(anyLong(), eq(true));
        order.verify(reservation).uploading();
        order.verify(reservation).storageEnded();
        order.verify(reservation).beforeWorkspaceRemoval();
        order.verify(status, times(4)).finish(attempt, expected);
        order.verify(reservation).release();
        verifyNoInteractions(cleanup);
        String subject = "Encoding job " + attempt.jobId() + " for video asset " + attempt.assetId() + " attempt 1";
        assertThat(output.getOut()).contains(subject + " claimed").contains(subject + " persisted as READY")
                .doesNotContain(raw.objectKey()).doesNotContain(key);
        try (var children = Files.list(workspace.root())) {
            assertThat(children.count()).isZero();
        }
    }

    @Test
    void refusesToWriteMoreRawBytesThanStatReported() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var failed = new Failed(STORAGE_ERROR);
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.ACQUIRED, raw));
        when(storage.rawSize(raw.objectKey())).thenReturn(3L);
        when(storage.downloadRaw(eq(raw.objectKey()), any())).thenAnswer(call -> {
            call.<OutputStream>getArgument(1).write(new byte[4]);
            return 4L;
        });
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));

        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }

        verifyNoInteractions(probe, transcode, upload);
        verify(status).finish(attempt, failed);
        verify(cleanup).deleteUnreferenced(attempt, null);
        try (var children = Files.list(workspace.root())) {
            assertThat(children.count()).isZero();
        }
    }

    @Test
    @ExtendWith(OutputCaptureExtension.class)
    void aLostFinishKeepsTheMediaResultButDeletesTheUnreferencedAttemptPrefix(CapturedOutput output) throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var hls = mock(HlsOutput.class);
        String key = HlsUploadService.attemptPrefix(attempt.assetId(), 1) + "master.m3u8";
        var expected = readyWithoutSandbox(new HlsObject("vod-hls", key));
        var newer = new HlsObject("vod-hls", HlsUploadService.attemptPrefix(attempt.assetId(), 2) + "master.m3u8");
        downloadsThreeRawBytes();
        when(probe.probe(any(), eq("mp4"), any(), eq(selection))).thenReturn(metadata);
        when(transcode.transcode(any(), any(), eq("mp4"), eq(metadata), any())).thenReturn(hls);
        when(upload.upload(eq(attempt.assetId()), eq(1), eq(hls), eq(List.of()), any(), any()))
                .thenReturn(new UploadedHls("vod-hls", key));
        when(status.finish(attempt, expected)).thenReturn(new Finish(FinishOutcome.LOST, newer));

        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }

        verify(storage).downloadRaw(eq(raw.objectKey()), any());
        verify(probe).probe(any(), eq("mp4"), any(), eq(selection));
        verify(transcode).transcode(any(), any(), eq("mp4"), eq(metadata), any());
        verify(upload).upload(eq(attempt.assetId()), eq(1), eq(hls), eq(List.of()), any(), any());
        var order = inOrder(status, cleanup);
        order.verify(status).finish(attempt, expected);
        order.verify(cleanup).deleteUnreferenced(attempt, newer);
        assertWorkspaceEmpty(workspace);
        assertThat(output.getOut()).contains("Encoding job " + attempt.jobId() + " for video asset "
                        + attempt.assetId() + " attempt 1 lost its conditional finish to a newer state")
                .doesNotContain("persisted as READY");
    }

    @Test
    @ExtendWith(OutputCaptureExtension.class)
    void aMissingRawObjectFailsAsStorageErrorBeforeAnyMediaWork(CapturedOutput output) throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var failed = new Failed(STORAGE_ERROR);
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.ACQUIRED, raw));
        when(storage.rawSize(raw.objectKey())).thenThrow(new IOException("fixture: no such key"));
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));

        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }

        verify(storage).rawSize(raw.objectKey());
        verify(storage, times(0)).downloadRaw(any(), any());
        verifyNoInteractions(probe, transcode, upload);
        var order = inOrder(status, cleanup);
        order.verify(status).finish(attempt, failed);
        order.verify(cleanup).deleteUnreferenced(attempt, null);
        assertWorkspaceEmpty(workspace);
        assertThat(output.getOut()).contains("Encoding job " + attempt.jobId() + " for video asset "
                        + attempt.assetId() + " attempt 1 persisted as FAILED with STORAGE_ERROR")
                .contains("for video asset " + attempt.assetId() + " attempt 1 failed as STORAGE_ERROR")
                .doesNotContain("fixture: no such key").doesNotContain(raw.objectKey());
    }

    @Test
    void anHlsUploadFailureFailsAsStorageErrorAndDeletesThePrefix() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var hls = mock(HlsOutput.class);
        var failed = new Failed(STORAGE_ERROR);
        downloadsThreeRawBytes();
        when(probe.probe(any(), eq("mp4"), any(), eq(selection))).thenReturn(metadata);
        when(transcode.transcode(any(), any(), eq("mp4"), eq(metadata), any())).thenReturn(hls);
        when(upload.upload(eq(attempt.assetId()), eq(1), eq(hls), eq(List.of()), any(), any()))
                .thenThrow(new IOException("fixture: retries exhausted"));
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));

        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }

        var order = inOrder(status, cleanup);
        order.verify(status).finish(attempt, failed);
        order.verify(cleanup).deleteUnreferenced(attempt, null);
        assertWorkspaceEmpty(workspace);
    }

    @Test
    void anUnexpectedErrorFailsAsInternalErrorWithoutLaterMediaWork() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var failed = new Failed(INTERNAL_ERROR);
        downloadsThreeRawBytes();
        when(probe.probe(any(), eq("mp4"), any(), eq(selection)))
                .thenThrow(new IllegalStateException("fixture: unexpected"));
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));

        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }

        verifyNoInteractions(transcode, upload);
        var order = inOrder(status, cleanup);
        order.verify(status).finish(attempt, failed);
        order.verify(cleanup).deleteUnreferenced(attempt, null);
        assertWorkspaceEmpty(workspace);
    }

    @Test
    @ExtendWith(OutputCaptureExtension.class)
    void aStaleDeliveryIsAcknowledgedWithoutMediaWorkAndLogged(CapturedOutput output) throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        when(status.inspect(attempt)).thenReturn(new Claim(ClaimOutcome.STALE, null));

        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }

        verifyNoInteractions(storage, probe, transcode, upload, cleanup);
        verify(status, times(0)).finish(any(), any());
        assertThat(output.getOut()).contains("Encoding job " + attempt.jobId() + " for video asset "
                + attempt.assetId() + " attempt 1 is finished or superseded; acknowledged without media work");
        assertWorkspaceEmpty(workspace);
    }

    @Test
    void aMeasuredHlsTreeOneByteOverBudgetFailsBeforeAnyUpload() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        downloadsThreeRawBytes();
        var budget = new EncodeByteBudget(5000);
        var hls = mock(HlsOutput.class);
        Path output = temp.resolve("hls");
        when(hls.directory()).thenReturn(output);
        when(probe.probe(any(), eq("mp4"), any(), eq(selection))).thenReturn(metadata);
        when(transcode.transcode(any(), any(), eq("mp4"), eq(metadata), any())).thenReturn(hls);
        var failed = new Failed(MEDIA_LIMIT_EXCEEDED);
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));
        try (var disk = new WorkerDiskBudget(budget, 1, 17L << 20, ignored -> Long.MAX_VALUE,
                path -> output.equals(path) ? budget.totalBytes(metadata.duration()) + 1 : 3)) {
            processor(workspace, disk).process(message);
        }
        verifyNoInteractions(upload);
        verify(status).finish(attempt, failed);
        assertWorkspaceEmpty(workspace);
    }

    @Test
    void shortageDuringProbeCancelsTheProcessAndPreventsEncoding() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        downloadsThreeRawBytes();
        var full = new AtomicBoolean();
        when(probe.probe(any(), eq("mp4"), any(), eq(selection))).thenAnswer(call -> {
            full.set(true);
            var cancelled = call.<java.util.function.BooleanSupplier>getArgument(2);
            long start = System.nanoTime();
            while (!cancelled.getAsBoolean() && System.nanoTime() - start < Duration.ofSeconds(5).toNanos()) {
                Thread.sleep(20);
            }
            assertThat(cancelled.getAsBoolean()).isTrue();
            throw new java.util.concurrent.CancellationException();
        });
        var failure = new Failed(com.vodplatform.worker.probe.WorkerFailureCode.INSUFFICIENT_DISK);
        when(status.finish(attempt, failure)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> full.get() ? 0 : Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }
        verify(status).finish(attempt, failure);
        verifyNoInteractions(transcode, upload);
        assertWorkspaceEmpty(workspace);
    }

    @Test
    void failedFirstAdmissionNeverClaimsAndRetriesAnAmbiguousTerminalWrite() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        when(storage.rawSize(raw.objectKey())).thenReturn(3L);
        when(reservation.admit(3, false)).thenReturn(false);
        when(status.failQueued(attempt)).thenThrow(new SQLException("fixture")).thenReturn(ClaimOutcome.STALE);
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }
        verify(status, times(0)).claim(any());
        verify(status, times(2)).failQueued(attempt);
        verify(reservation).release();
        verifyNoInteractions(probe, transcode, upload, cleanup);
        assertWorkspaceEmpty(workspace);
    }

    @Test
    void cannotStartSplitBeforeAdmittingTheCopyAndEveryPgsFile() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        downloadsThreeRawBytes();
        when(selection.needsCopy()).thenReturn(true);
        when(selection.pgs()).thenReturn(List.of(3, 5));
        long splitBytes = 6 + (576L << 20);
        when(reservation.admit(splitBytes, false)).thenReturn(false);
        var failed = new Failed(com.vodplatform.worker.probe.WorkerFailureCode.INSUFFICIENT_DISK);
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }
        var order = inOrder(reservation, probe, status);
        order.verify(reservation).report(3);
        order.verify(probe).inventory(any(), eq("mp4"), any());
        order.verify(reservation).admit(splitBytes, false);
        order.verify(status).finish(attempt, failed);
        verify(probe, times(0)).split(any(), any(), any(), any());
        verifyNoInteractions(transcode, upload);
        assertWorkspaceEmpty(workspace);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.ValueSource(booleans = {false, true})
    void finalSplitSampleWinsEvenWhenSpaceRecoversBeforeTheClosedFileCheck(boolean atCap) throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        downloadsThreeRawBytes();
        when(selection.needsCopy()).thenReturn(true);
        var disk = mock(WorkerDiskBudget.class);
        when(disk.watchDownload(any())).thenReturn(mock(WorkerDiskBudget.Watch.class));
        when(disk.splitReservation(3, 0)).thenReturn(64L << 20);
        var watch = mock(WorkerDiskBudget.Watch.class);
        when(disk.watchSplit(any(), anyLong())).thenReturn(watch);
        var closed = new AtomicBoolean();
        doAnswer(call -> {
            closed.set(true);
            return null;
        }).when(watch).close();
        doAnswer(call -> {
            if (closed.get()) throw new WorkerFailureException(INSUFFICIENT_DISK, "last sample");
            return null;
        }).when(watch).check();
        when(probe.split(any(), eq("mp4"), eq(selection), any())).thenAnswer(call -> {
            if (atCap) throw new WorkerFailureException(MEDIA_LIMIT_EXCEEDED, "cap");
            return new StreamSelector.Split(temp.resolve("selected.mkv"), 7, 0);
        });
        when(status.finish(eq(attempt), any())).thenReturn(new Finish(FinishOutcome.COMPLETED, null));
        processor(workspace, disk).process(message);
        verify(status).finish(attempt, new Failed(INSUFFICIENT_DISK, null));
        verify(reservation, times(0)).admit(7, false);
        verify(probe, times(0)).probe(any(), any(), any(), any());
        verifyNoInteractions(transcode, upload);
        assertWorkspaceEmpty(workspace);
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.CsvSource({"true,false", "true,true", "false,true"})
    void splitChecksClosedFilesBeforeShrinkingOrProbing(boolean overAllocated, boolean atCap) throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        downloadsThreeRawBytes();
        when(selection.needsCopy()).thenReturn(true);
        when(probe.split(any(), eq("mp4"), eq(selection), any())).thenAnswer(call -> {
            Path rawPath = call.getArgument(0);
            Path copy = Files.write(rawPath.resolveSibling("selected.mkv"), new byte[7]);
            if (atCap) throw new WorkerFailureException(MEDIA_LIMIT_EXCEEDED, "cap");
            return new StreamSelector.Split(copy, 7, 0);
        });
        var failed = new Failed(overAllocated ? INSUFFICIENT_DISK : MEDIA_LIMIT_EXCEEDED, null);
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));
        try (var disk = new WorkerDiskBudget(new EncodeByteBudget(5000), 1, 0, ignored -> Long.MAX_VALUE,
                job -> overAllocated && Files.exists(job.resolve("selected.mkv")) ? (64L << 20) + 7 : 3)) {
            processor(workspace, disk).process(message);
        }
        verify(status).finish(attempt, failed);
        verify(reservation, times(0)).admit(7, false);
        verify(probe, times(0)).probe(any(), any(), any(), any());
        verifyNoInteractions(transcode, upload);
    }

    @Test
    void splitShrinksAfterDeletingRawAndPreservesTheReportOnStrictFailure() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        downloadsThreeRawBytes();
        when(selection.needsCopy()).thenReturn(true);
        var streams = List.of(new StreamSelection.SourceStream(0, "VIDEO", "h264", null, "ENCODED", null));
        when(selection.report(false)).thenReturn(streams);
        when(probe.split(any(), eq("mp4"), eq(selection), any())).thenAnswer(call -> {
            Path rawPath = call.getArgument(0);
            assertThat(rawPath).hasSize(3);
            Path copy = Files.write(rawPath.resolveSibling("selected.mkv"), new byte[7]);
            return new StreamSelector.Split(copy, 7, 0);
        });
        when(reservation.admit(7, false)).thenAnswer(call -> {
            try (var jobs = Files.list(workspace.root())) {
                assertThat(jobs.findFirst().orElseThrow().resolve("source")).doesNotExist();
            }
            return true;
        });
        when(probe.probe(any(), eq("mkv"), any(), eq(selection)))
                .thenThrow(new WorkerFailureException(MEDIA_LIMIT_EXCEEDED, "cap"));
        var failed = new Failed(MEDIA_LIMIT_EXCEEDED, streams);
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }
        var order = inOrder(reservation, probe, status);
        order.verify(reservation).admit(6 + (64L << 20), false);
        order.verify(reservation).splitting();
        order.verify(probe).split(any(), eq("mp4"), eq(selection), any());
        order.verify(reservation).report(7);
        order.verify(reservation).admit(7, false);
        order.verify(probe).probe(any(), eq("mkv"), any(), eq(selection));
        order.verify(status).finish(attempt, failed);
        verifyNoInteractions(transcode, upload);
    }

    @Test
    void aRefusedGrowUsesTheNormalFinishAndLowersBeforeWorkspaceRemoval() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        downloadsThreeRawBytes();
        when(probe.probe(any(), eq("mp4"), any(), eq(selection))).thenReturn(metadata);
        when(reservation.admit(anyLong(), eq(true))).thenReturn(false);
        var failed = new Failed(com.vodplatform.worker.probe.WorkerFailureCode.INSUFFICIENT_DISK);
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));
        org.mockito.Mockito.doAnswer(call -> {
            try (var paths = Files.list(workspace.root())) {
                assertThat(paths.findFirst().orElseThrow().resolve("source")).hasSize(3);
            }
            return null;
        }).when(reservation).beforeWorkspaceRemoval();
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }
        verifyNoInteractions(transcode, upload);
        var order = inOrder(status, reservation);
        order.verify(reservation).beforeWorkspaceRemoval();
        order.verify(status).finish(attempt, failed);
        order.verify(reservation).release();
        assertWorkspaceEmpty(workspace);
    }

    @Test
    void aSurvivingMatroskaWriterIsFatalEvenWithoutSubtitlePipes() throws Exception {
        var settings = new ProbeSettings("ffprobe", 15, 10800, 1920, 1080, 8);
        Path input = Files.write(temp.resolve("source.mp4"), new byte[3]);
        when(selection.pgs()).thenReturn(List.of());
        var stuck = new MediaProcessRunner.ProcessDidNotStop();
        try (var runners = mockConstruction(MediaProcessRunner.class, (runner, context) ->
                when(runner.runFileWriter(any(), any(), any())).thenThrow(stuck))) {
            var selector = new StreamSelector(settings, 32, 4, "ffmpeg", 60);
            assertThatThrownBy(() -> selector.split(input, "mp4", selection, () -> false))
                    .isInstanceOf(StreamSelector.WriterDidNotStop.class)
                    .hasCause(stuck);
            assertThat(runners.constructed()).hasSize(1);
            assertThat(temp.resolve("selected.mkv")).exists();
        }
    }

    @Test
    void writerThatDidNotStopRetainsTheReservationAndWorkspaceUntilRestart() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        downloadsThreeRawBytes();
        when(selection.needsCopy()).thenReturn(true);
        var failure = new StreamSelector.WriterDidNotStop();
        when(probe.split(any(), eq("mp4"), eq(selection), any())).thenThrow(failure);
        var failed = new Failed(ENCODE_FAILED);
        when(status.finish(attempt, failed)).thenReturn(new Finish(FinishOutcome.COMPLETED, null));
        var halted = new AtomicBoolean();
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            var processor = new WorkerPipelineProcessor(status, workspace, disk, storage, probe, transcode,
                    upload, cleanup, raw.bucket(), admission, () -> halted.set(true), slot);
            assertThatThrownBy(() -> processor.process(message)).isSameAs(failure);
        }
        assertThat(halted).isTrue();
        verify(reservation, times(0)).release();
        verify(reservation, times(0)).beforeWorkspaceRemoval();
        verifyNoInteractions(transcode, upload, cleanup);
        try (var jobs = Files.list(workspace.root())) {
            assertThat(jobs.findFirst().orElseThrow().resolve("source")).hasSize(3);
        }
    }

    @Test
    void stopDuringRawDownloadClosesTheWriterBeforeCancellation() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var signalled = new CountDownLatch(1);
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.ACQUIRED, raw));
        when(storage.rawSize(raw.objectKey())).thenReturn(3L);
        when(status.heartbeat(attempt)).thenReturn(WorkerJobStatus.Pulse.STOPPING);
        doAnswer(call -> {
            signalled.countDown();
            return null;
        }).when(upload).cancelActiveUpload();
        when(storage.downloadRaw(eq(raw.objectKey()), any())).thenAnswer(call -> {
            OutputStream output = call.getArgument(1);
            output.write(1);
            assertThat(signalled.await(5, TimeUnit.SECONDS)).isTrue();
            try {
                output.write(new byte[2]);
                throw new AssertionError("The second chunk was written after STOPPING");
            } finally {
                try (var jobs = Files.list(workspace.root())) {
                    assertThat(jobs.findFirst().orElseThrow().resolve("source")).hasSize(1);
                }
            }
        });
        when(status.cancelStopped(attempt)).thenAnswer(call -> {
            assertWorkspaceEmpty(workspace);
            return true;
        });
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            var frames = new FramePublication(status, upload, disk, "vod-thumbnails", 20);
            new WorkerPipelineProcessor(status, workspace, disk, storage, probe, transcode, upload, cleanup,
                    raw.bucket(), admission, () -> { throw new AssertionError(); }, slot, frames, 1).process(message);
        }
        var order = inOrder(reservation, status);
        order.verify(reservation).beforeWorkspaceRemoval();
        order.verify(reservation).awaitStorageTail();
        order.verify(status).cancelStopped(attempt);
        order.verify(reservation).release();
        verify(status, times(0)).finish(any(), any());
        verifyNoInteractions(probe, transcode);
    }

    @Test
    void refusedCancellationStopsPulsesAndKeepsTheDeliveryUntilShutdown() throws Exception {
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.ACQUIRED, raw));
        when(status.finish(eq(attempt), any())).thenThrow(new SQLException("stop won", "P0395"));
        var refused = new CountDownLatch(1);
        when(status.cancelStopped(attempt)).thenAnswer(call -> {
            refused.countDown();
            return false;
        });
        var latePulse = new CountDownLatch(1);
        when(status.heartbeat(attempt)).thenAnswer(call -> {
            if (refused.getCount() == 0) latePulse.countDown();
            return WorkerJobStatus.Pulse.STOPPING;
        });
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE);
                var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var worker = new WorkerPipelineProcessor(status, workspace, disk, storage, probe, transcode,
                    upload, cleanup, raw.bucket(), admission, () -> {}, slot,
                    new FramePublication(status, upload, disk, "vod-thumbnails", 20), 1);
            var delivery = executor.submit(() -> worker.process(message));
            try {
                assertThat(refused.await(5, TimeUnit.SECONDS)).isTrue();
                assertThat(latePulse.await(1500, TimeUnit.MILLISECONDS)).isFalse();
                assertThat(delivery.isDone()).isFalse();
                verify(status).cancelStopped(attempt);
                verify(reservation).awaitStorageTail();
                verifyNoInteractions(cleanup);
            } finally {
                delivery.cancel(true);
            }
        }
        verify(reservation, times(0)).release();
    }

    @Test
    void stopAtPutBoundaryWaitsForStorageBeforeCancellingAndNeverFinishesFailed() throws Exception {
        downloadsThreeRawBytes();
        when(probe.probe(any(), eq("mp4"), any(), eq(selection))).thenReturn(metadata);
        when(transcode.transcode(any(), any(), eq("mp4"), eq(metadata), any())).thenReturn(mock(HlsOutput.class));
        when(status.heartbeat(attempt)).thenReturn(WorkerJobStatus.Pulse.STOPPING);
        when(status.cancelStopped(attempt)).thenThrow(new SQLException("commit reply lost")).thenReturn(true);
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }
        var order = inOrder(status, reservation, cleanup);
        order.verify(status).heartbeat(attempt);
        order.verify(reservation).beforeWorkspaceRemoval();
        order.verify(reservation).awaitStorageTail();
        order.verify(status, times(2)).cancelStopped(attempt);
        order.verify(cleanup).deleteUnreferenced(attempt, null);
        order.verify(reservation).release();
        verify(status, times(0)).finish(any(), any());
        verify(upload, times(0)).upload(any(), eq(1), any(), any(), any(), any());
    }

    @Test
    void aStopThatWinsTheFinalJobLockRollsBackFailedAndAcknowledgesOnlyAfterReconciliation() throws Exception {
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.ACQUIRED, raw));
        when(status.finish(eq(attempt), any())).thenThrow(new SQLException("stop won", "P0395"));
        when(status.cancelStopped(attempt)).thenReturn(true);
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }
        var order = inOrder(status, reservation);
        order.verify(status).finish(eq(attempt), any(Failed.class));
        order.verify(reservation).awaitStorageTail();
        order.verify(status).cancelStopped(attempt);
        order.verify(reservation).release();
    }

    private void downloadsThreeRawBytes() throws Exception {
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.ACQUIRED, raw));
        when(storage.rawSize(raw.objectKey())).thenReturn(3L);
        when(storage.downloadRaw(eq(raw.objectKey()), any())).thenAnswer(call -> {
            call.<OutputStream>getArgument(1).write(new byte[3]);
            return 3L;
        });
    }

    private static void assertWorkspaceEmpty(JobWorkspace workspace) throws IOException {
        try (var children = Files.list(workspace.root())) {
            assertThat(children.count()).isZero();
        }
    }

    @Test
    void anUnstoppableHlsSinkKeepsTheClaimAndWorkspaceUntilProvenStopped() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var failure = new FfmpegHlsService.SinkDidNotStop();
        var failed = new Failed(ENCODE_FAILED);
        var halted = new AtomicBoolean();
        var persisted = new AtomicBoolean();
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.ACQUIRED, raw));
        when(storage.rawSize(raw.objectKey())).thenReturn(3L);
        when(storage.downloadRaw(eq(raw.objectKey()), any())).thenAnswer(call -> {
            call.<OutputStream>getArgument(1).write(new byte[3]);
            return 3L;
        });
        when(probe.probe(any(), eq("mp4"), any(), eq(selection))).thenReturn(metadata);
        when(transcode.transcode(any(), any(), eq("mp4"), eq(metadata), any())).thenThrow(failure);
        when(status.finish(attempt, failed)).thenAnswer(call -> {
            persisted.set(true);
            return new Finish(FinishOutcome.COMPLETED, null);
        });

        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            var processor = new WorkerPipelineProcessor(status, workspace, disk, storage, probe, transcode,
                    upload, cleanup, "vod-raw", admission, () -> {
                        assertThat(persisted).isFalse();
                        halted.set(true);
                    }, slot);
            assertThatThrownBy(() -> processor.process(message)).isSameAs(failure);
        }

        assertThat(halted).isTrue();
        verify(reservation, times(0)).release();
        verifyNoInteractions(cleanup);
        try (var directories = Files.list(workspace.root())) {
            assertThat(directories.findFirst().orElseThrow().resolve("source")).exists();
        }
    }

    @Test
    void sandboxCannotOvertakeAnEncodeWaitingForSpace() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var waiting = new CountDownLatch(1);
        var resume = new CountDownLatch(1);
        when(reservation.admit(anyLong(), anyBoolean())).thenAnswer(call -> {
            waiting.countDown();
            if (!resume.await(5, TimeUnit.SECONDS)) throw new AssertionError("Wait never released");
            return true;
        });
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.STALE, null));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE);
             var executor = Executors.newVirtualThreadPerTaskExecutor()) {
            var encode = executor.submit(() -> processor(workspace, disk).process(message));
            try {
                assertThat(waiting.await(2, TimeUnit.SECONDS)).isTrue();
                var queued = executor.submit(() -> slot.sandbox(() -> true));
                assertThatThrownBy(() -> queued.get(100, TimeUnit.MILLISECONDS)).isInstanceOf(TimeoutException.class);
                resume.countDown();
                assertThat(queued.get(2, TimeUnit.SECONDS)).isTrue();
                encode.get(2, TimeUnit.SECONDS);
            } finally {
                resume.countDown();
            }
        }
    }

    @org.junit.jupiter.params.ParameterizedTest
    @org.junit.jupiter.params.provider.EnumSource(FrameStage.Reason.class)
    @ExtendWith(OutputCaptureExtension.class)
    void everyOptionalFailureKeepsRequiredUploadsAndReady(FrameStage.Reason reason, CapturedOutput output)
            throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var hls = mock(HlsOutput.class);
        var location = new HlsObject("vod-hls", HlsUploadService.attemptPrefix(attempt.assetId(), 1) + "master.m3u8");
        var version = UUID.randomUUID();
        prepareSource(new byte[3], metadata);
        when(transcode.transcode(any(), any(), eq("mp4"), eq(metadata), any())).thenReturn(hls);
        when(upload.upload(eq(attempt.assetId()), eq(1), eq(hls), eq(List.of()), any(), any()))
                .thenReturn(new UploadedHls(location.bucket(), location.masterKey()));
        if (reason == FrameStage.Reason.UPLOAD_FAILED) {
            var variant = new FrameStage.Variant("w320", 320, 180, new byte[30]);
            var winner = new FrameStage.Winner(0, 9000, 9000, 0, 0, List.of(variant));
            when(transcode.frames(eq(hls), any(), any(), any())).thenReturn(new FrameStage.Result(winner, null));
            when(status.reserveFrame(eq(attempt), any())).thenReturn(version);
            when(reservation.uploadedBytes()).thenReturn(4096L);
            org.mockito.Mockito.doThrow(new IOException("injected")).when(upload)
                    .uploadFrames(any(), any(), eq(1), eq(version), any(), any(), any());
            when(status.discardable(attempt, version)).thenReturn(true);
        } else {
            when(transcode.frames(eq(hls), any(), any(), any())).thenReturn(new FrameStage.Result(null, reason));
        }
        var ready = readyWithoutSandbox(location);
        when(status.finish(attempt, ready)).thenReturn(new Finish(FinishOutcome.COMPLETED, location));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }
        var order = inOrder(upload, status, reservation);
        order.verify(upload).upload(eq(attempt.assetId()), eq(1), eq(hls), eq(List.of()), any(), any());
        if (reason == FrameStage.Reason.UPLOAD_FAILED) {
            order.verify(reservation).uploadedBytes();
            order.verify(upload).uploadFrames(any(), any(), eq(1), eq(version), any(), any(), any());
        }
        order.verify(status).finish(attempt, ready);
        if (reason == FrameStage.Reason.UPLOAD_FAILED) {
            order.verify(status).discardable(attempt, version);
            order.verify(reservation).report(4096L);
            order.verify(upload).deleteFrame("vod-thumbnails", attempt.assetId(), 1, version, "w320");
        }
        assertThat(output.getOut()).containsOnlyOnce("reason=" + reason).contains("persisted as READY")
                .doesNotContain("injected");
    }

    @Test
    void rejectedManifestKeepsStoredHlsBytesThroughCleanupAndStorageTail() throws Exception {
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var hls = mock(HlsOutput.class);
        var version = UUID.randomUUID();
        var key = HlsUploadService.attemptPrefix(attempt.assetId(), 1) + "master.m3u8";
        var location = new HlsObject("vod-hls", key);
        var variant = new FrameStage.Variant("w320", 320, 180, new byte[30]);
        var winner = new FrameStage.Winner(0, 9000, 9000, 0, 0, List.of(variant));
        prepareSource(new byte[3], metadata);
        when(transcode.transcode(any(), any(), eq("mp4"), eq(metadata), any())).thenReturn(hls);
        when(transcode.frames(eq(hls), any(), any(), any())).thenReturn(new FrameStage.Result(winner, null));
        when(upload.upload(eq(attempt.assetId()), eq(1), eq(hls), eq(List.of()), any(), any()))
                .thenReturn(new UploadedHls(location.bucket(), location.masterKey()));
        when(status.reserveFrame(eq(attempt), any())).thenReturn(version);
        when(reservation.uploadedBytes()).thenReturn(4096L);
        doAnswer(call -> {
            call.<java.util.function.LongConsumer>getArgument(6).accept(30);
            return null;
        }).when(upload).uploadFrames(any(), any(), eq(1), eq(version), any(), any(), any());
        when(status.finish(eq(attempt), any(Ready.class))).thenReturn(new Finish(FinishOutcome.COMPLETED, location));
        when(status.discardable(attempt, version)).thenReturn(true);
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            processor(workspace, disk).process(message);
        }
        var order = inOrder(reservation, status, upload);
        order.verify(reservation).uploadedBytes();
        order.verify(reservation).stored(30);
        order.verify(reservation).beforeWorkspaceRemoval();
        order.verify(status).finish(eq(attempt), any(Ready.class));
        order.verify(status).discardable(attempt, version);
        order.verify(reservation).report(4096L);
        order.verify(upload).deleteFrame("vod-thumbnails", attempt.assetId(), 1, version, "w320");
        order.verify(reservation).storageEnded();
        order.verify(reservation).release();
        verifyNoInteractions(cleanup);
    }

    private void prepareSource(byte[] source, MediaMetadata media) throws Exception {
        when(status.claim(attempt)).thenReturn(new Claim(ClaimOutcome.ACQUIRED, raw));
        when(storage.rawSize(raw.objectKey())).thenReturn((long) source.length);
        when(storage.downloadRaw(eq(raw.objectKey()), any())).thenAnswer(call -> {
            call.<OutputStream>getArgument(1).write(source);
            return (long) source.length;
        });
        when(probe.probe(any(), eq("mp4"), any(), eq(selection))).thenReturn(media);
    }

    @Test
    @org.junit.jupiter.api.Tag(MediaTools.FFMPEG_TAG)
    void frameLaunchFailureAfterIntegrityKeepsReadyWithoutAnotherDecode() throws Exception {
        Path input = temp.resolve("fixture.mp4");
        var generated = MediaTools.fromEnvironment().ffmpeg(List.of("-nostdin", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=s=320x180:r=12:d=1", "-c:v", "libx264", "-threads", "1",
                input.toString()));
        assertThat(generated.exitCode()).isZero();
        prepareSource(Files.readAllBytes(input), metadata);
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var runner = org.mockito.Mockito.spy(new MediaProcessRunner());
        var checked = new AtomicBoolean();
        var launchFailed = new AtomicBoolean();
        doAnswer(call -> {
            List<String> command = call.getArgument(0);
            if (command.contains("explode")) {
                assertThat(launchFailed.get()).as("no recheck without a child process").isFalse();
                checked.set(true);
            } else if (command.contains("showinfo=checksum=0")) {
                assertThat(checked.get()).isTrue();
                launchFailed.set(true);
                throw new IOException("fixture launch failure");
            }
            return call.callRealMethod();
        }).when(runner).run(any(), any(), any(), any(), any());
        var settings = new TranscodeSettings(System.getenv("FFMPEG_PATH"), 60, java.math.BigDecimal.TEN,
                2, 720, 4000, 1, 8);
        var encoder = FfmpegHlsService.forWorkspace(settings, runner, new EncodeByteBudget(5000), workspace.root());
        String key = HlsUploadService.attemptPrefix(attempt.assetId(), 1) + "master.m3u8";
        var location = new HlsObject("vod-hls", key);
        when(upload.upload(eq(attempt.assetId()), eq(1), any(), eq(List.of()), any(), any()))
                .thenReturn(new UploadedHls(location.bucket(), location.masterKey()));
        var ready = readyWithoutSandbox(location);
        when(status.finish(attempt, ready)).thenReturn(new Finish(FinishOutcome.COMPLETED, location));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            new WorkerPipelineProcessor(status, workspace, disk, storage, probe, encoder, upload, cleanup,
                    raw.bucket(), admission, slot).process(message);
        }
        assertThat(launchFailed.get()).isTrue();
        verify(status).finish(attempt, ready);
        verify(status, times(0)).reserveFrame(any(), any());
    }

    @Test
    @org.junit.jupiter.api.Tag(MediaTools.FFMPEG_TAG)
    void corruptedUnsampledFinalSegmentReachesFailedWithoutAnyStoragePut() throws Exception {
        Path input = temp.resolve("fixture.mp4");
        var generated = MediaTools.fromEnvironment().ffmpeg(List.of("-nostdin", "-loglevel", "error",
                "-f", "lavfi", "-i", "testsrc2=s=320x180:r=12:d=12", "-c:v", "libx264", "-threads", "1",
                input.toString()));
        assertThat(generated.exitCode()).isZero();
        prepareSource(Files.readAllBytes(input), new MediaMetadata(Duration.ofSeconds(12), 320, 180,
                0, false, "h264", null));
        var workspace = new JobWorkspace(temp.toRealPath().resolve("workspace"));
        var damaged = new AtomicBoolean();
        var runner = org.mockito.Mockito.spy(new MediaProcessRunner());
        doAnswer(call -> {
            List<String> command = call.getArgument(0);
            if (command.contains("explode") && !damaged.get()) {
                Path first = Path.of(command.get(command.indexOf("-i") + 1).substring("file:".length()));
                assertThat(first.getFileName().toString()).isEqualTo("seg_00000.ts");
                // T1 ends at 9.6 s. Sequence 5 covers [10,12) and is never sampled.
                Path last = first.resolveSibling("seg_00005.ts");
                assertThat(last).isRegularFile();
                Files.write(last, new byte[Math.toIntExact(Files.size(last))]);
                damaged.set(true);
            }
            return call.callRealMethod();
        }).when(runner).run(any(), any(), any(), any(), any());
        var settings = new TranscodeSettings(System.getenv("FFMPEG_PATH"), 60, java.math.BigDecimal.TEN,
                2, 720, 4000, 1, 8);
        var encoder = FfmpegHlsService.forWorkspace(settings, runner, new EncodeByteBudget(5000), workspace.root());
        var failed = new Failed(ENCODE_FAILED);
        when(status.finish(eq(attempt), any())).thenReturn(new Finish(FinishOutcome.COMPLETED, null));
        try (var disk = new WorkerDiskBudget(5000, 1, ignored -> Long.MAX_VALUE)) {
            new WorkerPipelineProcessor(status, workspace, disk, storage, probe, encoder, upload, cleanup,
                    raw.bucket(), admission, slot).process(message);
        }
        assertThat(damaged).isTrue();
        verify(status).finish(attempt, failed);
        verifyNoInteractions(upload);
    }

    private WorkerPipelineProcessor processor(JobWorkspace workspace, WorkerDiskBudget disk) {
        return new WorkerPipelineProcessor(status, workspace, disk, storage, probe, transcode, upload, cleanup,
                raw.bucket(), admission, slot);
    }
}
