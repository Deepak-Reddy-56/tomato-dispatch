export class AppError extends Error {
  public readonly statusCode: number;
  public readonly code: string;
  public readonly details?: unknown;

  constructor(statusCode: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = "AppError";
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

export const Errors = {
  unauthorized: (msg = "Authentication required") =>
    new AppError(401, "UNAUTHORIZED", msg),
  forbidden: (msg = "You do not have permission for this action") =>
    new AppError(403, "FORBIDDEN", msg),
  notFound: (resource: string) =>
    new AppError(404, "NOT_FOUND", `${resource} not found`),
  conflict: (code: string, msg: string, details?: unknown) =>
    new AppError(409, code, msg, details),
  badRequest: (code: string, msg: string, details?: unknown) =>
    new AppError(400, code, msg, details),
};