package com.vodplatform.common;

import static org.assertj.core.api.Assertions.assertThat;
import static org.assertj.core.api.Assertions.assertThatThrownBy;

import java.util.List;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import tools.jackson.databind.DatabindException;
import tools.jackson.databind.json.JsonMapper;

class RequestJsonConfigurationTest {
    private final JsonMapper mapper = configuredMapper();

    private static JsonMapper configuredMapper() {
        var builder = JsonMapper.builder();
        new RequestJsonConfiguration().strictTextualInput().customize(builder);
        return builder.build();
    }

    @ParameterizedTest
    @ValueSource(strings = {"123", "1.5", "true", "false"})
    void refusesNonTextScalarsInPlainNestedAndListStrings(String scalar) {
        for (String body : List.of(
                "{\"name\":" + scalar + "}",
                "{\"nested\":{\"name\":" + scalar + "}}",
                "{\"names\":[" + scalar + "]}")) {
            assertThatThrownBy(() -> mapper.readValue(body, Body.class)).isInstanceOf(DatabindException.class);
        }
    }

    @Test
    void acceptsStringsNumbersBooleansAndNullInTheirProperFields() {
        Body value = mapper.readValue("""
                {"name":"123", "nested":{"name":"true"}, "names":["1.5"], "year":2026, "enabled":true}
                """, Body.class);
        assertThat(value.name()).isEqualTo("123");
        assertThat(value.nested().name()).isEqualTo("true");
        assertThat(value.names()).containsExactly("1.5");
        assertThat(value.year()).isEqualTo(2026);
        assertThat(value.enabled()).isTrue();
        assertThat(mapper.readValue("{\"name\":null}", Body.class).name()).isNull();
    }

    record Body(String name, Nested nested, List<String> names, Integer year, Boolean enabled) {
    }

    record Nested(String name) {
    }
}
