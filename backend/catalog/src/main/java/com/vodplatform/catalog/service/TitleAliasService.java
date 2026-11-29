package com.vodplatform.catalog.service;

import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest;
import com.vodplatform.catalog.dto.ReplaceTitleAliasesRequest.Alias;
import com.vodplatform.catalog.dto.TitleAlias;
import com.vodplatform.catalog.exception.CatalogValidationException;
import com.vodplatform.catalog.exception.MovieNotFoundException;
import com.vodplatform.catalog.persistence.MovieRepository;
import com.vodplatform.catalog.persistence.TitleAliasRepository;
import com.vodplatform.catalog.text.TextNormalizer;
import com.vodplatform.shared.error.ApiFieldError;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.IllformedLocaleException;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.UUID;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;

@Service
public class TitleAliasService {
    private static final int MAX_ALIASES = 20;
    private static final int MAX_NAME_LENGTH = 255;
    private static final int MAX_LOCALE_LENGTH = 35;
    private static final String UNPAIRED_SURROGATE = "must not contain an unpaired surrogate";

    private final MovieRepository titles;
    private final TitleAliasRepository aliases;
    private final CatalogWriteRetry writes;

    TitleAliasService(MovieRepository titles, TitleAliasRepository aliases, CatalogWriteRetry writes) {
        this.titles = titles;
        this.aliases = aliases;
        this.writes = writes;
    }

    @Transactional(readOnly = true)
    public List<TitleAlias> list(UUID titleId) {
        if (!titles.existsById(titleId)) {
            throw new MovieNotFoundException();
        }
        return aliases.list(titleId);
    }

    public List<TitleAlias> replace(UUID titleId, ReplaceTitleAliasesRequest request) {
        List<Alias> desired = validate(request.aliases());
        return writes.execute(index -> {
            titles.findForUpdateById(titleId).orElseThrow(MovieNotFoundException::new);
            aliases.replace(titleId, desired);
            index.titleChanged(titleId);
            return aliases.list(titleId);
        });
    }

    private static List<Alias> validate(List<Alias> requested) {
        if (requested == null) {
            throw new CatalogValidationException(List.of(new ApiFieldError("aliases", TextFields.NOT_NULL)));
        }
        if (requested.size() > MAX_ALIASES) {
            throw new CatalogValidationException(List.of(
                    new ApiFieldError("aliases", TextFields.size(0, MAX_ALIASES))));
        }
        List<ApiFieldError> errors = new ArrayList<>();
        List<Alias> desired = new ArrayList<>(requested.size());
        Set<String> names = new HashSet<>();
        for (int index = 0; index < requested.size(); index++) {
            Alias alias = requested.get(index);
            String field = "aliases[" + index + "]";
            if (alias == null) {
                errors.add(new ApiFieldError(field, TextFields.NOT_NULL));
                continue;
            }
            if (alias.name() != null && containsUnpairedSurrogate(alias.name())) {
                // The JDBC driver would store an unpaired surrogate as '?', so two distinct names could meet in
                // the ON CONFLICT upsert and one alias would silently overwrite the other.
                errors.add(new ApiFieldError(field + ".name", UNPAIRED_SURROGATE));
                continue;
            }
            String name = TextFields.required(errors, field + ".name", alias.name(),
                    MAX_NAME_LENGTH, TextNormalizer::normalizeName);
            if (name != null && !names.add(name)) {
                errors.add(new ApiFieldError(field + ".name", "duplicates another alias"));
            }
            if (alias.locale() != null && !isLanguageTag(alias.locale())) {
                errors.add(new ApiFieldError(field + ".locale", "must be a BCP 47 tag of at most 35 characters"));
            }
            desired.add(new Alias(name, alias.locale(), alias.kind() == null ? TitleAlias.Kind.OTHER : alias.kind()));
        }
        if (!errors.isEmpty()) {
            throw new CatalogValidationException(errors);
        }
        return desired;
    }

    private static boolean isLanguageTag(String locale) {
        if (locale.isEmpty() || locale.length() > MAX_LOCALE_LENGTH) {
            return false;
        }
        try {
            new Locale.Builder().setLanguageTag(locale);
        } catch (IllformedLocaleException exception) {
            return false;
        }
        // The builder accepts a repeated variant (sl-rozaj-ROZAJ) or extension singleton (en-a-foo-a-bar), which
        // BCP 47 forbids (RFC 5646 section 2.2.5 and 2.2.6).
        return !repeatsVariantOrSingleton(locale);
    }

    private static boolean repeatsVariantOrSingleton(String locale) {
        Set<String> variants = new HashSet<>();
        Set<String> singletons = new HashSet<>();
        boolean inExtension = false;
        for (String subtag : locale.toLowerCase(Locale.ROOT).split("-")) {
            if (subtag.equals("x")) {
                // Everything after the private-use singleton is free-form.
                return false;
            }
            if (subtag.length() == 1) {
                inExtension = true;
                if (!singletons.add(subtag)) {
                    return true;
                }
            } else if (!inExtension && isVariant(subtag) && !variants.add(subtag)) {
                return true;
            }
        }
        return false;
    }

    private static boolean isVariant(String subtag) {
        boolean longVariant = subtag.length() >= 5 && subtag.length() <= 8;
        boolean digitVariant = subtag.length() == 4 && Character.isDigit(subtag.charAt(0));
        return longVariant || digitVariant;
    }

    private static boolean containsUnpairedSurrogate(String value) {
        return value.codePoints().anyMatch(codePoint -> Character.getType(codePoint) == Character.SURROGATE);
    }
}
