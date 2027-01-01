package com.vodplatform.common.drafts;

import static com.vodplatform.common.drafts.EditorDraftPayload.invalid;

import com.vodplatform.shared.error.ApiException;
import com.vodplatform.shared.web.CanonicalUuid;
import java.util.UUID;
import org.springframework.http.HttpStatus;
import org.springframework.jdbc.core.JdbcTemplate;

/** A fixed vocabulary of targets. Raw paths and account identifiers never identify owners. */
record DraftSlot(String key, Form form) {
    enum Form { TITLE, FRANCHISE, EPISODE, BULK, ORDER, HOME, COLLECTION }

    static DraftSlot resolve(String key, JdbcTemplate jdbc) {
        var parts = key.split("/", -1);
        if (parts.length == 2) {
            String target = parts[1];
            return switch (parts[0]) {
                case "title" -> optional(jdbc, key, Form.TITLE, target, "select id from titles where id=?");
                case "franchise" -> optional(jdbc, key, Form.FRANCHISE, target, "select id from franchises where id=?");
                case "editorial" -> "home".equals(target) ? new DraftSlot(key, Form.HOME)
                        : optional(jdbc, key, Form.COLLECTION, target,
                                "select id from editorial_collections where id=?");
                case "bulk" -> existing(jdbc, key, Form.BULK, "select id from titles where id=?", id(target));
                default -> throw invalid("slot");
            };
        }
        if (parts.length == 3 && parts[0].equals("episode")) {
            UUID title = id(parts[1]);
            if ("new".equals(parts[2])) {
                return existing(jdbc, key, Form.EPISODE, "select id from titles where id=?", title);
            }
            return existing(jdbc, key, Form.EPISODE, "select id from episodes where title_id=? and id=?",
                    title, id(parts[2]));
        }
        if (parts.length == 3 && parts[0].equals("order")) {
            UUID parent = id(parts[2]);
            return switch (parts[1]) {
                case "episodes" -> existing(jdbc, key, Form.ORDER, "select id from titles where id=?", parent);
                case "titles" -> existing(jdbc, key, Form.ORDER, "select id from franchises where id=?", parent);
                default -> throw invalid("slot");
            };
        }
        throw invalid("slot");
    }

    private static DraftSlot optional(JdbcTemplate jdbc, String key, Form form, String target, String sql) {
        return "new".equals(target) ? new DraftSlot(key, form) : existing(jdbc, key, form, sql, id(target));
    }

    private static DraftSlot existing(JdbcTemplate jdbc, String key, Form form, String sql, UUID... ids) {
        if (jdbc.queryForList(sql, UUID.class, (Object[]) ids).isEmpty()) {
            throw new ApiException(HttpStatus.NOT_FOUND, "EDITOR_DRAFT_TARGET_NOT_FOUND", "Draft target not found");
        }
        return new DraftSlot(key, form);
    }

    private static UUID id(String text) {
        try {
            var id = CanonicalUuid.parse(text);
            if (!id.toString().equals(text)) {
                throw invalid("slot");
            }
            return id;
        } catch (IllegalArgumentException error) {
            throw invalid("slot");
        }
    }
}
