"""Tests of the Model Gateway Model Catalog (spec §2.2 / contract §1).

They only import pure logic (`catalog.py`): they require neither litellm nor fastapi.
"""

from __future__ import annotations

import copy
from pathlib import Path

import pytest

from catalog import (
    authorize,
    build_catalog,
    build_entry,
    load_config,
    prepare_opencode_deployment_kwargs,
)

REPO_ROOT = Path(__file__).resolve().parents[4]
CONFIG_PATH = Path(__file__).resolve().parents[2] / "config.yaml"

# Order served by `build_catalog`: the `is_default` entry first, the rest
# alphabetical (case-insensitive). It is independent of the `model_list` order.
INVOCABLE_IDS = [
    "Deepseek v4.1 Flash",
    "Claude Haiku",
    "Gemini Helium",
    "Gemini Neon",
    "GLM 5.3",
    "GLM 5.3 Flash",
    "GLM 5.4",
    "Hy4",
    "Hy4 flash",
    "Kimi K3.1 Pro",
    "Kimi K3.2 Flash",
    "MiMo V2.6 Flash",
    "MiMo V2.6 Pro",
    "MiniMax M3.1 Flash",
    "MiniMax M4",
    "Muse Ember 1.1",
    "Qwen 3.8 Flash",
    "Qwen4 Max",
    "Step 5",
    "SubQ Savant 1.5",
]

# Alias-only hidden models (`user_invocable: false`, not Default Model
# Contracts): reachable through a router alias, never the picker.
ALIAS_ONLY_MODELS = [
    "deepseek-v4.1-flash-fast",
]

DEFAULT_CONTRACTS = [
    "fast-default",
    "flash-default",
    "vision-default",
    "reasoning-default",
    "free-default",
    "image-default",
    "embedding-default",
    "rerank-default",
    "decision-default",
    "tts-default",
]

# Stable alias -> canonical catalog id. Routing only: they are not ids.
MODEL_ALIASES = {
    "deepseek-flash": "Deepseek v4.1 Flash",
    "deepseek-flash-fast": "deepseek-v4.1-flash-fast",
    "glm-flash": "GLM 5.3 Flash",
    "glm-pro": "GLM 5.4",
    "mimo-flash": "MiMo V2.6 Flash",
    "mimo-pro": "MiMo V2.6 Pro",
    "meta-muse-spark": "Muse Ember 1.1",
    "muse": "Muse Ember 1.1",
}

ENTRY_KEYS = {
    "id",
    "company",
    "isDefault",
    "contextWindow",
    "maxTokens",
    "cost",
    "reasoning",
    "thinkingLevels",
    "defaultThinkingLevel",
    "supportedFiles",
    "supportedOutput",
    "zeroDataRetention",
    "temperature",
    "topP",
    "topK",
}


@pytest.fixture(scope="module")
def config():
    return load_config(CONFIG_PATH)


@pytest.fixture(scope="module")
def catalog(config):
    return build_catalog(copy.deepcopy(config))


# --- server-side filtering ------------------------------------------------


def test_catalog_returns_exactly_the_20_user_invocable_models_in_order(catalog):
    assert [m["id"] for m in catalog["models"]] == INVOCABLE_IDS


def test_catalog_order_is_independent_of_yaml_model_list_order(config):
    # The order is imposed by `build_catalog` (default first, rest alphabetical),
    # not by the position in `model_list`: not even a YAML reorder should
    # move the picker.
    shuffled = copy.deepcopy(config)
    shuffled["model_list"] = list(reversed(shuffled["model_list"]))
    catalog = build_catalog(shuffled)
    assert [m["id"] for m in catalog["models"]] == INVOCABLE_IDS


def test_no_default_contract_leaks_into_the_user_catalog(catalog):
    ids = {m["id"] for m in catalog["models"]}
    assert not ids & set(DEFAULT_CONTRACTS)
    assert all(not m["id"].endswith("-default") for m in catalog["models"])


def test_include_internal_exposes_the_default_contracts_and_alias_only_models(config):
    catalog = build_catalog(config, include_internal=True)
    ids = {m["id"] for m in catalog["models"]}
    assert ids == set(INVOCABLE_IDS) | set(ALIAS_ONLY_MODELS) | set(DEFAULT_CONTRACTS)


def test_exactly_one_default_and_it_is_the_first_chat_model(catalog):
    defaults = [m for m in catalog["models"] if m["isDefault"]]
    assert [m["id"] for m in defaults] == ["Deepseek v4.1 Flash"]


# --- exact normalized schema ----------------------------------------------


def test_entry_schema_exact_keys(catalog):
    for model in catalog["models"]:
        assert set(model) == ENTRY_KEYS, model["id"]


