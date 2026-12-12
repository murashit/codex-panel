import type { FuzzyMatcher } from "../../../../../src/features/chat/application/composer/fuzzy-search";

export const substringMatcher: FuzzyMatcher = {
  prepare: (query) => ({
    match: (text) => (text.toLowerCase().includes(query.toLowerCase()) ? { score: 0 } : null),
  }),
};
