package com.vodplatform.catalog.persistence;

import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest.Alias;
import com.vodplatform.catalog.dto.TitleAlias;
import java.util.List;
import java.util.UUID;
import org.springframework.jdbc.core.simple.JdbcClient;
import org.springframework.stereotype.Repository;

@Repository
public class TitleAliasRepository {
    private final JdbcClient jdbc;

    public TitleAliasRepository(JdbcClient jdbc) {
        this.jdbc = jdbc;
    }

    public List<TitleAlias> list(UUID titleId) {
        return jdbc.sql("""
                SELECT id, name, locale, kind
                FROM title_aliases
                WHERE title_id = :titleId
                ORDER BY name, id
                """).param("titleId", titleId)
                .query((row, index) -> new TitleAlias(row.getObject("id", UUID.class), row.getString("name"),
                        row.getString("locale"), TitleAlias.Kind.valueOf(row.getString("kind"))))
                .list();
    }

    public void replace(UUID titleId, List<Alias> aliases) {
        if (aliases.isEmpty()) {
            jdbc.sql("DELETE FROM title_aliases WHERE title_id = :titleId")
                    .param("titleId", titleId).update();
            return;
        }
        jdbc.sql("DELETE FROM title_aliases WHERE title_id = :titleId AND name NOT IN (:names)")
                .param("titleId", titleId).param("names", aliases.stream().map(Alias::name).toList()).update();
        for (Alias alias : aliases) {
            jdbc.sql("""
                    INSERT INTO title_aliases (id, title_id, name, locale, kind, created_at)
                    VALUES (:id, :titleId, :name, :locale, :kind, CURRENT_TIMESTAMP)
                    ON CONFLICT (title_id, name) DO UPDATE SET locale = EXCLUDED.locale, kind = EXCLUDED.kind
                    """).param("id", UUID.randomUUID()).param("titleId", titleId)
                    .param("name", alias.name()).param("locale", alias.locale()).param("kind", alias.kind().name())
                    .update();
        }
    }
}