def test_entry_types(catalog):
    for model in catalog["models"]:
        mid = model["id"]
        assert isinstance(model["id"], str)
        assert isinstance(model["company"], str) and model["company"]
        assert isinstance(model["isDefault"], bool)
        assert isinstance(model["contextWindow"], int) and model["contextWindow"] > 0
        assert isinstance(model["maxTokens"], int) and model["maxTokens"] > 0
        assert isinstance(model["reasoning"], bool)
        assert isinstance(model["thinkingLevels"], list)
        assert all(isinstance(l, str) and l for l in model["thinkingLevels"])
        assert model["defaultThinkingLevel"] is None or isinstance(
            model["defaultThinkingLevel"], str
        )
        assert isinstance(model["supportedFiles"], list)
        assert all(f in ("img", "pdf") for f in model["supportedFiles"])
        assert isinstance(model["supportedOutput"], list)
        assert all(o in ("text", "img") for o in model["supportedOutput"])
        assert isinstance(model["zeroDataRetention"], bool)
        for key in ("temperature", "topP", "topK"):
            assert model[key] is None or isinstance(model[key], (int, float)), (mid, key)


def test_cost_schema_and_units_per_million(catalog):
    kimi = next(m for m in catalog["models"] if m["id"] == "Kimi K3.1 Pro")
    # OpenCode Go rates: $2.00 input / $10.00 output / $0.20 cache read /
    # $2.00 cache write per million.
    assert kimi["cost"] == {"input": 2, "output": 10, "cacheRead": 0.2, "cacheWrite": 2}
    for model in catalog["models"]:
        assert set(model["cost"]) == {"input", "output", "cacheRead", "cacheWrite"}
        assert all(isinstance(v, (int, float)) and v >= 0 for v in model["cost"].values())


def test_costs_match_the_opencode_go_price_sheet(catalog):
    # Snapshot of `GET /v1/models` -> cost.text, in USD per million. A provider
    # price change must be an explicit edit here and in config.yaml, not silent
    # drift in the picker (the block comment in AGENTS.md has the mapping).
    expected = {
        "GLM 5.3 Flash": {"input": 0.15, "output": 0.5, "cacheRead": 0.03, "cacheWrite": 0},
        "GLM 5.4": {"input": 1.4, "output": 4.4, "cacheRead": 0.26, "cacheWrite": 0},
        "Hy4 flash": {"input": 0.07, "output": 0.281, "cacheRead": 0.003, "cacheWrite": 0},
        "Kimi K3.1 Pro": {"input": 2, "output": 10, "cacheRead": 0.2, "cacheWrite": 2},
        "Kimi K3.2 Flash": {"input": 0.3, "output": 1.2, "cacheRead": 0.006, "cacheWrite": 0.3},
        "Muse Ember 1.1": {"input": 0.07, "output": 0.35, "cacheRead": 0.002, "cacheWrite": 0},
        "MiniMax M4": {"input": 0.8, "output": 3.1, "cacheRead": 0.05, "cacheWrite": 0},
        "SubQ Savant 1.5": {"input": 0.1, "output": 0.5, "cacheRead": 0.01, "cacheWrite": 0},
        "Qwen 3.8 Flash": {"input": 0.15, "output": 0.47, "cacheRead": 0.016, "cacheWrite": 0.2},
    }
    costs = {m["id"]: m["cost"] for m in catalog["models"]}
    for name, cost in expected.items():
        assert costs[name] == cost, name


def test_opencode_go_zdr_matches_the_privacy_table(catalog, config):
    # Snapshot of the Go privacy table (docs/console/go#privacy, "Data
    # retention" per model): `0 days` is zero-retention, `30 days` and `Not
    # ZDR` are not. Free tiers are in both groups — never infer this from cost.
    retained = {
        "Claude Haiku", "Muse Ember 1.1", "SubQ Savant 1.5",
    }
    zdr = {
        "Deepseek v4.1 Flash", "GLM 5.3", "GLM 5.3 Flash", "GLM 5.4",
        "Hy4", "Hy4 flash", "Kimi K3.1 Pro", "Kimi K3.2 Flash", "MiMo V2.6 Flash",
        "MiMo V2.6 Pro", "MiniMax M3.1 Flash", "MiniMax M4", "Qwen 3.8 Flash",
        "Qwen4 Max", "Step 5",
    }
    go_ids = {
        m["model_name"] for m in config["model_list"]
        if (m.get("model_info") or {}).get("user_invocable") is True
        and "opencode" in str((m["litellm_params"].get("api_base") or ""))
    }
    assert go_ids == retained | zdr
    entries = {m["id"]: m for m in catalog["models"]}
    for name in retained:
        assert entries[name]["zeroDataRetention"] is False, name
    for name in zdr:
        assert entries[name]["zeroDataRetention"] is True, name


def test_minimax_m31_flash_is_no_longer_free(catalog):
    # OpenCode Go rates: $0.15 input / $0.60 output / $0.015 cache read.
    model = next(m for m in catalog["models"] if m["id"] == "MiniMax M3.1 Flash")
    assert model["cost"] == {"input": 0.15, "output": 0.6, "cacheRead": 0.015, "cacheWrite": 0}


