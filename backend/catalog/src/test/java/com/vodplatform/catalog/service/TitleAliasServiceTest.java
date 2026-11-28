package com.vodplatform.catalog.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.never;
import static org.mockito.Mockito.verify;

import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest;
import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest.Alias;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.shared.error.ApiFieldError;
import java.util.List;
import java.util.UUID;
import java.util.function.Function;
import org.junit.jupiter.api.Test;

/** Request validation of the alias replacement; the PostgreSQL behaviour is in TitleAliasApiIntegrationTests. */
class TitleAliasServiceTest {
    private final CatalogWriteRetry writes = mock(CatalogWriteRetry.class);
    private final TitleAliasService service = new TitleAliasService(null, null, writes);

    @Test
    void rejectsAnUnpairedSurrogateSoItCannotCollideWithAQuestionMark() {
        List<ApiFieldError> errors = rejected(alias("?", null), alias("\uD800", null));

        assertThat(errors).extracting(ApiFieldError::field).containsExactly("aliases[1].name");
        verify(writes, never()).execute(any(Function.class));
    }

    @Test
    void acceptsASupplementaryCharacter() {
        service.replace(UUID.randomUUID(), request(alias("𐐨 title", null)));

        verify(writes).execute(any(Function.class));
    }

    @Test
    void rejectsARepeatedExtensionSingleton() {
        List<ApiFieldError> errors = rejected(alias("Repeated", "en-a-foo-a-bar"));

        assertThat(errors).extracting(ApiFieldError::field).containsExactly("aliases[0].locale");
    }

    @Test
    void rejectsARepeatedVariantInAnyCase() {
        List<ApiFieldError> errors = rejected(alias("Resian", "sl-rozaj-ROZAJ"));

        assertThat(errors).extracting(ApiFieldError::field).containsExactly("aliases[0].locale");
    }

    @Test
    void acceptsDistinctVariantsSingletonsAndRepeatedLettersAfterPrivateUse() {
        var request = request(alias("Variants", "sl-rozaj-biske-1994"), alias("Distinct", "en-a-foo-b-bar"),
                alias("Private", "en-x-a-a"));

        service.replace(UUID.randomUUID(), request);

        verify(writes).execute(any(Function.class));
    }

    private List<ApiFieldError> rejected(Alias... aliases) {
        CatalogValidationException exception = catchThrowableOfType(CatalogValidationException.class,
                () -> service.replace(UUID.randomUUID(), request(aliases)));
        assertThat(exception).isNotNull();
        return exception.getFieldErrors();
    }

    private static ReplaceTitleAliasesRequest request(Alias... aliases) {
        return new ReplaceTitleAliasesRequest(List.of(aliases));
    }

    private static Alias alias(String name, String locale) {
        return new Alias(name, locale, null);
    }
}
