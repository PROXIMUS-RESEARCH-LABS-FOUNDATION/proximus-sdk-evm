// SPDX-License-Identifier: Apache-2.0
use crate::core::*;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct EvmTransaction {
    #[serde(rename = "from")]
    pub from_address: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub data: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gas: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub gas_price: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_fee_per_gas: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub max_priority_fee_per_gas: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nonce: Option<String>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EvmPayment {
    pub request_id: String,
    pub origin: String,
    pub chain_id: String,
    pub transaction: EvmTransaction,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct EvmSignature {
    pub request_id: String,
    pub origin: String,
    pub chain_id: String,
    pub account: String,
    pub method: String,
    pub message: Value,
}
fn address(value: &str) -> Result<()> {
    if value.len() != 42 || !hex_bytes(value) {
        return Err(invalid("Invalid EVM address."));
    }
    Ok(())
}
fn chain_id(value: &str) -> Result<()> {
    integer(
        value,
        Some("115792089237316195423570985008687907853269984665640564039457584007913129639935"),
    )?;
    if value == "0" {
        return Err(invalid("Chain ID must be positive."));
    }
    Ok(())
}
fn quantity(value: &str) -> bool {
    if !value.starts_with("0x") || value.len() < 3 || value.len() > 66 {
        return false;
    }
    let v = &value[2..];
    v.bytes().all(|c| c.is_ascii_hexdigit()) && (v == "0" || !v.starts_with('0'))
}
// Decimal conversion avoids floating-point rounding for 256-bit chain IDs.
fn decimal_to_hex(value: &str) -> String {
    let mut digits: Vec<u32> = value.bytes().map(|c| (c - b'0') as u32).collect();
    let mut out = Vec::new();
    while digits.iter().any(|v| *v != 0) {
        let mut remainder = 0;
        for digit in &mut digits {
            let v = remainder * 10 + *digit;
            *digit = v / 16;
            remainder = v % 16;
        }
        out.push(b"0123456789abcdef"[remainder as usize] as char);
    }
    if out.is_empty() {
        out.push('0')
    }
    format!("0x{}", out.into_iter().rev().collect::<String>())
}
pub fn evm_action(p: &EvmPayment) -> Result<Action> {
    chain_id(&p.chain_id)?;
    let tx = &p.transaction;
    address(&tx.from_address)?;
    if let Some(to) = &tx.to {
        address(to)?
    } else if tx.data.as_deref().is_none_or(|v| v.is_empty() || v == "0x") {
        return Err(invalid("Contract creation requires data."));
    }
    for v in [
        &tx.value,
        &tx.gas,
        &tx.gas_price,
        &tx.max_fee_per_gas,
        &tx.max_priority_fee_per_gas,
        &tx.nonce,
    ]
    .into_iter()
    .flatten()
    {
        if !quantity(v) {
            return Err(invalid("Use canonical hex quantities."));
        }
    }
    if tx.data.as_deref().is_some_and(|v| !hex_bytes(v)) {
        return Err(invalid("Invalid transaction data."));
    }
    if tx.gas_price.is_some()
        && (tx.max_fee_per_gas.is_some() || tx.max_priority_fee_per_gas.is_some())
    {
        return Err(invalid("Do not mix legacy and EIP-1559 fees."));
    }
    action(
        json!({"request_id":p.request_id,"origin":p.origin,"network":"evm","action_type":"wallet_approval","account":tx.from_address,"payload":{"transaction":tx},"context":{"chain_id":p.chain_id}}),
    )
}
pub fn evm_signature_action(s: &EvmSignature) -> Result<Action> {
    address(&s.account)?;
    chain_id(&s.chain_id)?;
    match s.method.as_str() {
        "personal_sign" => {
            if !s.message.as_str().is_some_and(hex_bytes) {
                return Err(invalid("Use hex-encoded personal_sign bytes."));
            }
        }
        "eth_signTypedData_v4" => {
            if !s.message.is_object() {
                return Err(invalid("Typed data must be an object."));
            }
        }
        _ => return Err(invalid("Unsupported signature method.")),
    }
    action(
        json!({"request_id":s.request_id,"origin":s.origin,"network":"evm","action_type":"wallet_signature","account":s.account,"payload":{"method":s.method,"message":s.message},"context":{"chain_id":s.chain_id}}),
    )
}
pub trait Eip1193Provider {
    fn request(&self, method: &str, params: Value) -> Result<Value>;
}
fn check_wallet(provider: &impl Eip1193Provider, action: &Action) -> Result<()> {
    let chain = provider.request("eth_chainId", json!([]))?;
    let expected = decimal_to_hex(
        action
            .context
            .as_ref()
            .and_then(|c| c["chain_id"].as_str())
            .ok_or_else(|| invalid("Missing chain ID."))?,
    );
    let matches_chain = chain.as_str().is_some_and(|v| {
        v.starts_with("0x")
            && v.len() > 2
            && v[2..].bytes().all(|c| c.is_ascii_hexdigit())
            && v[2..]
                .trim_start_matches('0')
                .eq_ignore_ascii_case(&expected[2..])
    });
    let accounts = provider.request("eth_accounts", json!([]))?;
    let matches_account = accounts.as_array().is_some_and(|accounts| {
        accounts.iter().any(|a| {
            a.as_str()
                .is_some_and(|a| a.eq_ignore_ascii_case(action.account.as_deref().unwrap_or("")))
        })
    });
    if !matches_chain || !matches_account {
        return Err(error("WALLET_CHANGED", "Wallet account or chain changed."));
    }
    Ok(())
}
pub fn review_and_send_transaction(
    p: &EvmPayment,
    reviewer: impl FnOnce(&Action) -> Result<Review>,
    provider: &impl Eip1193Provider,
    cancel: &Cancellation,
) -> Result<(Review, String)> {
    let action = evm_action(p)?;
    cancel.check()?;
    check_wallet(provider, &action)?;
    review_and_execute(
        &action,
        reviewer,
        |a, _| {
            check_wallet(provider, a)?;
            cancel.check()?;
            let mut tx = a.payload["transaction"].clone();
            tx["chainId"] = json!(decimal_to_hex(&p.chain_id));
            let value = provider.request("eth_sendTransaction", json!([tx]))?;
            let hash = value
                .as_str()
                .ok_or_else(|| error("WALLET_RESPONSE", "Invalid transaction hash."))?;
            if hash.len() != 66 || !hex_bytes(hash) {
                return Err(error(
                    "WALLET_RESPONSE",
                    "Invalid transaction hash; check wallet history before retrying.",
                ));
            }
            Ok(hash.into())
        },
        cancel,
    )
}
impl Client {
    pub fn review_transaction(&self, p: &EvmPayment, cancel: &Cancellation) -> Result<Review> {
        self.review(&evm_action(p)?, cancel)
    }
    pub fn review_signature(&self, s: &EvmSignature, cancel: &Cancellation) -> Result<Review> {
        self.review(&evm_signature_action(s)?, cancel)
    }
}
