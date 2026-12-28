package com.vodplatform.catalog.editorial.admin;

import com.vodplatform.catalog.editorial.EditorialPage;
import com.vodplatform.catalog.editorial.admin.AdminEditorialService.Action;
import com.vodplatform.catalog.editorial.admin.AdminEditorialService.Collection;
import com.vodplatform.catalog.editorial.admin.AdminEditorialService.Home;
import com.vodplatform.catalog.editorial.admin.AdminEditorialService.Page;
import com.vodplatform.catalog.editorial.admin.AdminEditorialService.Status;
import jakarta.servlet.http.HttpServletRequest;
import java.net.URI;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.ResponseEntity;
import org.springframework.security.access.prepost.PreAuthorize;
import org.springframework.security.core.Authentication;
import org.springframework.util.MultiValueMap;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@PreAuthorize("hasRole('ADMIN')")
public class AdminEditorialController {
    private static final String COLLECTIONS = "/api/v1/admin/collections";
    private static final String ITEM = COLLECTIONS + "/{id}";
    private static final String HOME = "/api/v1/admin/home-editorial";

    private final AdminEditorialService service;
    private final EditorialRequests requests;

    AdminEditorialController(AdminEditorialService service, EditorialRequests requests) {
        this.service = service;
        this.requests = requests;
    }

    @GetMapping(COLLECTIONS)
    public Page list(@RequestParam MultiValueMap<String, String> query) {
        if (!Set.of("page", "size", "status").containsAll(query.keySet())) {
            throw EditorialRequests.invalid("query", "unknown query parameter");
        }
        Status filter = null;
        if (query.containsKey("status")) {
            try {
                if (query.get("status").size() != 1 || query.getFirst("status") == null) {
                    throw new IllegalArgumentException();
                }
                filter = Status.valueOf(query.getFirst("status"));
            } catch (IllegalArgumentException invalid) {
                throw EditorialRequests.invalid("status", "must be DRAFT, PUBLISHED or ARCHIVED");
            }
        }
        return service.list(EditorialPage.parse(query), filter);
    }

    @GetMapping(ITEM)
    public Collection get(@PathVariable UUID id) {
        return service.get(id);
    }

    @PostMapping(COLLECTIONS)
    public ResponseEntity<Collection> create(HttpServletRequest request, Authentication actor) {
        Collection created = service.create(requests.create(request), UUID.fromString(actor.getName()));
        return ResponseEntity.created(URI.create(COLLECTIONS + "/" + created.id())).body(created);
    }

    @PutMapping(ITEM)
    public Collection edit(@PathVariable UUID id, HttpServletRequest request, Authentication actor) {
        return service.edit(id, requests.edit(request), UUID.fromString(actor.getName()));
    }

    @PostMapping(ITEM + "/{action:publish|unpublish|archive|restore}")
    public Collection transition(@PathVariable UUID id, @PathVariable String action, HttpServletRequest request,
                                 Authentication actor) {
        return service.transition(id, Action.valueOf(action.toUpperCase(Locale.ROOT)), requests.transition(request),
                UUID.fromString(actor.getName()));
    }

    @GetMapping(HOME)
    public Home home() {
        return service.home();
    }

    @PutMapping(HOME)
    public Home saveHome(HttpServletRequest request, Authentication actor) {
        return service.saveHome(requests.home(request), UUID.fromString(actor.getName()));
    }
}
