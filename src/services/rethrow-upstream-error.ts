/**
 * @fileoverview HTTP failure mapping shared by MusicBrainz, ListenBrainz, and the Cover Art Archive.
 * @module services/rethrow-upstream-error
 */
import {
  JsonRpcErrorCode,
  McpError,
  serviceUnavailable,
  validationError,
} from '@cyanheads/mcp-ts-core/errors';

/** Map after withRetry so an unusable upstream URL never starts another redirect chain. */
export function rethrowUpstreamError(error: unknown): never {
  if (!(error instanceof McpError)) throw error;
  if (error.code === JsonRpcErrorCode.InvalidParams) {
    throw validationError(error.message, error.data, { cause: error });
  }
  const reason = error.data?.reason;
  if (
    error.code === JsonRpcErrorCode.ValidationError &&
    (reason === 'too_many_redirects' || reason === 'invalid_url')
  ) {
    throw serviceUnavailable(
      reason === 'too_many_redirects'
        ? 'The upstream service exceeded the redirect limit.'
        : 'The upstream service URL or redirect target is invalid.',
      {
        reason,
        retryable: false,
        recovery: { hint: 'Ask the server operator to check the upstream URL and redirects.' },
      },
      { cause: error },
    );
  }
  throw error;
}
