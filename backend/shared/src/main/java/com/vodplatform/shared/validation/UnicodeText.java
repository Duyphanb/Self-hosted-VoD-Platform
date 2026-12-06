package com.vodplatform.shared.validation;

/** Checks UTF-16 input before conversion to UTF-8 can replace malformed text with another value. */
public final class UnicodeText {
    public static final String UNPAIRED_SURROGATE = "must not contain an unpaired surrogate";

    private UnicodeText() {
    }

    /** Valid surrogate pairs are supplementary code points, not code points of type SURROGATE. */
    public static boolean containsUnpairedSurrogate(CharSequence value) {
        return value.codePoints().anyMatch(point -> Character.getType(point) == Character.SURROGATE);
    }
}
