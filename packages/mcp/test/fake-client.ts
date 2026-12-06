import { vi } from "vitest";
import type { ApiClient } from "../src/client.js";

/** A recorded resource method. */
export type MockFn = ReturnType<typeof vi.fn>;

export interface FakeClient {
  client: ApiClient;
  mocks: Record<string, Record<string, MockFn>>;
}

/**
 * Builds an {@link ApiClient} double whose resource methods are vi.fn stubs.
 * The low-level transport (`request`, `requestText`, `requestBytes`) is
 * deliberately absent: a handler that bypasses the resource methods fails
 * loudly instead of silently passing.
 */
export function fakeClient(shape: Record<string, readonly string[]>): FakeClient {
  const mocks: Record<string, Record<string, MockFn>> = {};
  for (const [resource, methods] of Object.entries(shape)) {
    const resourceMocks: Record<string, MockFn> = {};
    for (const method of methods) {
      resourceMocks[method] = vi.fn().mockResolvedValue({ ok: true });
    }
    mocks[resource] = resourceMocks;
  }
  return { client: mocks as unknown as ApiClient, mocks };
}

/** Total calls across every stubbed resource method. */
export function totalCalls(mocks: Record<string, Record<string, MockFn>>): number {
  return Object.values(mocks).reduce(
    (sum, resource) =>
      sum + Object.values(resource).reduce((count, fn) => count + fn.mock.calls.length, 0),
    0,
  );
}

/** One assertion row: invoke tool `name` and expect `resource.method(...params)`. */
export interface ResourceCase {
  name: string;
  args: Record<string, unknown>;
  resource: string;
  method: string;
  params: unknown[];
}
