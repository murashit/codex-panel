import type { App } from "obsidian";
import { AppServerStartupError } from "../app-server/connection/startup-error";
import { isObjectValue } from "../domain/objects/object-value";

export interface SecretVariable {
  name: string;
  secretId: string;
}

const SECRET_ENVIRONMENT_KEY = "codex-panel:secret-environment";
const INVALID_MAPPINGS = "Invalid secret environment settings. Reset the mappings in Codex Panel settings.";

export function loadSecretVariables(app: Pick<App, "loadLocalStorage">): SecretVariable[] {
  return validateSecretVariables(app.loadLocalStorage(SECRET_ENVIRONMENT_KEY));
}

export function saveSecretVariables(app: Pick<App, "saveLocalStorage">, rows: SecretVariable[]): void {
  app.saveLocalStorage(SECRET_ENVIRONMENT_KEY, validateSecretVariables(rows));
}

function validateSecretVariables(stored: unknown): SecretVariable[] {
  if (stored == null) return [];
  if (!Array.isArray(stored)) throw new AppServerStartupError(INVALID_MAPPINGS);
  const names = new Set<string>();
  return stored.map((row: unknown) => {
    if (!isObjectValue(row) || typeof row["name"] !== "string" || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(row["name"])) {
      throw new AppServerStartupError("Use letters, digits and underscores for the variable name, starting with a letter or underscore.");
    }
    const name = row["name"];
    if (names.has(name.toUpperCase())) throw new AppServerStartupError(`Duplicate secret environment variable: ${name}.`);
    names.add(name.toUpperCase());
    if (typeof row["secretId"] !== "string" || !row["secretId"].trim()) throw new AppServerStartupError(INVALID_MAPPINGS);
    return { name, secretId: row["secretId"] };
  });
}

export function secretEnvironment(
  app: Pick<App, "loadLocalStorage"> & { secretStorage: Pick<App["secretStorage"], "getSecret"> },
  inherited: NodeJS.ProcessEnv,
  platform: NodeJS.Platform = process.platform,
): NodeJS.ProcessEnv | undefined {
  const mappings = loadSecretVariables(app);
  if (!mappings.length) return undefined;
  const canonical = (key: string) => (platform === "win32" ? key.toUpperCase() : key);
  const existing = new Set(Object.keys(inherited).map(canonical));
  return Object.fromEntries(
    mappings.map(({ name, secretId }) => {
      if (existing.has(canonical(name)))
        throw new AppServerStartupError(
          `Secret variable ${name} already exists in the Codex launch environment. Remove or rename the mapping.`,
        );
      let value: string | null;
      try {
        value = app.secretStorage.getSecret(secretId);
      } catch {
        value = null;
      }
      if (!value || value.includes("\0"))
        throw new AppServerStartupError(`The secret for ${name} is missing or unusable. Check Codex Panel settings.`);
      return [name, value];
    }),
  );
}
