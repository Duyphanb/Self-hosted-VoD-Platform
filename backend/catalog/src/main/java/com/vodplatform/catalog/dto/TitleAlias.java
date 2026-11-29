package com.vodplatform.catalog.dto;

import java.util.UUID;

public record TitleAlias(UUID id, String name, String locale, Kind kind) {
    public enum Kind {
        ORIGINAL, LOCALIZED, ROMAJI, NATIVE, ENGLISH, SYNONYM, OTHER
    }
}
