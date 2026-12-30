/**
 * @fileoverview Fake-timer tests for the MusicBrainz outbound pacer and
 * service lifecycle: FIFO serialization, start-to-start spacing, immediate
 * abort removal without burning slots, timer/listener cleanup, disposal via
 * `shutdownMusicBrainzService()`, and end-to-end `withRetry` + `/url` deadline
 * interaction.
 * @module tests/services/rate-limiter.test
 */

import { JsonRpcErrorCode } from '@cyanheads/mcp-ts-core/errors';
import { createFetchMock, createMockContext } from '@cyanheads/mcp-ts-core/testing';
import type { Pacer } from '@cyanheads/mcp-ts-core/utils';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetServerConfig } from '@/config/server-config.js';
import {
  createMusicBrainzPacer,
  getMusicBrainzService,
  initMusicBrainzService,
  resetMusicBrainzService,
  shutdownMusicBrainzService,
} from '@/services/musicbrainz/musicbrainz-service.js';

describe('createMusicBrainzPacer', () => {
  const pacers: Pacer[] = [];

  function makePacer(rateLimitRps: number): Pacer {
    const pacer = createMusicBrainzPacer(rateLimitRps);
    pacers.push(pacer);
    return pacer;
  }

  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    for (const pacer of pacers.splice(0, pacers.length)) pacer.dispose();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('runs a task and returns its result without leaving pending timers', async () => {
    const pacer = makePacer(1);
    const result = await pacer.run(async () => 42);
    expect(result).toBe(42);
    expect(pacer.cooldown).toEqual({ consecutive: 0, remainingMs: 0 });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('serializes concurrent tasks in FIFO order with start-to-start spacing', async () => {
    const pacer = makePacer(1); // 1000ms start-to-start gap
    const t0 = Date.now();
    const starts: Array<{ id: number; at: number }> = [];
    const gate1 = Promise.withResolvers<void>();

    const p1 = pacer.run(async () => {
      starts.push({ id: 1, at: Date.now() - t0 });
      await gate1.promise;
      return 1;
    });
    const p2 = pacer.run(async () => {
      starts.push({ id: 2, at: Date.now() - t0 });
      return 2;
    });
    const p3 = pacer.run(async () => {
      starts.push({ id: 3, at: Date.now() - t0 });
      return 3;
    });

    // Task 1 starts at t=0 and runs for 200ms.
    expect(starts).toEqual([{ id: 1, at: 0 }]);
    await vi.advanceTimersByTimeAsync(200);
    gate1.resolve();
    await expect(p1).resolves.toBe(1);

    // Task 2 must wait until t=1000ms (start-to-start, not t=1200ms finish-to-start).
    await vi.advanceTimersByTimeAsync(799);
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p2).resolves.toBe(2);
    expect(starts).toEqual([
      { id: 1, at: 0 },
      { id: 2, at: 1000 },
    ]);

    // Task 3 starts at t=2000ms.
    await vi.advanceTimersByTimeAsync(1000);
    await expect(p3).resolves.toBe(3);
    expect(starts).toEqual([
      { id: 1, at: 0 },
      { id: 2, at: 1000 },
      { id: 3, at: 2000 },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps maxConcurrent=1 when a slow task outlasts minStartGapMs', async () => {
    const pacer = makePacer(1);
    const t0 = Date.now();
    const starts: number[] = [];
    const gate1 = Promise.withResolvers<void>();

    const p1 = pacer.run(async () => {
      starts.push(Date.now() - t0);
      await gate1.promise;
    });
    const p2 = pacer.run(async () => {
      starts.push(Date.now() - t0);
    });

    await vi.advanceTimersByTimeAsync(1500);
    expect(starts).toEqual([0]);

    gate1.resolve();
    await Promise.all([p1, p2]);
    expect(starts).toEqual([0, 1500]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects a queued task immediately on abort without burning a slot', async () => {
    const pacer = makePacer(1);
    const t0 = Date.now();
    const starts: Array<{ id: number; at: number }> = [];
    const gate1 = Promise.withResolvers<void>();
    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, 'addEventListener');
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

    let task2Invoked = false;
    let task2Rejected = false;

    const p1 = pacer.run(async () => {
      starts.push({ id: 1, at: Date.now() - t0 });
      await gate1.promise;
      return 'first';
    });
    const p2 = pacer
      .run(
        async () => {
          task2Invoked = true;
          return 'second';
        },
        { signal: controller.signal },
      )
      .catch((err: unknown) => {
        task2Rejected = true;
        return err;
      });
    const p3 = pacer.run(async () => {
      starts.push({ id: 3, at: Date.now() - t0 });
      return 'third';
    });

    const reason = new Error('cancelled in queue');
    controller.abort(reason);
    await vi.advanceTimersByTimeAsync(0);

    expect(task2Rejected).toBe(true);
    expect(task2Invoked).toBe(false);
    await expect(p2).resolves.toBe(reason);
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledTimes(1);

    gate1.resolve();
    await expect(p1).resolves.toBe('first');

    // Task 3 takes the t=1000ms slot, not t=2000ms.
    await vi.advanceTimersByTimeAsync(999);
    expect(starts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    await expect(p3).resolves.toBe('third');
    expect(starts).toEqual([
      { id: 1, at: 0 },
      { id: 3, at: 1000 },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects an already-aborted signal immediately without enqueueing or burning a slot', async () => {
    const pacer = makePacer(1);
    const t0 = Date.now();
    const starts: number[] = [];
    const reason = new Error('already aborted');
    const signal = AbortSignal.abort(reason);
    const addSpy = vi.spyOn(signal, 'addEventListener');
    let invoked = false;

    await expect(
      pacer.run(
        async () => {
          invoked = true;
          return 'never';
        },
        { signal },
      ),
    ).rejects.toBe(reason);

    expect(invoked).toBe(false);
    expect(addSpy).not.toHaveBeenCalled();

    // First real task starts immediately at t=0 — no slot was consumed.
    await pacer.run(async () => {
      starts.push(Date.now() - t0);
    });
    expect(starts).toEqual([0]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('rejects multiple consecutive cancelled waiters immediately while preserving FIFO order for live waiters', async () => {
    const pacer = makePacer(1);
    const t0 = Date.now();
    const starts: Array<{ id: number; at: number }> = [];
    const gate1 = Promise.withResolvers<void>();
    const c2 = new AbortController();
    const c3 = new AbortController();
    const c4 = new AbortController();
    const live5 = new AbortController();
    const live5Add = vi.spyOn(live5.signal, 'addEventListener');
    const live5Remove = vi.spyOn(live5.signal, 'removeEventListener');

    const p1 = pacer.run(async () => {
      starts.push({ id: 1, at: Date.now() - t0 });
      await gate1.promise;
    });
    const p2 = pacer.run(async () => starts.push({ id: 2, at: Date.now() - t0 }), {
      signal: c2.signal,
    });
    const p3 = pacer.run(async () => starts.push({ id: 3, at: Date.now() - t0 }), {
      signal: c3.signal,
    });
    const p4 = pacer.run(async () => starts.push({ id: 4, at: Date.now() - t0 }), {
      signal: c4.signal,
    });
    const p5 = pacer.run(async () => starts.push({ id: 5, at: Date.now() - t0 }), {
      signal: live5.signal,
    });
    const p6 = pacer.run(async () => starts.push({ id: 6, at: Date.now() - t0 }));

    c2.abort(new Error('cancel-2'));
    c3.abort(new Error('cancel-3'));
    c4.abort(new Error('cancel-4'));

    await expect(p2).rejects.toThrow('cancel-2');
    await expect(p3).rejects.toThrow('cancel-3');
    await expect(p4).rejects.toThrow('cancel-4');

    gate1.resolve();
    await p1;

    await vi.advanceTimersByTimeAsync(1000);
    await p5;
    // Dispatched waiter removes its abort listener 1-to-1.
    expect(live5Add).toHaveBeenCalledTimes(1);
    expect(live5Remove).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(1000);
    await p6;

    expect(starts).toEqual([
      { id: 1, at: 0 },
      { id: 5, at: 1000 },
      { id: 6, at: 2000 },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('still enforces minStartGapMs after an in-flight task cancels', async () => {
    const pacer = makePacer(1);
    const t0 = Date.now();
    const starts: Array<{ id: number; at: number }> = [];
    const c1 = new AbortController();

    const p1 = pacer.run(
      (signal) =>
        new Promise<void>((_resolve, reject) => {
          starts.push({ id: 1, at: Date.now() - t0 });
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        }),
      { signal: c1.signal },
    );
    const p2 = pacer.run(async () => {
      starts.push({ id: 2, at: Date.now() - t0 });
    });

    await vi.advanceTimersByTimeAsync(150);
    c1.abort(new Error('in-flight cancel'));
    await expect(p1).rejects.toThrow('in-flight cancel');

    // Task 2 must still wait until t=1000ms (850ms remaining).
    await vi.advanceTimersByTimeAsync(849);
    expect(starts).toEqual([{ id: 1, at: 0 }]);

    await vi.advanceTimersByTimeAsync(1);
    await p2;
    expect(starts).toEqual([
      { id: 1, at: 0 },
      { id: 2, at: 1000 },
    ]);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([0, -1])('runs FIFO serialized without stalling when rateLimitRps is %i', async (rps) => {
    const pacer = makePacer(rps);
    const order: string[] = [];
    const gate1 = Promise.withResolvers<void>();
    const gate2 = Promise.withResolvers<void>();

    const p1 = pacer.run(async () => {
      order.push('start-1');
      await gate1.promise;
      order.push('end-1');
    });
    const p2 = pacer.run(async () => {
      order.push('start-2');
      await gate2.promise;
      order.push('end-2');
    });
    const p3 = pacer.run(async () => {
      order.push('start-3');
    });

    expect(order).toEqual(['start-1']);
    gate1.resolve();
    await p1;
    expect(order).toEqual(['start-1', 'end-1', 'start-2']);

    gate2.resolve();
    await Promise.all([p2, p3]);
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2', 'start-3']);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('clears dispatch timers, detaches abort listeners, and rejects queued waiters on dispose()', async () => {
    const pacer = makePacer(1);
    const controller = new AbortController();
    const addSpy = vi.spyOn(controller.signal, 'addEventListener');
    const removeSpy = vi.spyOn(controller.signal, 'removeEventListener');

    // First task completes immediately so the second arms a 1000ms dispatch timer.
    await pacer.run(async () => 'first');
    const queued = pacer.run(async () => 'second', { signal: controller.signal });
    expect(vi.getTimerCount()).toBe(1);

    pacer.dispose();

    await expect(queued).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(vi.getTimerCount()).toBe(0);
    expect(addSpy).toHaveBeenCalledTimes(1);
    expect(removeSpy).toHaveBeenCalledTimes(1);
  });
});

describe('MusicBrainzService pacing and teardown', () => {
  let http: ReturnType<typeof createFetchMock> | undefined;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubEnv('MUSICBRAINZ_BASE_URL', 'https://mb.test/ws/2');
    vi.stubEnv('MUSICBRAINZ_RATE_LIMIT_RPS', '1');
    vi.stubEnv('MUSICBRAINZ_CACHE_TTL', '0');
    vi.stubEnv('MUSICBRAINZ_MAX_RETRIES', '2');
    resetServerConfig();
    initMusicBrainzService('0.0.0-test');
  });

  afterEach(() => {
    http?.restore();
    http = undefined;
    resetMusicBrainzService();
    resetServerConfig();
    vi.unstubAllEnvs();
    expect(vi.getTimerCount()).toBe(0);
    vi.useRealTimers();
  });

  it('exits promptly on caller abort while queued without retrying or burning a slot', async () => {
    const service = getMusicBrainzService();
    const startedAt: Record<string, number> = {};
    const t0 = Date.now();
    const gate1 = Promise.withResolvers<void>();

    http = createFetchMock([
      {
        match: (request) => request.url.includes('/artist/'),
        respond: async (request) => {
          const mbid = new URL(request.url).pathname.split('/').pop()!;
          startedAt[mbid] = Date.now() - t0;
          if (mbid === '11111111-1111-4111-8111-111111111111') await gate1.promise;
          return Response.json({ id: mbid, name: mbid });
        },
      },
    ]);
    http.install();

    const ctx = createMockContext({ tenantId: 't' });
    const cancel2 = new AbortController();
    let secondSettled = false;

    const p1 = service.lookup('artist', '11111111-1111-4111-8111-111111111111', { inc: [] }, ctx);
    const p2 = service
      .lookup('artist', '22222222-2222-4222-8222-222222222222', { inc: [] }, ctx, {
        signal: cancel2.signal,
      })
      .catch((err: unknown) => {
        secondSettled = true;
        return err;
      });
    const p3 = service.lookup('artist', '33333333-3333-4333-8333-333333333333', { inc: [] }, ctx);

    await vi.advanceTimersByTimeAsync(0);
    expect(startedAt['11111111-1111-4111-8111-111111111111']).toBe(0);

    // Aborting while queued must reject immediately without invoking fetch or retrying.
    const abortReason = new Error('caller cancelled');
    cancel2.abort(abortReason);
    await vi.advanceTimersByTimeAsync(0);
    expect(secondSettled).toBe(true);
    await expect(p2).resolves.toBe(abortReason);

    // Complete p1 at t=200ms; p3 dispatches at t=1000ms (start-to-start, no burned slot).
    await vi.advanceTimersByTimeAsync(200);
    gate1.resolve();
    await expect(p1).resolves.toMatchObject({ id: '11111111-1111-4111-8111-111111111111' });

    await vi.advanceTimersByTimeAsync(799);
    expect(startedAt['33333333-3333-4333-8333-333333333333']).toBeUndefined();

    await vi.advanceTimersByTimeAsync(1);
    await expect(p3).resolves.toMatchObject({ id: '33333333-3333-4333-8333-333333333333' });
    expect(startedAt['33333333-3333-4333-8333-333333333333']).toBe(1000);
    expect(startedAt['22222222-2222-4222-8222-222222222222']).toBeUndefined();
    expect(http.calls).toHaveLength(2);
  });

  it('expires a queued /url lookup at its 50s deadlineMs without retrying or burning a slot', async () => {
    vi.stubEnv('MUSICBRAINZ_TIMEOUT_MS', '60000');
    resetServerConfig();
    initMusicBrainzService('0.0.0-test');
    const service = getMusicBrainzService();
    const t0 = Date.now();
    const starts: Array<{ path: string; at: number }> = [];
    const blockerGate = Promise.withResolvers<void>();

    http = createFetchMock([
      {
        match: () => true,
        respond: async (request) => {
          const path = new URL(request.url).pathname;
          starts.push({ path, at: Date.now() - t0 });
          if (path.includes('/artist/11111111')) await blockerGate.promise;
          return Response.json({ id: '33333333-3333-4333-8333-333333333333', relations: [] });
        },
      },
    ]);
    http.install();

    const ctx = createMockContext({ tenantId: 't' });
    // Blocker holds the single-flight slot for 55s while /url has a 50s deadline.
    const blocker = service.lookup(
      'artist',
      '11111111-1111-4111-8111-111111111111',
      { inc: [] },
      ctx,
      { maxRetries: 0 },
    );
    const urlLookup = service.resolveUrl('https://www.wikidata.org/wiki/Q44190', ctx).then(
      () => ({ ok: true as const }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    const tail = service.lookup(
      'artist',
      '33333333-3333-4333-8333-333333333333',
      { inc: [] },
      ctx,
      { maxRetries: 0 },
    );

    await vi.advanceTimersByTimeAsync(0);
    expect(starts).toEqual([{ path: '/ws/2/artist/11111111-1111-4111-8111-111111111111', at: 0 }]);

    // At 50,000ms the /url lookup's deadline expires while queued — no retry, no fetch.
    await vi.advanceTimersByTimeAsync(50_000);
    const urlOutcome = await urlLookup;
    expect(urlOutcome.ok).toBe(false);
    if (!urlOutcome.ok) {
      expect(urlOutcome.error).toMatchObject({
        code: JsonRpcErrorCode.Timeout,
        data: { reason: 'retry_deadline_exceeded', deadlineMs: 50_000, retryAttempts: 1 },
      });
    }
    expect(http.calls).toHaveLength(1);

    // Blocker finishes at 55,000ms; tail runs immediately at 55,000ms with no slot burned.
    await vi.advanceTimersByTimeAsync(5_000);
    blockerGate.resolve();
    await expect(blocker).resolves.toBeDefined();
    await expect(tail).resolves.toBeDefined();
    expect(starts).toEqual([
      { path: '/ws/2/artist/11111111-1111-4111-8111-111111111111', at: 0 },
      { path: '/ws/2/artist/33333333-3333-4333-8333-333333333333', at: 55_000 },
    ]);
    expect(http.calls).toHaveLength(2);
  });

  it('cancels queued callers and clears timers when shutdownMusicBrainzService() runs', async () => {
    const service = getMusicBrainzService();
    http = createFetchMock([
      {
        match: () => true,
        respond: () => Response.json({ id: '11111111-1111-4111-8111-111111111111' }),
      },
    ]);
    http.install();

    const ctx = createMockContext({ tenantId: 't' });
    // First call finishes immediately; second queues behind the 1000ms start gap.
    await service.lookup('artist', '11111111-1111-4111-8111-111111111111', { inc: [] }, ctx);
    const queued = service.lookup(
      'artist',
      '22222222-2222-4222-8222-222222222222',
      { inc: [] },
      ctx,
      { maxRetries: 0 },
    );
    expect(vi.getTimerCount()).toBe(1);

    shutdownMusicBrainzService();

    await expect(queued).rejects.toMatchObject({ code: JsonRpcErrorCode.RequestCancelled });
    expect(vi.getTimerCount()).toBe(0);
    // Calling shutdown again is idempotent.
    shutdownMusicBrainzService();
  });
});
