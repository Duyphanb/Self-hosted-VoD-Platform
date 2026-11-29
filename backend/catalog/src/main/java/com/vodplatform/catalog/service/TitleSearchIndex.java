package com.vodplatform.catalog.service;

import java.util.UUID;

/** Synchronous projection updates after source writes, inside the catalog write transaction. */
public interface TitleSearchIndex {
    void lockCatalogWrites();

    void titleChanged(UUID titleId);

    void franchiseChanged(UUID franchiseId);

    void genreRenamed(UUID genreId);

    void personRenamed(UUID personId);
}
