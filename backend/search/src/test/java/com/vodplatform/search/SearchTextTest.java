package com.vodplatform.search;

import static org.assertj.core.api.Assertions.assertThat;

import java.text.Normalizer;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;

class SearchTextTest {
    @ParameterizedTest
    @CsvSource({
        "Đất Rừng Phương Nam, đất rừng phương nam, dat rung phuong nam, datrungphuongnam",
        "đ Đ, đ đ, d d, dd",
        "Hài - Hải, hài - hải, hai hai, haihai",
        "İ ı I i, i̇ ı i i, i i i i, iiii",
        "ＡＢＣ　１２３, abc 123, abc 123, abc123",
        "ｶﾞﾝﾀﾞﾑ, ガンダム, ガンダム, ガンダム",
        "ガギグ パピ, ガギグ パピ, ガギグ パピ, ガギグパピ",
        "Shingeki no Kyōjin, shingeki no kyōjin, shingeki no kyojin, shingekinokyojin",
        "Straße Æsir œ Ø Ł, straße æsir œ ø ł, strasse aesir oe o l, strasseaesiroeol",
        "Spider-Man II 2 S2, spider-man ii 2 s2, spider man ii 2 s2, spidermanii2s2"
    })
    void versionOnePinsExactFoldedAndCompactKeys(String text, String exact, String folded, String compact) {
        assertThat(SearchText.INDEX_VERSION).isEqualTo(1);
        assertThat(SearchText.normalize(text)).isEqualTo(new SearchText(exact, folded, compact));
    }

    @Test
    void removesFormatCharactersAndUsesTheSameKeysForNfd() {
        String value = "Pháp sư tiễn táng";
        assertThat(SearchText.normalize(Normalizer.normalize(value, Normalizer.Form.NFD)))
                .isEqualTo(SearchText.normalize(value));
        assertThat(SearchText.normalize("  Pháp\u00ad\u200b\u00a0  sư\u0085tiễn táng   ").foldedKey())
                .isEqualTo("phap su tien tang");
    }

    @Test
    void retainsDakutenAndKeepsJapaneseScriptsDistinct() {
        assertThat(SearchText.normalize("ガ").foldedKey()).isEqualTo("ガ");
        assertThat(SearchText.normalize("カ").foldedKey()).isEqualTo("カ");
        assertThat(SearchText.normalize("が").foldedKey()).isEqualTo("が");
        assertThat(SearchText.normalize("か").foldedKey()).isEqualTo("か");
    }

    @Test
    void boundsOnlyStoredKeysAndKeepsWholeSupplementaryCodePoints() {
        String letter = "𐐨";
        var keys = SearchText.normalize(letter.repeat(305));

        assertThat(keys).isEqualTo(new SearchText(letter.repeat(305), letter.repeat(305), letter.repeat(305)));
        assertThat(keys.storedKeys())
                .isEqualTo(new SearchText(letter.repeat(300), letter.repeat(300), letter.repeat(300)));
    }
}
