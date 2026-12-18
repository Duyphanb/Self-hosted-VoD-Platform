import { vietnameseStrings as strings } from '../../strings/vi';
import { describe, expect, it } from 'vitest';
import { ApiRequestError } from '../../lib/api/client';
import {
  authFormFailure,
  resolvePostLoginPath,
  trimDisplayName,
  validateDisplayName,
  validateLoginForm,
  validateRegistrationForm
} from './authForm';

describe('auth form validation', () => {
  it.each(['  ', '\u00a0\u2007\u202f', '\u0000Viewer', 'Viewer\u0000', 'View\rer', 'View\ner', '\tViewer', 'View\u007fer', 'View\u009fer', 'AB\ud800', '\udc00AB', ' A ', 'A'.repeat(101)])(
    'rejects invalid display name %j before registration', (displayName) => {
      expect(validateRegistrationForm({ email: 'a@b.co', password: 'password', displayName }).displayName)
        .toBeTruthy();
    }
  );

  it('rejects every Unicode Cc character, including at the edges before trimming', () => {
    for (let codePoint = 0; codePoint <= 0x9f; codePoint += 1) {
      if (codePoint <= 0x1f || codePoint >= 0x7f) {
        expect(validateDisplayName(`${String.fromCodePoint(codePoint)}AB`)).toMatch(strings.auth.displayNameControl);
        expect(validateDisplayName(`AB${String.fromCodePoint(codePoint)}`)).toMatch(strings.auth.displayNameControl);
      }
    }
  });

  it.each(['AB', 'A'.repeat(94), 'Tên  Việt', 'A\u200b\u202e\ufeffB'])('validates the trimmed wire value within the raw bound and preserves Cf: %j', (name) => {
    const displayName = `\u00a0\u2007 ${name} \u202f\u3000`;
    expect(validateRegistrationForm({ email: 'a@b.co', password: 'password', displayName })).toEqual({});
    expect(trimDisplayName(displayName)).toBe(name);
  });

  it.each(['😀', ' 😀 ', '😀'.repeat(101), ` ${'A'.repeat(100)} `, `${' '.repeat(10000)}AB`])('rejects code-point length violations: %j', (displayName) => {
    expect(validateRegistrationForm({ email: 'a@b.co', password: 'password', displayName }).displayName).toBeTruthy();
  });

  it.each(['😀'.repeat(2), '😀'.repeat(51), '😀'.repeat(100), ` ${'😀'.repeat(98)} `, 'A'.repeat(100)])('accepts code-point boundaries: %j', (displayName) => {
    expect(validateRegistrationForm({ email: 'a@b.co', password: 'password', displayName })).toEqual({});
  });

  it('matches the login request constraints', () => {
    const maximumDomain = Array.from({ length: 4 }, () => 'a'.repeat(63)).join('.');
    expect(validateLoginForm({ email: '', password: '   ' })).toEqual({
      email: strings.auth.emailRequired,
      password: strings.auth.passwordRequired
    });
    expect(validateLoginForm({ email: 'not-an-email', password: 'valid' })).toEqual({
      email: strings.auth.invalidEmail
    });
    expect(validateLoginForm({ email: `${'a'.repeat(64)}@${maximumDomain}`, password: 'valid' }))
      .toEqual({});
    expect(validateLoginForm({ email: `${'a'.repeat(65)}@${maximumDomain}`, password: 'valid' })).toEqual({
      email: strings.auth.emailMaximum(320)
    });
    for (const password of ['x', 'x'.repeat(72), '密'.repeat(72), '😀'.repeat(36)]) {
      expect(validateLoginForm({ email: 'a@b.co', password })).toEqual({});
    }
    for (const password of ['x'.repeat(73), '😀'.repeat(37)]) {
      expect(validateLoginForm({ email: 'a@b.co', password })).toEqual({
        password: strings.auth.passwordMaximum(72)
      });
    }
  });

  it.each([
    '.viewer@example.com',
    'viewer..name@example.com',
    'viewer@-example.com',
    'viewer@example.com.',
    `${'a'.repeat(65)}@example.com`
  ])('rejects %s consistently for login and registration', (email) => {
    expect(validateLoginForm({ email, password: 'valid' })).toEqual({
      email: strings.auth.invalidEmail
    });
    expect(validateRegistrationForm({
      email,
      password: 'valid-password',
      displayName: 'Viewer'
    })).toEqual({ email: strings.auth.invalidEmail });
  });

  it.each([
    'viewer@example',
    'viewer.name+vod@example.com',
    '"viewer name"@example.com',
    'viewer@[127.0.0.1]'
  ])('accepts backend-supported address %s', (email) => {
    expect(validateLoginForm({ email, password: 'valid' })).toEqual({});
  });

  it('matches the registration password and displayName boundaries', () => {
    expect(validateRegistrationForm({
      email: 'viewer@example.com',
      password: '1234567',
      displayName: 'V'
    })).toEqual({
      password: strings.auth.passwordMinimum(8),
      displayName: strings.auth.displayNameMinimum(2)
    });
    expect(validateRegistrationForm({
      email: 'viewer@example.com',
      password: 'x'.repeat(72),
      displayName: 'x'.repeat(100)
    })).toEqual({});
    expect(validateRegistrationForm({
      email: 'viewer@example.com',
      password: 'x'.repeat(73),
      displayName: 'x'.repeat(101)
    })).toEqual({
      password: strings.auth.passwordMaximum(72),
      displayName: strings.auth.displayNameMaximum(100)
    });
  });

  it('preserves recognized backend field errors and a safe summary', () => {
    const failure = authFormFailure(new ApiRequestError(400, {
      timestamp: '2026-08-21T00:00:00Z',
      status: 400,
      code: 'VALIDATION_ERROR',
      message: 'Request validation failed',
      fieldErrors: [
        { field: 'email', message: 'must be a well-formed email address' },
        { field: 'unknown', message: 'must not be shown as a field error' }
      ]
    }), ['email', 'password']);

    expect(failure).toEqual({
      message: strings.errors.byCode.VALIDATION_ERROR,
      fieldErrors: { email: strings.auth.invalidEmail }
    });
  });
});

describe('post-login redirect validation', () => {
  it.each([
    [{ from: '/library?tab=recent#video' }, '/library?tab=recent#video'],
    [{ from: '/titles?genre=H%C3%A0i%2FDrama#recent' }, '/titles?genre=H%C3%A0i%2FDrama#recent'],
    [{ from: { pathname: '/library', search: '?tab=recent', hash: '#video' } }, '/library?tab=recent#video'],
    [{ from: '//evil.example/path' }, '/'],
    [{ from: '/\\evil.example/path' }, '/'],
    [{ from: 'https://evil.example/path' }, '/'],
    [{ from: '/login' }, '/'],
    [{ from: '/REGISTER' }, '/'],
    [{ from: '/register?next=/library' }, '/'],
    [{ from: '/%6cogin' }, '/'],
    [{ from: '/titles/season%2Fextra' }, '/'],
    [{ from: '/titles/season%5Cextra' }, '/'],
    [{ from: '/titles/incomplete%' }, '/'],
    [{ from: 42 }, '/'],
    [undefined, '/']
  ])('maps %j to %s', (state, expected) => {
    expect(resolvePostLoginPath(state)).toBe(expected);
  });
});
