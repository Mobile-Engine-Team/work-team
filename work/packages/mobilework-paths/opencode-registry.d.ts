export type OpencodeRegistryConfigResult = {
  ok: boolean;
  created: boolean;
  diagnostic?: string;
};

export function ensureOpencodeRegistryConfig(
  dir: string,
): Promise<OpencodeRegistryConfigResult>;
