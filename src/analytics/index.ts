/**
 * Analytics: read-only views computed from chain state.
 *
 * This is where position, pool and performance analytics live. Everything
 * here takes a snapshot (or decoded events) and returns plain data; nothing
 * builds a transaction. See CONTRIBUTING.md for how to add one.
 */
export * from './position.js';
