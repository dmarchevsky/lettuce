import { describe, expect, test } from "bun:test";
import {
  applyCodexSettingsUpdate,
  DEFAULT_CODEX_SETTINGS,
  InvalidCodexSettingsError,
  parseStoredCodexSettings,
  renderCodexAuthJson,
  renderCodexConfigToml,
  suggestCodexBaseUrl,
  toPublicCodexSettings,
} from "./settings.ts";

const READY = { baseUrl: "http://olla:8080/olla/openai/v1", model: "Qwen3.8-Flash-Next" };

describe("applyCodexSettingsUpdate", () => {
  test("enabling needs an endpoint and a model", () => {
    expect(() => applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, { enabled: true })).toThrow(
      InvalidCodexSettingsError,
    );
    const next = applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, { ...READY, enabled: true });
    expect(next.enabled).toBe(true);
  });

  test("the key is write-only: absent keeps it, empty clears it", () => {
    const withKey = applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, { ...READY, apiKey: "sk-1" });
    expect(applyCodexSettingsUpdate(withKey, { model: "other" }).apiKey).toBe("sk-1");
    expect(applyCodexSettingsUpdate(withKey, { apiKey: "" }).apiKey).toBeNull();
    expect(toPublicCodexSettings(withKey)).not.toHaveProperty("apiKey");
    expect(toPublicCodexSettings(withKey).hasApiKey).toBe(true);
  });

  test("bad values are refused, not coerced", () => {
    const bad = [
      { baseUrl: "ftp://x" },
      { reasoningEffort: "extreme" },
      { contextWindow: -5 },
      { contextWindow: 1.5 },
      { enabled: "yes" },
      [],
    ];
    for (const body of bad) {
      expect(() => applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, body)).toThrow(
        InvalidCodexSettingsError,
      );
    }
  });

  test("a trailing slash on the endpoint is dropped", () => {
    expect(
      applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, { baseUrl: "http://h/v1/" }).baseUrl,
    ).toBe("http://h/v1");
  });
});

describe("stored settings", () => {
  test("missing or broken files load as the disabled defaults", () => {
    expect(parseStoredCodexSettings(null)).toEqual(DEFAULT_CODEX_SETTINGS);
    expect(parseStoredCodexSettings("{nope")).toEqual(DEFAULT_CODEX_SETTINGS);
  });

  test("round-trips what was saved", () => {
    const saved = applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, {
      ...READY,
      enabled: true,
      reasoningEffort: "high",
      contextWindow: 262144,
    });
    expect(parseStoredCodexSettings(JSON.stringify(saved))).toEqual(saved);
  });
});

describe("rendered Codex files", () => {
  test("config.toml points Codex at the endpoint over the Responses API", () => {
    const toml = renderCodexConfigToml({
      ...DEFAULT_CODEX_SETTINGS,
      ...READY,
      apiKey: 'k"ey',
      reasoningEffort: "low",
      contextWindow: 1000,
      streamIdleTimeoutSeconds: 600,
    });
    expect(toml).toContain('model = "Qwen3.8-Flash-Next"');
    expect(toml).toContain('model_provider = "lettuce"');
    expect(toml).toContain('base_url = "http://olla:8080/olla/openai/v1"');
    expect(toml).toContain('wire_api = "responses"');
    expect(toml).toContain('experimental_bearer_token = "k\\"ey"');
    expect(toml).toContain("model_context_window = 1000");
    expect(toml).toContain("stream_idle_timeout_ms = 600000");
  });

  test("optional keys are left out when unset", () => {
    const toml = renderCodexConfigToml({ ...DEFAULT_CODEX_SETTINGS, ...READY });
    expect(toml).not.toContain("experimental_bearer_token");
    expect(toml).not.toContain("model_reasoning_effort");
  });

  test("auth.json is Codex's API-key login shape", () => {
    expect(JSON.parse(renderCodexAuthJson())).toMatchObject({ auth_mode: "apikey" });
  });
});

test("the suggested endpoint is letta's own OpenAI-compatible provider", () => {
  const providers = JSON.stringify({
    providers: {
      "openai-compatible": { provider_type: "openai-compatible", base_url: "http://h:8080/v1/" },
    },
  });
  expect(suggestCodexBaseUrl(providers)).toBe("http://h:8080/v1");
  expect(suggestCodexBaseUrl(null)).toBeNull();
  expect(suggestCodexBaseUrl("garbage")).toBeNull();
});

/**
 * Endpoint mode's files, byte for byte, as they were before subscription mode
 * existed. Every install that saved an endpoint re-renders these on connect, so
 * a difference here is a change to somebody's working worker.
 */
