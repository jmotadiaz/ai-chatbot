"""Round-trip of an opaque reasoning chain through LiteLLM's Responses bridge.

The Responses-only models (`Muse Spark 1.3`, `Muse Ember 1.1 Free`) reach chat
clients through LiteLLM's completion->Responses bridge (`openai/responses/<model>`). That
provider does not expose readable reasoning: it returns a `reasoning` output item
carrying `encrypted_content` and an empty `summary` (verified against the live
upstream). The encrypted blob is the *only* artifact that can restore the model's
chain, and the Responses API accepts it back — but only when the item is replayed
whole, with its `id` and a `summary` key (an id-less item is rejected with
"missing required field `summary`").

Two translations are missing for that round-trip, one per direction:

* Downstream, LiteLLM puts the item in `reasoning_items`, a LiteLLM-only message
  field. Pi (like any OpenAI-compatible client) ignores it, so the blob dies in
  the client and the next turn restarts the chain from zero.
* Upstream, the bridge reads reasoning back only from `reasoning_items` or
  `thinking_blocks` (`_reasoning_input_items`). It never looks at the
  `reasoning_details` an OpenAI-compatible client sends.

`reasoning_details` is the field those clients *do* understand: Pi turns a
`{"type": "reasoning.encrypted"}` detail into a thinking-block signature and
echoes it on the next request. So the gateway mirrors `reasoning_items` into
`reasoning_details` on the way out, and folds `reasoning_details` back into
`reasoning_items` on the way in.

Streaming has a third trap: LiteLLM's proxy re-serializes "simple" chunks with a
fast path that emits only role/content, dropping `reasoning_items` and any extra
field (both 1.106 and 1.108). Mirroring therefore also marks the delta as
non-simple, or the whole round-trip silently does nothing over SSE.
"""

from typing import Any

# LiteLLM marks a deployment that must be called over /v1/responses with this
# prefix inside `litellm_params.model` (see config.yaml, Muse Spark 1.3).
RESPONSES_BRIDGE_MARKER = "/responses/"

ENCRYPTED_DETAIL = "reasoning.encrypted"
REASONING_ITEM = "reasoning"


def prepare_reasoning_replay(
    kwargs: dict[str, Any],
    bridged_models: set[str] | None = None,
) -> dict[str, Any]:
    """Restores `reasoning_items` from the `reasoning_details` a client echoed.

    Must run while the request still holds chat `messages`: by the time the
    deployment hook runs, LiteLLM has already converted them into Responses
    `input` and the client's extra field is gone. That means the proxy-level
    `async_pre_call_hook`, where `model` is still the public alias — hence
    `bridged_models`, the aliases that route through the Responses bridge.
    """
    if not _targets_responses_bridge(kwargs, bridged_models):
        return kwargs

    messages = kwargs.get("messages")
    if not isinstance(messages, list):
        return kwargs

    patched: list[Any] = []
    changed = False
    for message in messages:
        if not isinstance(message, dict) or message.get("role") != "assistant":
            patched.append(message)
            continue
        # A client that already speaks `reasoning_items` wins: keep its items as-is.
        if message.get("reasoning_items"):
            patched.append(message)
            continue
        items = _reasoning_items_from_details(message.get("reasoning_details"))
        if not items:
            patched.append(message)
            continue
        restored = dict(message)
        restored["reasoning_items"] = items
        patched.append(restored)
        changed = True

    if changed:
        kwargs["messages"] = patched
    return kwargs


def mirror_reasoning_items_as_details(payload: Any) -> int:
    """Copies `reasoning_items` into `reasoning_details` for the client.

    Works on a chat-completion chunk (`choices[].delta`) and on a full response
    (`choices[].message`), returning how many details were written.
    """
    written = 0
    for choice in getattr(payload, "choices", None) or []:
        part = getattr(choice, "delta", None)
        if part is None:
            part = getattr(choice, "message", None)
        if part is None:
            continue
        details = _details_from_reasoning_items(getattr(part, "reasoning_items", None))
        if not details:
            continue
        part.reasoning_details = details
        # LiteLLM's proxy serializes "simple" chunks through a fast path that
        # copies only role/content and silently drops every other delta field,
        # `reasoning_items` included (`_fast_serialize_simple_model_response_
        # stream`). A non-None provider_specific_fields forces the canonical
        # serializer, which is the only way these fields reach the wire.
        if getattr(part, "provider_specific_fields", None) is None:
            part.provider_specific_fields = {}
        written += len(details)
    return written


def _targets_responses_bridge(
    kwargs: dict[str, Any], bridged_models: set[str] | None = None
) -> bool:
    if bridged_models and str(kwargs.get("model") or "") in bridged_models:
        return True
    # In the deployment hook LiteLLM has already stripped the provider prefix, so
    # `model` is `muse-spark-1.3-contributor`, not `openai/responses/...`; there
    # the deployment's own `model_info.mode` is the marker that survives.
    model_info = kwargs.get("model_info")
    if isinstance(model_info, dict) and str(model_info.get("mode") or "") == "responses":
        return True
    model = str(kwargs.get("model") or "")
    if RESPONSES_BRIDGE_MARKER in model:
        return True
    # Defensive: some call paths pass the mode beside the model instead.
    return str(kwargs.get("mode") or "") == "responses"


def _reasoning_items_from_details(details: Any) -> list[dict[str, Any]]:
    if not isinstance(details, list):
        return []
    items: list[dict[str, Any]] = []
    for detail in details:
        if not isinstance(detail, dict) or detail.get("type") != ENCRYPTED_DETAIL:
            continue
        item_id = detail.get("id")
        encrypted = detail.get("data")
        if not isinstance(item_id, str) or not item_id:
            continue
        if not isinstance(encrypted, str) or not encrypted:
            continue
        # `summary` is always required by the Responses API, even when empty.
        items.append(
            {
                "type": REASONING_ITEM,
                "id": item_id,
                "summary": [],
                "encrypted_content": encrypted,
            }
        )
    return items


def _details_from_reasoning_items(items: Any) -> list[dict[str, Any]]:
    if not items:
        return []
    details: list[dict[str, Any]] = []
    for item in items:
        if not isinstance(item, dict) or item.get("type") != REASONING_ITEM:
            continue
        item_id = item.get("id")
        encrypted = item.get("encrypted_content")
        if not isinstance(item_id, str) or not item_id:
            continue
        if not isinstance(encrypted, str) or not encrypted:
            continue
        details.append({"type": ENCRYPTED_DETAIL, "id": item_id, "data": encrypted})
    return details
