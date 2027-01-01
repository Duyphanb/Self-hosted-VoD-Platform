package com.vodplatform.common.drafts;

import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.common.drafts.DraftSlot.Form;
import com.vodplatform.shared.error.ApiFieldError;
import com.vodplatform.shared.validation.UnicodeText;
import com.vodplatform.shared.web.CanonicalUuid;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.function.Predicate;
import tools.jackson.databind.JsonNode;

/** Closed shapes for unfinished form state. Business validation still runs only on explicit save. */
final class EditorDraftPayload {
    private static final Predicate<JsonNode> TEXT = node -> node.isString() && node.asString().indexOf(0) < 0
            && !UnicodeText.containsUnpairedSurrogate(node.asString());
    private static final Predicate<JsonNode> BOOL = JsonNode::isBoolean;
    private static final Predicate<JsonNode> ID = node -> {
        try {
            return TEXT.test(node) && CanonicalUuid.parse(node.asString()).toString().equals(node.asString());
        } catch (IllegalArgumentException invalid) {
            return false;
        }
    };
    private static final Predicate<JsonNode> REV = node -> {
        if (!TEXT.test(node) || !node.asString().matches("0|[1-9][0-9]{0,18}")) {
            return false;
        }
        try {
            Long.parseLong(node.asString());
            return true;
        } catch (NumberFormatException overflow) {
            return false;
        }
    };
    private static final Predicate<JsonNode> SELECTION = ID.or(node -> node.isString() && node.asString().isEmpty());
    private static final Predicate<JsonNode> IDS = array(ID);
    private static final Predicate<JsonNode> REVIEW = node -> TEXT.test(node)
            && Set.of("conflict", "unknown").contains(node.asString());
    private static final Predicate<JsonNode> TITLE = new Shape()
            .text("title", "slug", "description", "releaseYear", "maturityRating", "status")
            .require("partLabel", TEXT.or(JsonNode::isNull))
            .require("genres", array(new Shape().require("id", ID).text("name", "slug")))
            .require("people", array(new Shape().text("key", "name", "role")
                    .require("personId", SELECTION).optional("createUnknown", BOOL)))
            .optional("version", REV).optional("franchiseOrderVersion", REV)
            .optional("contentType", TEXT).optional("expectedEpisodeCount", TEXT).optional("expectationChanged", BOOL)
            .optional("franchiseId", SELECTION).optional("franchiseOrder", TEXT)
            .optional("franchiseRole", TEXT.or(JsonNode::isNull)).optional("roleChanged", BOOL);
    private static final Predicate<JsonNode> CATALOG = new Shape()
            .text("name", "slug", "description", "displayLabel", "synopsis", "status");
    private static final Predicate<JsonNode> COLLECTION = new Shape().require("id", ID).text("name", "description",
            "status").require("revision", REV).require("homeRevision", REV).require("titleIds", IDS);

    private EditorDraftPayload() {
    }

    static void validate(Form form, JsonNode payload) {
        Shape draft = new Shape().optional("review", REVIEW);
        switch (form) {
            case TITLE -> draft.require("base", TITLE).require("values", TITLE).require("slugEdited", BOOL)
                    .text("genreDraft").require("genreUnknown", BOOL);
            case EPISODE, FRANCHISE -> draft.require("base", CATALOG).require("values", CATALOG)
                    .optional("version", REV).optional("orderVersion", REV).require("slugEdited", BOOL);
            case BULK -> draft.require("base", REV).require("draft",
                    new Shape().text("from", "to", "pattern", "names").require("paste", BOOL)).text("preset");
            case ORDER -> draft.require("base", new Shape().require("orderVersion", REV)
                            .require("items", array(new Shape().require("id", ID).text("label"))))
                    .require("ids", IDS).optional("old", IDS);
            case HOME -> draft.require("home", new Shape().require("pinIds", IDS).require("heroTitleIds", IDS)
                            .require("defaultConsumed", BOOL).require("revision", REV))
                    .require("pinIds", IDS).require("heroTitleIds", IDS).require("optOut", BOOL).optional("old", IDS);
            case COLLECTION -> draft.require("item", COLLECTION.or(JsonNode::isNull)).text("name", "description")
                    .require("titleIds", IDS).optional("old", IDS);
        }
        if (!draft.test(payload)) {
            throw invalid("payload");
        }
    }

    static CatalogValidationException invalid(String field) {
        return new CatalogValidationException(List.of(new ApiFieldError(field, "Invalid draft input")));
    }

    private static Predicate<JsonNode> array(Predicate<JsonNode> item) {
        return node -> node.isArray() && node.valueStream().allMatch(item);
    }

    private static final class Shape implements Predicate<JsonNode> {
        private final Map<String, Predicate<JsonNode>> required = new HashMap<>();
        private final Map<String, Predicate<JsonNode>> optional = new HashMap<>();

        Shape text(String... names) {
            for (String name : names) {
                require(name, TEXT);
            }
            return this;
        }

        Shape require(String name, Predicate<JsonNode> check) {
            required.put(name, check);
            return this;
        }

        Shape optional(String name, Predicate<JsonNode> check) {
            optional.put(name, check);
            return this;
        }

        @Override
        public boolean test(JsonNode node) {
            if (!node.isObject() || !node.propertyNames().containsAll(required.keySet())) {
                return false;
            }
            for (var entry : node.properties()) {
                var check = required.getOrDefault(entry.getKey(), optional.get(entry.getKey()));
                if (check == null || !check.test(entry.getValue())) {
                    return false;
                }
            }
            return true;
        }
    }
}
