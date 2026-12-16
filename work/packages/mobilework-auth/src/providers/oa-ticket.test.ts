import { describe, expect, test } from "bun:test";

import type { MobileworkAuthErrorCode } from "../errors";
import {
  exchangeOaTickets,
  isOaTicketVariableName,
  OA_TICKET_TARGETS,
  OA_TICKET_VARIABLE_NAMES,
  type OaTicketFetch,
  type OaTicketVariableName,
} from "./oa-ticket";

const UAT_ENVIRONMENT = {
  name: "uat",
  gatewayBase: "http://172.21.159.16:9070",
} as const;
const PROD_ENVIRONMENT = {
  name: "prod",
  gatewayBase: "http://36.137.202.167:8081",
} as const;
const UAT_OIDC_BASE_URL = "http://172.21.159.16:9070/mw2yunxi/rbacmgr/api/";
const PROD_OIDC_BASE_URL = "http://36.137.202.167:8081/mw2yunxi/api/rbacmgr/api/";

const ENVIRONMENT_SCENARIOS = [
  {
    label: "UAT",
    environment: UAT_ENVIRONMENT,
    oidcBaseUrl: UAT_OIDC_BASE_URL,
  },
  {
    label: "PROD",
    environment: PROD_ENVIRONMENT,
    oidcBaseUrl: PROD_OIDC_BASE_URL,
  },
] as const;

function jsonResponse(value: unknown, status = 200): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function exchangeOptions(
  variable: OaTicketVariableName,
  fetch: OaTicketFetch,
  scenario: typeof ENVIRONMENT_SCENARIOS[number] = ENVIRONMENT_SCENARIOS[0],
) {
  return {
    env: { OIDC_BASE_URL: scenario.oidcBaseUrl },
    environment: scenario.environment,
    token: "current-jwt",
    variables: [variable],
    fetch,
  };
}

async function expectCode(run: () => Promise<unknown>, code: MobileworkAuthErrorCode) {
  try {
    await run();
    throw new Error("expected MobileworkAuthError");
  } catch (error) {
    expect(error).toMatchObject({ code });
  }
}

