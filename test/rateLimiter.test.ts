import { test } from "node:test";
import assert from "node:assert/strict";
import { RateLimiter, type Clock } from "../src/rateLimiter.js";

function fakeClock(): Clock & { t: number; sleeps: number[] } {
  const c = {
    t: 0,
    sleeps: [] as number[],
    now: () => c.t,
    sleep: async (ms: number) => {
      c.sleeps.push(ms);
      c.t += ms;
    },
  };
  return c;
}

test("first call runs immediately, later calls wait for the interval", async () => {
  const clock = fakeClock();
  const rl = new RateLimiter(2000, clock);
  const starts: number[] = [];
  await Promise.all([1, 2, 3].map(() => rl.schedule(async () => void starts.push(clock.t))));
  assert.deepEqual(starts, [0, 2000, 4000]);
  assert.deepEqual(clock.sleeps, [2000, 2000]);
});

test("no wait when enough time has passed", async () => {
  const clock = fakeClock();
  const rl = new RateLimiter(2000, clock);
  await rl.schedule(async () => 1);
  clock.t += 5000;
  await rl.schedule(async () => 2);
  assert.deepEqual(clock.sleeps, []);
});

test("a failing call does not break the queue and still counts as a request", async () => {
  const clock = fakeClock();
  const rl = new RateLimiter(2000, clock);
  await assert.rejects(rl.schedule(async () => { throw new Error("boom"); }), /boom/);
  const v = await rl.schedule(async () => clock.t);
  assert.equal(v, 2000);
});

test("real clock: two calls are at least the interval apart", async () => {
  const rl = new RateLimiter(150);
  const times: number[] = [];
  await Promise.all([rl.schedule(async () => times.push(Date.now())), rl.schedule(async () => times.push(Date.now()))]);
  assert.ok(times[1]! - times[0]! >= 145, `gap was ${times[1]! - times[0]!}ms`);
});
