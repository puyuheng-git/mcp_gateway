import {
  createServer,
  type IncomingHttpHeaders,
  type Server,
  type ServerResponse,
} from "node:http";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ZodError } from "zod";
import { type BlogOptions, createBlogTools } from "../src/capabilities/blog/tools.js";
import { gatewayCallActor } from "../src/capabilities/call-context.js";
import type { CapabilityTool } from "../src/capabilities/types.js";
import { type ErrorCode, GatewayError } from "../src/errors.js";

const apiToken = "independent-blog-api-token";
const privateDetails = "private-upstream-body-and-credentials";
const maximumResponseBytes = 1_048_576;
const articleId = "123";
const articleSlug = "article_123-en";
const apiData = { code: 0, message: "success", data: { id: 123, title: "API article" } };
const toolCalls = [
  {
    name: "blog.search",
    args: { q: "Go & Node/中文?draft=#", page: 2, pageSize: 7 },
    method: "GET",
    collection: "articles",
    suffix: "",
    body: undefined,
  },
  {
    name: "blog.get",
    args: { id: articleSlug },
    method: "GET",
    collection: "articles",
    suffix: `/${articleSlug}`,
    body: undefined,
  },
  {
    name: "blog.categories",
    args: {},
    method: "GET",
    collection: "categories",
    suffix: "",
    body: undefined,
  },
  {
    name: "blog.tags",
    args: {},
    method: "GET",
    collection: "tags",
    suffix: "",
    body: undefined,
  },
  {
    name: "blog.create",
    args: {
      title: "  New article  ",
      content: "# Body\n\nPreserve whitespace.\n",
      slug: "new-article",
      categoryId: 31,
      tagIds: [1, 2],
    },
    method: "POST",
    collection: "articles",
    suffix: "",
    body: {
      title: "New article",
      content: "# Body\n\nPreserve whitespace.\n",
      slug: "new-article",
      categoryId: 31,
      tagIds: [1, 2],
    },
  },
  {
    name: "blog.update",
    args: {
      id: articleId,
      title: "Updated",
      content: "Updated body",
      slug: "updated-article",
      clearTags: true,
    },
    method: "PATCH",
    collection: "articles",
    suffix: `/${articleId}`,
    body: {
      title: "Updated",
      content: "Updated body",
      slug: "updated-article",
      clearTags: true,
    },
  },
  {
    name: "blog.publish",
    args: { id: articleId },
    method: "POST",
    collection: "articles",
    suffix: `/${articleId}/publish`,
    body: undefined,
  },
  {
    name: "blog.unpublish",
    args: { id: articleId },
    method: "POST",
    collection: "articles",
    suffix: `/${articleId}/unpublish`,
    body: undefined,
  },
] as const;

const slugWrites: Array<[string, Record<string, unknown>, string, string]> = [
  ["blog.update", { id: articleSlug, title: "Updated" }, "PATCH", `/${articleSlug}`],
  ["blog.publish", { id: articleSlug }, "POST", `/${articleSlug}/publish`],
  ["blog.unpublish", { id: articleSlug }, "POST", `/${articleSlug}/unpublish`],
];

interface ReceivedRequest {
  method: string | undefined;
  url: string;
  headers: IncomingHttpHeaders;
  body: string;
}

let server: Server;
let baseUrl: string;
let requests: ReceivedRequest[];
let respond: (response: ServerResponse) => void;

