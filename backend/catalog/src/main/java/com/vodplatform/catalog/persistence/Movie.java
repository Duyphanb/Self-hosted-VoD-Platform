package com.vodplatform.catalog.persistence;

import jakarta.persistence.CascadeType;
import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.FetchType;
import jakarta.persistence.Id;
import jakarta.persistence.Index;
import jakarta.persistence.JoinColumn;
import jakarta.persistence.JoinTable;
import jakarta.persistence.ManyToMany;
import jakarta.persistence.OneToMany;
import jakarta.persistence.OrderBy;
import jakarta.persistence.Table;
import jakarta.persistence.UniqueConstraint;
import java.time.Instant;
import java.util.ArrayList;
import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.hibernate.Length;

/**
 * Row of {@code titles}, the catalog aggregate root. Genre assignments ({@code title_genres}) and
 * credits ({@code title_credits}) are managed through this entity.
 *
 * <p>{@code search_vector} is intentionally not mapped: search owns it, and Hibernate
 * schema validation ignores unmapped columns.
 */
@Entity
@Table(
        name = "titles",
        uniqueConstraints = {
                @UniqueConstraint(name = CatalogConstraints.TITLES_SLUG, columnNames = "slug"),
                @UniqueConstraint(name = CatalogConstraints.TITLES_FRANCHISE_ORDER,
                        columnNames = {"franchise_id", "franchise_order"})
        },
        indexes = {
                @Index(name = "ix_titles_status", columnList = "status"),
                @Index(name = "ix_titles_release_year", columnList = "release_year")
        }
)
public class Movie {

    @Id
    @Column(name = "id", nullable = false)
    private UUID id;

    @Column(name = "title", nullable = false, length = 255)
    private String title;

    @Column(name = "slug", nullable = false, length = 255)
    private String slug;

    // V1 declares text. Length.LONG32 maps to text on PostgreSQL; the API contract caps the input.
    @Column(name = "description", nullable = false, length = Length.LONG32)
    private String description;

    @Column(name = "release_year")
    private Integer releaseYear;

    @Enumerated(EnumType.STRING)
    @Column(name = "maturity_rating", length = 20)
    private MaturityRating maturityRating;

    @Column(name = "poster_object_key", length = 512)
    private String posterObjectKey;

    @Enumerated(EnumType.STRING)
    @Column(name = "status", nullable = false, length = 20)
    private MovieStatus status;

    @Enumerated(EnumType.STRING)
    @Column(name = "content_type", nullable = false, length = 20)
    private ContentType contentType;

    @Column(name = "part_label", length = 100)
    private String partLabel;

    @OneToMany(mappedBy = "title", cascade = {CascadeType.PERSIST, CascadeType.MERGE})
    @OrderBy("ordinal ASC")
    private List<Episode> episodes = new ArrayList<>();

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    @ManyToMany(fetch = FetchType.LAZY)
    @JoinTable(
            name = "title_genres",
            joinColumns = @JoinColumn(name = "title_id", nullable = false),
            inverseJoinColumns = @JoinColumn(name = "genre_id", nullable = false)
    )
    private Set<Genre> genres = new LinkedHashSet<>();

    @OneToMany(mappedBy = "movie", cascade = CascadeType.ALL, orphanRemoval = true)
    @OrderBy("sortOrder ASC")
    private List<MovieCredit> credits = new ArrayList<>();

    @Column(name = "franchise_id")
    private UUID franchiseId;

    @Column(name = "franchise_order")
    private Integer franchiseOrder;

    @Enumerated(EnumType.STRING)
    @Column(name = "franchise_role", length = 16)
    private FranchiseRole franchiseRole;

    @Column(name = "expected_episode_count")
    private Integer expectedEpisodeCount;

    @org.hibernate.annotations.ColumnDefault("0")
    @Column(name = "edit_version", nullable = false)
    private long editVersion;

    @org.hibernate.annotations.ColumnDefault("0")
    @Column(name = "episode_order_version", nullable = false)
    private long episodeOrderVersion;

    public long getEditVersion() {
        return editVersion;
    }

    public void advanceEditVersion() {
        editVersion = Math.incrementExact(editVersion);
    }

