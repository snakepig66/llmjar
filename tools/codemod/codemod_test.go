package main

import (
	"go/format"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func writeFixture(t *testing.T, root, relPath, content string) {
	t.Helper()
	path := filepath.Join(root, filepath.FromSlash(relPath))
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		t.Fatalf("mkdir %s: %v", path, err)
	}
	if err := os.WriteFile(path, []byte(content), 0o644); err != nil {
		t.Fatalf("write %s: %v", path, err)
	}
}

func readFixture(t *testing.T, root, relPath string) string {
	t.Helper()
	data, err := os.ReadFile(filepath.Join(root, filepath.FromSlash(relPath)))
	if err != nil {
		t.Fatalf("read %s: %v", relPath, err)
	}
	return string(data)
}

func runCodemod(t *testing.T, root string, write bool) Result {
	t.Helper()
	res, err := Run(Options{Root: root, Write: write, Out: io.Discard})
	if err != nil {
		t.Fatalf("run codemod: %v", err)
	}
	return res
}

func assertContains(t *testing.T, got, want string) {
	t.Helper()
	if !strings.Contains(got, want) {
		t.Fatalf("output does not contain %q:\n%s", want, got)
	}
}

func assertNotContains(t *testing.T, got, unwanted string) {
	t.Helper()
	if strings.Contains(got, unwanted) {
		t.Fatalf("output still contains %q:\n%s", unwanted, got)
	}
}

func assertGofmtClean(t *testing.T, got string) {
	t.Helper()
	formatted, err := format.Source([]byte(got))
	if err != nil {
		t.Fatalf("rewritten source does not parse: %v\n%s", err, got)
	}
	if string(formatted) != got {
		t.Fatalf("rewritten source is not gofmt-clean:\n--- got ---\n%s\n--- gofmt ---\n%s", got, formatted)
	}
}

func TestInterfaceToAny(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "controller/payload.go", `package controller

type payload struct {
	Value interface{}
	Fn    interface{ M() }
	Pair  map[string]interface{}
}

func convert(in interface{}) interface{} {
	var out interface{}
	_ = []interface{}{in, out}
	return out
}
`)
	res := runCodemod(t, root, true)
	if len(res.Rewrites) != 6 {
		t.Fatalf("expected 6 rewrites, got %d: %v", len(res.Rewrites), res.Rewrites)
	}
	got := readFixture(t, root, "controller/payload.go")
	assertContains(t, got, "Value any")
	assertContains(t, got, "Pair  map[string]any")
	assertContains(t, got, "func convert(in any) any {")
	assertContains(t, got, "var out any")
	assertContains(t, got, "[]any{in, out}")
	assertContains(t, got, "Fn    interface{ M() }")
	assertGofmtClean(t, got)
}

func TestReflectPtrToPointer(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "relaykit/kind.go", `package relaykit

import "reflect"

var kinds = []reflect.Kind{reflect.Chan, reflect.Func, reflect.Ptr, reflect.Slice}
`)
	res := runCodemod(t, root, true)
	if len(res.Rewrites) != 1 {
		t.Fatalf("expected 1 rewrite, got %d: %v", len(res.Rewrites), res.Rewrites)
	}
	got := readFixture(t, root, "relaykit/kind.go")
	assertContains(t, got, "reflect.Pointer")
	assertNotContains(t, got, "reflect.Ptr")
	assertGofmtClean(t, got)
}

func TestJSONToCommonRewritesCallsAndImports(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "controller/decode.go", `package controller

import (
	"encoding/json"
	"io"
)

func encode(v any) ([]byte, error) {
	return json.Marshal(v)
}

func decode(data []byte, v any) error {
	return json.Unmarshal(data, v)
}

func decodeStream(r io.Reader, v any) error {
	return json.NewDecoder(r).Decode(v)
}
`)
	res := runCodemod(t, root, true)
	if len(res.Rewrites) != 3 {
		t.Fatalf("expected 3 rewrites, got %d: %v", len(res.Rewrites), res.Rewrites)
	}
	got := readFixture(t, root, "controller/decode.go")
	assertContains(t, got, "common.Marshal(v)")
	assertContains(t, got, "common.Unmarshal(data, v)")
	assertContains(t, got, "common.DecodeJson(r, v)")
	assertContains(t, got, `"github.com/QuantumNous/new-api/common"`)
	assertNotContains(t, got, `"encoding/json"`)
	assertGofmtClean(t, got)
}

