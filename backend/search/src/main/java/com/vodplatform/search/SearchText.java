package com.vodplatform.search;

import java.text.Normalizer;
import java.util.Locale;
import java.util.function.IntPredicate;

/** Versioned Unicode rules shared by stored names, documents and future query keys (ADR-015 D2). */
public record SearchText(String exactKey, String foldedKey, String compactKey) {
    public static final int INDEX_VERSION = 1;
    private static final int STORED_KEY_LIMIT = 300;

    public static SearchText normalize(String text) {
        var withoutFormat = new StringBuilder(text.length());
        text.codePoints().filter(point -> Character.getType(point) != Character.FORMAT)
                .forEach(withoutFormat::appendCodePoint);
        String exact = collapse(Normalizer.normalize(withoutFormat, Normalizer.Form.NFKC)
                .toLowerCase(Locale.ROOT), SearchText::isWhitespace);
        String folded = collapse(foldLatin(exact), point -> !isLetterNumberOrMark(point));
        return new SearchText(exact, folded, folded.replace(" ", ""));
    }

    SearchText storedKeys() {
        return new SearchText(bounded(exactKey), bounded(foldedKey), bounded(compactKey));
    }

    private static String foldLatin(String exact) {
        var folded = new StringBuilder(exact.length());
        boolean latinBase = false;
        var points = Normalizer.normalize(exact, Normalizer.Form.NFD).codePoints().iterator();
        while (points.hasNext()) {
            int point = points.nextInt();
            if (isMark(point)) {
                if (!latinBase) {
                    folded.appendCodePoint(point);
                }
                continue;
            }
            latinBase = Character.UnicodeScript.of(point) == Character.UnicodeScript.LATIN;
            switch (point) {
                case 'đ' -> folded.append('d');
                case 'ß' -> folded.append("ss");
                case 'æ' -> folded.append("ae");
                case 'œ' -> folded.append("oe");
                case 'ø' -> folded.append('o');
                case 'ł' -> folded.append('l');
                case 'ı' -> folded.append('i');
                default -> folded.appendCodePoint(point);
            }
        }
        return Normalizer.normalize(folded, Normalizer.Form.NFC);
    }

    private static String collapse(String value, IntPredicate separates) {
        var result = new StringBuilder(value.length());
        boolean gap = false;
        var points = value.codePoints().iterator();
        while (points.hasNext()) {
            int point = points.nextInt();
            if (separates.test(point)) {
                gap = !result.isEmpty();
            } else {
                if (gap) {
                    result.append(' ');
                    gap = false;
                }
                result.appendCodePoint(point);
            }
        }
        return result.toString();
    }

    private static boolean isWhitespace(int point) {
        return Character.isWhitespace(point) || Character.isSpaceChar(point) || point == 0x85;
    }

    private static boolean isLetterNumberOrMark(int point) {
        int type = Character.getType(point);
        return Character.isLetter(point) || isMark(point)
                || type == Character.DECIMAL_DIGIT_NUMBER || type == Character.LETTER_NUMBER
                || type == Character.OTHER_NUMBER;
    }

    private static boolean isMark(int point) {
        int type = Character.getType(point);
        return type == Character.NON_SPACING_MARK || type == Character.COMBINING_SPACING_MARK
                || type == Character.ENCLOSING_MARK;
    }

    private static String bounded(String key) {
        int length = key.codePointCount(0, key.length());
        return key.substring(0, key.offsetByCodePoints(0, Math.min(length, STORED_KEY_LIMIT)));
    }
}
