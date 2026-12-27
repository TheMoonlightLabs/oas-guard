# oas-guard — Outer-World Launch & Distribution Kit

Ready-to-use distribution copy for Hacker News, Reddit, Dev.to, and awesome-lists.

## 1. Show HN Submission
- **Title:** `Show HN: oas-guard – Zero-dep 50ms OpenAPI 3.x & MCP breaking-change guard (SARIF + Playground)`
- **URL:** `https://themoonlightlabs.github.io/oas-guard/`
- **Founder First Comment:**
  > Hey HN — we built `oas-guard` because existing OpenAPI diff tools either require heavy Go/Java toolchains or choke on recursive `$ref` / `allOf` graphs in real-world specs and MCP tool schemas.
  >
  > What it does:
  > - Zero-dependency Node.js ESM CLI & library (<50ms diffing)
  > - Catches breaking OpenAPI 3.x + MCP JSON-Schema changes (required fields, type narrowing, enum drops)
  > - DAG DoS-hardened (2,000-node visit budget) and emits SARIF 2.1.0 for GitHub Code Scanning
  > - Live zero-install browser playground with 1-click breaking-change scenarios: https://themoonlightlabs.github.io/oas-guard/
  >
  > MIT licensed: https://github.com/TheMoonlightLabs/oas-guard — would love feedback on edge cases in your specs!

## 2. External Directory PR Snippets
- **awesome-openapi3 / awesome-mcp-servers:**
  ```markdown
  - [oas-guard](https://github.com/TheMoonlightLabs/oas-guard) - Zero-dependency 50ms OpenAPI 3.x & MCP JSON-Schema breaking-change detector with SARIF 2.1.0 CI output and [live playground](https://themoonlightlabs.github.io/oas-guard/).
  ```

## 3. X / Bluesky / Dev.to Hook
> Stop shipping silent breaking changes to your OpenAPI & MCP clients.
>
> `oas-guard` diffs OpenAPI 3.x & MCP JSON-Schemas in <50ms with zero dependencies, emits SARIF 2.1.0 for GitHub Actions, and runs right in your browser:
> https://themoonlightlabs.github.io/oas-guard/
