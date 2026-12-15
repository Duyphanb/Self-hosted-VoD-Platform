package com.vodplatform.library;

import com.vodplatform.auth.security.AuthenticatedUserPrincipal;
import com.vodplatform.catalog.service.CatalogPaging;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.math.BigDecimal;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.core.JsonParser;
import tools.jackson.databind.DeserializationContext;
import tools.jackson.databind.ValueDeserializer;
import tools.jackson.databind.annotation.JsonDeserialize;

@RestController
public class RatingsController {
    private final PersonalRatings ratings;
    private final PersonalStats stats;

    public RatingsController(PersonalRatings ratings, PersonalStats stats) {
        this.ratings = ratings;
        this.stats = stats;
    }

    public record RatingRequest(@JsonDeserialize(using = NumberOnly.class) BigDecimal rating) {}

    static final class NumberOnly extends ValueDeserializer<BigDecimal> {
        @Override
        public BigDecimal deserialize(JsonParser parser, DeserializationContext context) {
            if (!parser.currentToken().isNumeric()) {
                return context.reportInputMismatch(BigDecimal.class, "Rating must be a JSON number");
            }
            try {
                String number = parser.getString();
                int exponent = Math.max(number.indexOf('e'), number.indexOf('E'));
                if (exponent >= 0) {
                    // Some JDKs accept 1e2147483648 as scale Integer.MIN_VALUE.
                    Integer.parseInt(number, exponent + 1, number.length(), 10);
                }
                return new BigDecimal(number);
            } catch (NumberFormatException invalid) {
                return context.reportInputMismatch(BigDecimal.class, "Invalid rating exponent");
            }
        }
    }

    @PutMapping("/api/v1/titles/{titleId}/rating")
    public PersonalRatings.Score put(@PathVariable UUID titleId, @RequestBody RatingRequest request,
                                     @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        return ratings.put(user.userId(), titleId, request.rating());
    }

    @DeleteMapping("/api/v1/titles/{titleId}/rating")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID titleId, @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        ratings.delete(user.userId(), titleId);
    }

    @GetMapping("/api/v1/me/ratings")
    public PersonalRatings.RatingsPage list(@RequestParam(required = false) String sort,
            @RequestParam(defaultValue = "0") @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        return ratings.list(user.userId(), sort == null ? "recent" : sort, page, size);
    }

    @GetMapping("/api/v1/me/stats")
    public PersonalStats.Snapshot stats(@AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        return stats.read(user.userId());
    }
}
