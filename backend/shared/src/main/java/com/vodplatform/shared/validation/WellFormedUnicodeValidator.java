package com.vodplatform.shared.validation;

import jakarta.validation.ConstraintValidator;
import jakarta.validation.ConstraintValidatorContext;

public final class WellFormedUnicodeValidator implements ConstraintValidator<WellFormedUnicode, String> {
    @Override
    public boolean isValid(String value, ConstraintValidatorContext context) {
        return value == null || !UnicodeText.containsUnpairedSurrogate(value);
    }
}
