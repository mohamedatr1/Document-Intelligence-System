import { log } from "./observability/logging";
import { correlationId } from "./observability/logging";

export class AppError extends Error {
  status: number;
  code: string;
  details?: unknown;

  constructor(message: string, status = 400, code = "bad_request", details?: unknown) {
    super(message);
    this.name = "AppError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

export const errors = {
  unauthorized: (msg = "Authentication required") => new AppError(msg, 401, "unauthorized"),
  forbidden: (msg = "Not permitted") => new AppError(msg, 403, "forbidden"),
  notFound: (msg = "Not found") => new AppError(msg, 404, "not_found"),
  conflict: (msg = "Conflict") => new AppError(msg, 409, "conflict"),
  validation: (msg: string, details?: unknown) => new AppError(msg, 422, "validation_failed", details),
  rateLimited: (msg = "Too many requests") => new AppError(msg, 429, "rate_limited"),
  payload: (msg: string, details?: unknown) => new AppError(msg, 413, "payload_invalid", details),
};

export function errorResponse(err: unknown): Response {
  if (err instanceof AppError) {
    return Response.json({ error: { code: err.code, message: err.message, details: err.details ?? null } }, { status: err.status });
  }
  const id = correlationId("err");
  log.error("http.internal_error", {
    correlationId: id,
    errorName: err instanceof Error ? err.name : "UnknownError",
    detail: err instanceof Error ? err.message.slice(0, 500) : "Unknown error",
  });
  return Response.json(
    { error: { code: "internal_error", message: "An unexpected server error occurred.", correlationId: id } },
    { status: 500, headers: { "x-correlation-id": id } },
  );
}
