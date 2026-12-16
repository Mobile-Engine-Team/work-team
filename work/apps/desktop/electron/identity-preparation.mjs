import { assertExecutionIdentity, sameExecutionIdentity } from "@openwork/types/execution-identity";

/** 本轮准备结果只属于已提交身份；失败缓存与重试策略由 prepare 自己决定。 */
export function createIdentityPreparation({ capture, files, prepare }) {
  let current = null;
  return function ensure(expectedIdentity = capture()) {
    assertExecutionIdentity(expectedIdentity, capture());
    if (current && sameExecutionIdentity(current.identity, expectedIdentity)) return current.promise;
    const promise = files(expectedIdentity, () => prepare(expectedIdentity));
    current = { identity: expectedIdentity, promise };
    void promise.catch(() => { if (current?.promise === promise) current = null; });
    return promise;
  };
}
