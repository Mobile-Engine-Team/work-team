import { expect, test } from "bun:test";
import { StartupCoordinator, type StartupTicket } from "./startup-coordinator";
import { deferred } from "../../test/helpers/deferred";

function readyCoordinator() {
  const coordinator = new StartupCoordinator();
  const count = { prepare: 0, read: 0 };
  const errors: unknown[] = [];
  const read = async (ticket: StartupTicket) => { ticket.assertCurrent(); count.read++; };
  coordinator.configure("account-login", async ticket => { ticket.assertCurrent(); count.prepare++; }, error => errors.push(error));
  coordinator.attach(read);
  return { coordinator, count, errors, read };
}

test("健康运行时普通重试只重读，不重复启动", async () => {
  const s = readyCoordinator();
  await s.coordinator.requestRefresh(s.read);
  await s.coordinator.retry();
  expect(s.count).toEqual({ prepare: 1, read: 2 });
  expect(s.errors).toEqual([]);
});

test("运行时失效后显式重试可重新准备，旧的 prepared 不拦截", async () => {
  const s = readyCoordinator();
  await s.coordinator.requestRefresh(s.read);
  await s.coordinator.retry({ reprepare: true });
  expect(s.count).toEqual({ prepare: 2, read: 2 });
  expect(s.errors).toEqual([]);
});

test("运行时通知只合并读取，不自行增加启动次数", async () => {
  const s = readyCoordinator();
  await s.coordinator.requestRefresh(s.read);
  await s.coordinator.notifyConnectionChanged();
  expect(s.count).toEqual({ prepare: 1, read: 2 });
});

test("读取在途时连续显式重试，旧回包失效且只重准备一次", async () => {
  const coordinator = new StartupCoordinator();
  const began = deferred<void>();
  const response = deferred<void>();
  let prepare = 0;
  let reads = 0;
  let committed = 0;
  let block = false;
  const errors: unknown[] = [];
  const read = async (ticket: StartupTicket) => {
    reads++;
    if (block) { block = false; began.resolve(); await response.promise; }
    ticket.assertCurrent();
    committed++;
  };
  coordinator.configure("account-login", async ticket => { ticket.assertCurrent(); prepare++; }, error => errors.push(error));
  coordinator.attach(read);
  await coordinator.requestRefresh(read);
  block = true;
  const pendingRead = coordinator.requestRefresh(read);
  await began.promise;
  const first = coordinator.retry({ reprepare: true });
  const second = coordinator.retry({ reprepare: true });
  response.resolve();
  await Promise.all([pendingRead, first, second]);
  expect({ prepare, reads, committed }).toEqual({ prepare: 2, reads: 3, committed: 2 });
  expect(errors).toEqual([]);
});

test("准备已经在途时重复重试接续同一操作，不重复启动", async () => {
  const coordinator = new StartupCoordinator();
  const began = deferred<void>();
  const response = deferred<void>();
  let prepares = 0;
  let reads = 0;
  const errors: unknown[] = [];
  const read = async (ticket: StartupTicket) => { ticket.assertCurrent(); reads++; };
  coordinator.configure("account-login", async ticket => {
    prepares++; began.resolve(); await response.promise; ticket.assertCurrent();
  }, error => errors.push(error));
  coordinator.attach(read);
  await began.promise;
  const first = coordinator.retry({ reprepare: true });
  const second = coordinator.retry({ reprepare: true });
  response.resolve();
  await Promise.all([first, second]);
  expect({ prepares, reads }).toEqual({ prepares: 1, reads: 1 });
  expect(errors).toEqual([]);
});

test("重准备期间换号，旧完成不能放行新账号读取或覆盖新错误", async () => {
  const coordinator = new StartupCoordinator();
  const began = deferred<void>();
  const response = deferred<void>();
  const errors: unknown[] = [];
  let prepares = 0;
  let oldReads = 0;
  let newReads = 0;
  const oldRead = async (ticket: StartupTicket) => { ticket.assertCurrent(); oldReads++; };
  coordinator.configure("old-login", async ticket => { prepares++; began.resolve(); await response.promise; ticket.assertCurrent(); }, error => errors.push(error));
  const detach = coordinator.attach(oldRead);
  const old = coordinator.requestRefresh(oldRead);
  await began.promise;
  detach();
  coordinator.configure("new-login", async ticket => { ticket.assertCurrent(); prepares++; }, error => errors.push(error));
  const nextRead = async (ticket: StartupTicket) => { ticket.assertCurrent(); newReads++; };
  coordinator.attach(nextRead);
  await coordinator.requestRefresh(nextRead);
  response.resolve();
  await old;
  expect({ prepares, oldReads, newReads }).toEqual({ prepares: 2, oldReads: 0, newReads: 1 });
  expect(coordinator.isPrepared()).toBe(true);
  expect(errors).toEqual([]);
});
