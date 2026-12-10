/** Per-page cache of answer lists (they can be large; fetch each category once, refresh on change). */
import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAnswerList } from './adminClient.ts';
import type { AnswerList } from './types.ts';

export interface ListCache {
  get(categoryId: string, puzzleId?: string | null): Promise<AnswerList>;
  invalidate(categoryId: string): void;
}

export function createListCache(client: SupabaseClient, fetcher = fetchAnswerList): ListCache {
  const cache = new Map<string, Promise<AnswerList>>();
  return {
    get(categoryId, puzzleId) {
      let p = cache.get(categoryId);
      if (!p) {
        p = fetcher(client, categoryId, puzzleId);
        cache.set(categoryId, p);
        p.catch(() => cache.delete(categoryId)); // don't cache failures
      }
      return p;
    },
    invalidate(categoryId) {
      cache.delete(categoryId);
    },
  };
}
