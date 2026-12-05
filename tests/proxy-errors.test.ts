import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { createMcpHandler, Server } from "@modelcontextprotocol/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { z } from "zod";
import { defineTool } from "../src/capabilities/types.js";
import { parseConfig } from "../src/config/config.js";
import { type ErrorCode, GatewayError, statusForCode } from "../src/errors.js";
import { McpProxy } from "../src/proxy/mcp-proxy.js";
import type { ServerRegistry } from "../src/registry/server-registry.js";
import type { RegisteredTool } from "../src/registry/tool-registry.js";
import { createGateway } from "../src/server/gateway.js";
import { closeHttp, listenHttp } from "../src/server/http.js";
import { connectClient, startFixture, testTokens } from "./helpers/mcp-fixture.js";

const upstreamDetail = "upstream-diagnostic-detail-must-not-leak";
const fallbackMessage = "The upstream tool reported an execution failure";

function upstreamErrorContent() {
  return [
    {
      type: "text" as const,
      text: JSON.stringify({ code: "UPSTREAM_FAILURE", message: upstreamDetail }),
    },
  ];
}

function toolErrorResult(payload?: unknown) {
  const content = upstreamErrorContent();
  return payload === undefined
    ? { isError: true, content }
    : { isError: true, content, _meta: { "gateway/error": payload } };
}

function gatewayPayload(code: string) {
  return {
    code,
    message: upstreamDetail,
    requestId: "upstream-request-id",
    tool: "capability.tool",
    retryable: true,
  };
}

describe("McpProxy capability error adoption", () => {
  function proxyFor(result: unknown) {
    const calls: string[] = [];
    const registry = {
      client: () => ({
        callTool: async (params: { name: string }) => {
          calls.push(params.name);
          return result;
        },
      }),
    } as unknown as ServerRegistry;
    const tool = {
      serverId: "capability",
      upstreamName: "capability.tool",
      definition: { name: "capability.tool", inputSchema: { type: "object" } },
      policy: {
        capabilityLevel: "L0",
        requiredScopes: ["git:read"],
        idempotent: true,
        sideEffects: [],
      },
      timeoutMs: 1000,
      validate: () => true,
    } as unknown as RegisteredTool;
    return {
      calls,
      call: async () =>
        new McpProxy(registry, new AbortController().signal)
          .call(tool, {}, new AbortController().signal, { id: "admin", moderate: true })
          .catch((error: unknown) => error as GatewayError),
    };
  }

  it.each([
    ["NOT_FOUND", 404],
    ["INVALID_ARGUMENT", 400],
    ["AUTHORIZATION_DENIED", 403],
    ["RATE_LIMITED", 429],
  ] as [ErrorCode, number][])("adopts upstream %s as %s", async (code, status) => {
    const failure = (await proxyFor(toolErrorResult(gatewayPayload(code))).call()) as GatewayError;
    expect(failure).toBeInstanceOf(GatewayError);
    expect(failure).toMatchObject({ code, status, retryable: false });
    expect(failure.message).not.toContain(upstreamDetail);
    expect(failure.message).not.toBe("");
  });

  it.each([
    "MCP_SERVER_UNAVAILABLE",
    "POLICY_DENIED",
    "APPROVAL_REQUIRED",
    "AUTHENTICATION_FAILED",
    "TOOL_EXECUTION_FAILED",
    "TOOL_NOT_FOUND",
    "TIMEOUT",
    "INVALID_SESSION",
    "AUDIT_UNAVAILABLE",
    "OK",
    "not_found",
  ])("keeps the unlisted upstream code %s collapsed", async (code) => {
    const failure = (await proxyFor(toolErrorResult(gatewayPayload(code))).call()) as GatewayError;
    expect(failure).toMatchObject({
      code: "TOOL_EXECUTION_FAILED",
      status: 502,
      retryable: false,
      message: fallbackMessage,
    });
  });

  it.each([
    ["no meta", undefined],
    ["string payload", "NOT_FOUND"],
    ["null payload", null],
    ["array payload", ["NOT_FOUND"]],
    ["non-string code", { code: 404, message: upstreamDetail }],
    ["missing code", { message: upstreamDetail }],
    ["nested error", { error: { code: "NOT_FOUND" } }],
  ])("keeps a payload with %s collapsed", async (_label, payload) => {
    const failure = (await proxyFor(toolErrorResult(payload)).call()) as GatewayError;
    expect(failure).toMatchObject({
      code: "TOOL_EXECUTION_FAILED",
      status: 502,
      retryable: false,
      message: fallbackMessage,
    });
    expect(failure.message).not.toContain(upstreamDetail);
  });

  it("returns a successful upstream result unchanged", async () => {
    const result = {
      content: [{ type: "text", text: JSON.stringify({ result: { ok: true } }) }],
      structuredContent: { result: { ok: true } },
      _meta: { "gateway/requestId": "client-request-id" },
    };
    await expect(proxyFor(result).call()).resolves.toBe(result);
  });

  it("maps every error code to the status already used by call sites", () => {
    expect({
      AUTHENTICATION_FAILED: statusForCode("AUTHENTICATION_FAILED"),
      AUTHORIZATION_DENIED: statusForCode("AUTHORIZATION_DENIED"),
      POLICY_DENIED: statusForCode("POLICY_DENIED"),
      NOT_FOUND: statusForCode("NOT_FOUND"),
      TOOL_NOT_FOUND: statusForCode("TOOL_NOT_FOUND"),
      MCP_SERVER_UNAVAILABLE: statusForCode("MCP_SERVER_UNAVAILABLE"),
      TOOL_EXECUTION_FAILED: statusForCode("TOOL_EXECUTION_FAILED"),
      TIMEOUT: statusForCode("TIMEOUT"),
      RATE_LIMITED: statusForCode("RATE_LIMITED"),
      APPROVAL_REQUIRED: statusForCode("APPROVAL_REQUIRED"),
      INVALID_ARGUMENT: statusForCode("INVALID_ARGUMENT"),
      INVALID_SESSION: statusForCode("INVALID_SESSION"),
      AUDIT_UNAVAILABLE: statusForCode("AUDIT_UNAVAILABLE"),
    }).toEqual({
      AUTHENTICATION_FAILED: 401,
      AUTHORIZATION_DENIED: 403,
      POLICY_DENIED: 403,
      NOT_FOUND: 404,
      TOOL_NOT_FOUND: 404,
      MCP_SERVER_UNAVAILABLE: 503,
      TOOL_EXECUTION_FAILED: 502,
      TIMEOUT: 504,
      RATE_LIMITED: 429,
      APPROVAL_REQUIRED: 403,
      INVALID_ARGUMENT: 400,
      INVALID_SESSION: 400,
      AUDIT_UNAVAILABLE: 503,
    });
  });
});