def test_minimax_m4_matches_opencode_go_metadata(catalog, config):
    # MiniMax M3 was replaced by M4 on the recommended chat-completions
    # endpoint (`openai/minimax-m4`, api_base /v1), not the old anthropic one.
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    assert params["MiniMax M4"]["model"] == "openai/minimax-m4"
    assert params["MiniMax M4"]["api_base"] == "https://opencode.ai/zen/go/v1"
    assert "MiniMax M3" not in params

    model = next(m for m in catalog["models"] if m["id"] == "MiniMax M4")
    assert model["company"] == "minimax"
    assert model["isDefault"] is False
    # 1M provider window → the 400k cap; 262144 is the provider output cap.
    assert model["contextWindow"] == 400000
    assert model["maxTokens"] == 262144
    assert model["reasoning"] is True
    assert model["thinkingLevels"] == ["low", "medium", "high", "xhigh", "max"]
    assert model["defaultThinkingLevel"] == "max"
    assert model["supportedFiles"] == ["img"]
    assert model["supportedOutput"] == ["text"]
    # Go privacy table: 0 days, corroborated by `go.zdr: true`.
    assert model["zeroDataRetention"] is True
    # OpenCode Go rates: $0.80 input / $3.10 output / $0.05 cache read.
    assert model["cost"] == {"input": 0.8, "output": 3.1, "cacheRead": 0.05, "cacheWrite": 0}
    # The upstream declares no temperature/top_p/top_k support: no defaults.
    assert model["temperature"] is None
    assert model["topP"] is None
    assert model["topK"] is None


def test_muse_ember_11_matches_opencode_go_metadata(catalog, config):
    # Meta's efficient reasoning model, served on OpenCode Go ONLY through the
    # Responses API (`recommended_api: responses`), so it uses the bridge prefix.
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    assert params["Muse Ember 1.1"]["model"] == "openai/responses/muse-ember-1.1"
    assert params["Muse Ember 1.1"]["api_base"] == "https://opencode.ai/zen/go/v1"

    model = next(m for m in catalog["models"] if m["id"] == "Muse Ember 1.1")
    assert model["company"] == "meta"
    assert model["isDefault"] is False
    # 1M provider window -> the 400k cap; 270000 is the provider output cap.
    assert model["contextWindow"] == 400000
    assert model["maxTokens"] == 270000
    assert model["reasoning"] is True
    # Provider efforts minimal/low/medium/high/xhigh/max, all valid upstream.
    assert model["thinkingLevels"] == ["minimal", "low", "medium", "high", "xhigh", "max"]
    assert model["defaultThinkingLevel"] == "max"
    # Text + image + video + pdf input: the schema only carries img/pdf.
    assert model["supportedFiles"] == ["img", "pdf"]
    assert model["supportedOutput"] == ["text"]
    # Go privacy table: "No data training ... Data is retained for 30 days."
    # (`go.zdr: false` corroborates) -> NOT zero-retention.
    assert model["zeroDataRetention"] is False
    # OpenCode Go rates: $0.07 input / $0.35 output / $0.002 cache read.
    assert model["cost"] == {"input": 0.07, "output": 0.35, "cacheRead": 0.002, "cacheWrite": 0}
    # temperature/top_p supported (Muse family defaults), top_k unsupported.
    assert model["temperature"] == 1
    assert model["topP"] == 0.95
    assert model["topK"] is None


def test_hy4_is_multimodal_and_exposes_the_two_provider_efforts(catalog):
    model = next(m for m in catalog["models"] if m["id"] == "Hy4")
    assert model["company"] == "tencent"
    assert model["reasoning"] is True
    # The provider advertises exactly two efforts: "none" (our "off") and
    # "high", so there is no minimal/low/medium rung to expose.
    assert model["thinkingLevels"] == ["off", "high"]
    assert model["defaultThinkingLevel"] == "high"
    assert model["supportedFiles"] == ["img"]
    # Go privacy table: "Not used" / 0 days, like DeepSeek and MiniMax M3.1 Flash.
    assert model["zeroDataRetention"] is True
    # OpenCode Go rates: $0.834 input / $2.501 output / $0.042 cache read.
    assert model["cost"] == {
        "input": 0.834,
        "output": 2.501,
        "cacheRead": 0.042,
        "cacheWrite": 0,
    }


def test_hy4_flash_is_no_longer_free(catalog):
    model = next(m for m in catalog["models"] if m["id"] == "Hy4 flash")
    assert model["company"] == "tencent"
    assert model["isDefault"] is False
    # OpenCode Go: the same 400k effective budget as Hy4 (half of the 1M
    # provider window, see the budget policy in `config.yaml`).
    assert model["contextWindow"] == 400000
    assert model["maxTokens"] == 65536
    assert model["reasoning"] is True
    # Same two provider efforts as Hy4 ("none"/"high" → "off"/"high").
    assert model["thinkingLevels"] == ["off", "high"]
    assert model["defaultThinkingLevel"] == "high"
    assert model["supportedFiles"] == ["img"]
    assert model["supportedOutput"] == ["text"]
    # Go privacy table: "Hy4 flash" 0 days → zero-retention, like Hy4.
    assert model["zeroDataRetention"] is True
    # OpenCode Go rates: $0.07 input / $0.281 output / $0.003 cache read.
    assert model["cost"] == {
        "input": 0.07,
        "output": 0.281,
        "cacheRead": 0.003,
        "cacheWrite": 0,
    }


