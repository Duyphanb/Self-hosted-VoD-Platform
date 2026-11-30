package com.vodplatform.catalog.persistence;

/**
 * Names of the V1 unique constraints on catalog tables, declared on the entities so that the H2
 * test schema uses the same names as the Flyway schema.
 */
public final class CatalogConstraints {

    public static final String TITLES_SLUG = "ux_titles_slug";
    public static final String TITLES_FRANCHISE_ORDER = "ux_titles_franchise_order";
    public static final String FRANCHISES_SLUG = "ux_franchises_slug";
    public static final String GENRES_NAME = "ux_genres_name";
    public static final String GENRES_SLUG = "ux_genres_slug";
    public static final String PEOPLE_SLUG = "ux_people_slug";

    private CatalogConstraints() {
    }
}
