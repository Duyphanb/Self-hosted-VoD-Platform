package com.vodplatform.shared.validation;

import jakarta.validation.Constraint;
import jakarta.validation.Payload;
import java.lang.annotation.ElementType;
import java.lang.annotation.Retention;
import java.lang.annotation.RetentionPolicy;
import java.lang.annotation.Target;

/** Rejects malformed UTF-16 without imposing any whitespace, length or nullability rule. */
@Target({ElementType.FIELD, ElementType.PARAMETER, ElementType.RECORD_COMPONENT})
@Retention(RetentionPolicy.RUNTIME)
@Constraint(validatedBy = WellFormedUnicodeValidator.class)
public @interface WellFormedUnicode {
    String message() default UnicodeText.UNPAIRED_SURROGATE;

    Class<?>[] groups() default {};

    Class<? extends Payload>[] payload() default {};
}
