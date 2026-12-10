import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import type { Response } from 'express';

/** Canonical error response shape returned by every failed API call. */
interface ErrorResponse {
  success: false;
  statusCode: number;
  error: string;
  code: string;
  message: string | string[];
  trace_id: string;
  requestId: string;
}

// Lookup tables keyed by numeric status (a switch over a number with
// HttpStatus enum cases trips @typescript-eslint/no-unsafe-enum-comparison).
const HTTP_ERROR_PHRASES: Readonly<Record<number, string>> = {
  [HttpStatus.BAD_REQUEST]: 'Bad Request',
  [HttpStatus.UNAUTHORIZED]: 'Unauthorized',
  [HttpStatus.FORBIDDEN]: 'Forbidden',
  [HttpStatus.NOT_FOUND]: 'Not Found',
  [HttpStatus.CONFLICT]: 'Conflict',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'Unprocessable Entity',
  [HttpStatus.TOO_MANY_REQUESTS]: 'Too Many Requests',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'Service Unavailable',
};

const HTTP_ERROR_CODES: Readonly<Record<number, string>> = {
  [HttpStatus.UNAUTHORIZED]: 'UNAUTHENTICATED',
  [HttpStatus.FORBIDDEN]: 'FORBIDDEN',
  [HttpStatus.NOT_FOUND]: 'RESOURCE_NOT_FOUND',
  [HttpStatus.CONFLICT]: 'CONFLICT',
  [HttpStatus.BAD_REQUEST]: 'VALIDATION_ERROR',
  [HttpStatus.UNPROCESSABLE_ENTITY]: 'VALIDATION_ERROR',
  [HttpStatus.TOO_MANY_REQUESTS]: 'TOO_MANY_REQUESTS',
  [HttpStatus.SERVICE_UNAVAILABLE]: 'AI_PROVIDER_TEMPORARILY_UNAVAILABLE',
};

function getHttpErrorPhrase(status: number): string {
  return HTTP_ERROR_PHRASES[status] ?? 'Internal Server Error';
}

function resolveErrorCode(
  status: number,
  rawError?: string,
  msgStr?: string,
  customCode?: string,
): string {
  if (customCode) {
    return customCode;
  }

  if (
    rawError &&
    ![
      'HTTP_ERROR',
      'Bad Request',
      'Unauthorized',
      'Forbidden',
      'Not Found',
      'Internal Server Error',
      'Conflict',
      'Service Unavailable',
    ].includes(rawError)
  ) {
    return rawError;
  }

  if (msgStr) {
    const lower = msgStr.toLowerCase();
    if (lower.includes('illustration') && lower.includes('credit'))
      return 'INSUFFICIENT_ILLUSTRATION_CREDITS';
    if (lower.includes('credit')) return 'INSUFFICIENT_CREDITS';
    if (lower.includes('subscription') || lower.includes('limit reached'))
      return 'SUBSCRIPTION_LIMIT_REACHED';
    if (lower.includes('feature')) return 'FEATURE_NOT_AVAILABLE';
  }

  return HTTP_ERROR_CODES[status] ?? 'INTERNAL_ERROR';
}

/**
 * Global exception filter.
 *
 * Catches every thrown exception (HTTP and unexpected) and serializes it
 * into the Najmah standard error envelope so clients always receive a
 * consistent response shape.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(HttpExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();

    const traceId = crypto.randomUUID();
    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    let message: string | string[] = 'Internal server error';
    let rawError = getHttpErrorPhrase(status);
    let customCode: string | undefined;

    if (exception instanceof HttpException) {
      const res = exception.getResponse();
      if (typeof res === 'string') {
        message = res;
      } else if (typeof res === 'object' && res !== null) {
        const obj = res as Record<string, unknown>;
        message = (obj.message as string | string[]) || exception.message;
        if (typeof obj.error === 'string') {
          rawError = obj.error;
        }
        if (typeof obj.code === 'string') {
          customCode = obj.code;
        }
      }
    } else if (exception instanceof Error) {
      // Log unexpected errors — never surface internal details to the client
      this.logger.error(
        `Unexpected error [${traceId}]: ${exception.message}`,
        exception.stack,
      );
    }

    const msgString = Array.isArray(message) ? message.join(', ') : message;
    const code = resolveErrorCode(status, rawError, msgString, customCode);

    const body: ErrorResponse = {
      success: false,
      statusCode: status,
      error: rawError,
      code,
      message,
      trace_id: traceId,
      requestId: traceId,
    };

    response.status(status).json(body);
  }
}

