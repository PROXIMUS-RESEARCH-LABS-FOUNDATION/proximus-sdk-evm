// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 PROXIMUS Research Labs Foundation
export * from "./core.js";
export * from "./payment.js";
import { createClient, integer, ProximusError, reviewAndExecute, snapshot, validateAction, type ClientOptions, type Json, type RequestOptions, type Reviewer, type ReviewAction } from "./core.js";
export interface EvmTransaction { from: string; to?: string; value?: string; data?: string; gas?: string; gasPrice?: string; maxFeePerGas?: string; maxPriorityFeePerGas?: string; nonce?: string }
export interface EvmPayment { requestId: string; origin: string; chainId: string | bigint; transaction: EvmTransaction }
function address(value: string): string {
  if (typeof value !== "string" || !/^0x[0-9a-fA-F]{40}$/.test(value)) throw new ProximusError("Expected a 20-byte EVM address.", "VALIDATION");
  return value;
}
function quantity(value: string): string {
  if (typeof value !== "string" || !/^0x(?:0|[1-9a-fA-F][0-9a-fA-F]{0,63})$/.test(value)) throw new ProximusError("Expected a canonical hex quantity.", "VALIDATION");
  return value;
}
export function evmAction(input: EvmPayment): ReviewAction {
  const chainId = integer(input.chainId, "chain ID", (1n << 256n) - 1n);
  if (chainId === "0") throw new ProximusError("Chain ID must be positive.", "VALIDATION");
  const t = input.transaction;
  const transaction: Record<string, Json> = { from: address(t.from) };
  if (t.to !== undefined) transaction.to = address(t.to);
  if (t.data !== undefined) { if (!/^0x(?:[0-9a-fA-F]{2})*$/.test(t.data)) throw new ProximusError("Invalid calldata.", "VALIDATION"); transaction.data = t.data; }
  if (!t.to && (!t.data || t.data === "0x")) throw new ProximusError("Contract creation requires calldata.", "VALIDATION");
  for (const field of ["value", "gas", "gasPrice", "maxFeePerGas", "maxPriorityFeePerGas", "nonce"] as const) if (t[field] !== undefined) transaction[field] = quantity(t[field]);
  if (t.gasPrice !== undefined && (t.maxFeePerGas !== undefined || t.maxPriorityFeePerGas !== undefined)) throw new ProximusError("Do not mix legacy and EIP-1559 fee fields.", "VALIDATION");
  return validateAction({ request_id: input.requestId, origin: input.origin, network: "evm", action_type: "wallet_approval", account: t.from, payload: { transaction }, context: { chain_id: chainId } });
}
export function evmSignatureAction(input: { requestId: string; origin: string; chainId: string | bigint; account: string; method: "personal_sign" | "eth_signTypedData_v4"; message: string | Record<string, Json> }): ReviewAction {
  if (!["personal_sign", "eth_signTypedData_v4"].includes(input.method)) throw new ProximusError("Unsupported signature method.", "VALIDATION");
  if (input.method === "personal_sign" && (typeof input.message !== "string" || !/^0x(?:[0-9a-fA-F]{2})*$/.test(input.message))) throw new ProximusError("personal_sign requires hex-encoded bytes.", "VALIDATION");
  if (input.method === "eth_signTypedData_v4" && (typeof input.message !== "object" || input.message === null || Array.isArray(input.message))) throw new ProximusError("Typed data must be a JSON object.", "VALIDATION");
  const chainId = integer(input.chainId, "chain ID", (1n << 256n) - 1n);
  if (chainId === "0") throw new ProximusError("Chain ID must be positive.", "VALIDATION");
  return validateAction({ request_id: input.requestId, origin: input.origin, network: "evm", action_type: "wallet_signature", account: address(input.account), payload: { method: input.method, message: input.message }, context: { chain_id: chainId } });
}
export interface Eip1193Provider { request(args: { method: string; params?: readonly unknown[] }): Promise<unknown> }
/** Does not request new wallet permissions or silently switch networks. */
export async function reviewAndSendTransaction(input: EvmPayment, provider: Eip1193Provider, reviewer: Reviewer, options?: RequestOptions) {
  const action = evmAction(input);
  const checkWallet = async () => {
    const [chain, accounts] = await Promise.all([provider.request({ method: "eth_chainId" }), provider.request({ method: "eth_accounts" })]);
    if (typeof chain !== "string" || !/^0x[0-9a-fA-F]+$/.test(chain) || BigInt(chain).toString() !== action.context?.chain_id || !Array.isArray(accounts) || !accounts.some(a => typeof a === "string" && a.toLowerCase() === action.account?.toLowerCase())) throw new ProximusError("Wallet account or chain does not match the reviewed action.", "WALLET_CHANGED");
  };
  await checkWallet();
  return reviewAndExecute(action, reviewer, async reviewed => {
    await checkWallet();
    if (options?.signal?.aborted) throw new ProximusError("Request cancelled.", "ABORTED");
    const transaction = snapshot({ ...(reviewed.payload.transaction as Record<string, Json>), chainId: `0x${BigInt(reviewed.context!.chain_id as string).toString(16)}` });
    const hash = await provider.request({ method: "eth_sendTransaction", params: [transaction] });
    if (typeof hash !== "string" || !/^0x[0-9a-fA-F]{64}$/.test(hash)) throw new ProximusError("Wallet did not return a transaction hash. Check wallet history before retrying.", "WALLET_RESPONSE");
    return hash;
  }, options);
}
export function createEvmClient(options: ClientOptions) {
  const client = createClient(options);
  return Object.freeze({ ...client, reviewTransaction: (input: EvmPayment, opts?: RequestOptions) => client.review(evmAction(input), opts), reviewSignature: (input: Parameters<typeof evmSignatureAction>[0], opts?: RequestOptions) => client.review(evmSignatureAction(input), opts) });
}
