
package com.vodplatform.progress.web;

import com.vodplatform.auth.security.AuthenticatedUserPrincipal;
import com.vodplatform.catalog.service.CatalogPaging;
import com.vodplatform.progress.dto.ProgressResponse;
import com.vodplatform.progress.service.ProgressService;
import com.vodplatform.progress.service.WatchHistoryPages;
import com.vodplatform.shared.error.ApiException;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
public class ProgressActionsController {
    private final ProgressService service;

    private final WatchHistoryPages history;

    public ProgressActionsController(ProgressService service, WatchHistoryPages history) {
        this.service = service;
        this.history = history;
    }

    @GetMapping("/api/v1/me/history")
    public WatchHistoryPages.HistoryPage history(
            @RequestParam(defaultValue = "0") @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        return history.list(user.userId(), page, size);
    }

    @PutMapping("/api/v1/episodes/{episodeId}/watched")
    public ProgressResponse markWatched(@PathVariable UUID episodeId,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        return service.markWatched(user.userId(), episodeId);
    }

    @DeleteMapping("/api/v1/episodes/{episodeId}/watched")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void markUnwatched(@PathVariable UUID episodeId,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        service.markUnwatched(user.userId(), episodeId);
    }

    @DeleteMapping("/api/v1/me/history/episodes/{episodeId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteEpisodeHistory(@PathVariable UUID episodeId,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        service.deleteEpisodeHistory(user.userId(), episodeId);
    }

    @DeleteMapping("/api/v1/me/history/titles/{titleId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteTitleHistory(@PathVariable UUID titleId,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        service.deleteTitleHistory(user.userId(), titleId);
    }

    @DeleteMapping("/api/v1/me/history")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void deleteAllHistory(@RequestParam(required = false) String scope,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        if (!"ALL".equals(scope)) {
            throw new ApiException(HttpStatus.BAD_REQUEST, "VALIDATION_ERROR", "Request validation failed");
        }
        service.deleteAllHistory(user.userId());
    }

    @DeleteMapping("/api/v1/titles/{titleId}/progress")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void restartTitle(@PathVariable UUID titleId,
            @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        service.restartTitle(user.userId(), titleId);
    }

    @PutMapping("/api/v1/me/continue-watching/{titleId}/hidden")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void hideTitle(@PathVariable UUID titleId, @AuthenticationPrincipal AuthenticatedUserPrincipal user) {
        service.hideTitle(user.userId(), titleId);
    }
}