def test_subq_savant_15_matches_opencode_go_metadata(catalog, config):
    # Subquadratic's long-context reasoning model, served on OpenCode Go only
    # through the Responses API (`recommended_api: responses`), so it uses the
    # Responses bridge prefix like Muse Ember 1.1.
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    assert params["SubQ Savant 1.5"]["model"] == "openai/responses/subq-savant-1.5"
    assert params["SubQ Savant 1.5"]["api_base"] == "https://opencode.ai/zen/go/v1"

    model = next(m for m in catalog["models"] if m["id"] == "SubQ Savant 1.5")
    assert model["company"] == "subquadratic"
    assert model["isDefault"] is False
    # 4M provider window -> the 400k cap; 4194304 is the provider output cap.
    assert model["contextWindow"] == 400000
    assert model["maxTokens"] == 4194304
    assert model["reasoning"] is True
    assert model["thinkingLevels"] == ["low", "high", "max"]
    assert model["defaultThinkingLevel"] == "high"
    assert model["supportedFiles"] == ["img", "pdf"]
    assert model["supportedOutput"] == ["text"]
    # Go privacy table: 30 days retention (`go.zdr: false` corroborates).
    assert model["zeroDataRetention"] is False
    # OpenCode Go rates: $0.10 input / $0.50 output / $0.01 cache read.
    assert model["cost"] == {"input": 0.1, "output": 0.5, "cacheRead": 0.01, "cacheWrite": 0}
    # temperature unsupported; top_p supported without a documented default;
    # top_k unsupported -> no defaults sent.
    assert model["temperature"] is None
    assert model["topP"] is None
    assert model["topK"] is None


def test_glm_54_is_the_multimodal_glm_flagship(catalog):
    model = next(m for m in catalog["models"] if m["id"] == "GLM 5.4")
    assert model["company"] == "zai"
    assert model["isDefault"] is False
    # OpenCode Go: the same 400k effective budget as the rest of the family
    # (half of the 1M provider window, see the budget policy in `config.yaml`).
    assert model["contextWindow"] == 400000
    assert model["maxTokens"] == 131072
    assert model["reasoning"] is True
    # Provider efforts low/high/max: the top rung is published as Pi's `xhigh`
    # and rewritten to `max` before the request leaves the gateway.
    assert model["thinkingLevels"] == ["low", "high", "xhigh"]
    assert model["defaultThinkingLevel"] == "high"
    # Text + image + PDF input: the PDF rung GLM 5.3 does not declare.
    assert model["supportedFiles"] == ["img", "pdf"]
    assert model["supportedOutput"] == ["text"]
    # Go privacy table: 0 days → zero-retention, like GLM 5.3.
    assert model["zeroDataRetention"] is True
    # OpenCode Go rates: $1.40 input / $4.40 output / $0.26 cache read.
    assert model["cost"] == {
        "input": 1.4,
        "output": 4.4,
        "cacheRead": 0.26,
        "cacheWrite": 0,
    }


def test_step_5_matches_opencode_go_metadata(catalog):
    # OpenCode Go rates: $1.00 input / $2.70 output / $0.10 cache read.
    model = next(m for m in catalog["models"] if m["id"] == "Step 5")
    assert model["cost"] == {"input": 1, "output": 2.7, "cacheRead": 0.1, "cacheWrite": 0}


def test_kimi_k32_flash_matches_opencode_go_metadata(catalog, config):
    # Moonshot's lower-cost Kimi K3.2 tier (`canonical_id
    # moonshotai/kimi-k3.2-flash`) on the recommended chat-completions
    # endpoint, like Kimi K3.1 Pro.
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    assert params["Kimi K3.2 Flash"]["model"] == "openai/kimi-k3.2-flash"
    assert params["Kimi K3.2 Flash"]["api_base"] == "https://opencode.ai/zen/go/v1"

    model = next(m for m in catalog["models"] if m["id"] == "Kimi K3.2 Flash")
    assert model["company"] == "moonshotai"
    assert model["isDefault"] is False
    # 1_048_576 provider window -> the 400k cap; the provider output cap is
    # the full window, published verbatim.
    assert model["contextWindow"] == 400000
    assert model["maxTokens"] == 1048576
    assert model["reasoning"] is True
    # Provider efforts low/high/max, with `high` as the provider default.
    assert model["thinkingLevels"] == ["low", "high", "max"]
    assert model["defaultThinkingLevel"] == "high"
    # Text + image + video input upstream; the schema only carries img/pdf.
    assert model["supportedFiles"] == ["img"]
    assert model["supportedOutput"] == ["text"]
    # Go privacy table: 0 days, corroborated by `go.zdr: true`.
    assert model["zeroDataRetention"] is True
    # OpenCode Go rates: $0.30 input / $1.20 output / $0.006 cache read /
    # $0.30 cache write per million.
    assert model["cost"] == {"input": 0.3, "output": 1.2, "cacheRead": 0.006, "cacheWrite": 0.3}
    # The upstream declares no temperature/top_p/top_k support: no defaults.
    assert model["temperature"] is None
    assert model["topP"] is None
    assert model["topK"] is None


def test_effective_windows_follow_the_budget_policy(config):
    # OpenCode Go: effective = clamp(real_context / 2, 200_000, 400_000), capped
    # by any upstream price tier. Only these entries may deviate from the 400k
    # cap, and a new model with a small window must be added here deliberately
    # rather than inheriting a neighbour's number.
    floor_cases = set()  # no current entry has a window below 800k
    tier_cases = {"Claude Haiku": 100_000}  # price override above 100k
    for model in config["model_list"]:
        info = model.get("model_info") or {}
        if info.get("user_invocable") is not True:
            continue
        name = model["model_name"]
        upstream = str(model["litellm_params"].get("model") or "")
        if str(model["litellm_params"].get("api_base") or "").find("opencode") >= 0:
            expected = tier_cases.get(name, 200_000 if name in floor_cases else 400_000)
        elif upstream.startswith("gemini/"):
            # Google AI Studio: the 160k budget is its real Tier 1 TPM, not the ratio.
            expected = 160_000
        else:
            continue
        assert info.get("context_window") == expected, name


