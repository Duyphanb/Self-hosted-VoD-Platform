import { vietnameseStrings as strings } from '../../strings/vi';
import { ApiRequestError } from './client';

export interface ErrorDetails {
  message: string;
  requestId: string | null;
}

/** User-facing message and support request id of a failed API call. */
export function errorDetails(error: unknown): ErrorDetails {
  const apiError = error instanceof ApiRequestError ? error.apiError : undefined;
  if (!apiError) return { message: strings.common.unreachable, requestId: null };
  const messages: Readonly<Partial<Record<string, string>>> = strings.errors.byCode;
  const message = Object.prototype.hasOwnProperty.call(messages, apiError.code) ? messages[apiError.code] : undefined;
  return { message: message ?? strings.errors.fallback, requestId: apiError.requestId ?? null };
}

export function errorSummary({ message, requestId }: ErrorDetails): string {
  return requestId ? `${message} ${strings.common.requestIdText(requestId)}` : message;
}

export function apiFieldMessage(field: string, serverMessage: string): string {
  const key = field.replace(/\[\d+\]/g, '');
  if (key === 'people.personId' || key === 'people.name') {
    if (/more than one person|ambiguous|several people/i.test(serverMessage)) return strings.credits.ambiguous;
    if (key === 'people.personId' && /unknown|not found|does not exist|must identify an existing person/i.test(serverMessage)) {
      return strings.credits.unknownPerson;
    }
  }
  if (serverMessage === 'must not contain an unpaired surrogate') return strings.errors.invalidUnicode;
  const labels: Readonly<Partial<Record<string, string>>> = strings.errors.fieldLabels;
  const label = Object.prototype.hasOwnProperty.call(labels, key) ? labels[key] : undefined;
  if (!label) return strings.errors.unknownField;
  if (/^(?:is required|must not be blank)$/i.test(serverMessage)) return strings.catalog.requiredText(label);
  if (key === 'email' && /well-formed email/i.test(serverMessage)) return strings.auth.invalidEmail;
  if (/must not contain control characters/i.test(serverMessage)) return strings.catalog.controls(label);
  return strings.errors.invalidField(label);
}
