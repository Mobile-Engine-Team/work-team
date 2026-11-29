export declare const PROVIDER_SLICE_HEADER: "x-mw-provider-slice";
export declare const PROVIDER_SLICE_CONNECTED: "connected";
export declare function sliceProviderListForConnected(payload: unknown): {
  all: Array<Record<string, unknown>>;
  connected: string[];
  default?: Record<string, string>;
  [key: string]: unknown;
} | null;