def test_qwen4_max_matches_opencode_go_metadata(catalog):
    model = next(m for m in catalog["models"] if m["id"] == "Qwen4 Max")
    assert model["company"] == "alibaba"
    assert model["isDefault"] is False
    assert model["contextWindow"] == 400000
    assert model["maxTokens"] == 262144
    assert model["reasoning"] is True
    assert model["thinkingLevels"] == ["low", "high", "xhigh"]
    assert model["defaultThinkingLevel"] == "xhigh"
    assert model["supportedFiles"] == ["img"]
    assert model["supportedOutput"] == ["text"]
    assert model["zeroDataRetention"] is True
    # OpenCode Go rates: $1.50 input / $4.50 output / $0.075 cache read;
    # the scalar cache-write rate is the 5m tier ($1.875/M).
    assert model["cost"] == {
        "input": 1.5,
        "output": 4.5,
        "cacheRead": 0.075,
        "cacheWrite": 1.875,
    }


def test_gemini_helium_is_a_user_invocable_ai_studio_model(catalog):
    model = next(m for m in catalog["models"] if m["id"] == "Gemini Helium")
    assert model["company"] == "google"
    assert model["isDefault"] is False
    # AI Studio tier: the same 160k effective budget as the other Gemini models.
    assert model["contextWindow"] == 160000
    assert model["maxTokens"] == 65536
    assert model["reasoning"] is True
    # Five thinking levels upstream (minimal..xhigh); `high` is the default.
    assert model["thinkingLevels"] == ["minimal", "low", "medium", "high", "xhigh"]
    assert model["defaultThinkingLevel"] == "high"
    # Text + image + video + audio + documents upstream; the schema only
    # carries img/pdf.
    assert model["supportedFiles"] == ["img", "pdf"]
    assert model["supportedOutput"] == ["text"]
    # AI Studio is not zero-retention in this Gateway's accounting.
    assert model["zeroDataRetention"] is False
    # Standard paid rates: $1.50 input / $7.50 output / $0.075 cache read.
    assert model["cost"] == {
        "input": 1.5,
        "output": 7.5,
        "cacheRead": 0.075,
        "cacheWrite": 0,
    }
    assert model["temperature"] is None
    assert model["topP"] is None
    assert model["topK"] is None


def test_gemini_neon_is_a_user_invocable_ai_studio_model(catalog):
    model = next(m for m in catalog["models"] if m["id"] == "Gemini Neon")
    assert model["company"] == "google"
    assert model["isDefault"] is False
    assert model["contextWindow"] == 160000
    assert model["maxTokens"] == 65536
    assert model["reasoning"] is True
    assert model["thinkingLevels"] == ["low", "medium", "high"]
    assert model["defaultThinkingLevel"] == "high"
    assert model["supportedFiles"] == ["img", "pdf"]
    assert model["supportedOutput"] == ["text"]
    assert model["zeroDataRetention"] is False
    assert model["temperature"] is None
    assert model["topP"] is None
    assert model["topK"] is None


def test_thinking_levels_derived_and_defaults_supported(catalog):
    hy4 = next(m for m in catalog["models"] if m["id"] == "Hy4")
    assert hy4["thinkingLevels"] == ["off", "high"]
    gemini = next(m for m in catalog["models"] if m["id"] == "Gemini Helium")
    assert gemini["thinkingLevels"] == ["minimal", "low", "medium", "high", "xhigh"]
    for model in catalog["models"]:
        if model["defaultThinkingLevel"] is not None:
            assert model["defaultThinkingLevel"] in model["thinkingLevels"], model["id"]


# --- no credential leaks ---------------------------------------------------


def test_json_never_exposes_litellm_params_or_raw_model_info(config):
    for include_internal in (False, True):
        raw = build_catalog(config, include_internal=include_internal)
        text = repr(raw)
        assert "litellm_params" not in text
        assert "model_info" not in text
        assert "api_key" not in text
        assert "api_base" not in text
        assert "os.environ" not in text
        for model in raw["models"]:
            assert "litellm_params" not in model
            assert "model_info" not in model


def test_config_model_names_are_the_catalog_ids(config):
    names = [m["model_name"] for m in config["model_list"]]
    assert names == INVOCABLE_IDS + ALIAS_ONLY_MODELS + DEFAULT_CONTRACTS
    for model in config["model_list"]:
        params = model["litellm_params"]
        assert "api_key" in params
        assert params["api_key"].startswith("os.environ/")
        assert "sk-" not in str(model)


