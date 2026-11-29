package com.vodplatform.search;

import com.vodplatform.catalog.service.TitleSearchIndex;
import java.sql.Types;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.stream.Collectors;
import org.springframework.jdbc.core.namedparam.MapSqlParameterSource;
import org.springframework.jdbc.core.namedparam.NamedParameterJdbcTemplate;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Component;
import org.springframework.transaction.annotation.Propagation;
import org.springframework.transaction.annotation.Transactional;

/** Reads flushed catalog sources and replaces their derived rows in the same transaction. */
@Component
@Transactional(propagation = Propagation.MANDATORY)
public class PostgresTitleSearchIndex implements TitleSearchIndex {
    static final int CHUNK_SIZE = 100;
    private static final long CATALOG_WRITE_LOCK = 261L;

    private final JdbcClient jdbc;
    private final NamedParameterJdbcTemplate batch;

    public PostgresTitleSearchIndex(JdbcClient jdbc, NamedParameterJdbcTemplate batch) {
        this.jdbc = jdbc;
        this.batch = batch;
    }

    @Override
    public void lockCatalogWrites() {
        jdbc.sql("SELECT 1 FROM pg_catalog.pg_advisory_xact_lock(:catalogKey)")
                .param("catalogKey", CATALOG_WRITE_LOCK).query(Integer.class).single();
    }

    @Override
    public void titleChanged(UUID titleId) {
        rebuild(List.of(titleId));
    }

    @Override
    public void franchiseChanged(UUID franchiseId) {
        rebuildFranchises(List.of(franchiseId));
    }

    void rebuildFranchises(List<UUID> ids) {
        if (ids.isEmpty()) {
            return;
        }
        var rows = jdbc.sql("SELECT id, name FROM franchises WHERE id IN (:ids)").param("ids", ids)
                .query((row, index) -> {
                    var name = row.getString("name");
                    var keys = SearchText.normalize(name).storedKeys();
                    return new MapSqlParameterSource().addValue("id", UUID.randomUUID())
                            .addValue("franchiseId", row.getObject("id", UUID.class)).addValue("name", name)
                            .addValue("exact", keys.exactKey()).addValue("folded", keys.foldedKey())
                            .addValue("compact", keys.compactKey()).addValue("version", SearchText.INDEX_VERSION);
                }).list();
        batch.batchUpdate("""
                INSERT INTO title_search_names
                    (id, franchise_id, source, name, exact_key, folded_key, compact_key, index_version)
                VALUES (:id, :franchiseId, 'FRANCHISE_NAME', :name, :exact, :folded, :compact, :version)
                ON CONFLICT (franchise_id) DO UPDATE SET name = EXCLUDED.name, exact_key = EXCLUDED.exact_key,
                    folded_key = EXCLUDED.folded_key, compact_key = EXCLUDED.compact_key,
                    index_version = EXCLUDED.index_version
                """, rows.toArray(MapSqlParameterSource[]::new));
    }

    @Override
    public void genreRenamed(UUID genreId) {
        rebuild(jdbc.sql("SELECT title_id FROM title_genres WHERE genre_id = :genreId")
                .param("genreId", genreId).query(UUID.class).list());
    }

    @Override
    public void personRenamed(UUID personId) {
        rebuild(jdbc.sql("SELECT DISTINCT title_id FROM title_credits WHERE person_id = :personId")
                .param("personId", personId).query(UUID.class).list());
    }

    void rebuild(List<UUID> titleIds) {
        for (int offset = 0; offset < titleIds.size(); offset += CHUNK_SIZE) {
            rebuildChunk(titleIds.subList(offset, Math.min(offset + CHUNK_SIZE, titleIds.size())));
        }
    }

