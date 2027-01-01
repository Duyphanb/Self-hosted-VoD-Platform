import { vietnameseStrings as strings } from '../../strings/vi';
import { apiFieldMessage, errorDetails } from '../../lib/api/errorDetails';
import { ApiRequestError } from '../../lib/api/client';
import { slugify } from '../../lib/slug';
import { isCanonicalUuid } from '../../lib/uuid';
import type { PartRole } from './catalogAdminApi';
import { revision } from '../admin/revisions';
import { revisionText as r } from '../../strings/revision';
import type { AdminTitleDetail, Genre, UpsertMovieRequest } from './adminMoviesApi';
import {
  CONTENT_TYPES, CREDIT_ROLES, MATURITY_RATINGS, MOVIE_STATUSES,
  type CreditRole, type MaturityRating, type MovieStatus
} from './moviesApi';

export interface MovieFormCredit { key: string; personId: string; name: string; role: string; createUnknown?: boolean }
export interface MovieFormValues {
  title: string;
  slug: string;
  description: string;
  releaseYear: string;
  maturityRating: string;
  genres: Genre[];
  version?: string;
  franchiseOrderVersion?: string;
  people: MovieFormCredit[];
  status: string;
  partLabel: string | null;
  expectedEpisodeCount?: string;
  expectationChanged?: boolean;
  contentType?: string;
  franchiseId?: string;
  franchiseOrder?: string;
  franchiseRole?: PartRole | null;
  roleChanged?: boolean;
}
export type MovieFormErrors = Record<string, string>;
export interface MovieFormFailure { fields: MovieFormErrors; general: string[] }

export function createEmptyMovieForm(): MovieFormValues {
  return { title: '', slug: '', description: '', releaseYear: '', maturityRating: '', genres: [], people: [], status: 'DRAFT',
    partLabel: null };
}

export function movieDetailToForm(movie: AdminTitleDetail): MovieFormValues {
  return {
    title: movie.title, slug: movie.slug, description: movie.description,
    releaseYear: movie.releaseYear === null ? '' : String(movie.releaseYear),
    maturityRating: movie.maturityRating ?? '', genres: [...movie.genreEntries], status: movie.status,
    partLabel: movie.partLabel,
    contentType: movie.contentType,
    expectedEpisodeCount: movie.expectedEpisodeCount?.toString(),
    franchiseId: movie.franchise?.id, version: movie.version, franchiseOrderVersion: movie.franchiseOrderVersion,
    franchiseRole: movie.franchiseRole,
    franchiseOrder: movie.franchise ? String(movie.franchise.order) : undefined,
    people: movie.people.map((credit, index) => ({ ...credit, key: `${credit.personId}-${credit.role}-${index}` }))
  };
}

/** Full replacement, including explicit nulls and ordered credit IDs; UI-only row keys are omitted. */
export function toMoviePayload(values: MovieFormValues, base = values): UpsertMovieRequest {
  const orders = new Map<string, string>();
  for (const row of [base, values]) {
    if (row.franchiseId && !orders.has(row.franchiseId)) {
      orders.set(row.franchiseId, revision(row.franchiseOrderVersion));
    }
  }
  return {
    title: trimCatalogText(values.title), slug: values.slug, description: trimCatalogText(values.description),
    releaseYear: values.releaseYear.trim() === '' ? null : Number(values.releaseYear),
    maturityRating: values.maturityRating === '' ? null : values.maturityRating as MaturityRating,
    genreIds: values.genres.map(genre => genre.id),
    ...(base.version !== undefined ? { expectedVersion: revision(base.version) } : {}),
    ...(orders.size ? {
      expectedFranchiseOrders: Array.from(orders, ([franchiseId, expectedVersion]) => ({
        franchiseId, expectedVersion
      }))
    } : {}),
    people: values.people.map(credit => ({
      personId: credit.personId.toLowerCase(),
      role: credit.role as CreditRole
    })),
    status: values.status as MovieStatus,
    partLabel: values.partLabel || null,
    // The server requires the type on PUT, and a payload that names it also states the membership (ADR-013 D13).
    contentType: (values.contentType || 'MOVIE') as typeof CONTENT_TYPES[number],
    ...(values.contentType !== 'MOVIE' && values.expectationChanged
      ? { expectedEpisodeCount: values.expectedEpisodeCount ? Number(values.expectedEpisodeCount) : null } : {}),
    franchiseId: values.franchiseId || null,
    ...(values.franchiseId && values.roleChanged ? { franchiseRole: values.franchiseRole } : {}),
    franchiseOrder: values.franchiseId ? Number(values.franchiseOrder) : null
  };
}

