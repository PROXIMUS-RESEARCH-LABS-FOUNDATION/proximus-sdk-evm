# SPDX-License-Identifier: Apache-2.0
from dataclasses import dataclass, asdict
from typing import Any, Protocol
import re
from .core import (
    Action,
    Client,
    Reviewer,
    ProximusError,
    cancelled,
    integer,
    invalid,
    one_of,
    review_and_execute,
)


@dataclass
class EvmTransaction:
    from_address: str
    to: str | None = None
    value: str | None = None
    data: str | None = None
    gas: str | None = None
    gas_price: str | None = None
    max_fee_per_gas: str | None = None
    max_priority_fee_per_gas: str | None = None
    nonce: str | None = None


@dataclass
class EvmPayment:
    request_id: str
    origin: str
    chain_id: str
    transaction: EvmTransaction


@dataclass
class EvmSignature:
    request_id: str
    origin: str
    chain_id: str
    account: str
    method: str
    message: str | dict[str, Any]


def address(value: str) -> str:
    if not isinstance(value, str) or not re.fullmatch(r"0x[0-9a-fA-F]{40}", value):
        invalid("Invalid EVM address.")
    return value


def chain_id(value: str) -> str:
    if integer(value, "chain ID", 2**256 - 1) == "0":
        invalid("Chain ID must be positive.")
    return value


def evm_action(payment: EvmPayment) -> Action:
    tx = payment.transaction
    aliases = {
        "from_address": "from",
        "gas_price": "gasPrice",
        "max_fee_per_gas": "maxFeePerGas",
        "max_priority_fee_per_gas": "maxPriorityFeePerGas",
    }
    result = {aliases.get(k, k): v for k, v in asdict(tx).items() if v is not None}
    address(tx.from_address)
    if tx.to is not None:
        address(tx.to)
    if tx.to is None and (not tx.data or tx.data == "0x"):
        invalid("Contract creation requires data.")
    for key in (
        "value",
        "gas",
        "gasPrice",
        "maxFeePerGas",
        "maxPriorityFeePerGas",
        "nonce",
    ):
        if key in result and not re.fullmatch(
            r"0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})", result[key]
        ):
            invalid("Use canonical hex quantities.")
    if tx.data is not None and not re.fullmatch(r"0x(?:[a-fA-F0-9]{2})*", tx.data):
        invalid("Invalid transaction data.")
    if tx.gas_price is not None and (
        tx.max_fee_per_gas is not None or tx.max_priority_fee_per_gas is not None
    ):
        invalid("Do not mix legacy and EIP-1559 fees.")
    return Action(
        payment.request_id,
        "evm",
        "wallet_approval",
        payment.origin,
        {"transaction": result},
        account=tx.from_address,
        context={"chain_id": chain_id(payment.chain_id)},
    ).validated()


def evm_signature_action(signature: EvmSignature) -> Action:
    one_of(
        signature.method, ("personal_sign", "eth_signTypedData_v4"), "signature method"
    )
    if signature.method == "personal_sign":
        if not isinstance(signature.message, str) or not re.fullmatch(
            r"0x(?:[a-fA-F0-9]{2})*", signature.message
        ):
            invalid("Use hex-encoded personal_sign bytes.")
    elif type(signature.message) is not dict:
        invalid("Typed data must be a JSON object.")
    return Action(
        signature.request_id,
        "evm",
        "wallet_signature",
        signature.origin,
        {"method": signature.method, "message": signature.message},
        account=address(signature.account),
        context={"chain_id": chain_id(signature.chain_id)},
    ).validated()


class Eip1193Provider(Protocol):
    def request(self, method: str, params: list[Any] | None = None) -> Any: ...


def review_and_send_transaction(
    payment: EvmPayment, reviewer: Reviewer, provider: Eip1193Provider, *, cancel=None
):
    action = evm_action(payment)

    def check():
        current = provider.request("eth_chainId")
        accounts = provider.request("eth_accounts")
        if (
            not isinstance(current, str)
            or not re.fullmatch(r"0x[0-9a-fA-F]+", current)
            or int(current, 16) != int(action.context["chain_id"])
        ):
            raise ProximusError("Wallet chain changed.", "WALLET_CHANGED")
        if not isinstance(accounts, list) or not any(
            isinstance(a, str) and a.lower() == action.account.lower() for a in accounts
        ):
            raise ProximusError("Wallet account changed.", "WALLET_CHANGED")

    cancelled(cancel)
    check()

    def send(stable, _):
        check()
        cancelled(cancel)
        tx = {
            **stable.payload["transaction"],
            "chainId": hex(int(stable.context["chain_id"])),
        }
        result = provider.request("eth_sendTransaction", [tx])
        if not isinstance(result, str) or not re.fullmatch(
            r"0x[0-9a-fA-F]{64}", result
        ):
            raise ProximusError("Invalid transaction hash.", "INVALID_RESPONSE")
        return result

    return review_and_execute(action, reviewer, send, cancel=cancel)


class EvmClient(Client):
    def review_transaction(self, payment: EvmPayment, *, cancel=None):
        return self.review(evm_action(payment), cancel=cancel)

    def review_signature(self, signature: EvmSignature, *, cancel=None):
        return self.review(evm_signature_action(signature), cancel=cancel)
