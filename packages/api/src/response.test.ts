import { describe, it, expect } from 'vitest';
import {
  jsonResponse,
  successResponse,
  noContentResponse,
  corsHeaders,
} from './response.js';

describe('API Response Utilities', () => {
  describe('jsonResponse', () => {
    it('should return JSON response with correct headers', async () => {
      const data = { message: 'Hello, World!' };
      const response = jsonResponse(data);
      
      expect(response.status).toBe(200);
      expect(response.headers.get('Content-Type')).toContain('application/json');
      expect(response.headers.get('Content-Type')).toContain('charset=utf-8');
      expect(await response.text()).toBe(JSON.stringify(data));
    });

    it('should accept custom status code', async () => {
      const data = { success: true };
      const response = jsonResponse(data, 201);
      expect(response.status).toBe(201);
    });

    it('should accept custom headers', async () => {
      const data = { message: 'test' };
      const response = jsonResponse(data, 200, { 'X-Custom-Header': 'custom-value' });
      expect(response.headers.get('X-Custom-Header')).toBe('custom-value');
    });
  });

  describe('successResponse', () => {
    it('should wrap data in success envelope', async () => {
      const data = { items: [1, 2, 3] };
      const response = successResponse(data);
      expect(response.status).toBe(200);
      const json = JSON.parse(await response.text());
      expect(json.success).toBe(true);
      expect(json.data).toEqual(data);
    });
  });

  describe('noContentResponse', () => {
    it('should return 204 No Content', () => {
      const response = noContentResponse();
      expect(response.status).toBe(204);
      expect(response.body).toBe(null);
    });
  });

  describe('corsHeaders', () => {
    it('should return correct CORS headers', () => {
      const headers = corsHeaders('*');
      expect(headers['Access-Control-Allow-Origin']).toBe('*');
      expect(headers['Access-Control-Allow-Methods']).toBe('GET, POST, PUT, PATCH, DELETE, OPTIONS');
      expect(headers['Access-Control-Allow-Headers']).toBe('Content-Type, Authorization, X-Requested-With');
      expect(headers['Access-Control-Allow-Credentials']).toBe('true');
      expect(headers['Access-Control-Max-Age']).toBe('86400');
    });

    it('should accept custom origin', () => {
      const headers = corsHeaders('https://example.com');
      expect(headers['Access-Control-Allow-Origin']).toBe('https://example.com');
    });
  });
});
