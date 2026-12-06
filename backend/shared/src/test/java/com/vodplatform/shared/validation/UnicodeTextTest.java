package com.vodplatform.shared.validation;

import static org.assertj.core.api.Assertions.assertThat;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;

class UnicodeTextTest {
    @ParameterizedTest
    @ValueSource(strings = {"", "Đất Rừng", "進撃の巨人", "\uD83D\uDE00", "A\uD800\uDC00B", "\uDBFF\uDFFF"})
    void acceptsWellFormedText(String value) {
        assertThat(UnicodeText.containsUnpairedSurrogate(value)).isFalse();
    }

    @ParameterizedTest
    @ValueSource(strings = {"\uD800", "\uDFFF", "a\uD800b", "\uDC00\uD800", "\uD800\uD800\uDC00"})
    void rejectsUnpairedSurrogates(String value) {
        assertThat(UnicodeText.containsUnpairedSurrogate(value)).isTrue();
    }

    @Test
    void unicodeConstraintLeavesNullabilityAndValidPairsToOtherRules() {
        var validator = new WellFormedUnicodeValidator();
        assertThat(validator.isValid(null, null)).isTrue();
        assertThat(validator.isValid("\uD83D\uDE00", null)).isTrue();
        assertThat(validator.isValid("\uD800", null)).isFalse();
    }
}
