import { randomUUID } from 'expo-crypto';

import { problemSlug } from './api';

/**
 * One `Idempotency-Key` per request a screen makes, kept until the API has answered it (ADR-014).
 * Pressing again after a lost answer sends the same key with the same body, so the API replays
 * what it did instead of booking, paying or refunding twice; a changed body gets a new key.
 */
export class IdempotencyKeys {
  private readonly held = new Map<string, { body: string; key: string }>();

  /** The key for `body` in `slot` (one kind of request, such as "book" or "pay"). */
  for(slot: string, body: string): string {
    const current = this.held.get(slot);
    if (current?.body === body) return current.key;
    const key = randomUUID();
    this.held.set(slot, { body, key });
    return key;
  }

  /**
   * Notes an answer. The key is dropped once the outcome is known, so the next press is a new
   * request; it is kept while the outcome is not (a server error, or the first press still runs).
   */
  answered(slot: string, status: number, error?: unknown): void {
    if (status >= 500 || problemSlug(error) === 'idempotency-request-in-progress') return;
    this.held.delete(slot);
  }
}
