import type { Citation, EventQuery, StateStore, TraceStep } from '../../stores/src/index.ts';

export interface AiDeps {
  state: StateStore;
  events: EventQuery;
  anthropicApiKey: string;
  encKey: string;              // decrypts stored MCP connection tokens
  dashboardUrl: string;
  model?: string;              // default claude-opus-5-5
  fetch?: typeof fetch;
  now?: () => Date;
}

export interface AskInput {
  orgId: string;
  userId: string;
  question: string;
  history?: { role: 'user' | 'assistant'; content: string }[];
  useConnections?: boolean;    // default true: include the user's enabled MCP connections
}

export type AskStatus = 'ok' | 'ai_disabled' | 'cap_reached' | 'error';

export interface AskResult {
  status: AskStatus;
  traceId: string | null;
  answer: string;              // markdown-free plain text with [n] citation markers
  citations: Citation[];
  steps: TraceStep[];
  model: string;
  inputTokens: number;
  outputTokens: number;
  costInr: number;
  error?: string;
}
