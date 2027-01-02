package com.vodplatform.common.vietsub;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import com.vodplatform.common.vietsub.MarkerTimes.Chapter;
import com.vodplatform.common.vietsub.MarkerTimes.Range;
import com.vodplatform.shared.error.ApiException;
import java.util.List;
import org.junit.jupiter.api.Test;

class MarkerTimesTest {
    @Test
    void adjacentRangesAndUnicodeChaptersShiftAsOneUnitWithoutClipping() {
        var times = new MarkerTimes(new Range(5, 20), new Range(20, 95),
                List.of(new Chapter(5, "Mở đầu"), new Chapter(94, "🌸".repeat(100))));
        assertThat(times.shifted(5, 100).ending().endMs()).isEqualTo(100);
        assertThat(times.shifted(-5, 100).chapters().getFirst().timeMs()).isZero();
        assertThatThrownBy(() -> times.shifted(6, 100)).isInstanceOf(ApiException.class);
        assertThatThrownBy(() -> times.shifted(-6, 100)).isInstanceOf(ApiException.class);
        assertThatThrownBy(() -> times.shifted(Long.MAX_VALUE, 100)).isInstanceOf(ApiException.class);
        assertThat(times.opening().startMs()).isEqualTo(5);
    }

    @Test
    void rejectsWholeSetOnOverlapOrInvalidChapter() {
        var first = new Range(0, 50);
        var second = new Range(49, 100);
        var point = new Chapter(5, "Hẹn gặp lại");
        var invalid = List.of(
                new MarkerTimes(first, second, List.of()),
                new MarkerTimes(null, null, List.of(point, point)),
                new MarkerTimes(null, null, List.of(new Chapter(100, "Hết"))),
                new MarkerTimes(null, null, List.of(new Chapter(8, "Trước"), point)),
                new MarkerTimes(null, null, List.of(new Chapter(7, "<i>Chương</i>"))),
                new MarkerTimes(null, null, List.of(new Chapter(10, "  "))),
                new MarkerTimes(null, null, List.of(new Chapter(9, "🌸".repeat(101)))));
        for (var set : invalid) {
            assertThatThrownBy(() -> set.validate(100)).isInstanceOf(ApiException.class);
        }
    }
}
