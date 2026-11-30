import { zValidator as baseZValidator } from "@hono/zod-validator";
import type {
  Context,
  Env,
  Input,
  MiddlewareHandler,
  TypedResponse,
  ValidationTargets,
} from "hono";
import type { InferInput } from "hono/validator";
import type { z } from "zod";

/** M8: unified zod-validation failure body. Every zod-validated route
 *  answers 400 with the global `{ error }` envelope —
 *  `{ error: "invalid_params", issues }` — instead of
 *  @hono/zod-validator's default `{ success: false, error }` body, so API
 *  clients parse one error shape everywhere. */
export interface InvalidParamsBody {
  error: "invalid_params";
  issues: unknown[];
}

type InvalidParamsResponse = Response & TypedResponse<InvalidParamsBody, 400, "json">;

/** zod-validator has no global hook config, so the shared hook lives here
 *  and the wrapper below injects it at every call site. */
function invalidParamsHook(
  result: { success: boolean; error?: { issues: unknown[] } },
  c: Context,
): Response | void {
  if (!result.success) {
    return c.json({ error: "invalid_params", issues: result.error?.issues ?? [] }, 400);
  }
}

// The generics mirror @hono/zod-validator's zValidatorFunction so
// `c.req.valid(target)` keeps its inferred type at every route; only the
// 400 response type changes (to the unified body above).
type ZodSchema = z.ZodType;
type HasUndefined<T> = undefined extends T ? true : false;
type DefaultInput<Target extends keyof ValidationTargets, In, Out> = {
  in: HasUndefined<In> extends true
    ? { [K in Target]?: [In] extends [ValidationTargets[K]] ? In : InferInput<In, K> }
    : { [K in Target]: [In] extends [ValidationTargets[K]] ? In : InferInput<In, K> };
  out: { [K in Target]: Out };
};

export function zValidator<
  T extends ZodSchema,
  Target extends keyof ValidationTargets,
  E extends Env,
  P extends string,
  In = z.input<T>,
  Out = z.output<T>,
  I extends Input = DefaultInput<Target, In, Out>,
  V extends I = I,
>(target: Target, schema: T): MiddlewareHandler<E, P, V, InvalidParamsResponse> {
  return baseZValidator(target, schema, invalidParamsHook) as unknown as MiddlewareHandler<
    E,
    P,
    V,
    InvalidParamsResponse
  >;
}
