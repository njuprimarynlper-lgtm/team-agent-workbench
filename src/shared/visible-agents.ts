import type { Provider } from './types';

// Providers offered for new use. Old sessions and persisted settings still use
// the full Provider type so hiding an entry never migrates or drops their data.
export const visibleAgentProviders = ['codex', 'claude'] as const satisfies readonly Provider[];
export type VisibleAgentProvider = (typeof visibleAgentProviders)[number];
export const visibleAgentLabels = { codex: 'Codex', claude: 'Claude Code' } as const satisfies Record<VisibleAgentProvider, string>;

export function isVisibleAgentProvider(provider: string): provider is VisibleAgentProvider {
  return Object.hasOwn(visibleAgentLabels, provider);
}
