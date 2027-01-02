package com.vodplatform.common.vietsub;

import com.fasterxml.jackson.annotation.JsonInclude;
import com.vodplatform.shared.error.ApiException;
import java.util.List;
import org.springframework.http.HttpStatus;

/** All coordinates use the selected attempt's presentation clock in integer milliseconds. */
@JsonInclude(JsonInclude.Include.NON_NULL)
record MarkerTimes(Range opening, Range ending, List<Chapter> chapters) {
    record Range(long startMs, long endMs) {
        void validate(long end, String field) {
            if (startMs < 0 || startMs >= endMs || endMs > end) throw invalid(field);
        }

        Range shifted(long offset) {
            return new Range(Math.addExact(startMs, offset), Math.addExact(endMs, offset));
        }
    }

    record Chapter(long timeMs, String label) {
        void validate(long previous, long end) {
            if (timeMs <= previous || timeMs >= end) throw invalid("chapters.timeMs");
            if (label == null || label.codePointCount(0, label.length()) > 100
                    || label.codePoints().allMatch(c -> Character.isWhitespace(c) || Character.isSpaceChar(c))
                    || label.indexOf('<') >= 0 || label.indexOf('>') >= 0
                    || label.codePoints().anyMatch(CueParser::forbidden)) {
                throw invalid("chapters.label");
            }
        }
    }

    void validate(long end) {
        if (end <= 0) throw invalid("playableEndMs");
        if (opening != null) opening.validate(end, "opening");
        if (ending != null) ending.validate(end, "ending");
        if (opening != null && ending != null && opening.endMs > ending.startMs) throw invalid("ending");
        if (chapters == null || chapters.size() > 200) throw invalid("chapters");
        long previous = -1;
        for (Chapter chapter : chapters) {
            if (chapter == null) throw invalid("chapters");
            chapter.validate(previous, end);
            previous = chapter.timeMs;
        }
    }

    MarkerTimes shifted(long offset, long end) {
        try {
            var result = new MarkerTimes(opening == null ? null : opening.shifted(offset),
                    ending == null ? null : ending.shifted(offset),
                    chapters.stream().map(c -> new Chapter(Math.addExact(c.timeMs, offset), c.label)).toList());
            result.validate(end);
            return result;
        } catch (ArithmeticException overflow) {
            throw invalid("offsetMs");
        }
    }

    static ApiException invalid(String field) {
        return new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", field);
    }
}
