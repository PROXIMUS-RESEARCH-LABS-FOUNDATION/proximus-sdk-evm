// SPDX-License-Identifier: Apache-2.0
package proximus

import (
	"context"
	"encoding/json"
	"math/big"
	"strings"
)

type EvmTransaction struct {
	From                 string `json:"from"`
	To                   string `json:"to,omitempty"`
	Value                string `json:"value,omitempty"`
	Data                 string `json:"data,omitempty"`
	Gas                  string `json:"gas,omitempty"`
	GasPrice             string `json:"gasPrice,omitempty"`
	MaxFeePerGas         string `json:"maxFeePerGas,omitempty"`
	MaxPriorityFeePerGas string `json:"maxPriorityFeePerGas,omitempty"`
	Nonce                string `json:"nonce,omitempty"`
}
type EvmPayment struct {
	RequestID   string         `json:"request_id"`
	Origin      string         `json:"origin"`
	ChainID     string         `json:"chain_id"`
	Transaction EvmTransaction `json:"transaction"`
}
type EvmSignature struct {
	RequestID string `json:"request_id"`
	Origin    string `json:"origin"`
	ChainID   string `json:"chain_id"`
	Account   string `json:"account"`
	Method    string `json:"method"`
	Message   any    `json:"message"`
}

func address(v string) error {
	if !match(`^0x[0-9a-fA-F]{40}$`, v) {
		return invalid("Invalid EVM address.")
	}
	return nil
}
func chainID(v string) error {
	if v == "0" {
		return invalid("Chain ID must be positive.")
	}
	return integer(v, "115792089237316195423570985008687907853269984665640564039457584007913129639935")
}
func EvmAction(p EvmPayment) (Action, error) {
	if e := chainID(p.ChainID); e != nil {
		return Action{}, e
	}
	tx := p.Transaction
	if e := address(tx.From); e != nil {
		return Action{}, e
	}
	if tx.To != "" {
		if e := address(tx.To); e != nil {
			return Action{}, e
		}
	} else if tx.Data == "" || tx.Data == "0x" {
		return Action{}, invalid("Contract creation requires data.")
	}
	for _, v := range []string{tx.Value, tx.Gas, tx.GasPrice, tx.MaxFeePerGas, tx.MaxPriorityFeePerGas, tx.Nonce} {
		if v != "" && !match(`^0x(0|[1-9a-fA-F][0-9a-fA-F]{0,63})$`, v) {
			return Action{}, invalid("Use canonical hex quantities.")
		}
	}
	if tx.Data != "" && !match(`^0x([a-fA-F0-9]{2})*$`, tx.Data) {
		return Action{}, invalid("Invalid transaction data.")
	}
	if tx.GasPrice != "" && (tx.MaxFeePerGas != "" || tx.MaxPriorityFeePerGas != "") {
		return Action{}, invalid("Do not mix legacy and EIP-1559 fees.")
	}
	return (Action{RequestID: p.RequestID, Origin: p.Origin, Network: "evm", ActionType: "wallet_approval", Account: tx.From, Payload: map[string]any{"transaction": tx}, Context: map[string]any{"chain_id": p.ChainID}}).snapshot()
}
func EvmSignatureAction(s EvmSignature) (Action, error) {
	if e := address(s.Account); e != nil {
		return Action{}, e
	}
	if e := chainID(s.ChainID); e != nil {
		return Action{}, e
	}
	switch s.Method {
	case "personal_sign":
		v, ok := s.Message.(string)
		if !ok || !match(`^0x([a-fA-F0-9]{2})*$`, v) {
			return Action{}, invalid("Use hex-encoded personal_sign bytes.")
		}
	case "eth_signTypedData_v4":
		if _, ok := s.Message.(map[string]any); !ok {
			return Action{}, invalid("Typed data must be a JSON object.")
		}
	default:
		return Action{}, invalid("Unsupported signature method.")
	}
	return (Action{RequestID: s.RequestID, Origin: s.Origin, Network: "evm", ActionType: "wallet_signature", Account: s.Account, Payload: map[string]any{"method": s.Method, "message": s.Message}, Context: map[string]any{"chain_id": s.ChainID}}).snapshot()
}

// Eip1193Provider bridges a wallet or JSON-RPC provider. No account access or chain switches are requested.
type Eip1193Provider interface {
	Request(context.Context, string, []any) (json.RawMessage, error)
}

func ReviewAndSendTransaction(ctx context.Context, p EvmPayment, reviewer Reviewer, provider Eip1193Provider) (Review, string, error) {
	a, e := EvmAction(p)
	if e != nil {
		return Review{}, "", e
	}
	check := func() error {
		raw, e := provider.Request(ctx, "eth_chainId", nil)
		if e != nil {
			return e
		}
		var current string
		if json.Unmarshal(raw, &current) != nil || !match(`^0x[0-9a-fA-F]+$`, current) {
			return fail("WALLET_CHANGED", "Invalid wallet chain.")
		}
		chain, _ := new(big.Int).SetString(current[2:], 16)
		if chain.String() != p.ChainID {
			return fail("WALLET_CHANGED", "Wallet chain changed.")
		}
		raw, e = provider.Request(ctx, "eth_accounts", nil)
		if e != nil {
			return e
		}
		var accounts []string
		if json.Unmarshal(raw, &accounts) != nil {
			return fail("WALLET_CHANGED", "Invalid wallet accounts.")
		}
		for _, account := range accounts {
			if strings.EqualFold(account, a.Account) {
				return nil
			}
		}
		return fail("WALLET_CHANGED", "Wallet account changed.")
	}
	if e = check(); e != nil {
		return Review{}, "", e
	}
	return ReviewAndExecute(ctx, a, reviewer, func(ctx context.Context, a Action, _ Review) (string, error) {
		if e := check(); e != nil {
			return "", e
		}
		if err := ctx.Err(); err != nil {
			return "", err
		}
		tx := a.Payload["transaction"].(map[string]any)
		chain, _ := new(big.Int).SetString(a.Context["chain_id"].(string), 10)
		tx["chainId"] = "0x" + chain.Text(16)
		raw, e := provider.Request(ctx, "eth_sendTransaction", []any{tx})
		if e != nil {
			return "", e
		}
		var hash string
		if json.Unmarshal(raw, &hash) != nil || !match(`^0x[a-fA-F0-9]{64}$`, hash) {
			return "", fail("INVALID_RESPONSE", "Invalid transaction hash.")
		}
		return hash, nil
	})
}
func (c *Client) ReviewTransaction(ctx context.Context, p EvmPayment) (Review, error) {
	a, e := EvmAction(p)
	if e != nil {
		return Review{}, e
	}
	return c.Review(ctx, a)
}
func (c *Client) ReviewSignature(ctx context.Context, s EvmSignature) (Review, error) {
	a, e := EvmSignatureAction(s)
	if e != nil {
		return Review{}, e
	}
	return c.Review(ctx, a)
}
