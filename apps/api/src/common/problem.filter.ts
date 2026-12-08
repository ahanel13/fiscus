// SPDX-License-Identifier: AGPL-3.0-or-later
import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  Logger,
} from '@nestjs/common';
import { describeError } from '@fiscus/env';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { violatedConstraint } from './db-errors.js';
import { Problem } from './problem.js';

const CODES: Record<number, [code: string, title: string]> = {
  400: ['bad_request', 'The request is malformed'],
  401: ['unauthenticated', 'Sign in to continue'],
  403: ['forbidden', 'You are not allowed to do this'],
  404: ['not_found', 'Not found'],
  405: ['method_not_allowed', 'Method not allowed'],
  413: ['payload_too_large', 'The request body is too large'],
  415: ['unsupported_media_type', 'Send JSON (Content-Type: application/json)'],
  429: ['rate_limited', 'Too many requests'],
};

/** Renders every error as application/problem+json (API conventions §4). */
@Catch()
export class ProblemFilter implements ExceptionFilter {
  private readonly logger = new Logger('ProblemFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const req = host.switchToHttp().getRequest<FastifyRequest>();
    const reply = host.switchToHttp().getResponse<FastifyReply>();

    let status = 500;
    let code = 'internal_error';
    let title = 'Something went wrong';
    let detail: string | undefined;
    let errors: Problem['errors'];
    let headers: Record<string, string> = {};
    let extensions: Record<string, unknown> = {};

    if (exception instanceof Problem) {
      ({ code, title, detail, errors, headers, extensions } = exception);
      status = exception.getStatus();
    } else if (violatedConstraint(exception) === 'history_copy_read_only') {
      // The database refuses any change to a copy a departure took (#257, D38), whichever path
      // tried it.
      status = 409;
      code = 'history_copy_read_only';
      title = 'This is a read-only copy';
      detail =
        'It’s what you could see in a household you left, as it was that day. Nobody can change it.';
    } else if (violatedConstraint(exception) === 'departure_protection') {
      // The database refuses changes to shared history a departure protection froze (#258), on
      // every path.
      status = 409;
      code = 'departure_protection';
      title = 'Shared history is protected';
      detail =
        'Departure protection is on: shared history before its day can’t be deleted or changed, and co-owners can’t be removed, until it ends.';
    } else if (exception instanceof HttpException || hasStatusCode(exception)) {
      status = exception instanceof HttpException ? exception.getStatus() : exception.statusCode;
      [code, title] = CODES[status] ?? (status < 500 ? ['bad_request', title] : [code, title]);
    }
    // Only the route's pattern and the error's class, code, and frames: never the URL (search
    // terms), the body, or the error's message, which can hold a failed query's values (#308).
    if (status >= 500) {
      const route = req.routeOptions?.url ?? 'unknown route';
      this.logger.error(`${req.method} ${route} (${req.id}): ${describeError(exception)}`);
    }

    void reply
      .status(status)
      .headers(headers)
      .type('application/problem+json')
      .send({
        type: `/problems/${code}`,
        title,
        status,
        code,
        ...(detail ? { detail } : {}),
        instance: req.id,
        ...(errors ? { errors } : {}),
        ...extensions,
      });
  }
}

function hasStatusCode(e: unknown): e is { statusCode: number } {
  return (
    typeof e === 'object' &&
    e !== null &&
    typeof (e as { statusCode?: unknown }).statusCode === 'number'
  );
}
