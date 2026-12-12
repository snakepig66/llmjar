package controller

import (
	"encoding/json"
	"testing"
)

// TestFixtureDecode uses encoding/json in a test file. jsonGuard only guards
// production code, so this call must not be reported.
func TestFixtureDecode(t *testing.T) {
	var v map[string]any
	if err := json.Unmarshal([]byte(`{}`), &v); err != nil {
		t.Fatalf("unmarshal fixture: %v", err)
	}
}
