package com.vodplatform.search;

import java.util.List;
import java.util.UUID;
import org.springframework.beans.factory.SmartInitializingSingleton;
import org.springframework.boot.sql.init.dependency.DependsOnDatabaseInitialization;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

/** Repairs incomplete or differently versioned projections before the web server starts (ADR-015 D5). */
@Component
@DependsOnDatabaseInitialization
public class TitleSearchReconciler implements SmartInitializingSingleton {
    private final PostgresTitleSearchIndex index;
    private final JdbcClient jdbc;
    private final TransactionTemplate transactions;

    public TitleSearchReconciler(PostgresTitleSearchIndex index, JdbcClient jdbc,
                                 PlatformTransactionManager transactionManager) {
        this.index = index;
        this.jdbc = jdbc;
        this.transactions = new TransactionTemplate(transactionManager);
        this.transactions.setPropagationBehaviorName("PROPAGATION_REQUIRES_NEW");
    }

    @Override
    public void afterSingletonsInstantiated() {
        reconcile();
    }

    public void reconcile() {
        while (Boolean.TRUE.equals(transactions.execute(status -> repairChunk()))) {
            // The empty chunk is also the final coverage check under the catalog write lock.
        }
    }

    private boolean repairChunk() {
        index.lockCatalogWrites();
        List<UUID> missing = jdbc.sql("""
                SELECT title.id FROM titles title
                LEFT JOIN title_search_documents document ON document.title_id = title.id
                WHERE document.index_version IS DISTINCT FROM :version
                   OR (SELECT count(*) FROM title_search_names name WHERE name.title_id = title.id) <>
                      (SELECT count(*) + 1 FROM title_aliases alias WHERE alias.title_id = title.id)
                   OR NOT EXISTS (
                        SELECT 1 FROM title_search_names name
                        WHERE name.title_id = title.id AND name.source = 'DISPLAY_TITLE'
                          AND name.index_version = :version
                   )
                   OR EXISTS (
                        SELECT 1 FROM title_aliases alias WHERE alias.title_id = title.id
                          AND NOT EXISTS (
                            SELECT 1 FROM title_search_names name
                            WHERE name.title_id = title.id AND name.alias_id = alias.id
                              AND name.index_version = :version
                          )
                   )
                ORDER BY title.id LIMIT :size
                """).param("version", SearchText.INDEX_VERSION)
                .param("size", PostgresTitleSearchIndex.CHUNK_SIZE).query(UUID.class).list();
        index.rebuild(missing);
        List<UUID> missingFranchises = jdbc.sql("""
                SELECT franchise.id FROM franchises franchise
                LEFT JOIN title_search_names name ON name.franchise_id = franchise.id
                WHERE name.index_version IS DISTINCT FROM :version
                ORDER BY franchise.id LIMIT :size
                """).param("version", SearchText.INDEX_VERSION)
                .param("size", PostgresTitleSearchIndex.CHUNK_SIZE).query(UUID.class).list();
        index.rebuildFranchises(missingFranchises);
        return !missing.isEmpty() || !missingFranchises.isEmpty();
    }
}
