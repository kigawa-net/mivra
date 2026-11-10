import { describe, it, expect } from 'vitest';
import { formatErrorResponse } from './errors.js';
import { NotFoundError, ValidationError, ForbiddenError, UnauthorizedError, RateLimitError } from '@mivra/domain';

describe('API Error Formatting', () => {
  describe('formatErrorResponse', () => {
    it('should format NotFoundError correctly', async () => {
      const error = new NotFoundError('User', 'user-123');
      const response = formatErrorResponse(error);
      
      expect(response.status).toBe(404);
      const json = JSON.parse(await response.text());
      expect(json.success).toBe(false);
      expect(json.error.code).toBe('NOT_FOUND');
      expect(json.error.message).toBe('User not found: user-123');
    });

    it('should format regular Error as INTERNAL_SERVER_ERROR', async () => {
      const error = new Error('Something went wrong');
      const response = formatErrorResponse(error);
      
      expect(response.status).toBe(500);
      const json = JSON.parse(await response.text());
      expect(json.success).toBe(false);
      expect(json.error.code).toBe('INTERNAL_SERVER_ERROR');
    });

    it('should format unknown errors', async () => {
      const error = { foo: 'bar' } as unknown;
      const response = formatErrorResponse(error);
      
      expect(response.status).toBe(500);
      const json = JSON.parse(await response.text());
      expect(json.success).toBe(false);
      expect(json.error.code).toBe('UNKNOWN_ERROR');
    });

    it('should format ValidationError correctly', async () => {
      const error = new ValidationError('email', 'Invalid email format');
      const response = formatErrorResponse(error);
      
      expect(response.status).toBe(400);
      const json = JSON.parse(await response.text());
      expect(json.error.code).toBe('VALIDATION_ERROR');
    });

    it('should format ForbiddenError correctly', async () => {
      const error = new ForbiddenError('You do not have permission.');
      const response = formatErrorResponse(error);
      
      expect(response.status).toBe(403);
      const json = JSON.parse(await response.text());
      expect(json.error.code).toBe('FORBIDDEN');
    });

    it('should format UnauthorizedError correctly', async () => {
      const error = new UnauthorizedError('Invalid session token.');
      const response = formatErrorResponse(error);
      
      expect(response.status).toBe(401);
      const json = JSON.parse(await response.text());
      expect(json.error.code).toBe('UNAUTHORIZED');
    });

    it('should format RateLimitError correctly', async () => {
      const error = new RateLimitError(10, 60);
      const response = formatErrorResponse(error);
      
      expect(response.status).toBe(429);
      const json = JSON.parse(await response.text());
      expect(json.error.code).toBe('RATE_LIMIT');
      expect(json.error.details).toEqual({ remaining: 10, retryAfterSeconds: 60 });
    });
  });
});
