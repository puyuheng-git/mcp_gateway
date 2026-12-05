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

创建时作者只取 `X-Gateway-Actor`，请求体里的作者字段无效。缺少调用者时写入返回业务码 `40100`。非作者且非 moderate 的更新或发布返回 `40300`。读取时，已发布文章对所有调用者可见；草稿只对作者和 moderate 可见，其他人得到 `40400`。没有作者的旧文章可以读（若已发布），只有 moderate 能改。

## 路由映射

| Tool | HTTP | 说明 |
|---|---|---|
| `blog.search` | `GET .../articles?keyword=&q=&page=&pageSize=&categoryId=&tagId=` | `q` 会映射为 `keyword`（并双写兼容）；`categoryId`、`tagId` 可选过滤 |
| `blog.get` | `GET .../articles/:idOrSlug` | 数字按 id，否则按 slug（含草稿） |
| `blog.categories` | `GET .../categories` | 只读列表，路径由 `BLOG_ARTICLES_PATH` 推导 |
| `blog.tags` | `GET .../tags` | 只读列表，路径由 `BLOG_ARTICLES_PATH` 推导 |
| `blog.create` | `POST .../articles` | 见下方 body |
| `blog.update` | `PATCH .../articles/:idOrSlug` | 局部字段，服务端合并 |
| `blog.publish` | `POST .../articles/:idOrSlug/publish` | 无请求体 |

`blog.categories` 与 `blog.tags` 使用 `BLOG_ARTICLES_PATH` 的兄弟路径：把最后一段改为 `categories` 或 `tags`。默认为 `/api/v1/mcp/articles`，因此推导出 `/api/v1/mcp/categories` 与 `/api/v1/mcp/tags`；自定义父路径同样适用，推导结果仍经过路径分段校验。

`blog.update` 与 `blog.publish` 接受数字 id 或 slug。博客侧 `PATCH /articles/:idOrSlug` 与 `POST /articles/:idOrSlug/publish` 的 slug 解析正在单独修复；在该修复合入前，传 slug 会被博客以业务码 `40000` 拒绝，Gateway 只会返回脱敏后的 `TOOL_EXECUTION_FAILED`。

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

业务信封 `{ "code", "message", "data" }`。HTTP 200 且 `code != 0` 时，适配器不回传上游 message。`40100` 映射为 `AUTHENTICATION_FAILED`，`40300` 映射为 `AUTHORIZATION_DENIED`，其余映射为 `TOOL_EXECUTION_FAILED`。

## 接入清单

1. 博客 `config.yaml` / `BLOG_MCP_TOKEN` 配置非空服务 Token。
2. Gateway `.env`：`BLOG_API_URL`、`BLOG_API_TOKEN`（同值）、`BLOG_ARTICLES_PATH=/api/v1/mcp/articles`、`BLOG_REQUIRE_AUTH=true`。
3. 重启博客服务与 `mcp-blog`，用 viewer / developer / operator 验收。
