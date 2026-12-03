"""Run after installing the package. Uses a sandbox key stored on your backend."""

import json
import os
from pathlib import Path
from proximus_sdk_evm import *


def action_from_input(value):
    signature = False
    if signature:
        return evm_signature_action(EvmSignature(**value))
    aliases = {
        "from": "from_address",
        "gasPrice": "gas_price",
        "maxFeePerGas": "max_fee_per_gas",
        "maxPriorityFeePerGas": "max_priority_fee_per_gas",
    }
    value["transaction"] = EvmTransaction(
        **{aliases.get(k, k): v for k, v in value["transaction"].items()}
    )
    return evm_action(EvmPayment(**value))


client = Client(
    os.environ["PROXIMUS_API_KEY"],
    base_url=os.environ.get("PROXIMUS_API_URL", "https://api.proximus.sh"),
)
action = action_from_input(
    json.loads(Path(__file__).with_name("request.json").read_text())
)
review = client.review(action)
print(review.verdict)
# review.require_allow() before your provider/signing operation.
# Keep provider idempotency and ownership checks on your backend.
