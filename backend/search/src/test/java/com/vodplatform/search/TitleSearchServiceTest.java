package com.vodplatform.search;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.catchThrowableOfType;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verifyNoInteractions;

import com.vodplatform.catalog.service.MovieService;
import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.error.ApiFieldError;
import java.util.UUID;
import org.junit.jupiter.api.Test;
import org.springframework.http.HttpStatus;
import org.springframework.transaction.PlatformTransactionManager;

/** Request handling before the database; the ranking itself is in SearchApiIntegrationTests. */
class TitleSearchServiceTest {
    private final TitleSearchReader reader = mock(TitleSearchReader.class);
    private final MovieService catalog = mock(MovieService.class);
    private final PlatformTransactionManager transactions = mock(PlatformTransactionManager.class);
    private final TitleSearchService service = new TitleSearchService(reader, catalog, transactions);

    @Test
    void answersAQueryWithoutLettersOrDigitsBeforeAnyTransaction() {
        var response = service.find(UUID.randomUUID(), new SearchRequest("!!!", null, null, null), 0, 20);

        assertThat(response.items()).isEmpty();
        assertThat(response.page().totalElements()).isZero();
        verifyNoInteractions(transactions, reader, catalog);
    }

    @Test
    void rejectsAnUnpairedSurrogateInTheQuery() {
        ApiException rejection = catchThrowableOfType(ApiException.class,
                () -> service.find(UUID.randomUUID(), new SearchRequest("Night\uD800", null, null, null), 0, 20));

        assertThat(rejection).isNotNull();
        assertThat(rejection.getStatus()).isEqualTo(HttpStatus.BAD_REQUEST);
        assertThat(rejection.getFieldErrors()).extracting(ApiFieldError::field).containsExactly("q");
        verifyNoInteractions(transactions, reader, catalog);
    }
}
