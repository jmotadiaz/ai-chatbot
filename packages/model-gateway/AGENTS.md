# Agent Instructions — model-gateway

Stateless LiteLLM Proxy (`config.yaml` is the single source of truth, no database)
wrapped in a FastAPI entrypoint that publishes `GET /v1/models/catalog` on
`127.0.0.1:4000` under systemd. Both consumers read that catalog at runtime: a new
`model_list` entry reaches the Chatbot Model Picker and the coding-agent's Pi
`models.json` with **no code change in either package**.

> ⛔ The gateway is LIVE under systemd (`:4000`). `pnpm run deploy` restarts it:
> operator approval first (root `AGENTS.md`, "Production is LIVE"). Everything
> below is verifiable without touching it — the Python suite needs neither
> litellm, fastapi nor the credential.

## Where the catalog lives

| What | Where |
| --- | --- |
| Model inventory — the only one | `config.yaml` → `model_list` |
| Stable family/tier aliases (routing only, never published) | `config.yaml` → `router_settings.model_group_alias` |
| Entry schema (`id`, `cost`, `thinkingLevels`, …) | `catalog.py:_ENTRY_KEYS`, documented in `CONTRACT.md` |
| Invariants | `tests/unit/test_catalog.py` |

`model_list` order **is** the served order: `is_default` first, the rest
alphabetical (case-insensitive). Keep the YAML in that order and keep the
`# ---------- N user_invocable: true models` counter in sync — the count is also
in a test name.

## Provider catalogs — query them, never guess

Every `model_info` number comes from a provider catalog. OpenCode Go entries are
`litellm_params.model: openai/<slug>` (or `anthropic/<slug>` for the
Anthropic-compatible endpoint, whose `api_base` drops the `/v1`) on
`api_base: https://opencode.ai/zen/go/v1` — the legacy host, which serves the same
payload as the canonical one below and needs no migration.

