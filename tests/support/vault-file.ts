import type { TFile } from "obsidian";
import { TFile as MockFile } from "../mocks/obsidian";

export function markdownFileFixture(path: string): TFile {
  return new MockFile(path) as TFile;
}
