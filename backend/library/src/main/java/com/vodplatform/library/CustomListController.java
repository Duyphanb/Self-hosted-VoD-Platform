package com.vodplatform.library;

import com.vodplatform.auth.security.AuthenticatedUserPrincipal;
import com.vodplatform.catalog.service.CatalogPaging;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import java.util.List;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.DeleteMapping;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.ResponseStatus;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/api/v1/me/lists")
public class CustomListController {
    private final CustomLists lists;

    public CustomListController(CustomLists lists) {
        this.lists = lists;
    }

    public record NameRequest(String name) {}

    @GetMapping
    public List<CustomLists.CustomList> all(@RequestParam(required = false) UUID titleId,
            @AuthenticationPrincipal AuthenticatedUserPrincipal viewer) {
        return lists.all(viewer.userId(), titleId);
    }

    @PostMapping
    @ResponseStatus(HttpStatus.CREATED)
    public CustomLists.CustomList create(@RequestBody NameRequest request,
            @AuthenticationPrincipal AuthenticatedUserPrincipal viewer) {
        return lists.create(viewer.userId(), request.name());
    }

    @PutMapping("/{listId}")
    public CustomLists.CustomList rename(@PathVariable UUID listId, @RequestBody NameRequest request,
            @AuthenticationPrincipal AuthenticatedUserPrincipal viewer) {
        return lists.rename(viewer.userId(), listId, request.name());
    }

    @DeleteMapping("/{listId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void delete(@PathVariable UUID listId, @AuthenticationPrincipal AuthenticatedUserPrincipal viewer) {
        lists.delete(viewer.userId(), listId);
    }

    @GetMapping("/{listId}/items")
    public CustomLists.ItemPage items(@PathVariable UUID listId,
            @RequestParam(defaultValue = "0") @Min(0) @Max(CatalogPaging.MAX_PAGE) int page,
            @RequestParam(defaultValue = "20") @Min(1) @Max(CatalogPaging.MAX_PAGE_SIZE) int size,
            @AuthenticationPrincipal AuthenticatedUserPrincipal viewer) {
        return lists.items(viewer.userId(), listId, page, size);
    }

    @PutMapping("/{listId}/items/{titleId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void add(@PathVariable UUID listId, @PathVariable UUID titleId,
            @AuthenticationPrincipal AuthenticatedUserPrincipal viewer) {
        lists.add(viewer.userId(), listId, titleId);
    }

    @DeleteMapping("/{listId}/items/{titleId}")
    @ResponseStatus(HttpStatus.NO_CONTENT)
    public void remove(@PathVariable UUID listId, @PathVariable UUID titleId,
            @AuthenticationPrincipal AuthenticatedUserPrincipal viewer) {
        lists.remove(viewer.userId(), listId, titleId);
    }
}
