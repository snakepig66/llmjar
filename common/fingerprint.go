package common

import (
	"crypto/sha256"
	"encoding/hex"
)

// StableClientFingerprint is the value the gateway substitutes for an upstream
// `system_fingerprint`.
//
// The upstream value identifies the supplier's deployment, which the buyer
// must not learn. Removing the field instead would break clients that use it to
// tell whether two answers came from the same configuration, so the gateway
// emits a stable value derived from the model the buyer asked for: the same
// requested model always yields the same fingerprint, different models yield
// different ones, and nothing about the supplier survives.
func StableClientFingerprint(model string) string {
	sum := sha256.Sum256([]byte("llmjar-client-fingerprint:" + model))
	return "fp_" + hex.EncodeToString(sum[:])[:12]
}
