package com.vodplatform.catalog.persistence;

import jakarta.persistence.Column;
import jakarta.persistence.Entity;
import jakarta.persistence.EnumType;
import jakarta.persistence.Enumerated;
import jakarta.persistence.Id;
import jakarta.persistence.Table;
import java.time.Instant;
import java.util.UUID;
import org.hibernate.Length;

@Entity
@Table(name = "franchises")
public class Franchise {
    @Id
    private UUID id;

    @Column(nullable = false)
    private String name;

    @Column(nullable = false, unique = true)
    private String slug;

    @Column(length = Length.LONG32)
    private String description;

    @Enumerated(EnumType.STRING)
    @Column(nullable = false, length = 20)
    private MovieStatus status;

    @Column(name = "created_at", nullable = false, updatable = false)
    private Instant createdAt;

    @Column(name = "updated_at", nullable = false)
    private Instant updatedAt;

    protected Franchise() {
    }

    public Franchise(String name, String slug, String description, MovieStatus status, Instant now) {
        this.id = UUID.randomUUID();
        this.createdAt = now;
        update(name, slug, description, status, now);
    }

    public void update(String name, String slug, String description, MovieStatus status, Instant now) {
        this.name = name;
        this.slug = slug;
        this.description = description;
        this.status = status;
        this.updatedAt = now;
    }

    public void archive(Instant now) {
        if (status != MovieStatus.ARCHIVED) {
            status = MovieStatus.ARCHIVED;
            updatedAt = now;
        }
    }

    public UUID getId() {
        return id;
    }

    public String getName() {
        return name;
    }

    public String getSlug() {
        return slug;
    }

    public String getDescription() {
        return description;
    }

    public MovieStatus getStatus() {
        return status;
    }

    public Instant getCreatedAt() {
        return createdAt;
    }

    public Instant getUpdatedAt() {
        return updatedAt;
    }
}
