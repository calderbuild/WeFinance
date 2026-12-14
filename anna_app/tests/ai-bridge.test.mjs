import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  askAdvisorWithAi,
  generateAiPlanRecommendations,
  scanReceiptWithAi,
} from "../bundle/ai-bridge.js";

describe("ai-bridge single-charge circuit breaker & privacy", () => {
  it("never falls back to complete or tools.invoke after stream emits tokens and errors", async () => {
    const calls = [];
    const anna = {
      llm: {
        stream() {
          calls.push("stream");
          return {
            async *[Symbol.asyncIterator]() {
              yield { event: "model_token", text: "Partial answer" };
              throw new Error("network reset mid-stream");
            },
          };
        },
        async complete() {
          calls.push("complete");
          return { content: { text: "duplicate" } };
        },
      },
      tools: {
        async invoke() {
          calls.push("tools.invoke");
          return { advice: "triplicate" };
        },
      },
    };

    await assert.rejects(
      () =>
        askAdvisorWithAi(anna, {
          question: "How is my spending?",
          contextSummary: "summary",
        }),
      /network reset/
    );
    assert.deepEqual(calls, ["stream"]);
  });

  it("never calls tools.invoke when user aborts during llm.complete", async () => {
    const calls = [];
    const ac = new AbortController();
    const anna = {
      llm: {
        async complete() {
          calls.push("complete");
          ac.abort();
          throw new Error("aborted");
        },
      },
      tools: {
        async invoke() {
          calls.push("tools.invoke");
          return { advice: "should not run" };
        },
      },
    };

    await assert.rejects(
      () =>
        askAdvisorWithAi(anna, {
          question: "test",
          contextSummary: "summary",
          signal: ac.signal,
        }),
      /Cancelled/
    );
    assert.deepEqual(calls, ["complete"]);
  });

  it("strips private notes and merchant names on recommend executa fallback", async () => {
    let capturedArgs = null;
    const anna = {
      llm: {
        async complete() {
          const err = new Error("unknown_method");
          err.code = "unknown_method";
          throw err;
        },
      },
      tools: {
        async invoke(req) {
          capturedArgs = req.args;
          return { recommendations: [{ title: "Test", summary: "ok", rationale_steps: ["a"], risk_level: "Balanced" }] };
        },
      },
    };

    await generateAiPlanRecommendations(anna, {
      planSummary: "summary",
      currency: "USD",
      riskProfile: "balanced",
      goalName: "Goal",
      horizonYears: 5,
      monthlyIncome: 5000,
      transactions: [
        { date: "2026-12-01", merchant: "Secret Clinic", category: "Healthcare", amount: 120, currency: "USD", note: "private medical note" },
      ],
    });

    assert.equal(capturedArgs.transactions.length, 1);
    assert.equal("note" in capturedArgs.transactions[0], false);
    assert.equal("merchant" in capturedArgs.transactions[0], false);
    assert.deepEqual(capturedArgs.transactions[0], {
      date: "2026-12-01",
      amount: 120,
      category: "Healthcare",
      currency: "USD",
    });
  });

  it("falls back to ocr executa ONLY on vision/method unsupported, not on provider error", async () => {
    const calls = [];
    const anna = {
      llm: {
        async complete() {
          calls.push("complete");
          const err = new Error("upstream 502");
          err.code = "APP_PROVIDER_ERROR";
          throw err;
        },
      },
      tools: {
        async invoke() {
          calls.push("tools.invoke");
          return { transactions: [] };
        },
      },
    };

    await assert.rejects(
      () => scanReceiptWithAi(anna, { base64: "AAAA", mimeType: "image/png" }),
      /upstream 502/
    );
    assert.deepEqual(calls, ["complete"]);
  });
});