describe("OA Ticket Provider", () => {
  test("maps exactly the four managed Ticket variables to their target ClientIDs", () => {
    expect(OA_TICKET_VARIABLE_NAMES).toEqual([
      "MOBILEWORK_MAIL_TICKET",
      "MOBILEWORK_SEARCH_TICKET",
      "MOBILEWORK_ZX_TICKET",
      "TRAVEL_B2B_UNITICKET",
    ]);
    expect(OA_TICKET_TARGETS).toEqual({
      MOBILEWORK_MAIL_TICKET: "uni_179_cmmail",
      MOBILEWORK_SEARCH_TICKET: "uni_468_ISO",
      MOBILEWORK_ZX_TICKET: "uni_183_moa",
      TRAVEL_B2B_UNITICKET: "uni_160_b2b_joy",
    });
    expect(isOaTicketVariableName("MOBILEWORK_MAIL_TICKET")).toBeTrue();
    expect(isOaTicketVariableName("JWT")).toBeFalse();
  });

  for (const scenario of ENVIRONMENT_SCENARIOS) {
    for (const variable of OA_TICKET_VARIABLE_NAMES) {
      test(
        `${scenario.label} uses the full OIDC base path, target-only query, and required headers for ${variable}`,
        async () => {
          let calls = 0;
          const fetch: OaTicketFetch = async (input, init) => {
            calls += 1;
            const url = new URL(input instanceof Request ? input.url : input);
            expect(url.origin).toBe(scenario.environment.gatewayBase);
            expect(url.pathname).toBe(`${new URL(scenario.oidcBaseUrl).pathname.replace(/\/$/, "")}/sso/js/ticket`);
            expect(url.searchParams.get("target")).toBe(OA_TICKET_TARGETS[variable]);
            // “当前登录用户”接口只允许 target 查询参数，不携带任何用户标识。
            expect([...url.searchParams.keys()]).toEqual(["target"]);
            expect(init?.method).toBe("GET");
            const headers = new Headers(init?.headers);
            expect(headers.get("Authorization")).toBe("Bearer current-jwt");
            expect(headers.get("Content-Type")).toBe("application/json");
            expect(init?.signal).toBeInstanceOf(AbortSignal);
            return jsonResponse({ code: 200, message: "操作成功", data: `ticket-${variable}` });
          };

          await expect(exchangeOaTickets(exchangeOptions(variable, fetch, scenario))).resolves.toEqual({
            [variable]: `ticket-${variable}`,
          });
          expect(calls).toBe(1);
        },
      );
    }
  }

  test("returns Ticket data unchanged and does not request duplicate variables twice", async () => {
    let calls = 0;
    const fetch: OaTicketFetch = async () => {
      calls += 1;
      return jsonResponse({ code: 200, message: "操作成功", data: "  opaque-ticket  " });
    };
    await expect(exchangeOaTickets({
      ...exchangeOptions("MOBILEWORK_MAIL_TICKET", fetch),
      variables: ["MOBILEWORK_MAIL_TICKET", "MOBILEWORK_MAIL_TICKET"],
    })).resolves.toEqual({ MOBILEWORK_MAIL_TICKET: "  opaque-ticket  " });
    expect(calls).toBe(1);
  });

  for (const [scenario, otherScenario] of [
    [ENVIRONMENT_SCENARIOS[0], ENVIRONMENT_SCENARIOS[1]],
    [ENVIRONMENT_SCENARIOS[1], ENVIRONMENT_SCENARIOS[0]],
  ] as const) {
    test(`rejects ${otherScenario.label} OIDC origin while running in ${scenario.label}`, async () => {
      let calls = 0;
      const fetch: OaTicketFetch = async () => {
        calls += 1;
        return jsonResponse({ code: 200, data: "must-not-be-used" });
      };
      await expectCode(
        () => exchangeOaTickets({
          ...exchangeOptions("MOBILEWORK_MAIL_TICKET", fetch, scenario),
          env: { OIDC_BASE_URL: otherScenario.oidcBaseUrl },
        }),
        "EXCHANGE_NOT_CONFIGURED",
      );
      expect(calls).toBe(0);
    });
  }

  test("maps HTTP 401 to TOKEN_EXPIRED without retrying", async () => {
    let calls = 0;
    const fetch: OaTicketFetch = async () => {
      calls += 1;
      return jsonResponse({ code: 401, message: "unauthorized", data: null }, 401);
    };
    await expectCode(
      () => exchangeOaTickets(exchangeOptions("MOBILEWORK_MAIL_TICKET", fetch)),
      "TOKEN_EXPIRED",
    );
    expect(calls).toBe(1);
  });

  test.each([403, 400, 404, 422, 500])(
    "maps HTTP %i to EXCHANGE_FAILED without retrying",
    async (status) => {
      let calls = 0;
      const fetch: OaTicketFetch = async () => {
        calls += 1;
        return jsonResponse({ code: status, message: "failed", data: null }, status);
      };
      await expectCode(
        () => exchangeOaTickets(exchangeOptions("MOBILEWORK_MAIL_TICKET", fetch)),
        "EXCHANGE_FAILED",
      );
      expect(calls).toBe(1);
    },
  );

  test("maps a network or timeout rejection to EXCHANGE_FAILED without retrying", async () => {
    let calls = 0;
    const fetch: OaTicketFetch = async () => {
      calls += 1;
      throw new DOMException("timed out", "TimeoutError");
    };
    await expectCode(
      () => exchangeOaTickets(exchangeOptions("MOBILEWORK_MAIL_TICKET", fetch)),
      "EXCHANGE_FAILED",
    );
    expect(calls).toBe(1);
  });

  test.each([
    jsonResponse({ code: 407, message: "发起方到目标方未授权", data: null }),
    jsonResponse({ code: 200, message: "操作成功", data: "" }),
    jsonResponse({ code: 200, message: "操作成功", data: "   " }),
    new Response("not-json", { status: 200 }),
  ])("rejects an invalid successful response as EXCHANGE_FAILED", async (response) => {
    let calls = 0;
    const fetch: OaTicketFetch = async () => {
      calls += 1;
      return response.clone();
    };
    await expectCode(
      () => exchangeOaTickets(exchangeOptions("MOBILEWORK_SEARCH_TICKET", fetch)),
      "EXCHANGE_FAILED",
    );
    expect(calls).toBe(1);
  });
});
