package com.vodplatform.worker.queue;

import com.vodplatform.worker.cleanup.AttemptPrefixCleanup;
import com.vodplatform.worker.cleanup.JobWorkspace;
import com.vodplatform.worker.cleanup.WorkerStartupRecovery;
import com.vodplatform.worker.probe.ProbeSettings;
import com.vodplatform.worker.probe.StreamSelector;
import com.vodplatform.worker.probe.process.MediaProcessRunner;
import com.vodplatform.worker.status.WorkerJobStatus;
import com.vodplatform.worker.storage.HlsUploadService;
import com.vodplatform.worker.storage.WorkerObjectStorage;
import com.vodplatform.worker.transcode.EncodeByteBudget;
import com.vodplatform.worker.transcode.FfmpegHlsService;
import com.vodplatform.worker.transcode.TranscodeSettings;
import java.io.IOException;
import java.nio.file.InvalidPathException;
import java.nio.file.Path;
import java.util.concurrent.TimeUnit;
import javax.sql.DataSource;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.util.PlaceholderResolutionException;

@Configuration(proxyBeanMethods = false)
public class WorkerPipelineConfiguration {
    @Bean
    @ConditionalOnProperty(name = "MEDIA_SANDBOX_DIR")
    MediaSandbox mediaSandbox(MediaSlot slot, Environment environment) throws IOException {
        return MediaSandbox.initialize(slot, Path.of(required(environment, "MEDIA_SANDBOX_DIR")),
                positive(environment, "MEDIA_SANDBOX_EXCHANGE_MB"));
    }

    @Bean
    @ConditionalOnProperty(name = "MEDIA_SANDBOX_DIR")
    ArtworkProcessor artworkProcessor(DataSource source, WorkerDiskAdmission admission, WorkerObjectStorage storage,
                                      Environment environment, MediaSlot slot, MediaSandbox sandbox) {
        if (!"false".equals(environment.getProperty("WORKER_IMAGE_LANE_ENABLED", "false"))) {
            throw new IllegalArgumentException("Image lane requires qualification");
        }
        return new ArtworkProcessor(source, admission, storage, required(environment, "MINIO_BUCKET_THUMBNAILS"),
                slot, sandbox);
    }

    @Bean
    StreamSelector workerProbe(Environment environment) {
        return new StreamSelector(ProbeSettings.from(name -> setting(environment, name)),
                positive(environment, "WORKER_MAX_INPUT_STREAMS"), positive(environment, "WORKER_MAX_AUDIO_TRACKS"),
                required(environment, "FFMPEG_PATH"), positive(environment, "WORKER_FFMPEG_TIMEOUT_MIN_SECONDS"));
    }

    @Bean
    EncodeByteBudget workerEncodeByteBudget(Environment environment) {
        return new EncodeByteBudget(positive(environment, "WORKER_OUTPUT_BUDGET_KBPS"));
    }

    @Bean
    FfmpegHlsService workerTranscode(Environment environment, JobWorkspace workspace, EncodeByteBudget outputBudget) {
        return FfmpegHlsService.forWorkspace(TranscodeSettings.from(name -> setting(environment, name)),
                new MediaProcessRunner(), outputBudget, workspace.root());
    }

    @Bean
    WorkerDiskBudget workerDiskBudget(Environment environment, EncodeByteBudget outputBudget,
                                      FfmpegHlsService transcode) {
        return new WorkerDiskBudget(outputBudget, positive(environment, "DISK_HEADROOM_MB"),
                transcode.allocationOverhead());
    }

    @Bean
    WorkerDiskAdmission workerDiskAdmission(DataSource source, JobWorkspace workspace, Environment environment) {
        int headroomMb = positive(environment, "DISK_HEADROOM_MB");
        if (headroomMb < 480) throw new IllegalArgumentException("DISK_HEADROOM_MB must cover the Silo tail");
        long headroom = (long) headroomMb << 20;
        var ledger = new WorkerDiskLedger(source, workspace.root(), headroom,
                path -> java.nio.file.Files.getFileStore(path).getUsableSpace());
        return new WorkerDiskAdmission(ledger, positive(environment, "WORKER_DISK_WAIT_SECONDS"),
                System::nanoTime, TimeUnit.NANOSECONDS::sleep);
    }

    @Bean
    JobWorkspace workerJobWorkspace(Environment environment) {
        String root = required(environment, "WORKER_TEMP_DIR");
        try {
            return new JobWorkspace(Path.of(root));
        } catch (IOException | InvalidPathException ignored) {
            throw new IllegalStateException("WORKER_TEMP_DIR could not be initialized safely");
        }
    }

    @Bean
    AttemptPrefixCleanup workerAttemptCleanup(WorkerObjectStorage storage) {
        return new AttemptPrefixCleanup(storage);
    }

    @Bean
    WorkerStartupRecovery workerStartupRecovery(JobWorkspace workspace, WorkerJobStatus status,
                                                 AttemptPrefixCleanup cleanup, HlsUploadService upload,
                                                 Environment environment) {
        return new WorkerStartupRecovery(workspace, status, cleanup, upload,
                required(environment, "MINIO_BUCKET_THUMBNAILS"));
    }

    @Bean
    WorkerPipelineProcessor encodingJobProcessor(WorkerJobStatus status, JobWorkspace workspace,
            WorkerDiskBudget disk, WorkerObjectStorage storage, StreamSelector probe, FfmpegHlsService transcode,
            HlsUploadService upload, AttemptPrefixCleanup cleanup, Environment environment,
            WorkerDiskAdmission admission, MediaSlot slot, java.util.Optional<MediaSandbox> sandbox) {
        String thumbnails = required(environment, "MINIO_BUCKET_THUMBNAILS");
        if (thumbnails.equals(required(environment, "MINIO_BUCKET_RAW")) || thumbnails.equals(storage.hlsBucket())) {
            throw new IllegalArgumentException("The frame bucket must be separate from raw and HLS");
        }
        return new WorkerPipelineProcessor(status, workspace, disk, storage, probe, transcode, upload, cleanup,
                required(environment, "MINIO_BUCKET_RAW"), admission, () -> Runtime.getRuntime().halt(1), slot,
                new FramePublication(status, upload, disk, thumbnails,
                        positive(environment, "WORKER_POST_ENCODE_TIMEOUT_SECONDS")),
                environment.getProperty("ENCODING_HEARTBEAT_SECONDS", Integer.class, 10), sandbox.orElse(null));
    }

    private static int positive(Environment environment, String name) {
        int value = ProbeSettings.wholeNumber(key -> setting(environment, key), name);
        if (value == 0) throw new IllegalArgumentException(name + " must be positive");
        return value;
    }

    private static String required(Environment environment, String name) {
        String value = setting(environment, name);
        if (value == null || value.isBlank()) throw new IllegalArgumentException(name + " is required");
        return value;
    }

    private static String setting(Environment environment, String name) {
        try {
            return environment.getProperty(name);
        } catch (PlaceholderResolutionException ignored) {
            throw new IllegalArgumentException(name + " could not be resolved");
        }
    }
}
