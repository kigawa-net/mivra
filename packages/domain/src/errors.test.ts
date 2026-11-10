import { describe, it, expect } from 'vitest';
import {
  DomainError,
  NotFoundError,
  ValidationError,
  ForbiddenError,
  UnauthorizedError,
  RateLimitError,
} from './errors.js';

describe('Domain Errors', () => {
  describe('DomainError', () => {
    it('should have correct properties', () => {
      const error = new DomainError('TEST_ERROR', 'Test error message', 418, { key: 'value' });
      expect(error.message).toBe('Test error message');
      expect(error.code).toBe('TEST_ERROR');
      expect(error.statusCode).toBe(418);
      expect(error.details).toEqual({ key: 'value' });
    });
  });

  describe('NotFoundError', () => {
    it('should have correct properties', () => {
      const error = new NotFoundError('User', 'user-123');
      expect(error.message).toBe('User not found: user-123');
      expect(error.code).toBe('NOT_FOUND');
      expect(error.statusCode).toBe(404);
    });
  });

  describe('ValidationError', () => {
    it('should have correct properties', () => {
      const error = new ValidationError('email', 'Invalid email format');
      expect(error.message).toBe('Invalid email: Invalid email format');
      expect(error.code).toBe('VALIDATION_ERROR');
      expect(error.statusCode).toBe(400);
    });
  });

  describe('ForbiddenError', () => {
    it('should have correct properties', () => {
      const error = new ForbiddenError('You do not have permission to access this resource.');
      expect(error.message).toBe('You do not have permission to access this resource.');
      expect(error.code).toBe('FORBIDDEN');
      expect(error.statusCode).toBe(403);
    });
  });

  describe('UnauthorizedError', () => {
    it('should have correct properties', () => {
      const error = new UnauthorizedError('Invalid session token.');
      expect(error.message).toBe('Invalid session token.');
      expect(error.code).toBe('UNAUTHORIZED');
      expect(error.statusCode).toBe(401);
    });
  });

  describe('RateLimitError', () => {
    it('should have correct properties with optional metadata', () => {
      const error = new RateLimitError(10, 60);
      expect(error.message).toContain('Rate limit exceeded');
      expect(error.code).toBe('RATE_LIMIT');
      expect(error.statusCode).toBe(429);
      expect(error.details).toEqual({ remaining: 10, retryAfterSeconds: 60 });
    });
  });
});
