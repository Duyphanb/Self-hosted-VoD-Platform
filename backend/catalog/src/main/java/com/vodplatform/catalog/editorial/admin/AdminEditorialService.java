package com.vodplatform.catalog.editorial.admin;

import com.fasterxml.jackson.annotation.JsonFormat;
import com.vodplatform.catalog.editorial.EditorialPage;
import com.vodplatform.catalog.editorial.admin.EditorialRequests.Edit;
import com.vodplatform.catalog.editorial.admin.EditorialRequests.Fields;
import com.vodplatform.catalog.editorial.admin.EditorialRequests.HomeChange;
import com.vodplatform.catalog.editorial.admin.EditorialRequests.Transition;
import com.vodplatform.catalog.service.CatalogWriteRetry;
import com.vodplatform.shared.error.ApiException;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

@Service
class AdminEditorialService {
    enum Status { DRAFT, PUBLISHED, ARCHIVED }
    enum Action { PUBLISH, UNPUBLISH, ARCHIVE, RESTORE }

    record Collection(UUID id, String name, String description, List<UUID> titleIds, Status status,
                      @JsonFormat(shape = JsonFormat.Shape.STRING) long revision,
                      @JsonFormat(shape = JsonFormat.Shape.STRING) long homeRevision) {
    }

    record Page(List<Collection> items, long totalElements, int page, int size) {
    }

    record Home(List<UUID> pinIds, List<UUID> heroTitleIds,
                @JsonFormat(shape = JsonFormat.Shape.STRING) long revision, boolean defaultConsumed) {
    }

    private final CatalogWriteRetry writes;
    private final EditorialStore store;

    AdminEditorialService(CatalogWriteRetry writes, EditorialStore store) {
        this.writes = writes;
        this.store = store;
    }

    Page list(EditorialPage window, Status status) {
        return store.list(window, status);
    }

    Collection get(UUID id) {
        return store.get(id);
    }

    Home home() {
        return store.home(false);
    }

    Collection create(Fields fields, UUID actor) {
        UUID id = UUID.randomUUID();
        return writes.execute(() -> {
            store.home(true);
            store.lockTitles(fields.titleIds());
            store.create(id, fields, actor);
            return store.get(id);
        });
    }

    Collection edit(UUID id, Edit edit, UUID actor) {
        return writes.execute(() -> {
            store.home(true);
            var current = store.lockCollections(Set.of(id)).getFirst();
            checkRevision(current.revision(), edit.expectedRevision());
            if (current.status() == Status.ARCHIVED
                    || current.status() == Status.PUBLISHED && edit.fields().titleIds().isEmpty()) {
                throw stateConflict();
            }
            store.lockTitles(union(current.titleIds(), edit.fields().titleIds()));
            if (current.name().equals(edit.fields().name())
                    && current.description().equals(edit.fields().description())
                    && current.titleIds().equals(edit.fields().titleIds())) {
                return current;
            }
            store.edit(id, edit.fields(), actor);
            return store.get(id);
        });
    }

    Collection transition(UUID id, Action action, Transition change, UUID actor) {
        return writes.execute(() -> {
            Home home = store.home(true);
            checkRevision(home.revision(), change.expectedHomeRevision());
            var current = store.lockCollections(union(home.pinIds(), List.of(id))).stream()
                    .filter(item -> item.id().equals(id)).findFirst().orElseThrow();
            checkRevision(current.revision(), change.expectedRevision());
            Status target = targetStatus(action, current);
            store.lockTitles(current.titleIds());
            store.setStatus(id, target, actor);
            if (target == Status.PUBLISHED && !home.defaultConsumed()) {
                store.changeHome(List.of(id), null, actor);
            } else if (home.pinIds().contains(id)) {
                store.changeHome(home.pinIds().stream().filter(pin -> !pin.equals(id)).toList(), null, actor);
            }
            return store.get(id);
        });
    }

    Home saveHome(HomeChange change, UUID actor) {
        return writes.execute(() -> {
            Home home = store.home(true);
            checkRevision(home.revision(), change.expectedHomeRevision());
            if (change.pinIds() != null) {
                var pins = store.lockCollections(union(home.pinIds(), change.pinIds()));
                if (pins.stream().anyMatch(pin -> pin.status() != Status.PUBLISHED)) throw stateConflict();
            }
            if (change.heroTitleIds() != null) {
                store.lockTitles(union(home.heroTitleIds(), change.heroTitleIds()));
            }
            boolean pinsChanged = change.pinIds() != null
                    && (!home.defaultConsumed() || !home.pinIds().equals(change.pinIds()));
            boolean heroChanged = change.heroTitleIds() != null && !home.heroTitleIds().equals(change.heroTitleIds());
            if (!pinsChanged && !heroChanged) {
                return home;
            }
            store.changeHome(pinsChanged ? change.pinIds() : null, heroChanged ? change.heroTitleIds() : null, actor);
            return store.home(false);
        });
    }

    private static Status targetStatus(Action action, Collection current) {
        Status from = current.status();
        return switch (action) {
            case PUBLISH -> {
                if (from != Status.DRAFT || current.titleIds().isEmpty()) throw stateConflict();
                yield Status.PUBLISHED;
            }
            case ARCHIVE -> {
                if (from == Status.ARCHIVED) throw stateConflict();
                yield Status.ARCHIVED;
            }
            case UNPUBLISH, RESTORE -> {
                Status required = action == Action.RESTORE ? Status.ARCHIVED : Status.PUBLISHED;
                if (from != required) throw stateConflict();
                yield Status.DRAFT;
            }
        };
    }

    private static Set<UUID> union(List<UUID> oldOrder, List<UUID> newOrder) {
        var affected = new HashSet<>(oldOrder);
        affected.addAll(newOrder);
        return affected;
    }

    private static void checkRevision(long actual, long expected) {
        if (actual != expected) {
            throw new ApiException(HttpStatus.CONFLICT, "EDITORIAL_REVISION_CONFLICT",
                    "The editorial data has changed. Reload before editing.");
        }
    }

    private static ApiException stateConflict() {
        return new ApiException(HttpStatus.CONFLICT, "EDITORIAL_STATE_CONFLICT",
                "The collection state or membership prevents this operation.");
    }
}
