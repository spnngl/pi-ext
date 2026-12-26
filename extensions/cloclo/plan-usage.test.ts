import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import { planUsage } from "./plan-usage.ts";

const previousTimeZone = process.env["TZ"];
before(() => {
  process.env["TZ"] = "UTC";
});
after(() => {
  if (previousTimeZone === undefined) delete process.env["TZ"];
  else process.env["TZ"] = previousTimeZone;
});

const fiveHours = {
  "anthropic-ratelimit-unified-5h-utilization": "0.65",
  "anthropic-ratelimit-unified-5h-reset": String(Date.UTC(2026, 11, 27, 0, 0) / 1000),
};
const sevenDays = {
  "anthropic-ratelimit-unified-7d-utilization": "0",
  "anthropic-ratelimit-unified-7d-reset": String(Date.UTC(2026, 11, 31, 12, 30) / 1000),
};

describe("planUsage", () => {
  it("shows each limit with its reset time", () => {
    assert.equal(planUsage({ ...fiveHours, ...sevenDays }), "5h 65% ↻ 00:00 · 7d 0% ↻ Thu 12:30");
  });
  it("skips a limit the reply does not report", () => {
    assert.equal(planUsage(fiveHours), "5h 65% ↻ 00:00");
  });
  it("is undefined without plan limits, as with an API key's own rate limits", () => {
    assert.equal(planUsage({ "anthropic-ratelimit-requests-remaining": "10" }), undefined);
  });
});
