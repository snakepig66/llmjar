// Package controller is an analyzers test fixture for jsonGuard.
package controller

import (
	"bytes"
	"encoding/json"
	"io"
)

// DecodeFixture calls json.Unmarshal directly.
func DecodeFixture(data []byte, v any) error {
	return json.Unmarshal(data, v) // want `direct encoding/json.Unmarshal call`
}

// EncodeFixture calls json.Marshal directly.
func EncodeFixture(v any) ([]byte, error) {
	return json.Marshal(v) // want `direct encoding/json.Marshal call`
}

// DecoderFixture calls json.NewDecoder directly.
func DecoderFixture(r io.Reader, v any) error {
	return json.NewDecoder(r).Decode(v) // want `direct encoding/json.NewDecoder call`
}

// EncoderFixture calls json.NewEncoder directly.
func EncoderFixture(w io.Writer, v any) error {
	return json.NewEncoder(w).Encode(v) // want `direct encoding/json.NewEncoder call`
}

// IndentFixture calls json.Indent directly.
func IndentFixture(dst *bytes.Buffer, src []byte) error {
	return json.Indent(dst, src, "", "  ") // want `direct encoding/json.Indent call`
}