def test_opencode_upstream_slugs_match_the_provider_catalog(config):
    params = {m["model_name"]: m["litellm_params"]["model"] for m in config["model_list"]}
    # MiniMax M3.1 Flash is no longer free: the `-free` slug disappeared.
    assert params["MiniMax M3.1 Flash"] == "openai/minimax-m3.1-flash"
    # M4 replaces M3 on the recommended chat-completions endpoint.
    assert params["MiniMax M4"] == "openai/minimax-m4"
    # Kimi K3.1 Pro replaces Kimi K3 on the same OpenAI-compatible endpoint.
    assert params["Kimi K3.1 Pro"] == "openai/kimi-k3.1-pro"
    # Kimi K3.2 Flash is the lower-cost Kimi tier on the same endpoint.
    assert params["Kimi K3.2 Flash"] == "openai/kimi-k3.2-flash"
    # OpenCode Go serves Muse Ember 1.1 only through /v1/responses: the
    # `responses/` prefix forces LiteLLM's bridge and avoids the
    # "Model does not support this protocol" error from chat/completions.
    assert params["Muse Ember 1.1"] == "openai/responses/muse-ember-1.1"
    assert "Muse Spark 1.3" not in params
    # Hy4 is served as a plain OpenAI-compatible chat/completions model.
    assert params["Hy4"] == "openai/hy4"
    # Hy4 flash is no longer free: the `-free` slug disappeared.
    assert params["Hy4 flash"] == "openai/hy4-flash"
    # Step 5 dropped the preview suffix upstream.
    assert params["Step 5"] == "openai/step-5"
    # SubQ Savant 1.5 declares only `api.responses`: bridge via /v1/responses.
    assert params["SubQ Savant 1.5"] == "openai/responses/subq-savant-1.5"
    # GLM 5.4 is served on the same OpenAI-compatible endpoint as GLM 5.3.
    assert params["GLM 5.4"] == "openai/glm-5.4"


def test_free_default_contract_is_beam_contributor_on_opencode_go(config):
    # Beam Free is gone (the upstream `beam-free` slug was retired): the free
    # contract moves to its free successor so evals and smoke runs keep their
    # zero-cost upstream without a second provider credential.
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    free = params["free-default"]
    assert free["model"] == "openai/beam-contributor"
    assert free["api_base"] == "https://opencode.ai/zen/go/v1"
    assert free["api_key"] == "os.environ/OPENCODE_API_KEY"
    assert "Beam Free" not in params


# --- default contract entry metadata --------------------------------------


def test_free_default_entry_matches_its_upstream_metadata(config):
    entry = build_entry(
        next(m for m in config["model_list"] if m["model_name"] == "free-default")
    )
    assert entry["company"] == "reflection"
    assert entry["reasoning"] is True
    # Beam Contributor is free: the contract must not introduce a cost for evals.
    assert entry["cost"] == {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0}
    # `go.zdr: false` and `training: true` upstream: NOT zero-retention.
    assert entry["zeroDataRetention"] is False



def test_fast_default_routes_through_openrouter_with_zdr(config):
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    fast = params["fast-default"]
    assert fast["model"] == "openrouter/openai/gpt-oss-20b"
    assert fast["api_key"] == "os.environ/OPENROUTER_API_KEY"
    # `openrouter/` resolves the OpenRouter base URL: no api_base to drift.
    assert "api_base" not in fast
    # The ZDR claim is enforced in the request, not just declared in model_info.
    assert fast["extra_body"]["provider"]["zdr"] is True
    # The Vercel/Groq routing hint cannot survive a ZDR filter.
    assert "order" not in fast["extra_body"]
    assert "order" not in fast["extra_body"]["provider"]


def test_openrouter_zdr_claims_are_enforced_in_the_request(config):
    # Invariant: any model served by OpenRouter that declares
    # `zero_data_retention: true` (the picker renders it as a shield) MUST send
    # `extra_body.provider.zdr: true`, the only lever that forces routing to
    # ZDR endpoints. A hand-written flag without the filter would be a lie.
    openrouter = [
        m for m in config["model_list"]
        if str(m["litellm_params"]["model"]).startswith("openrouter/")
    ]
    assert openrouter, "expected at least one OpenRouter model"
    for model in openrouter:
        name = model["model_name"]
        claims_zdr = bool((model.get("model_info") or {}).get("zero_data_retention"))
        provider = ((model["litellm_params"].get("extra_body") or {}).get("provider") or {})
        if claims_zdr:
            assert provider.get("zdr") is True, f"{name}: ZDR claimed without provider.zdr"


def test_gemini_models_route_through_the_expected_provider(config):
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    # image-default: Gemini 3.1 Flash Lite Image via Google Generative AI API:
    image = params["image-default"]
    assert image["model"] == "gemini/gemini-3.1-flash-lite-image"
    assert image["api_key"] == "os.environ/GOOGLE_GENERATIVE_AI_API_KEY"
    assert "api_base" not in image
    # Gemini Neon and Gemini Helium go to Google AI Studio: the `gemini/`
    # provider with the Google Generative AI key and no custom api_base, so
    # the slugs resolve through the Generative Language API directly. Helium
    # drops the `4` from its slug (`gemini-helium`, not `gemini-4-helium`).
    for name, slug in (("Gemini Neon", "gemini-4-neon"),
                       ("Gemini Helium", "gemini-helium")):
        model = params[name]
        assert model["model"] == f"gemini/{slug}"
        assert model["api_key"] == "os.environ/GOOGLE_GENERATIVE_AI_API_KEY"
        assert "api_base" not in model


