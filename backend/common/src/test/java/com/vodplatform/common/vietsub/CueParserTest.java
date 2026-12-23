package com.vodplatform.common.vietsub;

import static org.assertj.core.api.Assertions.*;

import com.vodplatform.shared.error.ApiException;
import java.nio.charset.StandardCharsets;
import java.util.List;
import org.junit.jupiter.api.Test;

class CueParserTest {
    private static final String TIME = "00:00:00,000 --> 00:00:06,000";
    private static final String SRT = "1\n" + TIME + "\n";

    @Test
    void goldenAndSavedUndo() {
        var original = parse("\ufeff" + SRT + "<i>Chào <b>bạn</b></i><u>!</u> A & B &amp; C\r\n");
        assertThat(new String(original.bytes(), StandardCharsets.UTF_8)).isEqualTo(
                "WEBVTT\n\n00:00:00.000 --> 00:00:06.000\n<i>Chào <b>bạn</b></i><u>!</u> A &amp; B &amp; C\n\n");
        var shifted = shift(original, 500);
        assertThat(shift(shift(shifted, 200), -200).bytes()).isEqualTo(shifted.bytes());
        assertThatThrownBy(() -> shift(original, -1)).isInstanceOf(ApiException.class);
        assertThatThrownBy(() -> shift(original, Long.MAX_VALUE)).isInstanceOf(ApiException.class);
    }

    @Test
    void rejectsUnsafeAndLateFailures() {
        for (String bad : List.of("<script>x</script>", "<i x>x</i>", "<i> </i>", "<u><u>x</u></u>",
                "<b>x\nz</b>", "<b><i>x</b></i>", "&lt;", "&#62;", "&amp", "{\\i1}", "a\u202e",
                "x\rX", "x\n2\n3", "a".repeat(81), "<i>x</i>".repeat(17), "ok\n\n2\n" + TIME + "\nbad")) {
            assertThatThrownBy(() -> parse(SRT + bad)).isInstanceOf(ApiException.class);
        }
        assertThatThrownBy(() -> CueParser.decode(new byte[]{(byte) 0xc0})).isInstanceOf(ApiException.class);
    }

    private CueParser.Track parse(String text) {
        return new CueParser().parse(text.getBytes(StandardCharsets.UTF_8), true, false, 7000, 0);
    }

    private CueParser.Track shift(CueParser.Track track, long delta) {
        return new CueParser().parse(track.bytes(), false, true, 7000, delta);
    }

    @Test
    void multipartLimitsUseWireBytes() {
        for (int adjustment : List.of(-1, 0, 1)) {
            multipart(1048576 + adjustment, 2, 256, adjustment);
            multipart(10, 8192 + adjustment, 256, adjustment);
            multipart(10, 2, 4096 + adjustment, adjustment);
        }
    }

    @Test
    void excessiveUnterminatedPartsFailBeforeEndOfStream() {
        String opening = "--x\r\n";
        String disposition = opening + "Content-Disposition: form-data; name=";
        for (String raw : List.of(opening + "a".repeat(4097),
                disposition + "\"metadata\"\r\n\r\n" + "a".repeat(8193),
                disposition + "\"file\"; filename=\"vi.vtt\"\r\n\r\n" + "a".repeat(1048577))) {
            byte[] bytes = raw.getBytes(StandardCharsets.US_ASCII);
            var parser = new SubtitleUpload.Multipart("multipart/form-data; boundary=x");
            parser.accept(bytes, bytes.length - 1);
            assertThatThrownBy(() -> parser.accept(new byte[]{'a'}, 1)).isInstanceOfSatisfying(ApiException.class,
                    error -> assertThat(error.getStatus().value()).isEqualTo(413));
        }
    }

