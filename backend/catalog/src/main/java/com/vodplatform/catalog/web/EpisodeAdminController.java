package com.vodplatform.catalog.web;

import com.vodplatform.catalog.dto.BulkEpisodeCreateRequest;
import com.vodplatform.catalog.dto.CatalogOrderRequest;
import com.vodplatform.catalog.service.CatalogPaging;
import com.vodplatform.catalog.service.CatalogVersions;
import com.vodplatform.catalog.service.EpisodeAdminService;
import com.vodplatform.catalog.service.EpisodeAdminService.BulkEpisodeCreateResponse;
import com.vodplatform.catalog.service.EpisodeAdminService.EpisodeData;
import com.vodplatform.catalog.service.EpisodeAdminService.EpisodePage;
import com.vodplatform.catalog.service.EpisodeAdminService.Upsert;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.net.URI;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@PreAuthorize("hasRole('ADMIN')")
public class EpisodeAdminController {
    private static final String COLLECTION = "/api/v1/admin/titles/{titleId}/episodes";
    private static final String ITEM = "/api/v1/admin/episodes/{episodeId}";

    private final EpisodeAdminService episodes;

    public EpisodeAdminController(EpisodeAdminService episodes) {
        this.episodes = episodes;
    }

    @GetMapping(COLLECTION)
    public EpisodePage list(
            HttpServletRequest request,
            @PathVariable UUID titleId,
            @RequestParam(defaultValue = "0") @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size) {
        return episodes.list(titleId, page, size, CatalogVersions.query(request, "expectedOrderVersion", false));
    }

    @PostMapping(COLLECTION)
    public ResponseEntity<EpisodeData> create(@PathVariable UUID titleId, @RequestBody Upsert request) {
        var episode = episodes.create(titleId, request);
        return ResponseEntity.created(URI.create("/api/v1/admin/episodes/" + episode.id())).body(episode);
    }

    @PostMapping(COLLECTION + "/bulk")
    @ResponseStatus(HttpStatus.CREATED)
    public BulkEpisodeCreateResponse bulkCreate(
            @PathVariable UUID titleId, @RequestBody BulkEpisodeCreateRequest request) {
        return episodes.bulkCreate(titleId, request);
    }

    @GetMapping(ITEM)
    public EpisodeData get(@PathVariable UUID episodeId) {
        return episodes.get(episodeId);
    }

    @PutMapping(ITEM)
    public EpisodeData update(@PathVariable UUID episodeId, @RequestBody Upsert request) {
        return episodes.update(episodeId, request);
    }

    @DeleteMapping(ITEM)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void archive(@PathVariable UUID episodeId, HttpServletRequest request) {
        episodes.archive(episodeId, CatalogVersions.query(request, "expectedVersion", true));
    }

    @PutMapping(COLLECTION + "/order")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void reorder(@PathVariable UUID titleId, @Valid @RequestBody CatalogOrderRequest request) {
        episodes.reorder(titleId, request.ids(), request.expectedVersion());
    }
}
