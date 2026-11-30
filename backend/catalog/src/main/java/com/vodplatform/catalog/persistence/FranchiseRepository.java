package com.vodplatform.catalog.persistence;

import jakarta.persistence.LockModeType;
import java.util.Optional;
import java.util.UUID;
import org.springframework.data.jpa.repository.JpaRepository;
import org.springframework.data.jpa.repository.Lock;

public interface FranchiseRepository extends JpaRepository<Franchise, UUID> {
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    Optional<Franchise> findForUpdateById(UUID id);
}