export function validateMovieForm(values: MovieFormValues): MovieFormErrors {
  const errors: MovieFormErrors = {};
  const titleError = requiredText(values.title, strings.catalog.title, 255, false, trimCatalogText(values.title));
  if (titleError) errors.title = titleError;
  if ([...values.slug].length > 255 || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(values.slug)) {
    errors.slug = strings.catalog.invalidSlug;
  }
  const descriptionError = requiredText(
    values.description, strings.catalog.description, 5000, true, trimCatalogText(values.description)
  );
  if (descriptionError) errors.description = descriptionError;
  const year = values.releaseYear.trim();
  if (year !== '' && (!/^\d+$/.test(year) || !Number.isSafeInteger(Number(year)) || Number(year) < 1888 || Number(year) > 2100)) {
    errors.releaseYear = strings.catalog.invalidYear;
  }
  if (values.maturityRating !== '' && !MATURITY_RATINGS.some((rating) => rating === values.maturityRating)) {
    errors.maturityRating = strings.catalog.invalidMaturity;
  }
  if (values.contentType && !CONTENT_TYPES.some(type => type === values.contentType)) {
    errors.contentType = strings.catalog.invalidContentType;
  }
  if (values.contentType !== 'MOVIE' && values.expectedEpisodeCount
    && (!/^\d+$/.test(values.expectedEpisodeCount) || Number(values.expectedEpisodeCount) < 1
      || Number(values.expectedEpisodeCount) > 2147483647)) errors.expectedEpisodeCount = strings.series.invalid;
  if ([...(values.partLabel ?? '')].length > 100) errors.partLabel = strings.catalog.invalidPartLabel;
  if (values.franchiseId && !isCanonicalUuid(values.franchiseId)) errors.franchiseId = strings.catalog.chooseFranchise;
  if (values.franchiseId && (!/^\d+$/.test(values.franchiseOrder ?? '') || Number(values.franchiseOrder) < 1
    || Number(values.franchiseOrder) > 2147483647)) errors.franchiseOrder = strings.catalog.invalidPartOrder;
  if (!MOVIE_STATUSES.some((status) => status === values.status)) errors.status = strings.catalog.invalidStatus;
  if (values.genres.length < 1 || values.genres.length > 10) errors.genres = strings.catalog.genreRange;
  const genreIds = new Set<string>();
  values.genres.forEach(({ id }, index) => {
    const field = `genres[${index}]`;
    if (!isCanonicalUuid(id)) errors[field] = r.missingGenre;
    else if (genreIds.has(id)) errors[field] = strings.catalog.existingGenre;
    else genreIds.add(id);
  });
  if (values.people.length > 50) errors.people = strings.credits.maximum;
  const credits = new Set<string>();
  values.people.forEach((credit, index) => {
    const field = `people[${index}]`;
    if (credit.createUnknown) errors[field + '.personId'] = r.personUnknown;
    else if (!isCanonicalUuid(credit.personId.toLowerCase())) errors[`${field}.personId`] = strings.credits.choosePerson;
    if (!CREDIT_ROLES.some((role) => role === credit.role)) errors[`${field}.role`] = strings.credits.validRole;
    const identity = `${credit.personId.toLowerCase()}-${credit.role}`;
    if (credit.personId && credits.has(identity)) errors[field] = strings.credits.duplicate;
    else credits.add(identity);
  });
  return errors;
}

export function normalizeCatalogName(value: string): string {
  return trimCatalogText(value).replace(/\p{White_Space}+/gu, ' ');
}

export function validateGenreName(value: string): string | null {
  const error = requiredText(value, strings.catalog.genreName, 100, false, normalizeCatalogName(value));
  return error ?? (slugify(normalizeCatalogName(value)) ? null : strings.catalog.genreRequiresLetter);
}

export function validatePersonName(value: string): string | null {
  return requiredText(value, strings.catalog.personName, 255);
}

export function mapMovieFormError(error: unknown, values?: Pick<MovieFormValues, 'genres' | 'people'>): MovieFormFailure {
  const result: MovieFormFailure = { fields: {}, general: [] };
  if (!(error instanceof ApiRequestError) || !error.apiError) {
    result.general.push(strings.common.saveFailed);
    return result;
  }
  if (error.status === 409 && error.apiError.code === 'TITLE_SLUG_CONFLICT') {
    result.fields.slug = strings.catalog.slugUsed;
    if (error.apiError.requestId) result.general.push(strings.common.requestIdText(error.apiError.requestId));
    return result;
  }
  if (error.status === 404 && error.apiError.code === 'FRANCHISE_NOT_FOUND') {
    result.fields.franchiseId = strings.admin.missingFranchiseSelection;
    if (error.apiError.requestId) result.general.push(strings.common.requestIdText(error.apiError.requestId));
    return result;
  }
  for (const entry of error.apiError.fieldErrors ?? []) {
    const field = entry.field.replace(/^genreIds(?=\[|$)/, 'genres');
    const message = error.apiError.code === 'GENRE_NOT_FOUND' ? r.missingGenre : apiFieldMessage(field, entry.message);
    if (knownField(field, values)) {
      result.fields[field] ??= message;
    } else if (!result.general.includes(message)) {
      result.general.push(message);
    }
  }
  if (Object.keys(result.fields).length === 0 && result.general.length === 0) {
    result.general.push(errorDetails(error).message);
  }
  if (error.apiError.requestId) result.general.push(strings.common.requestIdText(error.apiError.requestId));
  return result;
}

function knownField(field: string, values?: Pick<MovieFormValues, 'genres' | 'people'>): boolean {
  if (['title', 'slug', 'description', 'releaseYear', 'maturityRating', 'genres', 'people', 'status',
    'expectedEpisodeCount', 'contentType', 'partLabel', 'franchiseId', 'franchiseOrder', 'franchiseRole'].includes(field)) return true;
  const genre = /^genres\[(0|[1-9]\d*)\]$/.exec(field);
  if (genre) return Number(genre[1]) < (values?.genres.length ?? 10);
  const person = /^people\[(0|[1-9]\d*)\](?:\.(?:personId|name|role))?$/.exec(field);
  return person !== null && Number(person[1]) < (values?.people.length ?? 50);
}

export function trimCatalogText(value: string): string {
  return value.replace(/^\p{White_Space}+|\p{White_Space}+$/gu, '');
}

function requiredText(
  value: string, label: string, maximum: number, multiline = false, wireValue = value
): string | null {
  if ([...wireValue].length > maximum) return strings.catalog.textMaximum(label, maximum);
  // Unicode Cc, with only TAB/LF/CR allowed for the multiline description, as in the backend.
  const withoutAllowed = multiline ? value.replace(/[\t\r\n]/g, '') : value;
  if (/\p{Cc}/u.test(withoutAllowed)) return strings.catalog.controls(label);
  if (trimCatalogText(value) === '') return strings.catalog.requiredText(label);
  return null;
}
