package com.vodplatform.search;

import com.vodplatform.catalog.text.InvalidTextException;
import com.vodplatform.catalog.text.TextNormalizer;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import com.vodplatform.shared.validation.UnicodeText;
import java.util.List;
import org.springframework.http.HttpStatus;

record SearchQuery(String text, SearchText keys) {
    static SearchQuery parse(String query) {
        if (query == null) {
            throw invalid("must not be blank");
        }
        String trimmed;
        try {
            trimmed = TextNormalizer.normalizeSingleLine(query);
        } catch (InvalidTextException invalid) {
            throw invalid(invalid.getReason() == InvalidTextException.Reason.BLANK
                    ? "must not be blank" : "must not contain control characters");
        }
        if (trimmed.codePointCount(0, trimmed.length()) > 100) {
            throw invalid("must contain at most 100 code points after trimming");
        }
        // The JDBC driver would send an unpaired surrogate as '?', which could match another title's exact key.
        if (UnicodeText.containsUnpairedSurrogate(trimmed)) {
            throw invalid(UnicodeText.UNPAIRED_SURROGATE);
        }
        SearchText keys = SearchText.normalize(trimmed);
        if (keys.exactKey().codePointCount(0, keys.exactKey().length()) > 300) {
            throw invalid("must contain at most 300 code points after normalization");
        }
        return new SearchQuery(trimmed, keys);
    }

    boolean searchable() {
        return keys.foldedKey().codePoints().anyMatch(Character::isLetterOrDigit);
    }

    boolean allowsTypoFallback() {
        return keys.foldedKey().codePoints().filter(Character::isLetterOrDigit).limit(4).count() == 4;
    }

    boolean allowsSubstring() {
        String compact = keys.compactKey();
        return compact.codePointCount(0, compact.length()) >= 3 || compact.codePoints().anyMatch(point -> switch (
                Character.UnicodeScript.of(point)) {
            case HAN, HIRAGANA, KATAKANA, HANGUL -> true;
            default -> false;
        });
    }

    private static ApiException invalid(String message) {
        return new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", "Request validation failed",
                List.of(new ApiFieldError("q", message)));
    }
}