func TestJSONToCommonKeepsImportWhenTypesRemain(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "controller/raw.go", `package controller

import (
	"encoding/json"

	"github.com/QuantumNous/new-api/common"
)

func raw(data json.RawMessage) ([]byte, error) {
	return json.Marshal(data)
}
`)
	res := runCodemod(t, root, true)
	if len(res.Rewrites) != 1 {
		t.Fatalf("expected 1 rewrite, got %d: %v", len(res.Rewrites), res.Rewrites)
	}
	got := readFixture(t, root, "controller/raw.go")
	assertContains(t, got, "common.Marshal(data)")
	assertContains(t, got, "json.RawMessage")
	assertContains(t, got, `"encoding/json"`)
	if n := strings.Count(got, `"github.com/QuantumNous/new-api/common"`); n != 1 {
		t.Fatalf("expected exactly one common import, got %d:\n%s", n, got)
	}
	assertGofmtClean(t, got)
}

func TestJSONToCommonRepurposesSingleImport(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "service/marshal.go", `package service

import "encoding/json"

func encode(v any) ([]byte, error) {
	return json.Marshal(v)
}
`)
	res := runCodemod(t, root, true)
	if len(res.Rewrites) != 1 {
		t.Fatalf("expected 1 rewrite, got %d: %v", len(res.Rewrites), res.Rewrites)
	}
	got := readFixture(t, root, "service/marshal.go")
	assertContains(t, got, "common.Marshal(v)")
	assertContains(t, got, `"github.com/QuantumNous/new-api/common"`)
	assertNotContains(t, got, `"encoding/json"`)
	assertGofmtClean(t, got)
}

func TestJSONDecoderVariablePattern(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "controller/body.go", `package controller

import (
	"encoding/json"
	"io"
)

func decodeBody(r io.Reader, v any) error {
	d := json.NewDecoder(r)
	return d.Decode(v)
}

func decodeBodyStmt(r io.Reader, v any) {
	d := json.NewDecoder(r)
	d.Decode(v)
}
`)
	res := runCodemod(t, root, true)
	if len(res.Rewrites) != 2 {
		t.Fatalf("expected 2 rewrites, got %d: %v", len(res.Rewrites), res.Rewrites)
	}
	got := readFixture(t, root, "controller/body.go")
	assertContains(t, got, "return common.DecodeJson(r, v)")
	assertContains(t, got, "common.DecodeJson(r, v)")
	assertNotContains(t, got, "json.NewDecoder")
	assertNotContains(t, got, `"encoding/json"`)
	assertGofmtClean(t, got)
}

func TestJSONSkipsNonAppLayersAndEncoderReportOnly(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "relay/channel/wire.go", `package channel

import "encoding/json"

func encode(v any) ([]byte, error) {
	return json.Marshal(v)
}
`)
	writeFixture(t, root, "controller/encoder.go", `package controller

import (
	"encoding/json"
	"io"
)

func stream(w io.Writer, v any) error {
	encoder := json.NewEncoder(w)
	return encoder.Encode(v)
}
`)
	beforeWire := readFixture(t, root, "relay/channel/wire.go")
	beforeEncoder := readFixture(t, root, "controller/encoder.go")

	res := runCodemod(t, root, true)
	if len(res.Rewrites) != 0 {
		t.Fatalf("expected no rewrites, got %d: %v", len(res.Rewrites), res.Rewrites)
	}
	if len(res.Reports) == 0 {
		t.Fatal("expected report-only sites for encoder usage")
	}
	if got := readFixture(t, root, "relay/channel/wire.go"); got != beforeWire {
		t.Fatalf("non-app-layer file changed:\n%s", got)
	}
	if got := readFixture(t, root, "controller/encoder.go"); got != beforeEncoder {
		t.Fatalf("encoder-only file changed:\n%s", got)
	}
}