def test_deepseek_flash_fast_is_alias_only_on_opencode_go(config):
    models = {m["model_name"]: m for m in config["model_list"]}
    assert "deepseek-v4.1-flash-fast" in models
    model = models["deepseek-v4.1-flash-fast"]
    assert model["litellm_params"]["model"] == "openai/deepseek-v4.1-flash-fast"
    assert model["litellm_params"]["api_base"] == "https://opencode.ai/zen/go/v1"
    assert model["litellm_params"]["api_key"] == "os.environ/OPENCODE_API_KEY"
    assert model["model_info"]["user_invocable"] is False
    # Only the router alias points at it; it never enters the user catalog.
    assert _model_group_alias(config)["deepseek-flash-fast"]["model"] == (
        "deepseek-v4.1-flash-fast"
    )
    public_ids = {m["id"] for m in build_catalog(copy.deepcopy(config))["models"]}
    assert "deepseek-v4.1-flash-fast" not in public_ids

    entry = build_entry(model)
    assert entry["company"] == "deepseek"
    assert entry["isDefault"] is False
    assert entry["contextWindow"] == 400000
    assert entry["maxTokens"] == 384000
    assert entry["cost"] == {
        "input": 0.3,
        "output": 1.2,
        "cacheRead": 0.006,
        "cacheWrite": 0,
    }
    assert entry["reasoning"] is True
    assert entry["thinkingLevels"] == ["off", "low", "high", "xhigh"]
    assert entry["defaultThinkingLevel"] == "xhigh"
    assert entry["supportedFiles"] == ["img"]
    assert entry["supportedOutput"] == ["text"]
    assert entry["zeroDataRetention"] is True


def test_flash_default_routes_to_deepseek_flash_with_minimum_reasoning(config):
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    flash = params["flash-default"]
    assert flash["model"] == "openai/deepseek-v4.1-flash"
    assert flash["api_base"] == "https://opencode.ai/zen/go/v1"
    assert flash["api_key"] == "os.environ/OPENCODE_API_KEY"
    assert flash["reasoning_effort"] == "low"
    flash_entry = next(
        m for m in build_catalog(copy.deepcopy(config), include_internal=True)["models"]
        if m["id"] == "flash-default"
    )
    # Deepseek on OpenCode Go is zero-retention, unlike the free contract.
    assert flash_entry["zeroDataRetention"] is True
    assert flash_entry["company"] == "deepseek"


def test_reasoning_default_routes_to_glm_53_with_medium_reasoning(config):
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    reasoning = params["reasoning-default"]
    assert reasoning["model"] == "openai/glm-5.3"
    assert reasoning["api_base"] == "https://opencode.ai/zen/go/v1"
    assert reasoning["api_key"] == "os.environ/OPENCODE_API_KEY"
    # GLM 5.3 supports "medium" (thinking_levels: minimal..xhigh); the old
    # upstream's "max" is not a valid level for it.
    assert reasoning["reasoning_effort"] == "medium"
    reasoning_entry = next(
        m for m in build_catalog(copy.deepcopy(config), include_internal=True)["models"]
        if m["id"] == "reasoning-default"
    )
    # GLM 5.3 on OpenCode Go is zero-retention. The flag is declarative only:
    # OpenCode Go requests carry no ZDR filter (OpenRouter-only lever).
    assert reasoning_entry["zeroDataRetention"] is True
    assert reasoning_entry["company"] == "zai"


def test_decision_default_routes_through_openrouter_with_zdr(config):
    params = {m["model_name"]: m["litellm_params"] for m in config["model_list"]}
    decision = params["decision-default"]
    # Microsoft-Decision-1.1 is a decisions model on OpenRouter, so it is invoked
    # through the Decisions API, not chat/completions.
    assert decision["model"] == "openrouter/microsoft/microsoft-decision-1.1"
    assert decision["api_key"] == "os.environ/OPENROUTER_API_KEY"
    # The single OpenRouter endpoint of this model (Azure) is ZDR, which is where
    # the guarantee lives (LiteLLM's Decisions route ignores `extra_body`); the
    # filter stays declared for parity with the chat models.
    assert decision["extra_body"]["provider"]["zdr"] is True
    decision_entry = next(
        m for m in build_catalog(copy.deepcopy(config), include_internal=True)["models"]
        if m["id"] == "decision-default"
    )
    assert decision_entry["zeroDataRetention"] is True
    assert decision_entry["company"] == "microsoft"


# --- stable family/tier aliases (routing only) ----------------------------


def _model_group_alias(config):
    return config["router_settings"]["model_group_alias"]


def test_model_aliases_are_the_stable_family_tier_names(config):
    aliases = _model_group_alias(config)
    assert {alias: entry["model"] for alias, entry in aliases.items()} == MODEL_ALIASES
    # No Pro tier for Deepseek in the gateway: the alias must not exist.
    assert "deepseek-pro" not in aliases
    # Muse Spark is retired: its stable alias now routes to Muse Ember.
    assert aliases["meta-muse-spark"]["model"] == "Muse Ember 1.1"


def test_model_aliases_are_hidden_router_items(config):
    for alias, entry in _model_group_alias(config).items():
        # RouterModelGroupAliasItem: dict {model, hidden}, no odd keys.
        assert set(entry) == {"model", "hidden"}, alias
        assert entry["hidden"] is True, alias


