package com.vodplatform.catalog.persistence;

import java.util.Locale;
import org.hibernate.exception.ConstraintViolationException;

/** Matches Hibernate constraint violations consistently across supported databases. */
public final class ConstraintViolations {

    private ConstraintViolations() {
    }

    /**
     * Returns whether the failure, or one of its causes, is a Hibernate constraint violation of the
     * named constraint.
     *
     * <p>PostgreSQL reports the bare name ({@code ux_titles_slug}); H2 reports it schema-qualified
     * and followed by its backing index ({@code PUBLIC.UX_TITLES_SLUG INDEX
     * PUBLIC.UX_TITLES_SLUG_INDEX_8}). The reported name is reduced to its first token without a
     * schema qualifier and compared case-insensitively, so both databases match the same name.
     */
    public static boolean isViolationOf(Throwable failure, String constraintName) {
        Throwable current = failure;
        while (current != null) {
            if (current instanceof ConstraintViolationException violation
                    && constraintName.equalsIgnoreCase(reportedName(violation.getConstraintName()))) {
                return true;
            }
            current = current.getCause();
        }
        return false;
    }

    private static String reportedName(String constraintName) {
        if (constraintName == null) {
            return null;
        }
        String name = constraintName.strip();
        int whitespace = indexOfWhitespace(name);
        if (whitespace >= 0) {
            name = name.substring(0, whitespace);
        }
        name = name.substring(name.lastIndexOf('.') + 1);
        return name.replace("\"", "").toLowerCase(Locale.ROOT);
    }

    private static int indexOfWhitespace(String value) {
        for (int index = 0; index < value.length(); index++) {
            if (Character.isWhitespace(value.charAt(index))) {
                return index;
            }
        }
        return -1;
    }
}