| Provider | Endpoint | Notes |
| --- | --- | --- |
| **OpenCode Go** | `https://opencode.ai/inference/go/v1/models` | `limit`, `cost`, `capabilities`, `modalities`, `go.zdr`. Public — no key needed. Documented in [Model list API](https://opencode.ai/docs/console/api/models), linked from the Go page's *Models* section. |
| OpenRouter | `https://openrouter.ai/api/v1/models` | For the `openrouter/…` entries (`fast-default`, `decision-default`). |
| Google AI Studio | `https://generativelanguage.googleapis.com/v1beta/models?key=…` | The `gemini/…` costs here are placeholders: confirm against the AI Studio price sheet. |

```bash
# one model, the fields this package consumes
curl -s https://opencode.ai/inference/go/v1/models \
  | jq '.data[] | select(.id=="hungerg-free")
        | {id, name, limit, cost: .cost.text, reasoning: .capabilities.reasoning,
           sampling: [.capabilities.temperature, .capabilities.top_p, .capabilities.top_k],
           input: .modalities.input, go}'
```

Per-slug quirks the proxy rewrites at request time (Deepseek needs
`reasoning_content` echoed back and `xhigh`→`max`, OpenCode's session header,
the `/v1/responses` bridge for Muse Spark) live in
`catalog.py:prepare_opencode_deployment_kwargs` and `reasoning.py`.

## Adding or updating a model

1. **Query the provider catalog** for the slug and read `limit`, `cost`,
   `capabilities`, `modalities` and `go`. Done when every `model_info` field
   below has a provider value behind it, or an explicit `null`.
2. **Translate it** into `model_info` (rules below), place the entry in
   alphabetical position, and write a comment saying where the numbers came
   from — that comment is the only provenance the file keeps.
3. **Bump** the `# ---------- N user_invocable: true models` counter.
4. **Update `tests/unit/test_catalog.py`**: `INVOCABLE_IDS` in the same order,
   the `test_catalog_returns_exactly_the_N_user_invocable_models_in_order` name,
   a per-model metadata test, and the upstream slug in
   `test_opencode_upstream_slugs_match_the_provider_catalog`.
5. **Verify**: `pnpm --filter @ai-chatbot/model-gateway test:unit` is green.
6. **Deploy** (`pnpm run deploy` in this package) only with the operator's
   approval: it restarts the live gateway.

## `model_info` mapping — the rules that are not obvious

| Field | Rule |
| --- | --- |
| `model_name` | The provider display name (`HungerG Free`, `Hy4 flash Free`). It is the picker id, Pi's model id and the request `model`: renaming it breaks stored chats and worker sessions. |
| `litellm_params.model` | `openai/<slug>`; `anthropic/<slug>` for the Anthropic-compatible endpoint; `openai/responses/<slug>` forces the `/v1/responses` bridge (Muse Spark). |
| `context_window` | The **effective** budget, not the provider window. OpenCode Go entries: `clamp(real_context / 2, 200_000, 400_000)`, then capped by any upstream price tier (`cost.text.input.overrides[].when.context.gt` — that is what derives Claude Haiku's `100_000`). Google AI Studio keeps `160_000` because its Tier 1 TPM is a real per-minute limit. Compaction thresholds derive from it — the block comment at the top of `model_list` is the source of truth, and `test_effective_windows_follow_the_budget_policy` is the guard. |
| `max_output_tokens` | The provider's declared output cap, verbatim. Never the effective window. |
| `*_cost_per_token` | Provider price per million ÷ `1_000_000` (the catalog re-expresses per million). A tiered cache write (`{5m, 1h}`) takes the 5m rate; write `0` when the provider bills none. |
| `thinking_levels` | From `capabilities.reasoning.effort`, with `none` → `off`. Expose Pi's ladder names, and when the upstream word differs (`max`), map it in `prepare_opencode_deployment_kwargs` instead of renaming the level. No `effort` array and no `toggle` → `[]` + `default_thinking_level: null` (nothing to send as `reasoning_effort`); `toggle` only → `[]`. |
| `supported_files` | `img` / `pdf` only. Image input → `[img]`; video input has no representation: publish `[img]` and record the video support in the comment. |
| `zero_data_retention` | Each provider has its own source, and none of them is implied by the other: OpenCode Go → its [privacy table](https://opencode.ai/docs/console/go#privacy) (model → data retention: `0 days` = ZDR, `30 days` = not, `Not ZDR` = never), corroborated by `go.zdr`; OpenRouter → the request lever `extra_body.provider.zdr: true`, which a `true` claim must actually send (the test suite enforces that pair); Google AI Studio and OpenAI → not zero-retention in this Gateway's accounting (their contracts are `false`). Free proves nothing either way: `Beam Free` is 30 days and `Iceman Contributor Free` is *Not ZDR*; both are `false`. |
| `default_temperature` / `top_p` / `top_k` | The provider's documented default; `null` when the model declares no support (`temperature: false` or the key absent). |
| `company` | Free-form string the picker maps to an icon, falling back to the logo. A stealth model with no public vendor is `opencode`. |

When an existing entry disagrees with the live endpoint, that entry is stale:
fix it in the same change instead of copying the neighbouring value.

## Alias, not entry

A stable family/tier name (`deepseek-flash`, `free`) is a
`router_settings.model_group_alias` pointing at a canonical id. It is routing
only: `hidden: true` keeps it out of the catalog and the picker, and a version
bump re-points it without touching consumers. Add one only for a family the
consumers invoke by tier; a plain new model is a `model_list` entry.

## Tests

`tests/unit/` imports pure `catalog.py` only (no litellm, no fastapi):
`test_catalog.py` (catalog shape, order, per-model metadata, slugs, no credential
leak), `test_service_unit.py` (systemd unit, credential list and `ExecStart`
drift), `test_reasoning.py`, `test_dirty_guard.py`. Run with
`pnpm --filter @ai-chatbot/model-gateway test:unit` (part of the root
`pnpm test:unit`). Tests observe the config through the fixtures — never a live
`:4000`.