    public long getEpisodeOrderVersion() {
        return episodeOrderVersion;
    }

    public void advanceEpisodeOrderVersion() {
        episodeOrderVersion = Math.incrementExact(episodeOrderVersion);
    }

    public FranchiseRole getFranchiseRole() {
        return franchiseRole;
    }

    public Integer getExpectedEpisodeCount() {
        return expectedEpisodeCount;
    }

    public void setExpectedEpisodeCount(Integer expectedEpisodeCount) {
        this.expectedEpisodeCount = expectedEpisodeCount;
    }

    protected Movie() {
    }

    public Movie(
            UUID id,
            String title,
            String slug,
            String description,
            Integer releaseYear,
            MaturityRating maturityRating,
            MovieStatus status,
            Instant createdAt
    ) {
        this(id, title, slug, description, releaseYear, maturityRating, status, createdAt, ContentType.MOVIE);
    }

    public Movie(UUID id, String title, String slug, String description, Integer releaseYear,
                 MaturityRating maturityRating, MovieStatus status, Instant createdAt, ContentType contentType) {
        this.id = Objects.requireNonNull(id, "id");
        this.title = Objects.requireNonNull(title, "title");
        this.slug = Objects.requireNonNull(slug, "slug");
        this.description = Objects.requireNonNull(description, "description");
        this.releaseYear = releaseYear;
        this.maturityRating = maturityRating;
        this.status = Objects.requireNonNull(status, "status");
        this.createdAt = Objects.requireNonNull(createdAt, "createdAt");
        this.updatedAt = createdAt;
        this.contentType = contentType;
        if (contentType == ContentType.MOVIE) {
            this.episodes.add(new Episode(this));
        }
    }

    /**
     * Assigns a genre; assigning the same genre twice keeps one assignment.
     */
    public void addGenre(Genre genre) {
        Objects.requireNonNull(genre, "genre");
        // Genre has no value equality, so deduplicate by id: a detached or reloaded instance of an
        // assigned genre must not add a second title_genres row.
        boolean assigned = genres.stream().anyMatch(existing -> existing.getId().equals(genre.getId()));
        if (!assigned) {
            genres.add(genre);
        }
    }

    /**
     * Credits a person in a role. Each (person, role) pair may appear once per movie, matching
     * the {@code title_credits} primary key.
     *
     * @throws IllegalArgumentException if the person already has this role in the movie
     */
    public void addCredit(Person person, CreditRole role, Integer sortOrder) {
        Objects.requireNonNull(person, "person");
        Objects.requireNonNull(role, "role");
        boolean duplicate = credits.stream()
                .anyMatch(credit -> credit.getPerson().getId().equals(person.getId()) && credit.getRole() == role);
        if (duplicate) {
            throw new IllegalArgumentException("The person already has this credit role in the movie");
        }
        credits.add(new MovieCredit(this, person, role, sortOrder));
    }

    /**
     * Replaces the metadata of a full update. Optional values the update omits are passed as
     * null; the poster and the creation time are not part of the update and stay unchanged.
     */
    public void update(
            String title,
            String slug,
            String description,
            Integer releaseYear,
            MaturityRating maturityRating,
            MovieStatus status,
            Instant updatedAt
    ) {
        this.title = Objects.requireNonNull(title, "title");
        this.slug = Objects.requireNonNull(slug, "slug");
        this.description = Objects.requireNonNull(description, "description");
        this.releaseYear = releaseYear;
        this.maturityRating = maturityRating;
        this.status = Objects.requireNonNull(status, "status");
        this.updatedAt = Objects.requireNonNull(updatedAt, "updatedAt");
    }

    /**
     * Archives the movie (soft delete). Archiving an archived movie changes nothing, including
     * the update time.
     */
    public void archive(Instant archivedAt) {
        Objects.requireNonNull(archivedAt, "archivedAt");
        if (status != MovieStatus.ARCHIVED) {
            status = MovieStatus.ARCHIVED;
            updatedAt = archivedAt;
        }
    }