    private void rebuildChunk(List<UUID> titleIds) {
        List<Title> titles = jdbc.sql("""
                SELECT id, title, part_label, release_year, description FROM titles WHERE id IN (:titleIds)
                """).param("titleIds", titleIds)
                .query((row, index) -> new Title(row.getObject("id", UUID.class), row.getString("title"),
                        row.getString("part_label"), row.getObject("release_year", Integer.class),
                        row.getString("description"))).list();
        Map<UUID, List<Alias>> aliases = aliases(titleIds);
        Map<UUID, List<String>> creditsAndGenres = creditsAndGenres(titleIds);
        List<MapSqlParameterSource> names = new ArrayList<>();
        List<MapSqlParameterSource> documents = new ArrayList<>();
        for (Title title : titles) {
            SearchText display = SearchText.normalize(title.name());
            names.add(nameParameters(title.id(), null, title.name(), display.storedKeys()));
            var titleTerms = new ArrayList<String>();
            titleTerms.add(display.foldedKey());
            titleTerms.add(fold(title.partLabel()));
            for (Alias alias : aliases.getOrDefault(title.id(), List.of())) {
                SearchText text = SearchText.normalize(alias.name());
                names.add(nameParameters(title.id(), alias.id(), alias.name(), text.storedKeys()));
                titleTerms.add(text.foldedKey());
            }
            String credits = creditsAndGenres.getOrDefault(title.id(), List.of()).stream()
                    .map(PostgresTitleSearchIndex::fold).collect(Collectors.joining(" "));
            documents.add(new MapSqlParameterSource().addValue("titleId", title.id())
                    .addValue("titleTerms", String.join(" ", titleTerms))
                    .addValue("creditTerms", credits)
                    .addValue("yearTerms", title.year() == null ? "" : fold(title.year().toString()))
                    .addValue("descriptionTerms", fold(title.description()))
                    .addValue("version", SearchText.INDEX_VERSION));
        }

        jdbc.sql("DELETE FROM title_search_names WHERE title_id IN (:titleIds)").param("titleIds", titleIds).update();
        batch.batchUpdate("""
                INSERT INTO title_search_names
                    (id, title_id, source, alias_id, name, exact_key, folded_key, compact_key, index_version)
                VALUES (:id, :titleId, :source, :aliasId, :name, :exact, :folded, :compact, :version)
                """, names.toArray(MapSqlParameterSource[]::new));
        batch.batchUpdate("""
                INSERT INTO title_search_documents (title_id, document, index_version, rebuilt_at)
                VALUES (:titleId,
                    setweight(to_tsvector('pg_catalog.simple', :titleTerms), 'A') ||
                    setweight(to_tsvector('pg_catalog.simple', :creditTerms), 'B') ||
                    setweight(to_tsvector('pg_catalog.simple', :yearTerms), 'C') ||
                    setweight(to_tsvector('pg_catalog.simple', :descriptionTerms), 'D'),
                    :version, CURRENT_TIMESTAMP)
                ON CONFLICT (title_id) DO UPDATE
                SET document = EXCLUDED.document, index_version = EXCLUDED.index_version,
                    rebuilt_at = EXCLUDED.rebuilt_at
                """, documents.toArray(MapSqlParameterSource[]::new));
    }

    private Map<UUID, List<Alias>> aliases(List<UUID> titleIds) {
        // SR-1 aliases are manually authored. ME-1 adds origin and its indexing allowlist.
        return jdbc.sql("""
                SELECT id, title_id, name FROM title_aliases
                WHERE title_id IN (:titleIds)
                ORDER BY title_id, id
                """).param("titleIds", titleIds)
                .query((row, index) -> new Alias(row.getObject("id", UUID.class),
                        row.getObject("title_id", UUID.class), row.getString("name")))
                .list().stream().collect(Collectors.groupingBy(Alias::titleId));
    }

    private Map<UUID, List<String>> creditsAndGenres(List<UUID> titleIds) {
        return jdbc.sql("""
                SELECT title_id, name FROM (
                    SELECT link.title_id, genre.name
                    FROM title_genres link JOIN genres genre ON genre.id = link.genre_id
                    WHERE link.title_id IN (:titleIds)
                    UNION
                    SELECT credit.title_id, person.name
                    FROM title_credits credit JOIN people person ON person.id = credit.person_id
                    WHERE credit.title_id IN (:titleIds)
                ) AS terms
                ORDER BY title_id, name COLLATE "C"
                """).param("titleIds", titleIds)
                .query((row, index) -> new Term(row.getObject("title_id", UUID.class), row.getString("name")))
                .list().stream().collect(Collectors.groupingBy(Term::titleId,
                        Collectors.mapping(Term::name, Collectors.toList())));
    }

    private static MapSqlParameterSource nameParameters(UUID titleId, UUID aliasId, String name, SearchText keys) {
        return new MapSqlParameterSource().addValue("id", UUID.randomUUID()).addValue("titleId", titleId)
                .addValue("source", aliasId == null ? "DISPLAY_TITLE" : "ALIAS")
                .addValue("aliasId", aliasId, Types.OTHER).addValue("name", name)
                .addValue("exact", keys.exactKey()).addValue("folded", keys.foldedKey())
                .addValue("compact", keys.compactKey()).addValue("version", SearchText.INDEX_VERSION);
    }

    private static String fold(String value) {
        return value == null ? "" : SearchText.normalize(value).foldedKey();
    }

    private record Title(UUID id, String name, String partLabel, Integer year, String description) {
    }

    private record Alias(UUID id, UUID titleId, String name) {
    }

    private record Term(UUID titleId, String name) {
    }
}
