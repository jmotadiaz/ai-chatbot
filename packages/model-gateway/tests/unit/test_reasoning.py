"""Reasoning round-trip through LiteLLM's Responses bridge (`reasoning.py`).

Three facts drive these tests, each verified against LiteLLM 1.108 and the live
upstream:

* the bridge reports the provider's reasoning in `reasoning_items`, a field that
  OpenAI-compatible clients ignore;
* the bridge reads reasoning back only from `reasoning_items`/`thinking_blocks`,
  never from the `reasoning_details` a client echoes;
* the upstream rejects a replayed item without `summary` (400 "missing required
  field `summary`"), so the restored item must carry an empty one.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from types import SimpleNamespace

from reasoning import mirror_reasoning_items_as_details, prepare_reasoning_replay
from catalog import CONFIG_PATH, bridged_model_names

PACKAGE_ROOT = Path(__file__).resolve().parents[2]
VENV_PYTHON = PACKAGE_ROOT / ".venv" / "bin" / "python"

BRIDGED_MODEL = "openai/responses/muse-spark-1.3-contributor"
CHAT_MODEL = "openai/deepseek-v4.1-flash"

REASONING_ITEM = {
    "type": "reasoning",
    "id": "rs_1:rs_2",
    "summary": [],
    "encrypted_content": "BLOB",
}
ENCRYPTED_DETAIL = {"type": "reasoning.encrypted", "id": "rs_1:rs_2", "data": "BLOB"}


def _assistant(**extra):
    return {"role": "assistant", "content": "working", **extra}


def test_encrypted_details_are_restored_as_reasoning_items():
    message = _assistant(reasoning_details=[ENCRYPTED_DETAIL])
    kwargs = {"model": BRIDGED_MODEL, "messages": [{"role": "user", "content": "go"}, message]}

    [_, restored] = prepare_reasoning_replay(kwargs)["messages"]

    assert restored["reasoning_items"] == [REASONING_ITEM]
    assert "reasoning_items" not in message, "the caller's message must not be mutated"


def test_existing_reasoning_items_are_kept():
    message = _assistant(
        reasoning_items=[REASONING_ITEM],
        reasoning_details=[ENCRYPTED_DETAIL],
    )
    kwargs = {"model": BRIDGED_MODEL, "messages": [message]}

    assert prepare_reasoning_replay(kwargs)["messages"][0] is message


def test_chat_deployments_are_left_untouched():
    message = _assistant(reasoning_details=[ENCRYPTED_DETAIL])
    kwargs = {"model": CHAT_MODEL, "messages": [message]}

    assert prepare_reasoning_replay(kwargs)["messages"][0] is message


def test_deployment_hook_shape_is_recognised():
    """The deployment hook sees the stripped model, not the prefixed deployment id."""
    message = _assistant(reasoning_details=[ENCRYPTED_DETAIL])
    kwargs = {
        "model": "muse-spark-1.3-contributor",
        "model_info": {"mode": "responses"},
        "messages": [{"role": "user", "content": "go"}, message],
    }

    [_, restored] = prepare_reasoning_replay(kwargs)["messages"]

    assert restored["reasoning_items"] == [REASONING_ITEM]


def test_proxy_alias_from_the_config_is_recognised():
    """The proxy pre-call hook still has the public alias, so match it by name.

    Regression: gating only on deployment metadata made the replay a silent no-op,
    because at that hook there is no `messages` key left — LiteLLM already turned
    the chat messages into Responses `input`.
    """
    message = _assistant(reasoning_details=[ENCRYPTED_DETAIL])
    data = {
        "model": "Muse Spark 1.3",
        "messages": [{"role": "user", "content": "go"}, message],
    }

    [_, restored] = prepare_reasoning_replay(data, {"Muse Spark 1.3"})["messages"]

    assert restored["reasoning_items"] == [REASONING_ITEM]


def test_alias_outside_the_bridged_set_is_left_untouched():
    message = _assistant(reasoning_details=[ENCRYPTED_DETAIL])
    data = {"model": "Muse Spark 1.3", "messages": [message]}

    assert prepare_reasoning_replay(data, {"Another Model"})["messages"][0] is message


def test_bridged_model_names_come_from_the_shipped_config():
    assert bridged_model_names(CONFIG_PATH) == {"Muse Spark 1.3", "Muse Ember 1.1 Free"}


def test_stripped_chat_model_is_left_untouched():
    message = _assistant(reasoning_details=[ENCRYPTED_DETAIL])
    kwargs = {
        "model": "deepseek-v4.1-flash",
        "model_info": {"mode": "chat"},
        "messages": [message],
    }

    assert prepare_reasoning_replay(kwargs)["messages"][0] is message


def test_details_without_id_or_data_are_ignored():
    message = _assistant(
        reasoning_details=[
            {"type": "reasoning.encrypted", "data": "BLOB"},  # no id
            {"type": "reasoning.encrypted", "id": "rs_1"},  # no data
            {"type": "reasoning.summary", "id": "rs_1", "summary": "text"},
        ]
    )
    kwargs = {"model": BRIDGED_MODEL, "messages": [message]}

    assert prepare_reasoning_replay(kwargs)["messages"][0] is message


def test_non_assistant_messages_are_left_untouched():
    message = {"role": "tool", "tool_call_id": "c1", "reasoning_details": [ENCRYPTED_DETAIL]}
    kwargs = {"model": BRIDGED_MODEL, "messages": [message]}

    assert prepare_reasoning_replay(kwargs)["messages"][0] is message


def test_streaming_chunk_mirrors_reasoning_items():
    delta = SimpleNamespace(reasoning_items=[REASONING_ITEM], provider_specific_fields=None)
    chunk = SimpleNamespace(choices=[SimpleNamespace(delta=delta)])

    assert mirror_reasoning_items_as_details(chunk) == 1
    assert delta.reasoning_details == [ENCRYPTED_DETAIL]
    assert delta.provider_specific_fields == {}, (
        "the delta must stop looking simple, or the proxy serializer drops the details"
    )


def test_provider_specific_fields_are_not_overwritten():
    sentinel = {"vendor": "x"}
    delta = SimpleNamespace(reasoning_items=[REASONING_ITEM], provider_specific_fields=sentinel)
    chunk = SimpleNamespace(choices=[SimpleNamespace(delta=delta)])

    mirror_reasoning_items_as_details(chunk)

    assert delta.provider_specific_fields is sentinel


def test_full_response_mirrors_reasoning_items():
    message = SimpleNamespace(reasoning_items=[REASONING_ITEM])
    response = SimpleNamespace(choices=[SimpleNamespace(message=message)])

    assert mirror_reasoning_items_as_details(response) == 1
    assert message.reasoning_details == [ENCRYPTED_DETAIL]


def test_payload_without_reasoning_items_is_untouched():
    delta = SimpleNamespace(reasoning_content="some text")
    chunk = SimpleNamespace(choices=[SimpleNamespace(delta=delta)])

    assert mirror_reasoning_items_as_details(chunk) == 0
    assert not hasattr(delta, "reasoning_details")


def test_items_without_encrypted_content_are_skipped():
    delta = SimpleNamespace(reasoning_items=[{"type": "reasoning", "id": "rs_1", "summary": []}])
    chunk = SimpleNamespace(choices=[SimpleNamespace(delta=delta)])

    assert mirror_reasoning_items_as_details(chunk) == 0


def test_details_survive_the_proxy_streaming_serializer():
    """The proxy re-serializes chunks with a fast path that keeps only role/content.

    This runs the gateway's own LiteLLM and asserts the mirrored chunk survives
    `_serialize_streaming_chunk`, i.e. the details actually reach an SSE client.
    """
    if not VENV_PYTHON.exists():
        return

    script = """
