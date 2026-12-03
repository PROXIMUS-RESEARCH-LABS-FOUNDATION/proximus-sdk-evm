import { test } from 'node:test';
import assert from 'node:assert/strict';
import { evmAction, evmSignatureAction, reviewAndSendTransaction } from '../dist/esm/index.js';
const account = '0x' + '12'.repeat(20);
const input = { requestId: 'evm_1', origin: 'https://wallet.test', chainId: '1', transaction: { from: account, to: '0x' + '34'.repeat(20), value: '0x2386f26fc10000' } };
const reviewer = async action => ({ ok: true, request_id: action.request_id, environment: 'sandbox', analysis_status: 'completed', verdict: 'allow', risk_score: 0 });
test('preserves chain ID precision and hex quantities', () => {
  assert.equal(evmAction({ ...input, chainId: '9007199254740993' }).context.chain_id, '9007199254740993');
  for (const value of ['1000', '0x00', '-1', '0x-1', 10]) assert.throws(() => evmAction({ ...input, transaction: { ...input.transaction, value } }));
  assert.throws(() => evmAction({ ...input, transaction: { ...input.transaction, gasPrice: '0x1', maxFeePerGas: '0x2' } }));
  assert.throws(() => evmSignatureAction({ ...input, account, method: 'eth_sign', message: 'abc' }));
});
test('checks wallet chain again after review and never sends on change', async () => {
  let chain = '0x1'; const calls = [];
  const provider = { async request({ method }) { calls.push(method); return method === 'eth_chainId' ? chain : [account]; } };
  await assert.rejects(reviewAndSendTransaction(input, provider, async action => { chain = '0xa'; return reviewer(action); }), e => e.code === 'WALLET_CHANGED');
  assert.ok(!calls.includes('eth_sendTransaction'));
});
test('sends the exact frozen reviewed transaction with explicit chain ID', async () => {
  let sent;
  const provider = { async request({ method, params }) { if (method === 'eth_chainId') return '0x1'; if (method === 'eth_accounts') return [account]; sent = params[0]; return '0x' + 'ab'.repeat(32); } };
  const original = structuredClone(input);
  await reviewAndSendTransaction(original, provider, async action => { original.transaction.value = '0xffff'; return reviewer(action); });
  assert.equal(sent.value, input.transaction.value); assert.equal(sent.chainId, '0x1');
});
