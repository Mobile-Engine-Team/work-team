export type TaskIndexWorkspace = { id: string };

export type TaskIndexLoadResult = { ok: true } | { ok: false; message: string };

type TaskIndexRead = (isCurrent: () => boolean) => Promise<TaskIndexLoadResult>;
type TaskIndexFlight = {
  source: string;
  revision: number;
  read: TaskIndexRead;
  promise: Promise<TaskIndexLoadResult> | null;
};

/** 工作区列表读取串行合并；明确失效使旧快照不可提交，并在读取结束后补拉。 */
export function createTaskIndexLoader() {
  const flights = new Map<string, TaskIndexFlight>();
  return {
    request(key: string, source: string, read: TaskIndexRead, requireFresh = false): Promise<TaskIndexLoadResult> {
      const existing = flights.get(key);
      if (existing?.promise) {
        if (requireFresh || existing.source !== source) {
          existing.source = source;
          existing.read = read;
          existing.revision += 1;
        }
        return existing.promise;
      }
      const flight: TaskIndexFlight = { source, revision: 0, read, promise: null };
      const promise = Promise.resolve().then(async () => {
        try {
          while (true) {
            const revision = flight.revision;
            const isCurrent = () => flights.get(key) === flight && revision === flight.revision;
            try {
              const result = await flight.read(isCurrent);
              if (flights.get(key) !== flight || revision === flight.revision) return result;
            } catch (error) {
              if (flights.get(key) !== flight || revision === flight.revision) throw error;
            }
          }
        } finally {
          // 保留提交身份供 React 延后执行的 updater 复验；仅清在途 promise。
          if (flights.get(key) === flight) flight.promise = null;
        }
      });
      flight.promise = promise;
      flights.set(key, flight);
      return promise;
    },
    invalidate(key: string) {
      const flight = flights.get(key);
      if (flight) flight.revision += 1;
    },
    clear() { flights.clear(); },
  };
}

export function orderTaskIndexLoads<T extends TaskIndexWorkspace>(
  workspaces: T[],
  selectedWorkspaceId: string,
): { selected: T | null; background: T[] } {
  const selected =
    workspaces.find((workspace) => workspace.id === selectedWorkspaceId) ?? workspaces[0] ?? null;
  return {
    selected,
    background: selected
      ? workspaces.filter((workspace) => workspace.id !== selected.id)
      : [],
  };
}
