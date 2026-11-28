package com.vodplatform.catalog.dto;

import java.util.List;

public record ReplaceTitleAliasesRequest(List<Alias> aliases) {
    public record Alias(String name, String locale, TitleAlias.Kind kind) {
    }
}
