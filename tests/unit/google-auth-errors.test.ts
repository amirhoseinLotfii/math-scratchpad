import { describe, expect, it } from 'vitest';
import { GoogleAuthError, googleAuthFailureMessage } from '../../src/sync/google-auth-errors';

const codes = [
  'prompt_unavailable',
  'popup_blocked',
  'user_cancelled',
  'account_mismatch',
  'session_rejected',
  'network_timeout',
  'network_error',
] as const;

describe('googleAuthFailureMessage', () => {
  it('returns a distinct Persian message for every failure code', () => {
    const messages = codes.map(code => googleAuthFailureMessage(code));
    for (const message of messages) {
      expect(message.length).toBeGreaterThan(10);
      expect(message).toMatch(/[\u0600-\u06FF]/);
    }
    expect(new Set(messages).size).toBe(codes.length);
  });

  it('appends the HTTP status to the session_rejected message when provided', () => {
    expect(googleAuthFailureMessage('session_rejected')).not.toMatch(/HTTP/);
    expect(googleAuthFailureMessage('session_rejected', 403)).toMatch(/\(HTTP 403\)/);
  });
});

describe('GoogleAuthError', () => {
  it('defaults its message from the failure code and keeps the code and status', () => {
    const error = new GoogleAuthError('account_mismatch', 401);
    expect(error.code).toBe('account_mismatch');
    expect(error.status).toBe(401);
    expect(error.name).toBe('GoogleAuthError');
    expect(error.message).toBe(googleAuthFailureMessage('account_mismatch'));
    expect(error).toBeInstanceOf(Error);
  });

  it('prefers an explicit message over the generated one', () => {
    const error = new GoogleAuthError('network_error', undefined, 'custom detail');
    expect(error.message).toBe('custom detail');
  });

  it('omits the status when none was given', () => {
    const error = new GoogleAuthError('user_cancelled');
    expect(error.status).toBeUndefined();
  });
});
