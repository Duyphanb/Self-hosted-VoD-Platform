import { studio } from '../../strings/encodingStudio';
import { vietnameseStrings as strings } from '../../strings/vi';
import {
  ApiRequestError, AuthenticationSupersededError, UploadAuthenticationSupersededError,
  UploadTransportError
} from '../../lib/api/client';
import { MAX_UPLOAD_SIZE_BYTES, MAX_UPLOAD_SIZE_MB } from './uploadLimits';

export const VIDEO_MIME_BY_EXTENSION = {
  mp4: 'video/mp4',
  mov: 'video/quicktime',
  mkv: 'video/x-matroska',
  webm: 'video/webm'
} as const;

export const VIDEO_FILE_ACCEPT = Object.keys(VIDEO_MIME_BY_EXTENSION).map((extension) => `.${extension}`).join(',');

export type VideoFileCheck = { valid: true; declaredType: string } | { valid: false; message: string };

/** Validate metadata only. Content-family validation remains authoritative on the server. */
export function checkVideoFile(file: File): VideoFileCheck {
  if (file.size === 0) return { valid: false, message: strings.upload.emptyFile };
  if (file.size > MAX_UPLOAD_SIZE_BYTES) {
    return { valid: false, message: strings.upload.fileTooLarge(MAX_UPLOAD_SIZE_MB) };
  }
  const extension = file.name.slice(file.name.lastIndexOf('.') + 1).toLowerCase();
  if (!file.name.includes('.') || !Object.prototype.hasOwnProperty.call(VIDEO_MIME_BY_EXTENSION, extension)) {
    return { valid: false, message: strings.upload.selectFormat };
  }
  const declaredType = file.type === ''
    ? VIDEO_MIME_BY_EXTENSION[extension as keyof typeof VIDEO_MIME_BY_EXTENSION]
    : file.type;
  if (!Object.values(VIDEO_MIME_BY_EXTENSION).some((allowed) => allowed === declaredType)) {
    return { valid: false, message: strings.upload.unsupportedMime };
  }
  return { valid: true, declaredType };
}

/** A sending phase never says 100%; the transport's body-sent event selects the saving phase. */
export function uploadPercent(loaded: number, total: number | null): number | null {
  if (total === null || !Number.isFinite(total) || total <= 0 || !Number.isFinite(loaded)) return null;
  return Math.max(0, Math.min(99, Math.floor(loaded * 100 / total)));
}

export type UploadFailureKind = 'unknown' | 'cancelled' | 'incomplete' | 'sessionExpired' | 'sessionChanged'
  | 'forbidden' | 'notFound' | 'inProgress' | 'tooLarge' | 'rejected' | 'notAccepted';

export interface UploadFailure {
  kind: UploadFailureKind;
  message: string;
  requestId: string | null;
}

/** Classify a settled operation, using only transport-owned evidence about whether its body was sent. */
export function classifyUploadFailure(error: unknown, options: { userCancelled?: boolean } = {}): UploadFailure {
  const failure = (kind: UploadFailureKind, message: string): UploadFailure => ({
    kind, message,
    requestId: error instanceof ApiRequestError ? error.apiError?.requestId || null : null
  });
  const unknown = () => failure('unknown', strings.upload.unknownOutcome);

  if (error instanceof AuthenticationSupersededError) {
    return error instanceof UploadAuthenticationSupersededError && error.bodySent
      ? unknown()
      : failure('sessionChanged', strings.upload.sessionChanged);
  }
  if (error instanceof UploadTransportError) {
    if (error.bodySent) return unknown();
    if (error.kind === 'abort' && options.userCancelled) {
      return failure('cancelled', strings.upload.cancelled);
    }
    return failure('incomplete', strings.upload.tooLargeOrOffline);
  }
  if (!(error instanceof ApiRequestError)) return unknown();

  const { status, apiError } = error;
  const trustedCode = apiError?.status === status ? apiError.code : null;
  if (status >= 500 && status <= 599) {
    if (status === 503 && trustedCode === 'AUTH_STATE_UNAVAILABLE') {
      return failure(
        'notAccepted',
        `${strings.upload.authUnavailable} ${strings.upload.retryManually}`
      );
    }
    if (status === 503 && trustedCode === 'UPLOAD_CAPACITY_UNAVAILABLE') {
      return failure('notAccepted', `${strings.upload.capacityUnavailable} ${strings.upload.retryManually}`);
    }
    if (status === 503 && trustedCode === 'UPLOAD_STORAGE_UNAVAILABLE') {
      return failure('notAccepted', strings.upload.storageUnavailable);
    }
    if (status === 500 && trustedCode === 'UPLOAD_DATABASE_ERROR') {
      return failure('notAccepted', strings.upload.databaseUnavailable);
    }
    return unknown();
  }
  if (status === 401) {
    return failure('sessionExpired', strings.upload.sessionExpired);
  }
  if (status === 403) return failure('forbidden', strings.upload.permissionDenied);
  if (status === 404) return failure('notFound', strings.catalog.titleMissing);
  if (status === 409 && trustedCode === 'VIDEO_TARGET_CHANGED') return failure('rejected', studio.changed);
  if (status === 409 && trustedCode === 'VIDEO_DRAFT_REQUIRED') return failure('rejected', studio.mustWithdraw);
  if (status === 409) return failure('inProgress', strings.upload.alreadySending);
  if (status === 413) {
    return failure('tooLarge', strings.upload.requestTooLarge(MAX_UPLOAD_SIZE_MB));
  }
  if (status === 400 && trustedCode === 'UNSUPPORTED_VIDEO_TYPE') {
    return failure('rejected', strings.upload.invalidVideo);
  }
  if (status >= 400 && status <= 499) return failure('rejected', strings.upload.rejected);
  return unknown();
}
