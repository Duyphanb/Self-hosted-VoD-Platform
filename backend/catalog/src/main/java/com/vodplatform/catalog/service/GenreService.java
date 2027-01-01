package com.vodplatform.catalog.service;

import static com.vodplatform.catalog.persistence.ConstraintViolations.isViolationOf;

import com.vodplatform.catalog.dto.AdminGenreResponse;
import com.vodplatform.catalog.dto.UpsertGenreRequest;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.exception.GenreConflictException;
import com.vodplatform.catalog.exception.GenreNotFoundException;
import com.vodplatform.catalog.persistence.CatalogConstraints;
import com.vodplatform.catalog.persistence.Genre;
import com.vodplatform.catalog.persistence.GenreRepository;
import com.vodplatform.catalog.service.NameRequestValidator.GenreInput;
import java.util.List;
import java.util.Objects;
import java.util.UUID;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

/**
 * Admin genre management (Issue 3.3): list, create and rename; genres are never deleted. Names are
 * normalized and the unique slug is derived from the name. Titles retain the UUID across renames.
 *
 * <p>A genre whose name or slug another genre already has is a 409 {@code GENRE_CONFLICT}. Create
 * inserts with {@code ON CONFLICT DO NOTHING} ({@link GenreRepository#insertIfAbsent}), so two
 * concurrent creates of the same genre give one 201 and one 409, never a database error. Rename
 * checks the slug first; a duplicate written concurrently after that check fails on
 * {@code ux_genres_name} or {@code ux_genres_slug} at the flush and is reported as the same 409.
 *
 * <p>Each rename attempt through {@link CatalogWriteRetry} locks the genre before checking the
 * caller's revision. A stale intent is rejected even when it names the current display value.
 */
@Service
public class GenreService {

    private final GenreRepository genreRepository;
    private final CatalogWriteRetry writeRetry;

    GenreService(GenreRepository genreRepository, CatalogWriteRetry writeRetry) {
        this.genreRepository = genreRepository;
        this.writeRetry = writeRetry;
    }

    /**
     * Every genre, ordered by name, then id.
     */
    @Transactional(readOnly = true)
    public List<AdminGenreResponse> list() {
        return genreRepository.findAllByOrderByNameAscIdAsc().stream().map(GenreService::toResponse).toList();
    }

    /**
     * @throws CatalogValidationException 400 {@code VALIDATION_ERROR}
     * @throws GenreConflictException     409 {@code GENRE_CONFLICT}
     */
    public AdminGenreResponse create(UpsertGenreRequest request) {
        GenreInput input = NameRequestValidator.genre(request);
        return writeRetry.execute(() -> {
            UUID id = UUID.randomUUID();
            if (genreRepository.insertIfAbsent(id, input.name(), input.slug()) == 0) {
                throw new GenreConflictException();
            }
            return new AdminGenreResponse(id, input.name(), input.slug(), "0");
        });
    }

    /**
     * Renames a genre and recomputes its slug from the new name. Renaming a genre to its own name or
     * slug is allowed.
     *
     * @throws CatalogValidationException 400 {@code VALIDATION_ERROR}
     * @throws GenreNotFoundException     404 {@code GENRE_NOT_FOUND}
     * @throws GenreConflictException     409 {@code GENRE_CONFLICT}
     */
    public AdminGenreResponse rename(UUID genreId, UpsertGenreRequest request) {
        Objects.requireNonNull(genreId, "genreId");
        GenreInput input = NameRequestValidator.genre(request);
        CatalogVersions.parse(request.expectedVersion(), "expectedVersion");
        return writeRetry.execute(index -> renameGenre(genreId, input, request.expectedVersion(), index));
    }

    /**
     * One rename attempt, inside the transaction {@link CatalogWriteRetry} started.
     */
    private AdminGenreResponse renameGenre(UUID genreId, GenreInput input, String expected, TitleSearchIndex index) {
        Genre genre = genreRepository.findForUpdateById(genreId).orElseThrow(GenreNotFoundException::new);
        CatalogVersions.require(genre.getEditVersion(), expected);
        if (genre.getName().equals(input.name()) && genre.getSlug().equals(input.slug())) {
            return toResponse(genre);
        }
        if (genreRepository.existsBySlugAndIdNot(input.slug(), genreId)) {
            throw new GenreConflictException();
        }
        genre.rename(input.name(), input.slug());
        try {
            genreRepository.flush();
        } catch (DataIntegrityViolationException exception) {
            if (isViolationOf(exception, CatalogConstraints.GENRES_NAME)
                    || isViolationOf(exception, CatalogConstraints.GENRES_SLUG)) {
                throw new GenreConflictException();
            }
            throw exception;
        }
        index.genreRenamed(genreId);
        return toResponse(genre);
    }

    private static AdminGenreResponse toResponse(Genre genre) {
        return new AdminGenreResponse(genre.getId(), genre.getName(), genre.getSlug(),
                Long.toString(genre.getEditVersion()));
    }
}
