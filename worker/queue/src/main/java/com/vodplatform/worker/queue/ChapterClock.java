package com.vodplatform.worker.queue;

import com.vodplatform.worker.probe.MediaMetadata;
import com.vodplatform.worker.transcode.HlsOutput;
import java.io.IOException;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;

/** Presentation timestamps on our already validated, single-program H.264/AAC MPEG-TS output. */
record ChapterClock(long rawVideoUs, long inputOriginUs, long inputVideoUs, long hlsVideoPts, Long hlsAudioPts) {
    static ChapterClock verify(ChapterData data, int video, Integer audio, MediaMetadata media, HlsOutput hls)
            throws IOException {
        var first = data.anchors().stream().filter(a -> a.index() == video && a.key()).findFirst().orElse(null);
        if (first == null || media.inputStartUs() == null || media.videoStartUs() == null
                || hls.timeline().isEmpty() || first.startUs() < 0 || first.startUs() > 22_333) return null;
        Long sound = audio == null ? null : data.anchors().stream().filter(a -> a.index() == audio)
                .map(ChapterData.Anchor::startUs).findFirst().orElse(null);
        // Accept only a verified zero origin, including a single AAC priming interval. A late start,
        // trim or uncertain remux offset is not evidence for shifting every chapter.
        if (audio != null && (sound == null || sound < 0 || sound > 22_333)) return null;
        long origin = sound == null ? first.startUs() : Math.min(first.startUs(), sound);
        if (origin != 0 || media.inputStartUs() < 0 || media.inputStartUs() > 22_333
                || media.videoStartUs() < 0 || media.videoStartUs() > 44_666
                || Math.abs((media.videoStartUs() - media.inputStartUs()) - first.startUs()) > 1000) return null;
        var stamps = read(hls.timeline().getFirst().path(), audio != null);
        if (stamps == null) return null;
        if (sound != null) {
            long deltaUs = (stamps.video - stamps.audio) * 1_000_000L / 90_000L;
            long shift = deltaUs - (first.startUs() - sound);
            // Encoded AAC may add one frame of priming at 48 kHz. Do not adjust chapter zero for it.
            if (Math.abs(shift) > 1000 && Math.abs(shift - 21_333) > 1000) return null;
        }
        return new ChapterClock(first.startUs(), media.inputStartUs(), media.videoStartUs(),
                stamps.video, stamps.audio);
    }

    record Stamps(long video, Long audio) {}

    static Stamps read(Path segment, boolean withAudio) throws IOException {
        byte[] packet = new byte[188];
        Long video = null;
        Long audio = null;
        try (var stream = Files.newInputStream(segment, LinkOption.NOFOLLOW_LINKS)) {
            for (int i = 0; i < 4096; i++) {
                if (stream.readNBytes(packet, 0, packet.length) != packet.length || packet[0] != 0x47) return null;
                if ((packet[1] & 0xc0) != 0x40 || (packet[3] & 0xd0) != 0x10) continue;
                int pos = (packet[3] & 0x20) == 0 ? 4 : 5 + (packet[4] & 255);
                if (pos + 14 > packet.length || packet[pos] != 0 || packet[pos + 1] != 0
                        || packet[pos + 2] != 1) continue;
                int id = packet[pos + 3] & 255;
                if (id != 0xe0 && id != 0xc0) continue;
                if ((packet[pos + 7] & 0x80) == 0 || (packet[pos + 8] & 255) < 5) return null;
                int p = pos + 9;
                if ((packet[p] & packet[p + 2] & packet[p + 4] & 1) == 0) return null;
                long pts = ((packet[p] & 14L) << 29) | ((packet[p + 1] & 255L) << 22)
                        | ((packet[p + 2] & 254L) << 14) | ((packet[p + 3] & 255L) << 7)
                        | ((packet[p + 4] & 254L) >> 1);
                if (id == 0xe0 && video == null) video = pts;
                if (id == 0xc0 && audio == null) audio = pts;
                if (video != null && (!withAudio || audio != null)) return new Stamps(video, audio);
            }
        }
        return null;
    }
}
