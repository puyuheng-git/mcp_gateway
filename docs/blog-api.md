# Blog MCP HTTP API 约定

Blog MCP 是博客 Go 服务 `/api/v1/mcp` 的薄适配器。业务校验、分类/标签解析与审计在博客侧完成。

## 地址与认证

| 变量 | 说明 |
|---|---|
| `BLOG_API_URL` | 博客 API 根地址，例如 `http://127.0.0.1:8080` |
| `BLOG_ARTICLES_PATH` | 默认 `/api/v1/mcp/articles` |
| `BLOG_API_TOKEN` / `BLOG_API_TOKEN_FILE` | 博客配置的 MCP 服务 Token（`BLOG_MCP_TOKEN`），不是管理员 JWT |
| `BLOG_REQUIRE_AUTH` | 默认 `true` |

请求发送 MCP 服务 Bearer Token，不使用 Gateway 用户 Token。Gateway 另外附带调用者：

| Header | 值 |
|---|---|
| `X-Gateway-Actor` | Gateway 身份 id，`^[A-Za-z0-9_-]{1,64}$` |
| `X-Gateway-Moderate` | 仅 `true` 表示具备 `blog:moderate` |

创建时作者只取 `X-Gateway-Actor`，请求体里的作者字段无效。缺少调用者时写入返回业务码 `40100`。非作者且非 moderate 的更新、发布或下线返回 `40300`。读取时，已发布文章对所有调用者可见；草稿只对作者和 moderate 可见，其他人得到 `40400`。没有作者的旧文章可以读（若已发布）。`authorId` 为空的文章属于无主文章：博客服务允许任何持有 MCP 服务 Token 的调用者写入，Gateway 自身不做归属检查，`40300` 只来自博客。

## 路由映射

| Tool | HTTP | 说明 |
|---|---|---|
| `blog.search` | `GET .../articles?keyword=&q=&page=&pageSize=&categoryId=&tagId=&publishFrom=&publishTo=&sort=&order=` | `q` 会映射为 `keyword`（并双写兼容）；过滤与排序见下 |
| `blog.get` | `GET .../articles/:idOrSlug` | 数字按 id，否则按 slug（含草稿） |
| `blog.categories` | `GET .../categories` | 只读列表，路径由 `BLOG_ARTICLES_PATH` 推导 |
| `blog.tags` | `GET .../tags` | 只读列表，路径由 `BLOG_ARTICLES_PATH` 推导 |
| `blog.viewer` | 无 HTTP | 读取调用者可见性镜头，不发出任何请求 |
| `blog.create` | `POST .../articles` | 见下方 body |
| `blog.update` | `PATCH .../articles/:idOrSlug` | 局部字段，服务端合并 |
| `blog.publish` | `POST .../articles/:idOrSlug/publish` | 无请求体；返回文章对象 |
| `blog.unpublish` | `POST .../articles/:idOrSlug/unpublish` | 无请求体；幂等；返回文章对象 |

`blog.categories` 与 `blog.tags` 使用 `BLOG_ARTICLES_PATH` 的兄弟路径：把最后一段改为 `categories` 或 `tags`。默认为 `/api/v1/mcp/articles`，因此推导出 `/api/v1/mcp/categories` 与 `/api/v1/mcp/tags`；自定义父路径同样适用，推导结果仍经过路径分段校验。

`blog.viewer` 不访问博客，也不发任何请求；它只读取 Gateway 的调用上下文，返回 `{ "actor": <身份 id 或 null>, "moderate": <boolean>, "articleVisibility": "all-statuses" | "published-and-own" | "published-only", "note": "..." }`。`moderate=true` 时列表镜头是所有状态，非 moderate 时是已发布加自己的草稿；无调用者时回退为 `published-only`，不报错。

`blog.update`、`blog.publish` 与 `blog.unpublish` 接受数字 id 或 slug（均为 1–128 位 ASCII 字母、数字、下划线、连字符），解析规则与 `blog.get` 相同。博客侧 slug 解析、`unpublish` 路由及本轮响应变化随 `fix-mcp-articles-api` 分支提供；在该分支合入并部署前，传 slug 的写操作仍会被博客以业务码 `40000` 拒绝，Gateway 只返回脱敏后的 `TOOL_EXECUTION_FAILED`，`unpublish` 路由尚不存在。

## 列表过滤与排序

`blog.search` 的列表总量是身份相关的：持 `blog:moderate` 的调用者看到全部状态的文章，`total` 覆盖所有草稿与已发布文章；普通调用者看到“已发布文章 + 自己未发布的草稿”，`total` 也只统计这两部分，其他人的草稿不计入。响应本身不带镜头标识，调用方若需要区分，先调用 `blog.viewer`：`moderate=true` 对应 `articleVisibility=all-statuses`，`moderate=false` 对应 `published-and-own`。

