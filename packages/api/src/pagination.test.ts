import { describe, it, expect } from 'vitest';
import { encodeCursor, decodeCursor, paginateResults } from './pagination.js';

describe('Pagination Utilities', () => {
  describe('encodeCursor', () => {
    it('should encode a cursor from timestamp and ID', () => {
      const cursor = encodeCursor('2024-01-01T00:00:00.000Z', 'item-123');
      expect(cursor).toBeDefined();
      expect(typeof cursor).toBe('string');
    });
  });

  describe('decodeCursor', () => {
    it('should decode a valid cursor', () => {
      const original: { createdAt: string; id: string } = { createdAt: '2024-01-01T00:00:00.000Z', id: 'item-123' };
      const encoded = encodeCursor(original.createdAt, original.id);
      const decoded = decodeCursor(encoded);
      
      expect(decoded?.createdAt).toBe(original.createdAt);
      expect(decoded?.id).toBe(original.id);
    });

    it('should return null for invalid cursor', () => {
      expect(decodeCursor(null)).toBeNull();
      expect(decodeCursor('')).toBeNull();
      expect(decodeCursor('invalid')).toBeNull();
    });
  });

  describe('paginateResults', () => {
    it('should paginate results with correct hasMore flag', () => {
      const items = Array.from({ length: 10 }, (_, i) => ({
        id: `item-${i}`,
        created_at: `2024-01-01T00:${i.toString().padStart(2, '0')}:00.000Z`,
      }));
      
      const paginated = paginateResults(items, 5);
      
      expect(paginated.items).toHaveLength(5);
      expect(paginated.hasMore).toBe(true);
      expect(paginated.nextCursor).toBeDefined();
    });

    it('should return hasMore as false when no more items', () => {
      const items = Array.from({ length: 3 }, (_, i) => ({
        id: `item-${i}`,
        created_at: `2024-01-01T00:${i.toString().padStart(2, '0')}:00.000Z`,
      }));
      
      const paginated = paginateResults(items, 5);
      
      expect(paginated.items).toHaveLength(3);
      expect(paginated.hasMore).toBe(false);
      expect(paginated.nextCursor).toBeNull();
    });
  });
});