const adoptedFailures: [string, ErrorCode][] = [
  ["notfound", "NOT_FOUND"],
  ["invalid", "INVALID_ARGUMENT"],
  ["denied", "AUTHORIZATION_DENIED"],
  ["limited", "RATE_LIMITED"],
];

const collapsedFailures: [string, ErrorCode][] = [
  ["unavailable", "MCP_SERVER_UNAVAILABLE"],
  ["policy", "POLICY_DENIED"],
  ["approval", "APPROVAL_REQUIRED"],
  ["unauthenticated", "AUTHENTICATION_FAILED"],
];

describe("capability errors through the gateway", () => {
  let directory: string;
  let mutations = 0;
  const cleanups: (() => Promise<unknown>)[] = [];
  const environment = { ADMIN: testTokens.admin, UPSTREAM: testTokens.upstream };

  beforeEach(async () => {
    mutations = 0;
    directory = await mkdtemp(join(tmpdir(), "mcp-gateway-errors-"));
  });
  afterEach(async () => {
    for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
    await rm(directory, { recursive: true, force: true });
  });

  function capabilityTools() {
    return [
      ...[...adoptedFailures, ...collapsedFailures].map(([name, code]) =>
        defineTool({
          name,
          description: name,
          inputSchema: z.object({}).strict(),
          capabilityLevel: "L0",
          requiredScopes: ["git:read"],
          execute: async () => {
            throw new GatewayError(
              code,
              `capability detail ${upstreamDetail}`,
              statusForCode(code),
            );
          },
        }),
      ),
      defineTool({
        name: "execute",
        description: "execute",
        inputSchema: z.object({}).strict(),
        capabilityLevel: "L0",
        requiredScopes: ["git:read"],
        execute: async () => {
          throw new GatewayError(
            "TOOL_EXECUTION_FAILED",
            `capability detail ${upstreamDetail}`,
            502,
          );
        },
      }),
      defineTool({
        name: "mutate",
        description: "mutate",
        inputSchema: z.object({}).strict(),
        capabilityLevel: "L1",
        requiredScopes: ["git:write"],
        execute: async () => {
          mutations += 1;
          throw new GatewayError("NOT_FOUND", `capability detail ${upstreamDetail}`, 404);
        },
      }),
    ];
  }

  function toolsConfig(names: string[]) {
    return Object.fromEntries(
      names.map((name) => [
        name,
        {
          capabilityLevel: name === "mutate" ? "L1" : "L0",
          requiredScopes: name === "mutate" ? ["git:write"] : ["git:read"],
        },
      ]),
    );
  }

  async function startGateway(url: string, names: string[], upstreamToken: boolean) {
    const gateway = await createGateway(
      parseConfig(
        {
          gateway: { port: 0, healthIntervalMs: 60_000 },
          auth: { identities: [{ id: "admin", tokenEnv: "ADMIN", roles: ["admin"] }] },
          audit: { path: join(directory, "audit.jsonl") },
          servers: [
            {
              id: "capability",
              name: "Capability",
              transport: "streamable-http",
              url,
              ...(upstreamToken ? { authTokenEnv: "UPSTREAM" } : {}),
              timeoutMs: 1000,
              tools: toolsConfig(names),
            },
          ],
        },
        environment,
      ),
      environment,
    );
    cleanups.push(() => gateway.close());
    const client = await connectClient(await gateway.listen(), testTokens.admin);
    cleanups.push(() => client.close());
    return client;
  }

  it("surfaces allowlisted capability error codes at the client", async () => {
    const fixture = await startFixture(capabilityTools());
    cleanups.push(fixture.close);
    const client = await startGateway(
      fixture.url,
      [
        ...adoptedFailures.map(([name]) => name),
        ...collapsedFailures.map(([name]) => name),
        "execute",
        "mutate",
      ],
      true,
    );
    for (const [name, code] of adoptedFailures) {
      const result = await client.callTool({ name: `capability.${name}`, arguments: {} });
      expect(result.isError).toBe(true);
      expect(result._meta?.["gateway/error"]).toMatchObject({ code, retryable: false });
      expect(JSON.stringify(result)).not.toContain(upstreamDetail);
    }
    for (const name of [...collapsedFailures.map(([name]) => name), "execute"]) {
      const result = await client.callTool({ name: `capability.${name}`, arguments: {} });
      expect(result.isError).toBe(true);
      expect(result._meta?.["gateway/error"]).toMatchObject({
        code: "TOOL_EXECUTION_FAILED",
        message: fallbackMessage,
        retryable: false,
      });
      expect(JSON.stringify(result)).not.toContain(upstreamDetail);
    }
  });

  it("keeps a capability result without usable meta collapsed", async () => {
    const handler = createMcpHandler(() => {
      const server = new Server(
        { name: "raw-upstream", version: "1.0.0" },
        { capabilities: { tools: {} } },
      );
      const names = ["plain", "textmeta", "wrongtype", "nullmeta"];
      server.setRequestHandler("tools/list", async () => ({
        tools: names.map((name) => ({
          name,
          inputSchema: { type: "object", properties: {}, additionalProperties: false },
        })),
      }));
      server.setRequestHandler("tools/call", async (request) => {
        const content = upstreamErrorContent();
        switch (request.params.name) {
          case "textmeta":
            return { isError: true, content, _meta: { "gateway/error": "NOT_FOUND" } };
          case "wrongtype":
            return {
              isError: true,
              content,
              _meta: { "gateway/error": { code: 404, message: upstreamDetail } },
            };
          case "nullmeta":
            return { isError: true, content, _meta: { "gateway/error": null } };
          default:
            return { isError: true, content };
        }
      });
      return server;
    });
    const nodeHandler = toNodeHandler(handler);
    const upstream = createServer((request, response) => {
      void nodeHandler(request, response);
    });
    cleanups.push(() => handler.close());
    cleanups.push(() => closeHttp(upstream));
    const client = await startGateway(
      await listenHttp(upstream, "127.0.0.1", 0),
      ["plain", "textmeta", "wrongtype", "nullmeta"],
      false,
    );
    for (const name of ["plain", "textmeta", "wrongtype", "nullmeta"]) {
      const result = await client.callTool({ name: `capability.${name}`, arguments: {} });
      expect(result.isError).toBe(true);
      expect(result._meta?.["gateway/error"]).toMatchObject({
        code: "TOOL_EXECUTION_FAILED",
        message: fallbackMessage,
        retryable: false,
      });
      expect(JSON.stringify(result)).not.toContain(upstreamDetail);
    }
  });

  it("does not retry a mutation that returned a capability error", async () => {
    const fixture = await startFixture(capabilityTools());
    cleanups.push(fixture.close);
    const client = await startGateway(fixture.url, ["mutate"], true);
    const result = await client.callTool({ name: "capability.mutate", arguments: {} });
    expect(mutations).toBe(1);
    expect(result.isError).toBe(true);
    expect(result._meta?.["gateway/error"]).toMatchObject({
      code: "NOT_FOUND",
      retryable: false,
    });
    const audit = (await readFile(join(directory, "audit.jsonl"), "utf8"))
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line))
      .filter((event) => event.tool === "capability.mutate");
    expect(audit.map((event) => event.phase)).toEqual(["start", "finish"]);
    expect(audit[1]).toMatchObject({ status: "error", errorCode: "NOT_FOUND" });
  });
});