    @Test
    void headerNamesIgnoreCaseButFormFieldNamesAreExact() {
        String type = "multipart/form-data; boundary=x";
        String body = "--x\r\nCONTENT-DISPOSITION: form-data; NAME=\"metadata\"\r\n\r\n{}\r\n"
                + "--x\r\ncontent-disposition: form-data; name=\"file\"; FILENAME=\"test.vtt\"\r\n\r\na\r\n--x--";
        assertThat(SubtitleUpload.parse(type, body.getBytes(StandardCharsets.US_ASCII)).metadata()).isEqualTo("{}");
        for (String invalid : List.of(body.replace("\"file\"", "\"File\""),
                body.replace("\"metadata\"", "\"FILE\""), body.replace("\"metadata\"", "\"Metadata\""))) {
            assertThatThrownBy(() -> SubtitleUpload.parse(type, invalid.getBytes(StandardCharsets.US_ASCII)))
                    .isInstanceOfSatisfying(ApiException.class, error ->
                            assertThat(error.getStatus().value()).isEqualTo(400));
        }
    }

    @Test
    void dispositionParametersAreUnorderedAndUnique() {
        String type = "multipart/form-data; boundary=x";
        String vtt = "WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nA\n\n";
        String wire = "--x\r\nContent-Disposition:form-data;name=metadata\r\n\r\n{}\r\n"
                + "--x\r\nContent-Type:text/vtt\r\nContent-Disposition:\tform-data;%s\r\n\r\n"
                + vtt + "\r\n--x--";
        for (String params : List.of("name=\"file\"; filename=\"vi.vtt\"",
                "filename=\"vi.vtt\"; name=\"file\"", "filename=vi.vtt;\tname=file")) {
            var part = SubtitleUpload.parse(type, wire.formatted(params).getBytes(StandardCharsets.US_ASCII));
            assertThat(part.filename()).isEqualTo("vi.vtt");
            assertThat(new CueParser().parse(part.file(), false, true, 1000, 0).bytes())
                    .isEqualTo(vtt.getBytes(StandardCharsets.US_ASCII));
        }
        for (String params : List.of("name=file;NAME=file;filename=vi.vtt",
                "filename=a.vtt;name=file;filename=b.vtt", "name=file;filename=\"../vi.vtt\"")) {
            byte[] raw = wire.formatted(params).getBytes(StandardCharsets.US_ASCII);
            assertThatThrownBy(() -> SubtitleUpload.parse(type, raw)).isInstanceOfSatisfying(ApiException.class,
                    error -> assertThat(error.getStatus().value()).isEqualTo(400));
        }
    }

    @Test
    void multipartDelimitersCanSpanArbitraryChunks() {
        String wire = "--x\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n" + "m".repeat(8192)
                + "\r\n--x\r\nContent-Disposition: form-data; name=\"file\"; filename=\"vi.srt\"\r\n\r\na\r\n--x--";
        var parser = new SubtitleUpload.Multipart("multipart/form-data; boundary=x");
        for (byte b : wire.getBytes(StandardCharsets.US_ASCII)) parser.accept(new byte[]{b}, 1);
        assertThat(parser.finish().file()).containsExactly((byte) 'a');
    }

    private void multipart(int file, int metadata, int header, int adjustment) {
        String prefix = "Content-Disposition: form-data; name=\"file\"; filename=\"test.srt\"\r\nContent-Type: ";
        byte[] raw = ("--x\r\n" + prefix + "a".repeat(header - prefix.length()) + "\r\n\r\n" + "a".repeat(file)
                + "\r\n--x\r\nContent-Disposition: form-data; name=\"metadata\"\r\n\r\n"
                + "x".repeat(metadata) + "\r\n--x--\r\n").getBytes(StandardCharsets.US_ASCII);
        String type = "multipart/form-data; boundary=x";
        if (adjustment > 0) {
            assertThatThrownBy(() -> SubtitleUpload.parse(type, raw)).isInstanceOfSatisfying(ApiException.class,
                    error -> assertThat(error.getStatus().value()).isEqualTo(413));
        } else {
            assertThat(SubtitleUpload.parse(type, raw).file()).hasSize(file);
        }
    }

    @Test
    void maxScalarsAndTagCountAreInclusive() {
        String line = "<i>🌿</i>".repeat(16) + "ế".repeat(64);
        var original = parse(SRT + line + "\n" + line);
        assertThat(shift(original, 0).bytes()).isEqualTo(original.bytes());
        assertThatThrownBy(() -> parse(SRT + line + "a")).isInstanceOf(ApiException.class);
        assertThatThrownBy(() -> parse(SRT + "<i>🌿</i>".repeat(17))).isInstanceOf(ApiException.class);
    }

}