import json, sys
sys.path.insert(0, ".")
import reasoning
from litellm.proxy.proxy_server import _serialize_streaming_chunk
from litellm.types.utils import Delta, ModelResponseStream, StreamingChoices

item = {"type": "reasoning", "id": "rs_1:rs_2", "summary": [], "encrypted_content": "BLOB"}
delta = Delta()
delta.reasoning_items = [item]
chunk = ModelResponseStream(id="c1", choices=[StreamingChoices(index=0, delta=delta)], model="m")
reasoning.mirror_reasoning_items_as_details(chunk)
raw = _serialize_streaming_chunk(chunk)
if isinstance(raw, bytes):
    raw = raw.decode()
print(raw)
"""
    result = subprocess.run(
        [str(VENV_PYTHON), "-c", script],
        capture_output=True,
        text=True,
        check=True,
        cwd=str(PACKAGE_ROOT),
    )
    delta = json.loads(result.stdout)['choices'][0]['delta']
    assert delta["reasoning_details"] == [ENCRYPTED_DETAIL]
    assert delta["reasoning_items"] == [REASONING_ITEM]


def test_details_survive_litellm_serialization():
    """`reasoning_details` is not a declared field on LiteLLM's `Delta`.

    The mirror relies on the model accepting extras; this pins that they reach
    the wire, using the gateway's own LiteLLM (skipped when the venv is absent).
    """
    if not VENV_PYTHON.exists():
        return

    script = """
import json
from litellm.types.utils import Delta, ModelResponseStream, StreamingChoices

delta = Delta(content="hi")
delta.reasoning_details = [{"type": "reasoning.encrypted", "id": "rs_1", "data": "BLOB"}]
chunk = ModelResponseStream(id="c1", choices=[StreamingChoices(index=0, delta=delta)], model="m")
payload = json.loads(chunk.model_dump_json())
print(json.dumps(payload["choices"][0]["delta"].get("reasoning_details")))
"""
    result = subprocess.run(
        [str(VENV_PYTHON), "-c", script], capture_output=True, text=True, check=True
    )
    assert result.stdout.strip() == '[{"type": "reasoning.encrypted", "id": "rs_1", "data": "BLOB"}]'