`blog.search` 可选 `publishFrom` / `publishTo`，按 `published_at` 做闭区间过滤；未发布文章（`published_at` 为空）不参与过滤。Gateway 只接受带显式时区偏移的 RFC3339，例如 `2026-02-01T00:00:00+08:00` 或 `2026-02-01T00:00:00Z`；格式不合法会在发出 HTTP 请求前被拒绝。博客侧还接受 `YYYY-MM-DD HH:mm:ss` 与 `YYYY-MM-DD`，但 Gateway 不转发这两种更宽松的形式。

`sort` 取 `publishAt` 或 `viewCount`，`order` 取 `asc` 或 `desc`。两者都省略时由博客使用默认顺序（`desc`）；只传 `order` 不传 `sort` 会被 Gateway 在发出请求前拒绝，博客对该组合返回 `40000`。Gateway 只发送 `publishFrom` / `publishTo` / `sort` / `order`，不发送博客的同义别名 `since` / `until`。

## 分类与标签

`blog.categories` 与 `blog.tags` 原样透传上游 JSON，不重排、不过滤，也不改写 `articleCount`。刚 seed 的标签 `articleCount` 可能为 `0`，Gateway 与调用方都不应以它过滤或排序。

`blog.categories` 返回的分类不区分 `status`：草稿、停用的分类也会出现在列表里。调用方若只要可见分类，必须自行按 `status === 1` 过滤；Gateway 不做这层过滤。

## Create body

```json
{
  "title": "标题",
  "content": "正文",
  "slug": "optional-slug",
  "summary": "optional",
  "cover": "optional",
  "categoryId": 31,
  "categorySlug": "tech-insight",
  "tagIds": [1],
  "tagSlugs": ["ai"],
  "status": 0
}
```

`categoryId` 与 `categorySlug` 至少提供一个。`status`：`0` 草稿，`1` 发布。

## Update body

至少提供一个字段。支持 `title` / `content` / `slug` / `summary` / `cover` / `categoryId` / `categorySlug` / `tagIds` / `tagSlugs` / `clearTags` / `status`。`id` 可以为数字 id 或 1–128 位 ASCII 字母、数字、下划线、连字符组成的 slug。

## 响应

业务信封 `{ "code", "message", "data" }`。HTTP 200 且 `code != 0` 时，适配器不回传上游 message，只按下表映射：

| 业务码 | Gateway 错误 | HTTP | 说明 |
|---|---|---|---|
| `40100` | `AUTHENTICATION_FAILED` | 401 | 缺少调用者 |
| `40300` | `AUTHORIZATION_DENIED` | 403 | 非作者且非 moderate 的写入 |
| `40400` | `NOT_FOUND` | 404 | 按 id 或 slug 找不到文章，或调用者无权读取的草稿 |
| 其他非零 | `TOOL_EXECUTION_FAILED` | 502 | 其余业务失败，包含尚不支持的请求 |

这些错误码会穿过 Gateway 到达 MCP 客户端：`NOT_FOUND`、`INVALID_ARGUMENT`、`AUTHORIZATION_DENIED`、`RATE_LIMITED` 在 `tools/call` 的 `_meta["gateway/error"].code` 中保留原错误码，message 由 Gateway 重新生成为通用文案，博客返回的 message 不会出现。`tools/call` 的工具失败是 MCP 错误结果，HTTP 状态仍为 200，客户端应按 `code` 判断；上表的 404/403/502 仅描述 Gateway 内部 `statusForCode` 映射，不是工具失败的响应状态。其余能力侧失败（例如 `MCP_SERVER_UNAVAILABLE`）仍收敛为 `TOOL_EXECUTION_FAILED`。

文章响应为文章本体加 `url`：`create`、`get`、列表 `data.list[]` 的每一项、`update`、`publish` 与 `unpublish` 都带该字段。`url` 由博客的 `seo.siteURL` 拼成 `<site>/post/<slug>`，未配置时回退到本次请求的 Host；未发布文章的 `url` 暂时不可访问。`publish` 与 `unpublish` 从原先的空 `data` 改为返回完整文章对象，`unpublish` 对已是草稿的文章仍返回 `code = 0`。

## 接入清单

1. 博客 `config.yaml` / `BLOG_MCP_TOKEN` 配置非空服务 Token。
2. Gateway `.env`：`BLOG_API_URL`、`BLOG_API_TOKEN`（同值）、`BLOG_ARTICLES_PATH=/api/v1/mcp/articles`、`BLOG_REQUIRE_AUTH=true`。
3. 重启博客服务与 `mcp-blog`，用 viewer / developer / operator 验收。
