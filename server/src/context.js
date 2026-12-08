// Per-request / per-job user context. Every request and background job runs inside `runAs(user, keys, fn)`,
// so services can read the CURRENT customer's API keys without passing them through every function.
import { AsyncLocalStorage } from 'node:async_hooks';

const als = new AsyncLocalStorage();

export const runAs = (store, fn) => als.run(store, fn);
export const ctx = () => als.getStore() || null;
export const currentUserId = () => {
  const s = als.getStore();
  if (!s?.userId) throw new Error('No user context');
  return s.userId;
};
/** The current customer's decrypted keys + preferences ({} outside a user context). */
export const userKeys = () => als.getStore()?.keys || {};
