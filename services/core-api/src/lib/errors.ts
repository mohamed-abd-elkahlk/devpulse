export type ErrorCode =
  | "VALIDATION_ERROR"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "CONFLICT"
  | "RATE_LIMITED"
  | "INTERNAL";

export const HTTP_STATUS: Record<ErrorCode, number> = {
  VALIDATION_ERROR: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  RATE_LIMITED: 429,
  INTERNAL: 500,
};

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: ErrorCode, message: string, details?: unknown) {
    super(message);
    this.code = code;
    this.status = HTTP_STATUS[code];
    this.details = details;
  }
}

export const validationError = (message: string, details?: unknown): ApiError =>
  new ApiError("VALIDATION_ERROR", message, details);
export const unauthorized = (message = "Unauthorized"): ApiError =>
  new ApiError("UNAUTHORIZED", message);
export const forbidden = (message = "Forbidden"): ApiError =>
  new ApiError("FORBIDDEN", message);
export const notFound = (message = "Not found"): ApiError =>
  new ApiError("NOT_FOUND", message);
export const conflict = (message: string): ApiError =>
  new ApiError("CONFLICT", message);
export const rateLimited = (): ApiError =>
  new ApiError("RATE_LIMITED", "Too many requests");

export function errorBody(err: ApiError): unknown {
  const error: Record<string, unknown> = { code: err.code, message: err.message };
  if (err.details !== undefined) error.details = err.details;
  return { error };
}
