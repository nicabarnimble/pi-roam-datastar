import {
  type Ctx, type Reference, type SignInId, type ThingId, type WorkspaceId,
  isChordError, withAbortSignal,
} from "@earendil-works/pi-roam/v1";
import { abortWhenLost, type HttpRequest } from "@earendil-works/pi-roam/v1/server";
import { SignIns } from "@earendil-works/pi-roam/v1/server/sign-in";
import { Counter } from "./contract.ts";

export type Target = { workspace: WorkspaceId; thing: ThingId };
type Ref = Reference<typeof Counter.contract>;

export function targetOf(request: HttpRequest): Target | undefined {
  const { workspace, thing } = request.params;
  // Concrete Roam IDs are UUIDs. Restrict to path-safe characters, then let admission resolve the target.
  const segment = /^[a-zA-Z0-9_-]{1,64}$/;
  return workspace && thing && segment.test(workspace) && segment.test(thing)
    ? { workspace: workspace as WorkspaceId, thing: thing as ThingId } : undefined;
}

export function signedIn(ctx: Ctx): SignInId | undefined {
  const who = ctx.principal;
  const signIn = who?.signIn;
  return who?.kind === "person" && typeof signIn === "string" && signIn.length > 0 ? signIn as SignInId : undefined;
}

export function denied(error: unknown): boolean {
  return isChordError(error) && error.code === "forbidden";
}

async function hold(ctx: Ctx, target: Target): Promise<Ref | undefined> {
  try {
    return await ctx.get(Counter.contract, target);
  } catch (error) {
    if (!denied(error)) throw error;
  }
}

export async function snapshot(ctx: Ctx, target: Target) {
  const ref = await hold(ctx, target);
  if (!ref) return;
  try {
    if (!ref.count) return;
    const watch = await ref.count.watch(ctx);
    try {
      if (ref.count) return { count: watch.value, canWrite: ref.increment !== undefined };
    } finally {
      await watch.stop();
    }
  } catch (error) {
    if (!denied(error)) throw error;
  } finally {
    ref.release();
  }
}

export async function increment(ctx: Ctx, target: Target): Promise<boolean> {
  const ref = await hold(ctx, target);
  if (!ref) return false;
  try {
    if (!ref.increment) return false;
    await ref.increment(ctx);
    return true;
  } catch (error) {
    if (!denied(error)) throw error;
    return false;
  } finally {
    ref.release();
  }
}

export async function navigationLink(ctx: Ctx, signIn: SignInId, path: string) {
  // A local trusted contract; the only sign-in passed is the HTTP principal's own.
  const ref = await ctx.get(SignIns, {});
  try {
    return await ref.urlToken({ signIn, path }, ctx);
  } finally {
    ref.release();
  }
}

export async function followCounter(
  ctx: Ctx,
  target: Target,
  controller: AbortController,
  publish: (count: number) => void,
  active: Set<object>,
): Promise<boolean> {
  const ref = await hold(ctx, target);
  if (!ref) return false;
  const { signal } = controller;
  const lifetime = withAbortSignal(signal, ctx);
  const disconnected = () => controller.abort();
  let transferred = false;
  try {
    if (!ref.count || ctx.abortSignal?.aborted) return false;
    ctx.abortSignal?.addEventListener("abort", disconnected, { once: true });
    abortWhenLost(ref, "count", controller, lifetime);
    const watch = await ref.count.watch(lifetime);
    active.add(watch);
    transferred = true;
    // Chord ends the watch on signal abort. Let its termination settle outside any Chord batch before releasing.
    void watch.closed.then(() => {
      active.delete(watch);
      controller.abort();
      ctx.abortSignal?.removeEventListener("abort", disconnected);
      ref.release();
    });
    if (signal.aborted || !ref.count) {
      controller.abort();
      return false;
    }
    publish(watch.value);
    watch.start(async (change) => {
      if (change.kind === "value" && ref.count !== undefined) publish(change.value);
      else controller.abort();
    });
    return true;
  } catch (error) {
    controller.abort();
    if (denied(error) || ctx.abortSignal?.aborted || !ref.count) return false;
    throw error;
  } finally {
    if (!transferred) {
      controller.abort();
      ctx.abortSignal?.removeEventListener("abort", disconnected);
      ref.release();
    }
  }
}
