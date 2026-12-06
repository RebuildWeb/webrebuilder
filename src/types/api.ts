export type ApiClassification =
  | 'ORIGINAL_OBSERVED'
  | 'LOCALLY_REPRODUCED'
  | 'AI_GENERATED'
  | 'MOCK_IMPLEMENTATION'
  | 'UNAVAILABLE'
  | 'REQUIRES_EXTERNAL_SERVICE';

export interface DiscoveredEndpoint {
  id: string;
  method: string;
  path: string;
  fullUrl: string;
  kind: 'rest' | 'graphql' | 'websocket' | 'sse' | 'form' | 'rpc';
  classification: ApiClassification;
  statusCodesObserved: number[];
  queryParams: string[];
  requestSchema?: Record<string, unknown>;
  responseSchema?: Record<string, unknown>;
  sampleResponse?: unknown;
  authenticationHint?: string;
  notes: string[];
}

export interface ApiMapReport {
  captureId: string;
  generatedAt: string;
  baseUrl: string;
  endpoints: DiscoveredEndpoint[];
  redactedFieldsCount: number;
  recommendedBackendAdapter: string;
}
