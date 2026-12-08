import { describe, expect, it } from 'vitest';
import { vietnameseStrings as strings } from '../../strings/vi';
import { ApiRequestError } from './client';
import { apiFieldMessage, errorDetails } from './errorDetails';

describe('localized API errors', () => {
  it.each(['FUTURE_CODE', 'constructor'])('does not show server text for %s', code => {
    const error = new ApiRequestError(500, {
      timestamp: '2026-12-07T00:00:00Z', status: 500, code, message: 'Internal fixture detail', requestId: null
    });

    expect(errorDetails(error)).toEqual({ message: strings.errors.fallback, requestId: null });
  });

  it('offers distinct corrections for two different person field failures', () => {
    expect(apiFieldMessage('people[1].personId', 'must identify an existing person')).toBe(strings.credits.unknownPerson);
    expect(apiFieldMessage('people[2].personId', 'is required because more than one person has this name'))
      .toBe(strings.credits.ambiguous);
  });

  it('handles indexed field labels and unknown fields without exposing server details', () => {
    expect(apiFieldMessage('genres[0]', 'Fixture rejection')).toBe(strings.errors.invalidField(strings.errors.fieldLabels.genres));
    expect(apiFieldMessage('arbitrary[0].field', 'Fixture rejection')).toBe(strings.errors.unknownField);
  });
});