func TestJSONSkipsAliasedImport(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "model/alias.go", `package model

import j "encoding/json"

func encode(v any) ([]byte, error) {
	return j.Marshal(v)
}
`)
	res := runCodemod(t, root, true)
	if len(res.Rewrites) != 0 {
		t.Fatalf("expected no rewrites, got %d: %v", len(res.Rewrites), res.Rewrites)
	}
	if len(res.Skips) == 0 {
		t.Fatal("expected a skipped site for the aliased import")
	}
}

func TestWriteIsIdempotentAndDryRunWritesNothing(t *testing.T) {
	root := t.TempDir()
	const fixture = `package controller

func normalize(in interface{}) interface{} {
	var out interface{}
	return []interface{}{in, out}
}
`
	writeFixture(t, root, "controller/normalize.go", fixture)

	dry := runCodemod(t, root, false)
	if len(dry.Rewrites) != 4 || dry.FilesChanged != 1 {
		t.Fatalf("dry run: expected 4 rewrites in 1 file, got %d/%d", len(dry.Rewrites), dry.FilesChanged)
	}
	if got := readFixture(t, root, "controller/normalize.go"); got != fixture {
		t.Fatalf("dry run modified the file:\n%s", got)
	}

	first := runCodemod(t, root, true)
	if len(first.Rewrites) != 4 {
		t.Fatalf("write run: expected 4 rewrites, got %d", len(first.Rewrites))
	}
	rewritten := readFixture(t, root, "controller/normalize.go")
	assertNotContains(t, rewritten, "interface{}")

	second := runCodemod(t, root, true)
	if len(second.Rewrites) != 0 || second.FilesChanged != 0 {
		t.Fatalf("second run: expected no changes, got %d rewrites in %d files", len(second.Rewrites), second.FilesChanged)
	}
	if got := readFixture(t, root, "controller/normalize.go"); got != rewritten {
		t.Fatal("second run changed an already rewritten file")
	}
}

func TestRewriteFormatsUnformattedFile(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "controller/ugly.go", "package controller\n\nfunc f( ) interface{} {var x interface{};return x}\n")
	runCodemod(t, root, true)
	got := readFixture(t, root, "controller/ugly.go")
	assertContains(t, got, "func f() any {")
	assertGofmtClean(t, got)
}

func TestStringsAndCommentsAreNotRewritten(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "pkg/ionet/doc.go", `package ionet

// interface{} is not a type expression here.
const doc = "interface{}"

var list = []interface{}{doc}
`)
	res := runCodemod(t, root, true)
	if len(res.Rewrites) != 1 {
		t.Fatalf("expected 1 rewrite, got %d: %v", len(res.Rewrites), res.Rewrites)
	}
	got := readFixture(t, root, "pkg/ionet/doc.go")
	assertContains(t, got, `const doc = "interface{}"`)
	assertContains(t, got, "// interface{} is not a type expression here.")
	assertContains(t, got, "[]any{doc}")
}

func TestImportRemovalKeepsGroupContiguous(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "controller/deployment.go", `package controller

import (
	"bytes"
	"encoding/json"
	"fmt"
)

func encode(v any) ([]byte, error) {
	return json.Marshal(v)
}
`)
	runCodemod(t, root, true)
	got := readFixture(t, root, "controller/deployment.go")
	assertContains(t, got, "\"bytes\"\n\t\"fmt\"")
	assertContains(t, got, `"github.com/QuantumNous/new-api/common"`)
	assertGofmtClean(t, got)
}

func TestCommonImportJoinsHostGroup(t *testing.T) {
	root := t.TempDir()
	writeFixture(t, root, "controller/group.go", `package controller

import (
	"encoding/json"
	"errors"

	"github.com/QuantumNous/new-api/setting/console_setting"

	"github.com/gin-gonic/gin"
)

func encode(v any) ([]byte, error) {
	return json.Marshal(v)
}
`)
	runCodemod(t, root, true)
	got := readFixture(t, root, "controller/group.go")
	assertContains(t, got, `"errors"

	"github.com/QuantumNous/new-api/common"
	"github.com/QuantumNous/new-api/setting/console_setting"

	"github.com/gin-gonic/gin"`)
	assertGofmtClean(t, got)
}
