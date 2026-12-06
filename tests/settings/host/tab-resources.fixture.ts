import { onTestFinished, vi } from "vitest";
import { SettingsTabResources } from "../../../src/settings/host/tab-resources";
import { settingsClient, settingsResources } from "../test-support";

export function resourceFixture(options?: Parameters<typeof settingsClient>[0]) {
  const client = settingsClient(options);
  const resources = settingsResources(client);
  return { client, resources };
}

export function controllerFixture(options?: Parameters<typeof settingsClient>[0]) {
  const fixture = resourceFixture(options);
  const notify = vi.fn();
  const controller = new SettingsTabResources(fixture.resources, notify);
  controller.activate();
  onTestFinished(() => controller.dispose());
  return { ...fixture, notify, controller };
}
