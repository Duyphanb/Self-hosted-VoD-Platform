package com.vodplatform.catalog.service;

import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.persistence.CreditAssignment;
import com.vodplatform.catalog.persistence.CreditRole;
import com.vodplatform.catalog.persistence.Genre;
import com.vodplatform.catalog.persistence.GenreRepository;
import com.vodplatform.catalog.persistence.Person;
import com.vodplatform.catalog.persistence.PersonRepository;
import com.vodplatform.catalog.service.ValidatedMovie.CreditInput;
import com.vodplatform.catalog.text.SlugNormalizer;
import com.vodplatform.shared.error.ApiFieldError;
import java.util.ArrayList;
import java.util.Comparator;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.Objects;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Component;

/**
 * Resolve existing genres by immutable identity and credits by ADR-009. Create people in deterministic
 * slug order after the title flush, preserving input order for the actual credit assignments.
 */
@Component
class MovieAssignmentResolver {

    static final String UNKNOWN_PERSON = "must identify an existing person";
    static final String AMBIGUOUS_NAME = "is required because more than one person has this name";
    static final String DUPLICATE_CREDIT = "must not repeat the person and role of another entry";

    /**
     * The order in which new people are inserted: by slug base, then by name key, so that names
     * sharing a base are inserted in the same order by every request.
     */
    private static final Comparator<String> PERSON_CREATION_ORDER =
            Comparator.comparing(SlugNormalizer::personSlugBase).thenComparing(MovieAssignmentResolver::nameKey);

    private final GenreRepository genreRepository;
    private final PersonRepository personRepository;
    private final PersonWriter personWriter;

    MovieAssignmentResolver(GenreRepository genreRepository, PersonRepository personRepository) {
        this.genreRepository = genreRepository;
        this.personRepository = personRepository;
        this.personWriter = new PersonWriter(personRepository);
    }

    List<Genre> resolveGenres(List<UUID> ids) {
        var result = genreRepository.lockAssignments(ids);
        if (result.size() != ids.size()) {
            var present = result.stream().map(Genre::getId).toList();
            var missing = new ArrayList<ApiFieldError>();
            for (int index = 0; index < ids.size(); index++) {
                if (!present.contains(ids.get(index))) {
                    missing.add(new ApiFieldError("genreIds[" + index + "]", "genre no longer exists"));
                }
            }
            throw new com.vodplatform.shared.error.ApiException(org.springframework.http.HttpStatus.NOT_FOUND,
                    "GENRE_NOT_FOUND", "Genre not found", missing);
        }
        return result;
    }

    /**
     * Resolves every credit without writing anything; see the class comment.
     *
     * @return one resolved credit per input, in input order
     * @throws CatalogValidationException if a person cannot be resolved or a (person, role) pair
     *                                    repeats
     */
    List<ResolvedCredit> resolveCredits(List<CreditInput> inputs) {
        Set<UUID> personIds = new HashSet<>();
        inputs.stream().map(CreditInput::personId).filter(Objects::nonNull).forEach(personIds::add);
        Map<UUID, Person> peopleById = new HashMap<>();
        personRepository.findAllById(personIds).forEach(person -> peopleById.put(person.getId(), person));
        Map<String, NameMatch> nameMatches = new HashMap<>();

        List<ApiFieldError> errors = new ArrayList<>();
        Set<CreditKey> assigned = new HashSet<>();
        List<ResolvedCredit> credits = new ArrayList<>(inputs.size());
        for (CreditInput input : inputs) {
            ResolvedCredit credit;
            if (input.personId() != null) {
                Person person = peopleById.get(input.personId());
                if (person == null) {
                    errors.add(new ApiFieldError(input.field() + ".personId", UNKNOWN_PERSON));
                    continue;
                }
                credit = new ResolvedCredit(person, null, input.role());
            } else {
                NameMatch match = nameMatches.computeIfAbsent(nameKey(input.name()), key -> matchName(input.name()));
                if (match.ambiguous()) {
                    errors.add(new ApiFieldError(input.field() + ".personId", AMBIGUOUS_NAME));
                    continue;
                }
                credit = new ResolvedCredit(match.person(), match.newName(), input.role());
            }
            if (!assigned.add(credit.key())) {
                errors.add(new ApiFieldError(input.field(), DUPLICATE_CREDIT));
                continue;
            }
            credits.add(credit);
        }
        if (!errors.isEmpty()) {
            throw new CatalogValidationException(errors);
        }
        return credits;
    }

    /**
     * Creates the people that name-only credits introduce, each once and in slug order (see the
     * class comment), and returns one assignment per resolved credit, in the same order as the
     * credits. Call it after the movie row is written.
     */
    List<CreditAssignment> assignCredits(List<ResolvedCredit> credits) {
        Map<String, String> newNames = new HashMap<>();
        credits.stream()
                .map(ResolvedCredit::newName)
                .filter(Objects::nonNull)
                .forEach(name -> newNames.putIfAbsent(nameKey(name), name));
        List<String> creationOrder = newNames.values().stream().sorted(PERSON_CREATION_ORDER).toList();
        Map<String, Person> created = new HashMap<>();
        creationOrder.forEach(name -> created.put(nameKey(name), personWriter.create(name)));

        List<CreditAssignment> assignments = new ArrayList<>(credits.size());
        for (ResolvedCredit credit : credits) {
            Person person = credit.person() != null ? credit.person() : created.get(nameKey(credit.newName()));
            assignments.add(new CreditAssignment(person, credit.role()));
        }
        return assignments;
    }

    private NameMatch matchName(String name) {
        List<Person> matches = personRepository.findAllByNameIgnoringCase(name);
        return switch (matches.size()) {
            case 0 -> new NameMatch(null, name, false);
            case 1 -> new NameMatch(matches.getFirst(), null, false);
            default -> new NameMatch(null, null, true);
        };
    }

    /**
     * Groups name-only entries of one request: normalized names that are equal ignoring case,
     * as the database comparison treats them.
     */
    private static String nameKey(String normalizedName) {
        return normalizedName.toLowerCase(Locale.ROOT);
    }

    /**
     * A credit after {@link #resolveCredits}: an existing {@code person}, or the normalized
     * {@code newName} of a person {@link #assignCredits} creates. Exactly one of them is set.
     */
    record ResolvedCredit(Person person, String newName, CreditRole role) {

        ResolvedCredit {
            if ((person == null) == (newName == null)) {
                throw new IllegalArgumentException("Exactly one of person and newName must be set");
            }
            Objects.requireNonNull(role, "role");
        }

        private CreditKey key() {
            return person != null
                    ? new CreditKey(person.getId(), null, role)
                    : new CreditKey(null, nameKey(newName), role);
        }
    }

    /**
     * The outcome of matching one name: an existing person, a person to create under the name of
     * the first entry with that name, or an ambiguous name.
     */
    private record NameMatch(Person person, String newName, boolean ambiguous) {
    }

    /**
     * Identifies a (person, role) pair; a person to create is identified by its name key.
     */
    private record CreditKey(UUID personId, String newNameKey, CreditRole role) {
    }
}
