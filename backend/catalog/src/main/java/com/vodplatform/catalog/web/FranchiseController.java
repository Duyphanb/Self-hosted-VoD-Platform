package com.vodplatform.catalog.web;

import com.vodplatform.catalog.dto.CatalogOrderRequest;
import com.vodplatform.catalog.service.CatalogPaging;
import com.vodplatform.catalog.service.FranchiseService;
import com.vodplatform.catalog.service.FranchiseService.FranchiseData;
import com.vodplatform.catalog.service.FranchiseService.FranchiseDetail;
import com.vodplatform.catalog.service.FranchiseService.FranchisePage;
import com.vodplatform.catalog.service.FranchiseService.Upsert;
import com.vodplatform.catalog.service.MovieVisibility;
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
public class FranchiseController {
    private static final String ADMIN = "/api/v1/admin/franchises";
    private static final String ADMIN_ITEM = ADMIN + "/{franchiseId}";

    private final FranchiseService franchises;

    public FranchiseController(FranchiseService franchises) {
        this.franchises = franchises;
    }

    @GetMapping("/api/v1/franchises/{franchiseId}")
    public FranchiseDetail get(
            @PathVariable UUID franchiseId,
            @RequestParam(required = false) String order,
            @RequestParam(defaultValue = "0") @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size) {
        return franchises.get(franchiseId, page, size, MovieVisibility.PUBLISHED_ONLY,
                order == null ? "viewing" : order);
    }

    @PreAuthorize("hasRole('ADMIN')")
    @GetMapping(ADMIN)
    public FranchisePage list(
            @RequestParam(defaultValue = "0") @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size) {
        return franchises.list(page, size);
    }

    @PreAuthorize("hasRole('ADMIN')")
    @PostMapping(ADMIN)
    public ResponseEntity<FranchiseData> create(@RequestBody Upsert request) {
        var result = franchises.create(request);
        return ResponseEntity.created(URI.create(ADMIN + "/" + result.id())).body(result);
    }

    @PreAuthorize("hasRole('ADMIN')")
    @GetMapping(ADMIN_ITEM)
    public FranchiseDetail getAdmin(
            @PathVariable UUID franchiseId,
            @RequestParam(defaultValue = "0") @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size) {
        return franchises.get(franchiseId, page, size, MovieVisibility.ANY_STATUS);
    }

    @PreAuthorize("hasRole('ADMIN')")
    @PutMapping(ADMIN_ITEM)
    public FranchiseData update(@PathVariable UUID franchiseId, @RequestBody Upsert request) {
        return franchises.update(franchiseId, request);
    }

    @PreAuthorize("hasRole('ADMIN')")
    @DeleteMapping(ADMIN_ITEM)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void archive(@PathVariable UUID franchiseId) {
        franchises.archive(franchiseId);
    }

    @PreAuthorize("hasRole('ADMIN')")
    @PutMapping(ADMIN_ITEM + "/titles/order")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void reorder(@PathVariable UUID franchiseId, @Valid @RequestBody CatalogOrderRequest request) {
        franchises.reorder(franchiseId, request.ids());
    }
}