describe("endpoint mode's files are pinned", () => {
  test("config.toml with every setting", () => {
    expect(
      renderCodexConfigToml({
        ...DEFAULT_CODEX_SETTINGS,
        enabled: true,
        baseUrl: "http://192.0.2.10:8080/v1",
        model: "qwen3-coder",
        apiKey: "k",
        reasoningEffort: "low",
        contextWindow: 262144,
        streamIdleTimeoutSeconds: 600,
      }),
    ).toBe(
      [
        "# Written by lettuce (Settings → Codex). Edits here are overwritten.",
        'model = "qwen3-coder"',
        'model_provider = "lettuce"',
        'model_reasoning_effort = "low"',
        "model_context_window = 262144",
        "",
        "[model_providers.lettuce]",
        'name = "lettuce"',
        'base_url = "http://192.0.2.10:8080/v1"',
        'wire_api = "responses"',
        'experimental_bearer_token = "k"',
        "stream_idle_timeout_ms = 600000",
        "",
      ].join("\n"),
    );
  });

  test("config.toml with only the required settings", () => {
    expect(
      renderCodexConfigToml({ ...DEFAULT_CODEX_SETTINGS, baseUrl: "http://h/v1", model: "m" }),
    ).toBe(
      [
        "# Written by lettuce (Settings → Codex). Edits here are overwritten.",
        'model = "m"',
        'model_provider = "lettuce"',
        "",
        "[model_providers.lettuce]",
        'name = "lettuce"',
        'base_url = "http://h/v1"',
        'wire_api = "responses"',
        "",
      ].join("\n"),
    );
  });

  test("auth.json", () => {
    expect(renderCodexAuthJson()).toBe(
      '{\n  "auth_mode": "apikey",\n  "OPENAI_API_KEY": "lettuce-placeholder-not-an-openai-key"\n}\n',
    );
  });
});

describe("subscription mode", () => {
  const PROXY = "http://127.0.0.1:8080/internal/codex/chatgpt";
  const ENDPOINT = { ...DEFAULT_CODEX_SETTINGS, ...READY, apiKey: "k", contextWindow: 32768 };

  test("a file saved before it existed, or with a mode we do not know, is an endpoint", () => {
    for (const mode of [undefined, "chatgpt"]) {
      const loaded = parseStoredCodexSettings(JSON.stringify({ ...READY, enabled: true, mode }));
      expect(loaded.mode).toBe("endpoint");
      expect(loaded.enabled).toBe(true);
    }
  });

  test("points Codex at the proxy and leaves the local model's limits out", () => {
    const toml = renderCodexConfigToml({ ...ENDPOINT, mode: "subscription" }, PROXY);
    const [top = "", ...tables] = toml.split("\n[");
    expect(top).toContain('model_provider = "lettuce_chatgpt"');
    expect(top).not.toContain("model = ");
    expect(top).not.toContain("model_context_window");
    expect(tables[0]).toContain(`base_url = "${PROXY}"`);
    // Threads started on the endpoint resume only while their provider is configured.
    expect(tables[1]).toStartWith("model_providers.lettuce]");
    expect(Bun.TOML.parse(toml)).toMatchObject({ model_provider: "lettuce_chatgpt" });
  });

  test("with no endpoint saved there is no endpoint provider, and a chosen model is named", () => {
    const toml = renderCodexConfigToml(
      { ...DEFAULT_CODEX_SETTINGS, mode: "subscription", subscriptionModel: "gpt-x" },
      PROXY,
    );
    expect(toml).toContain('model = "gpt-x"');
    expect(toml).not.toContain("[model_providers.lettuce]");
  });

  test("enabling needs a sign-in, not an endpoint", () => {
    const update = { mode: "subscription", enabled: true };
    expect(() => applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, update)).toThrow("Sign in");
    expect(applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, update, true).enabled).toBe(true);
    // Being signed in is no substitute for an endpoint in the other mode.
    expect(() => applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, { enabled: true }, true)).toThrow(
      "endpoint URL",
    );
    expect(() => applyCodexSettingsUpdate(DEFAULT_CODEX_SETTINGS, { mode: "x" })).toThrow("mode");
  });

  test("switching there and back changes nothing about the endpoint", () => {
    const there = applyCodexSettingsUpdate(
      ENDPOINT,
      { mode: "subscription", subscriptionModel: "gpt-x" },
      true,
    );
    const back = applyCodexSettingsUpdate(there, { mode: "endpoint" });
    expect(renderCodexConfigToml(back, PROXY)).toBe(renderCodexConfigToml(ENDPOINT));
    expect(back.subscriptionModel).toBe("gpt-x");
  });
});
