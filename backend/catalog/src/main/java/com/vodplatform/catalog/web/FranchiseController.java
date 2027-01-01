package com.vodplatform.catalog.web;

import com.vodplatform.catalog.dto.CatalogOrderRequest;
import com.vodplatform.catalog.service.CatalogPaging;
import com.vodplatform.catalog.service.CatalogVersions;
import com.vodplatform.catalog.service.FranchiseService;
import com.vodplatform.catalog.service.FranchiseService.AdminFranchiseData;
import com.vodplatform.catalog.service.FranchiseService.AdminFranchiseDetail;
import com.vodplatform.catalog.service.FranchiseService.FranchiseDetail;
import com.vodplatform.catalog.service.FranchiseService.FranchisePage;
import com.vodplatform.catalog.service.FranchiseService.Upsert;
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
        return franchises.get(franchiseId, page, size, order == null ? "viewing" : order);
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
    public ResponseEntity<AdminFranchiseData> create(@RequestBody Upsert request) {
        var result = franchises.create(request);
        return ResponseEntity.created(URI.create(ADMIN + "/" + result.data().id())).body(result);
    }

    @PreAuthorize("hasRole('ADMIN')")
    @GetMapping(ADMIN_ITEM)
    public AdminFranchiseDetail getAdmin(
            HttpServletRequest request,
            @PathVariable UUID franchiseId,
            @RequestParam(defaultValue = "0") @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size) {
        return franchises.getAdmin(franchiseId, page, size,
                CatalogVersions.query(request, "expectedOrderVersion", false));
    }

    @PreAuthorize("hasRole('ADMIN')")
    @PutMapping(ADMIN_ITEM)
    public AdminFranchiseData update(@PathVariable UUID franchiseId, @RequestBody Upsert request) {
        return franchises.update(franchiseId, request);
    }

    @PreAuthorize("hasRole('ADMIN')")
    @DeleteMapping(ADMIN_ITEM)
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void archive(@PathVariable UUID franchiseId, HttpServletRequest request) {
        franchises.archive(franchiseId, CatalogVersions.query(request, "expectedVersion", true));
    }

    @PreAuthorize("hasRole('ADMIN')")
    @PutMapping(ADMIN_ITEM + "/titles/order")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void reorder(@PathVariable UUID franchiseId, @Valid @RequestBody CatalogOrderRequest request) {
        franchises.reorder(franchiseId, request.ids(), request.expectedVersion());
    }
}
