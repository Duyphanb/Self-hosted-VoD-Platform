package com.vodplatform.worker.transcode;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatExceptionOfType;

import java.io.IOException;
import java.math.BigDecimal;
import java.nio.file.Path;
import java.time.Duration;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.io.TempDir;

class EncodeFileSystemTests {
    @TempDir
    Path temp;

    @Test
    void calculatesTheTotalFileAndExt4OverheadLimits() throws IOException {
        var budget = new EncodeByteBudget(5000);
        assertThat(budget.totalBytes(Duration.ofSeconds(2).plusNanos(1))).isEqualTo(16_777_216 + 1_250_001);
        assertThat(budget.fileBytes(settings(4000))).isEqualTo(9_638_608);
        assertThat(EncodeFileSystem.countCpus("0-2,4,7-8")).isEqualTo(6);
        assertThat(EncodeFileSystem.overheadBytes(4, 512, 4096)).isEqualTo(17 * 1024 * 1024);
        assertThatExceptionOfType(IllegalArgumentException.class).isThrownBy(() -> budget.fileBytes(settings(20_000)));
    }

    @Test
    void matchesTheMostSpecificMountAndReadsEscapedNamesAndStripe() throws IOException {
        Path target = temp.resolve("job disk");
        String parent = temp.toString().replace('\\', '/').replace(" ", "\\040");
        var mount = EncodeFileSystem.findMount(target.resolve("attempt"), List.of(
                "1 0 8:1 / " + parent + " rw - ext4 /dev/sda1 rw",
                "2 1 8:2 / " + parent + "/job\\040disk rw shared:5 - ext4 /dev/sda2 rw,stripe=128",
                "3 1 8:3 / " + parent + "/job rw - xfs /dev/sda3 rw"));
        assertThat(mount).isEqualTo(new EncodeFileSystem.Mount("8:2", "ext4", true));
        assertThatExceptionOfType(IOException.class)
                .isThrownBy(() -> EncodeFileSystem.checkLayout(mount, "ext4", 4096, 10_000_000));
    }

    @Test
    void refusesUnknownOrUnsuitableFilesystemPremises() throws IOException {
        var ext4 = new EncodeFileSystem.Mount("8:1", "ext4", false);
        EncodeFileSystem.checkLayout(ext4, "ext4", 4096, 10_000_000);
        assertThatExceptionOfType(IOException.class)
                .isThrownBy(() -> EncodeFileSystem.checkLayout(ext4, "xfs", 4096, 10_000_000));
        assertThatExceptionOfType(IOException.class)
                .isThrownBy(() -> EncodeFileSystem.checkLayout(ext4, "ext4", 1024, 10_000_000));
        assertThatExceptionOfType(IOException.class)
                .isThrownBy(() -> EncodeFileSystem.checkLayout(ext4, "ext4", 4096, 900_000_000));
        assertThatExceptionOfType(IOException.class).isThrownBy(() -> EncodeFileSystem.overheadBytes(4, 512, 8192));
        assertThatExceptionOfType(IOException.class).isThrownBy(() -> EncodeFileSystem.countCpus("0-2,2"));
        assertThatExceptionOfType(IOException.class).isThrownBy(() -> EncodeFileSystem.countCpus(""));
        assertThatExceptionOfType(IOException.class).isThrownBy(() -> EncodeFileSystem.findMount(temp, List.of()));
    }

    private static TranscodeSettings settings(int maxrate) {
        return new TranscodeSettings("ffmpeg", 30, BigDecimal.ONE, 2, 720, maxrate, 1, 8);
    }
}
