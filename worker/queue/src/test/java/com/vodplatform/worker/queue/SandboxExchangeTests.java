package com.vodplatform.worker.queue;

import static com.vodplatform.worker.queue.SandboxExchange.*;
import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;
import static org.mockito.Mockito.doAnswer;
import static org.mockito.Mockito.spy;

import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.Timeout;
import org.junit.jupiter.api.condition.EnabledOnOs;
import org.junit.jupiter.api.condition.OS;
import org.junit.jupiter.api.io.TempDir;

@EnabledOnOs(OS.LINUX)
@Timeout(10)
class SandboxExchangeTests {
    @TempDir
    Path temp;
    private final UUID job = UUID.randomUUID();

    @Test
    void rejectEveryPlantedNameAndLeaveOutsideFilesAlone() throws Exception {
        Path outside = Files.writeString(temp.resolve("outside"), "untouched");
        Path mount = Files.createDirectory(temp.resolve("exchange"));
        try (var files = new SandboxExchange(mount)) {
            for (String leaf : List.of(INPUT, REQUEST + ".tmp", REQUEST, CLAIM, RERUN, CANCEL, OUTPUT,
                    STATUS + ".tmp", STATUS, BOOT, FENCE)) {
                UUID id = leaf.equals(BOOT) || leaf.equals(FENCE) ? CONTROL : job;
                Path target = mount.resolve(name(id, leaf));
                Files.createSymbolicLink(target, outside);
                reject(files, id, leaf);
                Files.delete(target);
                Files.createDirectory(target);
                reject(files, id, leaf);
                Files.delete(target);
                fifo(target);
                reject(files, id, leaf);
                Files.delete(target);
                Files.writeString(target, "old");
                assertThatThrownBy(() -> files.create(id, leaf, new byte[1])).isInstanceOf(IOException.class);
                assertThat(Files.readString(target)).isEqualTo("old");
                Files.delete(target);
                assertThat(Files.readString(outside)).isEqualTo("untouched");
            }
            assertThatThrownBy(() -> files.read(job, "a/../../outside", 32))
                    .isInstanceOf(IllegalArgumentException.class);
        }
    }

    private void reject(SandboxExchange files, UUID id, String leaf) {
        assertThatThrownBy(() -> files.read(id, leaf, 1024)).isInstanceOf(IOException.class);
        assertThatThrownBy(() -> files.create(id, leaf, new byte[1])).isInstanceOf(IOException.class);
    }

    @Test
    void fifoSwappedInAfterTypeCheckCannotWaitForAWriter() throws Exception {
        try (var files = spy(new SandboxExchange(temp))) {
            for (String leaf : List.of(OUTPUT, STATUS, REQUEST)) {
                files.create(job, leaf, new byte[1]);
                doAnswer(call -> {
                    Object regular = call.callRealMethod();
                    files.delete(job, leaf);
                    fifo(temp.resolve(name(job, leaf)));
                    return regular;
                }).when(files).exists(job, leaf);
                assertThatThrownBy(() -> files.read(job, leaf, 64)).isInstanceOf(IOException.class);
            }
        }
    }

    @Test
    void aNamePlantedAfterTheTempWriteWinsExclusiveCreationAndFailsPublication() throws Exception {
        try (var files = spy(new SandboxExchange(temp))) {
            for (String leaf : List.of(REQUEST, STATUS)) {
                byte[] message = {42};
                doAnswer(call -> {
                    call.callRealMethod();
                    Files.writeString(temp.resolve(name(job, leaf)), "planted");
                    return null;
                }).when(files).create(job, leaf + ".tmp", message);
                assertThatThrownBy(() -> files.publish(job, leaf, message))
                        .isInstanceOf(java.nio.file.FileAlreadyExistsException.class);
                assertThat(Files.readString(temp.resolve(name(job, leaf)))).isEqualTo("planted");
            }
        }
    }

    @Test
    void renameDoesNotReplaceAnExistingRequestOrStatus() throws Exception {
        try (var files = new SandboxExchange(temp)) {
            for (String leaf : List.of(REQUEST, STATUS)) {
                files.create(job, leaf, new byte[]{1});
                assertThatThrownBy(() -> files.publish(job, leaf, new byte[1])).isInstanceOf(IOException.class);
                assertThat(files.read(job, leaf, 1)).containsExactly(1);
            }
        }
    }

    private static void fifo(Path path) throws Exception {
        assertThat(new ProcessBuilder("mkfifo", path.toString()).start().waitFor()).isZero();
    }
}