    /**
     * Makes the given genres the movie's only genre assignments. Assignments that remain keep
     * their {@code title_genres} row; only removed and added genres change rows.
     */
    public void replaceGenres(Collection<Genre> replacement) {
        Set<UUID> replacementIds = new HashSet<>();
        replacement.forEach(genre -> replacementIds.add(Objects.requireNonNull(genre, "genre").getId()));
        genres.removeIf(genre -> !replacementIds.contains(genre.getId()));
        replacement.forEach(this::addGenre);
    }

    /**
     * Makes the given credits the movie's only credits, in display order: the credit at index
     * {@code i} gets {@code sort_order = i}.
     *
     * <p>A (person, role) pair the movie already has keeps its existing row and only its sort
     * order changes. Hibernate inserts new rows before it deletes orphans, so deleting and
     * re-inserting the same primary key in one flush would fail; reusing the row avoids that.
     *
     * @throws IllegalArgumentException if a (person, role) pair appears more than once
     */
    public void replaceCredits(List<CreditAssignment> replacement) {
        List<MovieCreditId> keys = new ArrayList<>(replacement.size());
        Set<MovieCreditId> distinctKeys = new HashSet<>();
        for (CreditAssignment assignment : replacement) {
            MovieCreditId key = new MovieCreditId(id, assignment.person().getId(), assignment.role());
            if (!distinctKeys.add(key)) {
                throw new IllegalArgumentException("The person already has this credit role in the movie");
            }
            keys.add(key);
        }
        Map<MovieCreditId, MovieCredit> current = new HashMap<>();
        credits.forEach(credit -> current.put(credit.getId(), credit));
        List<MovieCredit> replaced = new ArrayList<>(replacement.size());
        for (int index = 0; index < replacement.size(); index++) {
            CreditAssignment assignment = replacement.get(index);
            MovieCredit credit = current.get(keys.get(index));
            if (credit == null) {
                credit = new MovieCredit(this, assignment.person(), assignment.role(), index);
            } else {
                credit.changeSortOrder(index);
            }
            replaced.add(credit);
        }
        credits.clear();
        credits.addAll(replaced);
    }

    public UUID getId() {
        return id;
    }

    public String getTitle() {
        return title;
    }

    public String getSlug() {
        return slug;
    }

    public String getDescription() {
        return description;
    }

    public Integer getReleaseYear() {
        return releaseYear;
    }

    public MaturityRating getMaturityRating() {
        return maturityRating;
    }

    public String getPosterObjectKey() {
        return posterObjectKey;
    }

    public MovieStatus getStatus() {
        return status;
    }

    public ContentType getContentType() {
        return contentType;
    }

    public void changeContentType(ContentType contentType) {
        this.contentType = contentType;
    }

    public boolean hasFilmEpisode() {
        return episodes.size() == 1 && episodes.getFirst().getOrdinal() == 1
                && episodes.getFirst().getStatus() == MovieStatus.PUBLISHED;
    }

    public void setFranchise(UUID franchiseId, Integer franchiseOrder) {
        if (!Objects.equals(this.franchiseId, franchiseId)) {
            franchiseRole = null;
        }
        this.franchiseId = franchiseId;
        this.franchiseOrder = franchiseOrder;
    }

    public void setFranchiseRole(FranchiseRole role) {
        this.franchiseRole = role;
    }

    public FranchiseRole effectiveFranchiseRole() {
        return franchiseId == null ? null : Objects.requireNonNullElse(franchiseRole, FranchiseRole.MAIN);
    }

    public UUID getFranchiseId() {
        return franchiseId;
    }

    public Integer getFranchiseOrder() {
        return franchiseOrder;
    }

    public String getPartLabel() {
        return partLabel;
    }

    public void setPartLabel(String partLabel) {
        this.partLabel = partLabel;
    }

    /** The single episode of a {@code MOVIE} title (ADR-013 D1), or null for any other type. */
    public Episode movieEpisode() {
        return contentType == ContentType.MOVIE ? episodes.getFirst() : null;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }

    public Set<Genre> getGenres() {
        return Collections.unmodifiableSet(genres);
    }

    /**
     * Returns the credits in display order ({@code sort_order}).
     */
    public List<MovieCredit> getCredits() {
        return Collections.unmodifiableList(credits);
    }
}
