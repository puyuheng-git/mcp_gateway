import type { CallToolResult } from "@modelcontextprotocol/client";
import {
  type GatewayActor,
  gatewayActorMetaKey,
  gatewayModerateMetaKey,
} from "../capabilities/call-context.js";
import { type ErrorCode, GatewayError, statusForCode } from "../errors.js";
import type { ServerRegistry } from "../registry/server-registry.js";
import type { RegisteredTool } from "../registry/tool-registry.js";

/**
 * Capability codes the gateway is willing to adopt from an upstream tool
 * result. Everything else stays TOOL_EXECUTION_FAILED so an upstream cannot
 * claim a gateway-only code (POLICY_DENIED, APPROVAL_REQUIRED, ...) or a
 * success-ish state.
 */
const upstreamErrorMessages = new Map<ErrorCode, string>([
  ["NOT_FOUND", "The upstream tool reported that the requested resource was not found"],
  ["INVALID_ARGUMENT", "The upstream tool rejected the request arguments"],
  ["AUTHORIZATION_DENIED", "The upstream tool denied the request"],
  ["RATE_LIMITED", "The upstream tool is rate limited"],
]);

function upstreamFailure(result: CallToolResult): GatewayError {
  const meta: unknown = result._meta;
  const payload =
    typeof meta === "object" && meta !== null && !Array.isArray(meta)
      ? (meta as Record<string, unknown>)["gateway/error"]
      : undefined;
  const code =
    typeof payload === "object" && payload !== null && !Array.isArray(payload)
      ? (payload as { code?: unknown }).code
      : undefined;
  const message =
    typeof code === "string" ? upstreamErrorMessages.get(code as ErrorCode) : undefined;
  if (message !== undefined)
    return new GatewayError(code as ErrorCode, message, statusForCode(code as ErrorCode));
  return new GatewayError(
    "TOOL_EXECUTION_FAILED",
    "The upstream tool reported an execution failure",
    502,
  );
}

export class McpProxy {
  constructor(
    private readonly servers: ServerRegistry,
    private readonly shutdown: AbortSignal,
  ) {}

  async call(
    tool: RegisteredTool,
    args: Record<string, unknown>,
    cancelled: AbortSignal,
    actor: GatewayActor,
  ): Promise<CallToolResult> {
    const client = this.servers.client(tool.serverId);
    const signal = AbortSignal.any([cancelled, this.shutdown, AbortSignal.timeout(tool.timeoutMs)]);
    try {
      signal.throwIfAborted();
      const result = await client.callTool(
        {
          name: tool.upstreamName,
          arguments: args,
          _meta: {
            [gatewayActorMetaKey]: actor.id,
            [gatewayModerateMetaKey]: actor.moderate,
          },
        },
        {
          toolDefinition: { ...tool.definition, name: tool.upstreamName },
          signal,
          timeout: tool.timeoutMs + 100,
          maxTotalTimeout: tool.timeoutMs + 100,
          resetTimeoutOnProgress: false,
        },
      );
      if (result.isError) throw upstreamFailure(result);
      return result;
    } catch (error) {
      if (signal.aborted)
        throw new GatewayError(
          "TIMEOUT",
          "The upstream call timed out or was cancelled; execution may have occurred",
          504,
        );
      if (error instanceof GatewayError) throw error;
      throw new GatewayError(
        "TOOL_EXECUTION_FAILED",
        "The upstream tool call failed; execution may have occurred",
        502,
      );
    }
  }
}
