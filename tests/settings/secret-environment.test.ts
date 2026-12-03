import { describe, expect, it, vi } from "vitest";
import { loadSecretVariables, saveSecretVariables, secretEnvironment } from "../../src/settings/secret-environment";

describe("secret environment variables", () => {
  const mapping = { name: "LOOKUP_KEY", secretId: "lookup" };
  function vault(stored: unknown, getSecret = vi.fn((id: string): string | null => `${id}-dummy`)) {
    const local = new Map([["codex-panel:secret-environment", stored]]);
    return {
      loadLocalStorage: (key: string) => local.get(key),
      saveLocalStorage: (key: string, value: unknown) => local.set(key, value),
      secretStorage: { getSecret },
    };
  }
  it("round-trips only names and IDs and reads only selected secrets", () => {
    const app = vault(null);
    const inherited = { UNRELATED: "existing" };
    expect(secretEnvironment(app, inherited, "linux")).toBeUndefined();
    const rows = [
      { ...mapping, value: "discarded" },
      { name: "__proto__", secretId: "second" },
    ];
    saveSecretVariables(app, rows);
    expect(app.loadLocalStorage("codex-panel:secret-environment")).toEqual([mapping, { name: "__proto__", secretId: "second" }]);
    const additions = secretEnvironment(app, inherited, "linux");
    expect(additions).toEqual(
      Object.fromEntries([
        ["LOOKUP_KEY", "lookup-dummy"],
        ["__proto__", "second-dummy"],
      ]),
    );
    expect(app.secretStorage.getSecret.mock.calls).toEqual([["lookup"], ["second"]]);
    expect(inherited).toEqual({ UNRELATED: "existing" });
  });

  it.each(["", "1TOKEN", "ENV=1", "A B", "A\nB"])("rejects invalid variable name %j", (name) => {
    expect(() => saveSecretVariables(vault(null), [{ ...mapping, name }])).toThrow("variable name");
  });
  it("rejects ambiguous mappings before looking up secrets", () => {
    expect(() => loadSecretVariables(vault([mapping, { ...mapping, name: "lookup_key" }]))).toThrow("Duplicate");
    expect(() => saveSecretVariables(vault(null), [{ ...mapping, secretId: "" }])).toThrow("Invalid secret environment settings");
  });
  it("handles inherited names according to the spawn platform", () => {
    const app = vault([mapping]);
    expect(() => secretEnvironment(app, { lookup_key: "host" }, "win32")).toThrow("already exists");
    expect(() => secretEnvironment(app, { LOOKUP_KEY: "" }, "linux")).toThrow("already exists");
    expect(app.secretStorage.getSecret).not.toHaveBeenCalled();
    expect(secretEnvironment(app, { lookup_key: "host" }, "linux")).toEqual({ LOOKUP_KEY: "lookup-dummy" });
  });
  it.each([null, "", "sensitive\0dummy", new Error("sensitive dummy")])("fails startup with a value-free diagnostic", (value) => {
    expect(() =>
      secretEnvironment(
        vault(
          [mapping],
          vi.fn(() => {
            if (value instanceof Error) throw value;
            return value;
          }),
        ),
        {},
        "linux",
      ),
    ).toThrow(/^The secret for LOOKUP_KEY is missing or unusable\. Check Codex Panel settings\.$/);
  });
});
