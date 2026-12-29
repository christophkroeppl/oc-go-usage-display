// Unit tier: `aggregateModelUsageFromMessages` against the opencode v2 message
// shape (`{ type: "assistant", model: { id, providerID }, cost, tokens }`) and
// its interaction with the v1 flat shape. Requires a prior `bun run build`.

import { test } from "node:test";
import assert from "node:assert/strict";
import { aggregateModelUsageFromMessages } from "../../dist/shared.js";

const TOKENS = { input: 100, output: 20, reasoning: 5, cache: { read: 200, write: 10 } };

function v2Assistant(overrides = {}) {
  return {
    id: "msg_v2_1",
    sessionID: "ses_v2",
    type: "assistant",
    model: { id: "mimo-v2.6-pro", providerID: "opencode-go" },
    cost: 0.5,
    tokens: TOKENS,
    ...overrides,
  };
}

function v1Assistant(overrides = {}) {
  return {
    id: "msg_v1_1",
    sessionID: "ses_v2",
    role: "assistant",
    providerID: "opencode-go",
    modelID: "mimo-v2.6-pro",
    cost: 0.5,
    tokens: TOKENS,
    ...overrides,
  };
}

test("a v2 assistant message folds by its nested model/provider", () => {
  const usage = aggregateModelUsageFromMessages([v2Assistant()]);
  assert.equal(usage.models.length, 1);
  assert.equal(usage.models[0].providerID, "opencode-go");
  assert.equal(usage.models[0].modelID, "mimo-v2.6-pro");
  assert.equal(usage.models[0].steps, 1);
  assert.equal(usage.models[0].cost, 0.5);
  assert.deepStrictEqual(usage.models[0].tokens, TOKENS);
  assert.deepStrictEqual(usage.sessionIDs, ["ses_v2"]);
  assert.equal(usage.totals.steps, 1);
});

test("mixed v1 and v2 assistant messages for one model fold together", () => {
  const usage = aggregateModelUsageFromMessages([
    v1Assistant(),
    v2Assistant({ id: "msg_v2_2", cost: 0.25, tokens: { input: 50, output: 5, reasoning: 0, cache: { read: 100, write: 5 } } }),
    v2Assistant({ id: "msg_v2_3", model: { id: "qwen3-max", providerID: "opencode-go" }, cost: 0.1 }),
  ]);
  assert.equal(usage.models.length, 2);
  const [mimo, qwen] = usage.models;
  assert.equal(mimo.modelID, "mimo-v2.6-pro");
  assert.equal(mimo.steps, 2, "the v1 and v2 spellings of one model are one bucket");
  assert.equal(mimo.cost, 0.75);
  assert.equal(qwen.modelID, "qwen3-max");
  assert.equal(usage.totals.steps, 3);
});

test("flat provider/model win over the nested v2 spellings, per field", () => {
  const usage = aggregateModelUsageFromMessages([
    v2Assistant({ providerID: "flat-provider", modelID: "flat-model" }),
    v2Assistant({
      id: "msg_v2_2",
      providerID: "flat-provider",
      model: { id: "nested-model", providerID: "nested-provider" },
    }),
  ]);
  assert.deepStrictEqual(
    usage.models.map((model) => `${model.providerID}/${model.modelID}`),
    ["flat-provider/flat-model", "flat-provider/nested-model"],
  );
});

test("user and model-switched messages never count, in either spelling", () => {
  const usage = aggregateModelUsageFromMessages([
    v2Assistant(),
    { id: "u1", sessionID: "ses_v2", type: "user", model: { id: "x", providerID: "opencode-go" }, cost: 9, tokens: TOKENS },
    { id: "u2", sessionID: "ses_v2", role: "user", providerID: "opencode-go", modelID: "x", cost: 9, tokens: TOKENS },
    {
      id: "s1",
      sessionID: "ses_v2",
      type: "model-switched",
      model: { id: "switched", providerID: "opencode-go" },
      cost: 9,
      tokens: TOKENS,
    },
    { id: "u3", sessionID: "ses_v2", type: "user", role: "assistant", providerID: "opencode-go", modelID: "x", cost: 9, tokens: TOKENS },
  ]);
  assert.equal(usage.models.length, 1);
  assert.equal(usage.models[0].steps, 1);
  assert.equal(usage.models[0].cost, 0.5);
  assert.equal(usage.totals.steps, 1);
});

test("v2 messages missing provider, model or tokens degrade like v1 ones", () => {
  const usage = aggregateModelUsageFromMessages([
    v2Assistant(),
    { type: "assistant", cost: 1, tokens: TOKENS },
    { type: "assistant", model: { id: "only-id" }, cost: 1, tokens: TOKENS },
    { type: "assistant", model: { providerID: "opencode-go" }, cost: 1, tokens: TOKENS },
    { type: "assistant", model: "not-a-record", providerID: "opencode-go", cost: 1, tokens: TOKENS },
    { type: "assistant", model: { id: "  ", providerID: "opencode-go" }, cost: 1, tokens: TOKENS },
    v2Assistant({ id: "msg_v2_no_tokens", model: { id: "bare", providerID: "opencode-go" }, tokens: undefined, cost: undefined }),
  ]);
  const bare = usage.models.find((model) => model.modelID === "bare");
  assert.ok(bare, "a v2 message with no tokens still weighs (zero), like a v1 one");
  assert.deepStrictEqual(bare.tokens, { input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } });
  assert.equal(bare.cost, 0);
  assert.equal(usage.models.length, 2, "every unlabelled v2 message is dropped, none folds into mimo");
  assert.equal(usage.models.find((model) => model.modelID === "mimo-v2.6-pro").steps, 1);
});

test("v1 results are unchanged by the v2 spellings", () => {
  const usage = aggregateModelUsageFromMessages([
    { id: "m0", sessionID: "ses_1", role: "user" },
    v1Assistant({ sessionID: "ses_1" }),
    v1Assistant({ id: "m2", sessionID: "ses_1", cost: 0.25 }),
  ]);
  assert.deepStrictEqual(usage.sessionIDs, ["ses_1"]);
  assert.equal(usage.models.length, 1);
  assert.equal(usage.models[0].steps, 2);
  assert.equal(usage.totals.cost, 0.75);
});
