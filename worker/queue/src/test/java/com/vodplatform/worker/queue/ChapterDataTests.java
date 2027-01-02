package com.vodplatform.worker.queue;

import static org.assertj.core.api.Assertions.assertThat;

import java.nio.charset.StandardCharsets;
import java.util.stream.Collectors;
import java.util.stream.IntStream;
import org.junit.jupiter.api.Test;

class ChapterDataTests {
    private static final String BASE = """
            {"packets":[{"stream_index":0,"pts":21,"flags":"K__"},{"stream_index":1,"pts":0,"flags":"K__"}],
             "streams":[{"index":0,"time_base":"1/1000"},{"index":1,"time_base":"1/1000","start_pts":0}],
             "chapters":[%s]}
            """;

    private static String chapters(int count) {
        return IntStream.range(0, count).mapToObj(i -> """
                {"id":%d,"start":%d,"end":%d,"time_base":"1/1000000000","tags":{"title":"Chương %d"}}
                """.formatted(i, i * 1_000_000_000L, (i + 1) * 1_000_000_000L, i)).collect(Collectors.joining(","));
    }

    private ChapterData interpret(String json) {
        return ChapterData.collect(ChapterData.process(json.getBytes(StandardCharsets.UTF_8)));
    }

    @Test
    void acceptsFullSetAndUsesFirstNonDiscardedPacketWithRationalTimeBase() {
        var result = interpret(BASE.formatted(chapters(200)));
        assertThat(result.status()).isEqualTo("FOUND");
        assertThat(result.points()).hasSize(200);
        assertThat(result.points().getLast()).isEqualTo(new ChapterData.Point(199000, "Chương 199"));
        assertThat(result.anchors()).containsExactly(new ChapterData.Anchor(0, 21000, true),
                new ChapterData.Anchor(1, 0, true));
        assertThat(interpret(BASE.formatted("")).status()).isEqualTo("NONE");
        assertThat(interpret(BASE.formatted(chapters(201))).status()).isEqualTo("LIMIT");
        assertThat(interpret(" ".repeat(262145)).status()).isEqualTo("LIMIT");
    }

    @Test
    void rejectsEntireSetOnDuplicateOverflowMalformedTextOrForgedReply() {
        String input = BASE.formatted(chapters(2));
        for (var bad : java.util.List.of(input.replace("Chương 1", "<id>"), input.replace("Chương 0", " "),
                input.replace("Chương 1", "a".repeat(101)), input.replace("\"id\":1", "\"id\":0"),
                input.replace("\"id\":1", "\"id\":0,\"id\":1"), input.replace("1/1000000000", "1/0"),
                input.replace("1/1000000000", "9999999999/1"), input.replace("\"start\":1000000000", "\"start\":1"),
                input.replace("\"start\":0", "\"start\":-1"), input + "{}", "{")) {
            assertThat(interpret(bad)).isEqualTo(ChapterData.absent("INVALID"));
        }
        var forged = ChapterData.JSON.writeValueAsBytes(new ChapterData("FOUND",
                java.util.List.of(new ChapterData.Point(1, "<b>")), java.util.List.of()));
        assertThat(ChapterData.collect(forged)).isEqualTo(ChapterData.absent("INVALID"));
    }
}