beforeEach(async () => {
  requests = [];
  respond = (response) => {
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify(apiData));
  };
  server = createServer((request, response) => {
    let body = "";
    request.setEncoding("utf8");
    request.on("data", (chunk: string) => {
      body += chunk;
    });
    request.on("end", () => {
      requests.push({
        method: request.method,
        url: request.url ?? "",
        headers: request.headers,
        body,
      });
      respond(response);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Local HTTP fixture did not bind");
  baseUrl = `http://127.0.0.1:${address.port}`;
});

afterEach(async () => {
  const closed = new Promise<void>((resolve, reject) => {
    server.close((error) => (error ? reject(error) : resolve()));
  });
  server.closeAllConnections();
  await closed;
});

function tools(options: BlogOptions = {}): CapabilityTool[] {
  return createBlogTools({ baseUrl, token: apiToken, ...options });
}

function tool(name: string, options: BlogOptions = {}): CapabilityTool {
  const selected = tools(options).find((candidate) => candidate.name === name);
  if (!selected) throw new Error(`Missing Blog tool: ${name}`);
  return selected;
}

function execute(name: string, args: unknown, options: BlogOptions = {}): Promise<unknown> {
  return gatewayCallActor.run({ id: "author", moderate: false }, () =>
    tool(name, options).execute(args, new AbortController().signal),
  );
}

async function expectFailure(result: Promise<unknown>, code: ErrorCode, status: number) {
  const failure: unknown = await result.catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(GatewayError);
  expect(failure).toMatchObject({ code, status, retryable: false });
  const serialized = `${String(failure)} ${JSON.stringify(failure)}`;
  for (const secret of [apiToken, privateDetails, baseUrl]) {
    expect(serialized).not.toContain(secret);
  }
}

describe("Blog MCP HTTP adapter", () => {
  it("discovers all nine tools without API configuration", () => {
    const discovered = createBlogTools({});
    expect(
      discovered.map(({ name, capabilityLevel, requiredScopes, idempotent }) => ({
        name,
        capabilityLevel,
        requiredScopes,
        idempotent,
      })),
    ).toEqual([
      {
        name: "blog.search",
        capabilityLevel: "L0",
        requiredScopes: ["blog:read"],
        idempotent: true,
      },
      { name: "blog.get", capabilityLevel: "L0", requiredScopes: ["blog:read"], idempotent: true },
      {
        name: "blog.categories",
        capabilityLevel: "L0",
        requiredScopes: ["blog:read"],
        idempotent: true,
      },
      {
        name: "blog.tags",
        capabilityLevel: "L0",
        requiredScopes: ["blog:read"],
        idempotent: true,
      },
      {
        name: "blog.viewer",
        capabilityLevel: "L0",
        requiredScopes: ["blog:read"],
        idempotent: true,
      },
      {
        name: "blog.create",
        capabilityLevel: "L1",
        requiredScopes: ["blog:write"],
        idempotent: false,
      },
      {
        name: "blog.update",
        capabilityLevel: "L1",
        requiredScopes: ["blog:write"],
        idempotent: false,
      },
      {
        name: "blog.publish",
        capabilityLevel: "L2",
        requiredScopes: ["blog:write"],
        idempotent: false,
      },
      {
        name: "blog.unpublish",
        capabilityLevel: "L2",
        requiredScopes: ["blog:write"],
        idempotent: false,
      },
    ]);
    expect(requests).toHaveLength(0);
  });

  it("reports the moderate visibility lens without contacting the blog", async () => {
    const result = await gatewayCallActor.run({ id: "moderator", moderate: true }, () =>
      tool("blog.viewer").execute({}, new AbortController().signal),
    );
    expect(result).toMatchObject({
      actor: "moderator",
      moderate: true,
      articleVisibility: "all-statuses",
    });
    expect((result as { note: string }).note).toContain("every status");
    expect(JSON.stringify(result)).not.toContain(apiToken);
    expect(JSON.stringify(result)).not.toContain(privateDetails);
    expect(requests).toHaveLength(0);
  });

  it("reports the published-and-own lens for a normal actor", async () => {
    const result = await execute("blog.viewer", {});
    expect(result).toMatchObject({
      actor: "author",
      moderate: false,
      articleVisibility: "published-and-own",
    });
    expect((result as { note: string }).note).toContain("plus the caller's own drafts");
    expect(JSON.stringify(result)).not.toContain(apiToken);
    expect(requests).toHaveLength(0);
  });

  it("falls back to published-only without throwing when no actor is in scope", async () => {
    const result = await tool("blog.viewer").execute({}, new AbortController().signal);
    expect(result).toMatchObject({
      actor: null,
      moderate: false,
      articleVisibility: "published-only",
    });
    expect((result as { note: string }).note).toContain("no calling identity");
    expect(JSON.stringify(result)).not.toContain(apiToken);
    expect(requests).toHaveLength(0);
  });

  it.each(toolCalls)("fails closed on missing configuration for $name", async ({ name, args }) => {
    for (const options of [{}, { token: apiToken }, { baseUrl }, { baseUrl, token: "" }]) {
      const selected = createBlogTools(options).find((candidate) => candidate.name === name);
      expect(selected).toBeDefined();
      if (!selected) throw new Error("Missing discoverable tool");
      await expectFailure(
        selected.execute(args, new AbortController().signal),
        "MCP_SERVER_UNAVAILABLE",
        503,
      );
    }
    expect(requests).toHaveLength(0);
  });

  it.each(toolCalls)(
    "maps $name to the configured HTTP method, path, token and body",
    async ({ name, args, method, collection, suffix, body }) => {
      await expect(
        execute(name, args, { baseUrl: `${baseUrl}/go-service/`, articlesPath: "/v2/articles/" }),
      ).resolves.toEqual(apiData);
      expect(requests).toHaveLength(1);
      const received = requests[0];
      expect(received).toBeDefined();
      if (!received) throw new Error("Request was not received");
      const url = new URL(received.url, baseUrl);
      expect(url.pathname).toBe(`/go-service/v2/${collection}${suffix}`);
      expect(received.method).toBe(method);
      expect(received.headers.authorization).toBe(`Bearer ${apiToken}`);
      expect(received.headers["x-gateway-actor"]).toBe("author");
      expect(received.headers["x-gateway-moderate"]).toBe("false");
      if (body) {
        expect(JSON.parse(received.body)).toEqual(body);
      } else {
        expect(received.body).toBe("");
      }
      if (name === "blog.search") {
        expect(Object.fromEntries(url.searchParams)).toEqual({
          keyword: "Go & Node/中文?draft=#",
          q: "Go & Node/中文?draft=#",
          page: "2",
          pageSize: "7",
        });
      }
    },
  );

  it("uses keyword defaults and the MCP articles path", async () => {
    await execute("blog.search", {});
    expect(requests.map(({ url }) => url)).toEqual([
      "/api/v1/mcp/articles?keyword=&q=&page=1&pageSize=20",
    ]);
  });

  it("forwards categoryId and tagId search filters", async () => {
    await execute("blog.search", { q: "go", categoryId: 31, tagId: 7 });
    const url = new URL(requests[0]?.url ?? "", baseUrl);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      keyword: "go",
      q: "go",
      page: "1",
      pageSize: "20",
      categoryId: "31",
      tagId: "7",
    });
  });

  it("forwards publishFrom, publishTo, sort and order search params", async () => {
    await execute("blog.search", {
      publishFrom: "2026-02-01T00:00:00+08:00",
      publishTo: "2026-03-01T00:00:00Z",
      sort: "publishAt",
      order: "asc",
    });
    const url = new URL(requests[0]?.url ?? "", baseUrl);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      keyword: "",
      q: "",
      page: "1",
      pageSize: "20",
      publishFrom: "2026-02-01T00:00:00+08:00",
      publishTo: "2026-03-01T00:00:00Z",
      sort: "publishAt",
      order: "asc",
    });
    expect(url.searchParams.has("since")).toBe(false);
    expect(url.searchParams.has("until")).toBe(false);
  });

  it.each(["asc", "desc"])(
    "rejects order %s without sort before the blog would answer 40000",
    async (order) => {
      await expect(execute("blog.search", { order })).rejects.toBeInstanceOf(ZodError);
      expect(requests).toHaveLength(0);
    },
  );

  it.each([
    ["sort", "createdAt"],
    ["sort", "desc"],
    ["order", "up"],
    ["order", "asc"],
    ["publishFrom", "yesterday"],
    ["publishTo", "2026-02-01"],
    ["publishFrom", "2026-13-45T00:00:00Z"],
  ])("rejects an invalid blog.search %s before HTTP", async (field, value) => {
    await expect(execute("blog.search", { [field]: value })).rejects.toBeInstanceOf(ZodError);
    expect(requests).toHaveLength(0);
  });

  it.each([
    ["blog.categories", "categories"],
    ["blog.tags", "tags"],
  ])("derives the %s path from the articles path", async (name, segment) => {
    await execute(name, {}, { articlesPath: "/api/v1/mcp/articles/" });
    expect(requests.map(({ url, method }) => ({ url, method }))).toEqual([
      { url: `/api/v1/mcp/${segment}`, method: "GET" },
    ]);
  });

  it.each(["blog.categories", "blog.tags"])(
    "maps %s upstream failures without leaking details",
    async (name) => {
      respond = (response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: 40900, message: privateDetails, data: {} }));
      };
      await expectFailure(execute(name, {}), "TOOL_EXECUTION_FAILED", 502);

      respond = (response) => {
        response.writeHead(503, { "content-type": "application/json" });
        response.end(JSON.stringify({ message: privateDetails }));
      };
      await expectFailure(execute(name, {}), "TOOL_EXECUTION_FAILED", 502);
    },
  );

  it.each(slugWrites)("accepts an article slug for %s", async (name, args, method, suffix) => {
    await expect(execute(name, args)).resolves.toEqual(apiData);
    expect(requests[0]?.method).toBe(method);
    expect(requests[0]?.url).toBe(`/api/v1/mcp/articles${suffix}`);
  });

  it.each(slugWrites)(
    "maps a slug business failure for %s without leaking details",
    async (name, args) => {
      respond = (response) => {
        response.writeHead(200, { "content-type": "application/json" });
        response.end(JSON.stringify({ code: 40000, message: privateDetails, data: {} }));
      };
      await expectFailure(execute(name, args), "TOOL_EXECUTION_FAILED", 502);
    },
  );

  it("requires categoryId or categorySlug on create", async () => {
    await expect(
      execute("blog.create", { title: "Title", content: "Content" }),
    ).rejects.toBeInstanceOf(ZodError);
    expect(requests).toHaveLength(0);
  });

  it("accepts categorySlug on create", async () => {
    await execute("blog.create", {
      title: "Title",
      content: "Content",
      categorySlug: "tech-insight",
    });
    expect(JSON.parse(requests[0]?.body ?? "null")).toEqual({
      title: "Title",
      content: "Content",
      categorySlug: "tech-insight",
    });
  });

  it.each([{ title: "Title only" }, { content: "Content only" }, { clearTags: true }])(
    "patches only the supplied field (%j)",
    async (fields) => {
      await expect(execute("blog.update", { id: articleId, ...fields })).resolves.toEqual(apiData);
      expect(requests[0]?.method).toBe("PATCH");
      expect(requests[0]?.url).toBe(`/api/v1/mcp/articles/${articleId}`);
      expect(JSON.parse(requests[0]?.body ?? "null")).toEqual(fields);
    },
  );

  it("rejects blog writes that have no gateway actor before calling the API", async () => {
    await expectFailure(
      tool("blog.update").execute({ id: articleId, title: "Nope" }, new AbortController().signal),
      "AUTHORIZATION_DENIED",
      403,
    );
    await expectFailure(
      tool("blog.publish").execute({ id: articleId }, new AbortController().signal),
      "AUTHORIZATION_DENIED",
      403,
    );
    await expectFailure(
      tool("blog.unpublish").execute({ id: articleId }, new AbortController().signal),
      "AUTHORIZATION_DENIED",
      403,
    );
    expect(requests).toHaveLength(0);
  });

  it("unpublishes an article and passes the returned article through", async () => {
    const unpublishResponse = {
      code: 0,
      message: "success",
      data: {
        id: 123,
        slug: articleSlug,
        status: 0,
        title: "API article",
        url: `https://blog.example/post/${articleSlug}`,
      },
    };
    respond = (response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(unpublishResponse));
    };
    await expect(execute("blog.unpublish", { id: articleId })).resolves.toEqual(unpublishResponse);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe(`/api/v1/mcp/articles/${articleId}/unpublish`);
    expect(requests[0]?.body).toBe("");
  });

  it("passes a published article object through", async () => {
    const published = {
      code: 0,
      message: "success",
      data: {
        id: 123,
        slug: articleSlug,
        status: 1,
        title: "API article",
        url: `https://blog.example/post/${articleSlug}`,
      },
    };
    respond = (response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(published));
    };
    await expect(execute("blog.publish", { id: articleId })).resolves.toEqual(published);
    expect(requests[0]?.method).toBe("POST");
    expect(requests[0]?.url).toBe(`/api/v1/mcp/articles/${articleId}/publish`);
  });

  it("treats unpublishing an already-draft article as an idempotent success", async () => {
    const draft = {
      code: 0,
      message: "success",
      data: {
        id: 123,
        slug: articleSlug,
        status: 0,
        url: `https://blog.example/post/${articleSlug}`,
      },
    };
    respond = (response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(draft));
    };
    await expect(execute("blog.unpublish", { id: articleId })).resolves.toEqual(draft);
    await expect(execute("blog.unpublish", { id: articleSlug })).resolves.toEqual(draft);
    expect(requests.map(({ method, url }) => ({ method, url }))).toEqual([
      { method: "POST", url: `/api/v1/mcp/articles/${articleId}/unpublish` },
      { method: "POST", url: `/api/v1/mcp/articles/${articleSlug}/unpublish` },
    ]);
  });

  it("maps an unpublish ownership denial to authorization denied without leaking details", async () => {
    respond = (response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: 40300, message: privateDetails, data: {} }));
    };
    await expectFailure(execute("blog.unpublish", { id: articleId }), "AUTHORIZATION_DENIED", 403);
  });

  it("turns an ownership denial into authorization denied without leaking details", async () => {
    respond = (response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: 40300, message: privateDetails, data: {} }));
    };
    await expectFailure(
      execute("blog.update", { id: articleId, title: "Updated" }),
      "AUTHORIZATION_DENIED",
      403,
    );
  });

  it("treats an unknown envelope code as a tool failure without leaking details", async () => {
    respond = (response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: 40900, message: privateDetails, data: {} }));
    };
    await expectFailure(execute("blog.get", { id: articleSlug }), "TOOL_EXECUTION_FAILED", 502);
  });

  it.each([
    ["blog.get", { id: articleSlug }],
    ["blog.update", { id: articleId, title: "Updated" }],
    ["blog.unpublish", { id: articleId }],
    ["blog.publish", { id: articleId }],
  ])("maps business code 40400 from %s to not found", async (name, args) => {
    respond = (response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ code: 40400, message: privateDetails, data: {} }));
    };
    await expectFailure(execute(name, args), "NOT_FOUND", 404);
  });

  it.each([undefined, apiToken])(
    "allows explicitly unauthenticated APIs without inventing a token (%s)",
    async (token) => {
      await execute("blog.search", {}, { requireAuth: false, token });
      expect(requests).toHaveLength(1);
      expect(requests[0]?.headers.authorization).toBe(token ? `Bearer ${token}` : undefined);
    },
  );

  it("rejects invalid create/update/publish/unpublish arguments before HTTP", async () => {
    const cases: Array<[string, unknown]> = [
      ["blog.create", { title: "Title", content: "body" }],
      ["blog.create", { title: "", content: "body", categoryId: 1 }],
      ["blog.update", { id: articleId }],
      ["blog.update", { id: "bad/slug", title: "Valid" }],
      ["blog.publish", { id: "" }],
      ["blog.publish", { id: articleId, token: "inbound" }],
      ["blog.unpublish", { id: "bad/slug" }],
      ["blog.unpublish", { id: "a".repeat(129) }],
      ["blog.search", { sort: "desc" }],
      ["blog.search", { order: "ascending" }],
      ["blog.search", { publishFrom: "2026-02-01 00:00:00" }],
      ["blog.search", { since: "2026-02-01T00:00:00Z" }],
      ["blog.search", { until: "2026-02-01T00:00:00Z" }],
      ["blog.search", { categorySlug: "tech-insight" }],
      ["blog.search", { categoryId: 0 }],
      ["blog.categories", { page: 1 }],
    ];
    for (const [name, args] of cases) {
      await expect(execute(name, args)).rejects.toBeInstanceOf(ZodError);
    }
    expect(requests).toHaveLength(0);
  });

  it("rejects a 129-character slug on create and update before HTTP", async () => {
    const tooLong = "a".repeat(129);
    await expect(
      execute("blog.create", { title: "Title", content: "Content", categoryId: 1, slug: tooLong }),
    ).rejects.toBeInstanceOf(ZodError);
    await expect(execute("blog.update", { id: articleId, slug: tooLong })).rejects.toBeInstanceOf(
      ZodError,
    );
    expect(requests).toHaveLength(0);

    const longestReadable = "a".repeat(128);
    await execute("blog.create", {
      title: "Title",
      content: "Content",
      categoryId: 1,
      slug: longestReadable,
    });
    expect(JSON.parse(requests[0]?.body ?? "null")).toMatchObject({ slug: longestReadable });
  });

  it("rejects status 2 on update before the blog can answer 40000", async () => {
    await expect(execute("blog.update", { id: articleId, status: 2 })).rejects.toBeInstanceOf(
      ZodError,
    );
    await expect(execute("blog.update", { id: articleId, status: 1.5 })).rejects.toBeInstanceOf(
      ZodError,
    );
    expect(requests).toHaveLength(0);
  });

  it("rejects oversized declared length and non-json payloads", async () => {
    respond = (response) => {
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(maximumResponseBytes + 1),
      });
      response.end("{}");
    };
    await expectFailure(execute("blog.search", {}), "TOOL_EXECUTION_FAILED", 502);

    respond = (response) => {
      response.writeHead(200, { "content-type": "text/plain" });
      response.end("ok");
    };
    await expectFailure(execute("blog.search", {}), "TOOL_EXECUTION_FAILED", 502);
  });

  it.each([401, 403])("maps %s to unavailable without leaking body", async (status) => {
    respond = (response) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: privateDetails }));
    };
    await expectFailure(execute("blog.search", {}), "MCP_SERVER_UNAVAILABLE", 503);
  });

  it.each([500, 502, 504])("maps upstream %s to tool failure", async (status) => {
    respond = (response) => {
      response.writeHead(status, { "content-type": "application/json" });
      response.end(JSON.stringify({ message: privateDetails }));
    };
    await expectFailure(execute("blog.search", {}), "TOOL_EXECUTION_FAILED", 502);
  });

  it("cancels in-flight requests when the caller aborts", async () => {
    const controller = new AbortController();
    respond = () => {
      controller.abort();
    };
    await expectFailure(tool("blog.search").execute({}, controller.signal), "TIMEOUT", 504);
  });
});
