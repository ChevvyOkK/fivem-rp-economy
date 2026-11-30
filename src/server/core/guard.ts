import { RateLimiter, type RateLimit } from './rate-limit';
import { checkArgs, type Checks } from './validation';

const limiters: RateLimiter[] = [];

function limiterFor(rule: RateLimit): RateLimiter {
  const limiter = new RateLimiter(rule);
  limiters.push(limiter);
  return limiter;
}

export function describePlayer(src: number): string {
  return `${GetPlayerName(String(src))} [${src}]`;
}

// Our own client never sends these, so whoever did is running a modified client.
// Raw argument values are never logged: they can contain anything.
export function reportSuspicious(src: number, what: string, reason: string): void {
  console.warn(`[economy] suspicious ${what} from ${describePlayer(src)}: ${reason}`);
}

/**
 * The only way this resource listens to client events: rate limit per player, then exact argument
 * validation, then the handler with the real sender. `source` is set by FXServer, not by the client.
 */
export function onNetGuarded<T extends unknown[]>(
  event: string,
  options: { args: Checks<T>; rateLimit: RateLimit },
  handler: (src: number, ...args: T) => Promise<void> | void,
): void {
  const limiter = limiterFor(options.rateLimit);
  onNet(event, async (...args: unknown[]) => {
    const src = source;
    if (!limiter.tryConsume(src)) return reportSuspicious(src, event, 'rate limit');
    if (!checkArgs(args, options.args))
      return reportSuspicious(src, event, `invalid arguments (${args.map((a) => typeof a).join(', ')})`);
    try {
      await handler(src, ...args);
    } catch (err) {
      console.error(`[economy] ${event} from ${describePlayer(src)} failed`, err);
    }
  });
}

/** Chat commands are client input too: same rate limit, and the console (source 0) is refused. */
export function registerPlayerCommand(
  name: string,
  rateLimit: RateLimit,
  handler: (src: number, args: string[]) => Promise<void> | void,
): void {
  const limiter = limiterFor(rateLimit);
  RegisterCommand(
    name,
    async (src: number, args: string[]) => {
      if (src === 0 || !limiter.tryConsume(src)) return;
      try {
        await handler(src, args);
      } catch (err) {
        console.error(`[economy] /${name} from ${describePlayer(src)} failed`, err);
      }
    },
    false,
  );
}

on('playerDropped', () => {
  for (const limiter of limiters) limiter.forget(source);
});
