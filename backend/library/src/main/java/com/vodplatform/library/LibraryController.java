
package com.vodplatform.library;

import com.vodplatform.auth.security.AuthenticatedUserPrincipal;
import com.vodplatform.catalog.service.CatalogPaging;
import com.vodplatform.library.LibraryPages.LibrarySort;
import com.vodplatform.library.LibraryPages.LibraryView;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;
import tools.jackson.databind.JsonNode;

@RestController
@RequestMapping("/api/v1/me/library")
public class LibraryController {
    private final LibraryEntries entries;
    private final LibraryPages pages;

    public LibraryController(LibraryEntries entries, LibraryPages pages) {
        this.entries = entries;
        this.pages = pages;
    }

    public record LibraryEntryRequest(JsonNode status) {
    }

    @GetMapping
    public LibraryPages.LibraryPage list(
            @RequestParam(required = false) String view,
            @RequestParam(required = false) String status,
            @RequestParam(required = false) String sort,
            @RequestParam(defaultValue = "0") @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        LibraryView libraryView = switch (view == null ? "ALL" : view) {
            case "ALL" -> LibraryView.ALL;
            case "TRACKED" -> LibraryView.TRACKED;
            case "UNTRACKED" -> LibraryView.UNTRACKED;
            default -> throw LibraryStatus.invalid("view");
        };
        LibrarySort librarySort = switch (sort == null ? "recent" : sort) {
            case "recent" -> LibrarySort.RECENT;
            case "title" -> LibrarySort.TITLE;
            case "rating_desc" -> LibrarySort.RATING_DESC;
            default -> throw LibraryStatus.invalid("sort");
        };
        return pages.list(user.userId(), libraryView, status == null ? null : LibraryStatus.parse(status),
                librarySort, page, size);
    }

    @PutMapping("/{titleId}")
    public LibraryEntries.Entry put(@PathVariable UUID titleId, @RequestBody LibraryEntryRequest request,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        JsonNode status = request.status();
        if (status == null || !status.isString()) throw LibraryStatus.invalid("status");
        return entries.put(user.userId(), titleId, LibraryStatus.parse(status.asString()));
    }

    @DeleteMapping("/{titleId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID titleId, @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        entries.delete(user.userId(), titleId);
    }
}
