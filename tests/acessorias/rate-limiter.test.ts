import { afterEach, describe, expect, it, vi } from 'vitest';
import { SlidingWindowRateLimiter } from '#src/acessorias/rate-limiter.js';
import { fakeClock } from './fakes.js';

describe('SlidingWindowRateLimiter (90 req/min, janela deslizante)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('90 requisições passam sem espera; a 91ª espera a janela liberar', async () => {
    const clock = fakeClock(0);
    const limiter = new SlidingWindowRateLimiter({ now: clock.now, sleep: clock.sleep });
    for (let i = 0; i < 90; i++) await limiter.acquire();
    expect(clock.sleeps).toEqual([]);
    expect(limiter.inWindow).toBe(90);

    await limiter.acquire();
    expect(clock.sleeps).toEqual([60_000]);
    expect(clock.now()).toBe(60_000);
  });

  it('a janela é deslizante: espera só até a requisição mais antiga sair', async () => {
    const clock = fakeClock(0);
    const limiter = new SlidingWindowRateLimiter({ now: clock.now, sleep: clock.sleep });
    for (let i = 0; i < 90; i++) {
      await limiter.acquire();
      clock.advance(100); // 90 requisições espalhadas em 9 s
    }
    expect(clock.now()).toBe(9_000);
    await limiter.acquire(); // a mais antiga (t=0) sai em t=60000
    expect(clock.sleeps).toEqual([51_000]);
    await limiter.acquire(); // a seguinte (t=100) sai em t=60100
    expect(clock.sleeps).toEqual([51_000, 100]);
  });

  it('chamadas concorrentes são serializadas e respeitam o limite', async () => {
    const clock = fakeClock(0);
    const limiter = new SlidingWindowRateLimiter({ limit: 3, windowMs: 1_000, now: clock.now, sleep: clock.sleep });
    const instantes: number[] = [];
    await Promise.all(
      Array.from({ length: 7 }, () => limiter.acquire().then(() => instantes.push(clock.now()))),
    );
    expect(instantes).toEqual([0, 0, 0, 1_000, 1_000, 1_000, 2_000]);
  });

  it('um sleep que falha não trava a fila', async () => {
    let t = 0;
    let falhar = true;
    const limiter = new SlidingWindowRateLimiter({
      limit: 1,
      windowMs: 1_000,
      now: () => t,
      sleep: (ms) => {
        if (falhar) {
          falhar = false;
          return Promise.reject(new Error('sleep falhou'));
        }
        t += ms;
        return Promise.resolve();
      },
    });
    await limiter.acquire();
    await expect(limiter.acquire()).rejects.toThrow('sleep falhou');
    await expect(limiter.acquire()).resolves.toBeUndefined();
  });

  it('funciona com relógio e timers padrão sob fake timers do vitest', async () => {
    vi.useFakeTimers({ now: 0 });
    const limiter = new SlidingWindowRateLimiter({ limit: 2, windowMs: 60_000 });
    await limiter.acquire();
    await limiter.acquire();
    let liberou = false;
    const terceira = limiter.acquire().then(() => {
      liberou = true;
    });
    await vi.advanceTimersByTimeAsync(59_999);
    expect(liberou).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await terceira;
    expect(liberou).toBe(true);
  });

  it.each([
    [{ limit: 0 }],
    [{ limit: 1.5 }],
    [{ windowMs: 0 }],
    [{ windowMs: Number.NaN }],
  ])('rejeita configuração inválida %j', (opcoes) => {
    expect(() => new SlidingWindowRateLimiter(opcoes)).toThrow(RangeError);
  });
});