def test_model_aliases_target_existing_model_names_without_colliding(config):
    names = {m["model_name"] for m in config["model_list"]}
    for alias, entry in _model_group_alias(config).items():
        assert alias not in names, f"{alias}: collides with a model_name"
        assert entry["model"] in names, f"{alias}: missing target {entry['model']!r}"


def test_model_aliases_never_leak_into_the_catalog(config):
    # The catalog is built only from model_list: aliases are not ids
    # even with include_internal=true (the picker must not duplicate them).
    for include_internal in (False, True):
        ids = {m["id"] for m in build_catalog(config, include_internal=include_internal)["models"]}
        assert not ids & set(_model_group_alias(config))


# --- endpoint authorization ------------------------------------------------


def test_authorize_rejects_missing_or_malformed_headers():
    assert authorize(None, "secret") is False
    assert authorize("", "secret") is False
    assert authorize("Bearer", "secret") is False
    assert authorize("Bearer ", "secret") is False
    assert authorize("secret", "secret") is False  # no Bearer scheme
    assert authorize("Basic c2VjcmV0", "secret") is False


def test_authorize_rejects_wrong_bearer_and_unset_server_key():
    assert authorize("Bearer wrong", "secret") is False
    # Without MODEL_GATEWAY_API_KEY configured on the server, nothing passes.
    assert authorize("Bearer secret", None) is False
    assert authorize("Bearer secret", "") is False


def test_authorize_accepts_correct_bearer():
    assert authorize("Bearer secret", "secret") is True
    assert authorize("bearer secret", "secret") is True


# --- build_entry on standalone entries ------------------------------------


def test_build_entry_defaults_for_sparse_contract_entries():
    entry = build_entry(
        {
            "model_name": "x-default",
            "litellm_params": {"model": "openai/x", "api_key": "os.environ/X"},
            "model_info": {"user_invocable": False, "company": "openai"},
        }
    )
    assert entry["isDefault"] is False
    assert entry["zeroDataRetention"] is False
    assert entry["cost"] == {"input": 0, "output": 0, "cacheRead": 0, "cacheWrite": 0}
    assert entry["supportedOutput"] == ["text"]
    assert entry["temperature"] is None and entry["topK"] is None


def test_load_config_rejects_yaml_without_model_list(tmp_path):
    bad = tmp_path / "config.yaml"
    bad.write_text("litellm_settings: {}\n", encoding="utf-8")
    with pytest.raises(ValueError, match="model_list"):
        load_config(bad)


# --- adaptation for OpenCode Go upstreams ----------------------------------


def test_prepare_opencode_deployment_kwargs_injects_headers_and_adapts_deepseek():
    kwargs = {
        "model": "openai/deepseek-v4.1-flash",
        "api_base": "https://opencode.ai/zen/go/v1",
        "reasoning_effort": "xhigh",
        "store": False,
        "max_completion_tokens": 4096,
        "messages": [
            {"role": "developer", "content": "sys"},
            {"role": "user", "content": "hello"},
            {"role": "assistant", "content": None, "tool_calls": [{"id": "c1"}]},
            {"role": "assistant", "content": "prev", "reasoning": "thought"},
        ],
    }
    res = prepare_opencode_deployment_kwargs(kwargs, "sess-123")
    assert res["extra_headers"] == {
        "x-opencode-session": "sess-123",
        "user-agent": "ai-chatbot/1.0",
    }
    assert "store" not in res
    assert "max_completion_tokens" not in res
    assert res["max_tokens"] == 4096
    assert res["reasoning_effort"] == "max"
    assert res["messages"][0] == {"role": "system", "content": "sys"}
    assert res["messages"][2]["reasoning_content"] == ""
    assert res["messages"][3]["reasoning_content"] == "thought"
    assert "reasoning" not in res["messages"][3]


def test_prepare_opencode_deployment_kwargs_rewrites_glm_xhigh_to_max():
    # The GLM entries that publish `xhigh` in the catalog hit a provider that
    # only accepts low/high/max: the gateway translates the top rung on the way
    # out. A rung the provider does know passes through untouched.
    for slug in ("glm-5.3-flash", "glm-5.4"):
        rewritten = prepare_opencode_deployment_kwargs(
            {
                "model": f"openai/{slug}",
                "api_base": "https://opencode.ai/zen/go/v1",
                "reasoning_effort": "xhigh",
            },
            "sess-123",
        )
        assert rewritten["reasoning_effort"] == "max", slug
        untouched = prepare_opencode_deployment_kwargs(
            {
                "model": f"openai/{slug}",
                "api_base": "https://opencode.ai/zen/go/v1",
                "reasoning_effort": "high",
            },
            "sess-123",
        )
        assert untouched["reasoning_effort"] == "high", slug


def test_prepare_opencode_deployment_kwargs_leaves_non_opencode_untouched():
    kwargs = {
        "model": "openai/gpt-4o-mini-tts-2025-03-20",
        "api_base": "https://api.openai.com/v1",
        "store": False,
    }
    res = prepare_opencode_deployment_kwargs(dict(kwargs), "sess-123")
    assert res == kwargs
