package com.vodplatform.catalog.service;

import com.vodplatform.shared.error.ApiException;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.function.Function;
import java.util.function.Supplier;
import java.util.stream.Collectors;

final class CatalogOrder {
    private CatalogOrder() {
    }

    static <T> Map<UUID, T> index(List<T> members, Function<T, UUID> id, List<UUID> order,
                                  Supplier<ApiException> conflict) {
        Map<UUID, T> byId = members.stream().collect(Collectors.toMap(id, Function.identity()));
        if (order.size() != byId.size() || !byId.keySet().equals(new HashSet<>(order))) {
            throw conflict.get();
        }
        return byId;
    }
}
