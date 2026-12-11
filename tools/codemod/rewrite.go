package main

import (
	"bytes"
	"fmt"
	"go/ast"
	"go/format"
	"go/parser"
	"go/printer"
	"go/token"
	"reflect"
	"strconv"
	"strings"
)

// Rewrite rules applied by the codemod.
const (
	RuleInterfaceToAny Rule = "interface-to-any"
	RuleReflectPtr     Rule = "reflect.Ptr-to-Pointer"
	RuleJSONToCommon   Rule = "json-to-common"
)

// Site kinds shown in dry-run output.
const (
	KindRewrite = "rewrite"
	KindReport  = "report"
	KindSkip    = "skip"
)

const (
	jsonImportPath   = "encoding/json"
	commonImportPath = "github.com/QuantumNous/new-api/common"
)

// Rule identifies a codemod rewrite, Site a single location that is rewritten,
// reported (left untouched on purpose) or skipped because the pattern was
// ambiguous.
type Rule string

type Site struct {
	Path   string
	Line   int
	Column int
	Rule   Rule
	Kind   string
	Detail string
}

func (s Site) String() string {
	loc := s.Path
	if s.Line > 0 {
		loc = fmt.Sprintf("%s:%d:%d", s.Path, s.Line, s.Column)
	}
	return fmt.Sprintf("%s: %s %s: %s", loc, s.Kind, s.Rule, s.Detail)
}

// appLayerDirs are the root-module package trees where the host rule is that
// encoding/json marshal/unmarshal/decode calls must go through common.*.
var appLayerDirs = map[string]bool{
	"controller": true,
	"service":    true,
	"model":      true,
	"middleware": true,
	"router":     true,
	"setting":    true,
	"types":      true,
	"dto":        true,
	"constant":   true,
	"i18n":       true,
	"logger":     true,
}

// isAppLayer reports whether the repo-relative path is below one of the
// root-module app layers. relaykit/ and tokenkit/ are separate modules and are
// never matched.
func isAppLayer(relPath string) bool {
	relPath = strings.TrimPrefix(filepathSlash(relPath), "./")
	first := relPath
	if i := strings.IndexByte(relPath, '/'); i >= 0 {
		first = relPath[:i]
	} else {
		return false
	}
	return appLayerDirs[first]
}

func filepathSlash(p string) string { return strings.ReplaceAll(p, "\\", "/") }

// rewriteSource applies every applicable rule to one Go source file. It returns
// the formatted result only when at least one rule rewrote something.
func rewriteSource(relPath string, src []byte) (out []byte, sites []Site, changed bool, err error) {
	appLayer := isAppLayer(relPath)
	if !bytes.Contains(src, []byte("interface")) &&
		!bytes.Contains(src, []byte("reflect")) &&
		!(appLayer && bytes.Contains(src, []byte("json"))) {
		return nil, nil, false, nil
	}
	fset := token.NewFileSet()
	file, err := parser.ParseFile(fset, relPath, src, parser.ParseComments|parser.SkipObjectResolution)
	if err != nil {
		return nil, nil, false, fmt.Errorf("parse: %w", err)
	}
	r := &rewriter{
		fset:            fset,
		file:            file,
		path:            relPath,
		appLayer:        appLayer,
		jsonImportIdx:   -1,
		commonImportIdx: -1,
	}
	r.collectImports()
	r.run()
	if !r.changed {
		return nil, r.sites, false, nil
	}
	var buf bytes.Buffer
	cfg := printer.Config{Mode: printer.UseSpaces | printer.TabIndent, Tabwidth: 8}
	if err := cfg.Fprint(&buf, fset, file); err != nil {
		return nil, nil, false, fmt.Errorf("print rewritten AST: %w", err)
	}
	formatted, err := format.Source(buf.Bytes())
	if err != nil {
		return nil, nil, false, fmt.Errorf("gofmt rewritten source: %w", err)
	}
	return formatted, r.sites, true, nil
}

type importEntry struct {
	decl  *ast.GenDecl
	spec  *ast.ImportSpec
	path  string
	local string
	line  int // original source line, used to recover import groups
	group int // import group index inside one declaration (blank line separated)
}

type rewriter struct {
	path     string
	file     *ast.File
	fset     *token.FileSet
	appLayer bool

	sites   []Site
	changed bool

	imports         []*importEntry
	entryBySpec     map[*ast.ImportSpec]*importEntry
	jsonImportIdx   int
	commonImportIdx int

	jsonWrites  int
	jsonRemoved bool
	importAdded bool
}

// collectImports records every import spec with the local name it binds, its
// source line and the blank-line separated group it belongs to within its
// import declaration.
func (r *rewriter) collectImports() {
	r.entryBySpec = make(map[*ast.ImportSpec]*importEntry)
	for _, decl := range r.file.Decls {
		gd, ok := decl.(*ast.GenDecl)
		if !ok || gd.Tok != token.IMPORT {
			continue
		}
		prevLine := 0
		group := 0
		for _, spec := range gd.Specs {
			is, ok := spec.(*ast.ImportSpec)
			if !ok {
				continue
			}
			path, err := strconv.Unquote(is.Path.Value)
			if err != nil {
				continue
			}
			local := pathBase(path)
			if is.Name != nil {
				local = is.Name.Name
			}
			line := r.fset.Position(is.Pos()).Line
			if prevLine > 0 && line-prevLine > 1 {
				group++
			}
			prevLine = line
			entry := &importEntry{decl: gd, spec: is, path: path, local: local, line: line, group: group}
			r.imports = append(r.imports, entry)
			r.entryBySpec[is] = entry
		}
	}
	for i := range r.imports {
		switch r.imports[i].path {
		case jsonImportPath:
			r.jsonImportIdx = i
		case commonImportPath:
			r.commonImportIdx = i
		}
	}
}

func (r *rewriter) importAt(idx int) *importEntry {
	if idx < 0 || idx >= len(r.imports) {
		return nil
	}
	return r.imports[idx]
}

func pathBase(path string) string {
	if i := strings.LastIndexByte(path, '/'); i >= 0 {
		path = path[i+1:]
	}
	return path
}

func (r *rewriter) run() {
	r.rewriteEmptyInterfaces()
	r.rewriteReflectPtr()
	r.rewriteJSON()
}

func (r *rewriter) rewrite(pos token.Pos, rule Rule, detail string) {
	r.sites = append(r.sites, r.site(pos, rule, KindRewrite, detail))
	r.changed = true
}

func (r *rewriter) report(pos token.Pos, rule Rule, detail string) {
	r.sites = append(r.sites, r.site(pos, rule, KindReport, detail))
}

func (r *rewriter) skip(pos token.Pos, rule Rule, detail string) {
	r.sites = append(r.sites, r.site(pos, rule, KindSkip, detail))
}

func (r *rewriter) site(pos token.Pos, rule Rule, kind, detail string) Site {
	site := Site{Path: r.path, Rule: rule, Kind: kind, Detail: detail}
	if pos.IsValid() {
		p := r.fset.Position(pos)
		site.Line, site.Column = p.Line, p.Column
	}
	return site
}

// rewriteEmptyInterfaces replaces type expressions that are empty interface
// literals with the predeclared alias any. Non-empty interfaces are untouched.
func (r *rewriter) rewriteEmptyInterfaces() {
	if hasDeclaredIdent(r.file, "any") {
		r.skip(token.NoPos, RuleInterfaceToAny, "file declares an identifier named any; interface{} left unchanged")
		return
	}
	walkExprs(r.file, func(expr ast.Expr) ast.Expr {
		iface, ok := expr.(*ast.InterfaceType)
		if !ok || iface.Incomplete {
			return nil
		}
		if iface.Methods != nil && len(iface.Methods.List) != 0 {
			return nil
		}
		r.rewrite(iface.Pos(), RuleInterfaceToAny, "interface{} -> any")
		return &ast.Ident{NamePos: iface.Pos(), Name: "any"}
	})
}

// rewriteReflectPtr renames the deprecated reflect.Ptr selector.
func (r *rewriter) rewriteReflectPtr() {
	entry := r.importAt(r.reflectImportIdx())
	if entry == nil || entry.local != "reflect" || hasDeclaredIdent(r.file, "reflect") {
		return
	}
	walkExprs(r.file, func(expr ast.Expr) ast.Expr {
		sel, ok := expr.(*ast.SelectorExpr)
		if !ok || sel.Sel.Name != "Ptr" {
			return nil
		}
		pkg, ok := sel.X.(*ast.Ident)
		if !ok || pkg.Name != "reflect" {
			return nil
		}
		sel.Sel.Name = "Pointer"
		r.rewrite(sel.Sel.Pos(), RuleReflectPtr, "reflect.Ptr -> reflect.Pointer")
		return nil
	})
}

func (r *rewriter) reflectImportIdx() int {
	for i := range r.imports {
		if r.imports[i].path == "reflect" {
			return i
		}
	}
	return -1
}

// rewriteJSON converts host app-layer calls of encoding/json into the common
// wrappers. Files where the pattern is ambiguous are reported, never guessed.
func (r *rewriter) rewriteJSON() {
	if !r.appLayer {
		return
	}
	if reason := r.jsonBlockReason(); reason != "" {
		r.reportJSONSites(reason)
		return
	}
	r.rewriteDecoderVarPatterns()
	r.rewriteJSONCalls()
	r.finishJSONImports()
}

func (r *rewriter) jsonBlockReason() string {
	jsonImport := r.importAt(r.jsonImportIdx)
	if jsonImport == nil {
		return "encoding/json is not imported as json"
	}
	if jsonImport.local != "json" {
		return "encoding/json is imported under a different name"
	}
	if hasDeclaredIdent(r.file, "json") {
		return "file declares a local identifier named json"
	}
	if commonImport := r.importAt(r.commonImportIdx); commonImport != nil && commonImport.local != "common" {
		return "the common package is imported under a different name"
	}
	for i := range r.imports {
		local := r.imports[i].local
		if local == "json" && r.imports[i].path != jsonImportPath {
			return "another package is imported under the name json"
		}
		if local == "common" && r.imports[i].path != commonImportPath {
			return "another package is imported under the name common"
		}
	}
	return ""
}

// reportJSONSites lists direct encoding/json call sites that are intentionally
// left untouched, so a skipped conversion is visible in dry-run output.
func (r *rewriter) reportJSONSites(reason string) {
	if jsonImport := r.importAt(r.jsonImportIdx); jsonImport != nil {
		r.skip(jsonImport.spec.Pos(), RuleJSONToCommon, fmt.Sprintf("%s import left as-is: %s", jsonImportPath, reason))
	}
	local := "json"
	if jsonImport := r.importAt(r.jsonImportIdx); jsonImport != nil {
		local = jsonImport.local
	}
	ast.Inspect(r.file, func(n ast.Node) bool {
		call, ok := n.(*ast.CallExpr)
		if !ok {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		pkg, ok := sel.X.(*ast.Ident)
		if !ok || pkg.Name != local {
			return true
		}
		switch sel.Sel.Name {
		case "Marshal", "Unmarshal", "NewDecoder", "NewEncoder", "Indent", "Valid":
			r.skip(call.Pos(), RuleJSONToCommon, fmt.Sprintf("%s.%s left as-is: %s", local, sel.Sel.Name, reason))
		}
		return true
	})
}

// rewriteDecoderVarPatterns rewrites the trivially adjacent decoder pattern
//
//	d := json.NewDecoder(r)
//	d.Decode(v)            or            return d.Decode(v)
//
// into common.DecodeJson(r, v). The decoder variable must not be referenced
// anywhere else in the file.
func (r *rewriter) rewriteDecoderVarPatterns() {
	ast.Inspect(r.file, func(n ast.Node) bool {
		block, ok := n.(*ast.BlockStmt)
		if !ok || block == nil {
			return true
		}
		for i := 0; i+1 < len(block.List); i++ {
			assign, ok := block.List[i].(*ast.AssignStmt)
			if !ok || assign.Tok != token.DEFINE || len(assign.Lhs) != 1 || len(assign.Rhs) != 1 {
				continue
			}
			name, ok := assign.Lhs[0].(*ast.Ident)
			if !ok {
				continue
			}
			decoder, ok := assign.Rhs[0].(*ast.CallExpr)
			if !ok || len(decoder.Args) != 1 {
				continue
			}
			fun, ok := decoder.Fun.(*ast.SelectorExpr)
			if !ok || fun.Sel.Name != "NewDecoder" {
				continue
			}
			pkg, ok := fun.X.(*ast.Ident)
			if !ok || pkg.Name != "json" {
				continue
			}
			decode, isReturn := decoderCall(block.List[i+1], name.Name)
			if decode == nil || len(decode.Args) != 1 {
				continue
			}
			if countIdentRefs(block, name.Name) != 2 {
				continue
			}
			r.rewrite(assign.Pos(), RuleJSONToCommon, "d := json.NewDecoder(r); d.Decode(v) -> common.DecodeJson(r, v)")
			reader := decoder.Args[0]
			value := decode.Args[0]
			// The two statements are merged into one, so every token position of
			// the reused argument subtrees is collapsed onto the assignment
			// position; gofmt then lays the single line out normally.
			rebasePositions(reflect.ValueOf(reader), assign.Pos())
			rebasePositions(reflect.ValueOf(value), assign.Pos())
			call := &ast.CallExpr{
				Fun: &ast.SelectorExpr{
					X:   &ast.Ident{NamePos: assign.Pos(), Name: "common"},
					Sel: &ast.Ident{NamePos: fun.Sel.Pos(), Name: "DecodeJson"},
				},
				Args:   []ast.Expr{reader, value},
				Lparen: assign.Pos(),
				Rparen: assign.Pos(),
			}
			if isReturn {
				block.List[i] = &ast.ReturnStmt{Return: assign.Pos(), Results: []ast.Expr{call}}
			} else {
				block.List[i] = &ast.ExprStmt{X: call}
			}
			block.List = append(block.List[:i+1], block.List[i+2:]...)
			i++
			r.jsonWrites++
		}
		return true
	})
}

// decoderCall returns the single-argument d.Decode(v) call if stmt has the form
// d.Decode(v) or return d.Decode(v) for the given variable name, and whether the
// statement is a return statement.
func decoderCall(stmt ast.Stmt, name string) (*ast.CallExpr, bool) {
	switch s := stmt.(type) {
	case *ast.ExprStmt:
		if call, ok := s.X.(*ast.CallExpr); ok && isDecodeCallOn(call, name) {
			return call, false
		}
	case *ast.ReturnStmt:
		if len(s.Results) == 1 {
			if call, ok := s.Results[0].(*ast.CallExpr); ok && isDecodeCallOn(call, name) {
				return call, true
			}
		}
	}
	return nil, false
}

func isDecodeCallOn(call *ast.CallExpr, name string) bool {
	sel, ok := call.Fun.(*ast.SelectorExpr)
	if !ok || sel.Sel.Name != "Decode" {
		return false
	}
	recv, ok := sel.X.(*ast.Ident)
	return ok && recv.Name == name
}

// rebasePositions overwrites every token.Pos inside v with pos, marking the
// subtree as written on a single source line.
func rebasePositions(v reflect.Value, pos token.Pos) {
	if !v.IsValid() {
		return
	}
	switch v.Kind() {
	case reflect.Pointer:
		if v.IsNil() {
			return
		}
		rebasePositions(v.Elem(), pos)
	case reflect.Interface:
		if v.IsNil() {
			return
		}
		rebasePositions(v.Elem(), pos)
	case reflect.Struct:
		for i := 0; i < v.NumField(); i++ {
			field := v.Field(i)
			if field.Type() == tokenPosType && field.CanSet() {
				field.SetInt(int64(pos))
				continue
			}
			rebasePositions(field, pos)
		}
	case reflect.Slice:
		for i := 0; i < v.Len(); i++ {
			rebasePositions(v.Index(i), pos)
		}
	}
}

var tokenPosType = reflect.TypeOf(token.Pos(0))

func countIdentRefs(node ast.Node, name string) int {
	count := 0
	ast.Inspect(node, func(n ast.Node) bool {
		if id, ok := n.(*ast.Ident); ok && id.Name == name {
			count++
		}
		return true
	})
	return count
}

// rewriteJSONCalls rewrites json.Marshal/json.Unmarshal calls and inline
// json.NewDecoder(r).Decode(v) chains. Encoder-style calls are reported only.
func (r *rewriter) rewriteJSONCalls() {
	encoderVars := jsonEncoderVars(r.file)
	walkExprs(r.file, func(expr ast.Expr) ast.Expr {
		call, ok := expr.(*ast.CallExpr)
		if !ok {
			return nil
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok {
			return nil
		}
		if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "json" {
			switch sel.Sel.Name {
			case "Marshal", "Unmarshal":
				r.rewrite(call.Pos(), RuleJSONToCommon, fmt.Sprintf("json.%s(...) -> common.%s(...)", sel.Sel.Name, sel.Sel.Name))
				r.jsonWrites++
				return &ast.CallExpr{
					Fun: &ast.SelectorExpr{
						X:   &ast.Ident{NamePos: pkg.Pos(), Name: "common"},
						Sel: &ast.Ident{NamePos: sel.Sel.Pos(), Name: sel.Sel.Name},
					},
					Args:     call.Args,
					Ellipsis: call.Ellipsis,
					Lparen:   call.Lparen,
					Rparen:   call.Rparen,
				}
			case "NewDecoder":
				r.report(call.Pos(), RuleJSONToCommon, "json.NewDecoder without an immediately following Decode call is left as-is")
			case "NewEncoder":
				r.report(call.Pos(), RuleJSONToCommon, "json.NewEncoder is reported only; the encoder stream has no common wrapper")
			case "Indent":
				r.report(call.Pos(), RuleJSONToCommon, "json.Indent has no common wrapper and is left as-is")
			case "Valid":
				r.report(call.Pos(), RuleJSONToCommon, "json.Valid has no common wrapper and is left as-is")
			case "RawMessage", "Number", "Marshaler", "Unmarshaler":
				// Type references and conversions are allowed to keep using the
				// encoding/json type definitions; nothing to do.
			default:
				r.report(call.Pos(), RuleJSONToCommon, fmt.Sprintf("json.%s has no common wrapper and is left as-is", sel.Sel.Name))
			}
			return nil
		}
		if sel.Sel.Name != "Decode" {
			if isJSONEncodeCall(call, sel, encoderVars) {
				r.report(call.Pos(), RuleJSONToCommon, "encoder.Encode is reported only; the encoder stream has no common wrapper")
			}
			return nil
		}
		// json.NewDecoder(r).Decode(v)
		inner, ok := sel.X.(*ast.CallExpr)
		if !ok {
			return nil
		}
		innerSel, ok := inner.Fun.(*ast.SelectorExpr)
		if !ok {
			return nil
		}
		innerPkg, ok := innerSel.X.(*ast.Ident)
		if !ok || innerPkg.Name != "json" || innerSel.Sel.Name != "NewDecoder" {
			return nil
		}
		if len(inner.Args) != 1 || len(call.Args) != 1 {
			r.report(call.Pos(), RuleJSONToCommon, "json.NewDecoder(...).Decode(...) with unexpected arguments is left as-is")
			return nil
		}
		r.rewrite(call.Pos(), RuleJSONToCommon, "json.NewDecoder(r).Decode(v) -> common.DecodeJson(r, v)")
		r.jsonWrites++
		return &ast.CallExpr{
			Fun: &ast.SelectorExpr{
				X:   &ast.Ident{NamePos: innerPkg.Pos(), Name: "common"},
				Sel: &ast.Ident{NamePos: innerSel.Sel.Pos(), Name: "DecodeJson"},
			},
			Args:   []ast.Expr{inner.Args[0], call.Args[0]},
			Lparen: call.Lparen,
			Rparen: call.Rparen,
		}
	})
}

// jsonEncoderVars returns the variable names assigned from json.NewEncoder so
// later .Encode calls on them can be reported.
func jsonEncoderVars(file *ast.File) map[string]bool {
	names := map[string]bool{}
	ast.Inspect(file, func(n ast.Node) bool {
		assign, ok := n.(*ast.AssignStmt)
		if !ok || assign.Tok != token.DEFINE || len(assign.Lhs) != 1 || len(assign.Rhs) != 1 {
			return true
		}
		name, ok := assign.Lhs[0].(*ast.Ident)
		if !ok {
			return true
		}
		call, ok := assign.Rhs[0].(*ast.CallExpr)
		if !ok {
			return true
		}
		sel, ok := call.Fun.(*ast.SelectorExpr)
		if !ok || sel.Sel.Name != "NewEncoder" {
			return true
		}
		if pkg, ok := sel.X.(*ast.Ident); ok && pkg.Name == "json" {
			names[name.Name] = true
		}
		return true
	})
	return names
}

func isJSONEncodeCall(call *ast.CallExpr, sel *ast.SelectorExpr, encoderVars map[string]bool) bool {
	if sel.Sel.Name != "Encode" {
		return false
	}
	switch recv := sel.X.(type) {
	case *ast.Ident:
		return encoderVars[recv.Name]
	case *ast.CallExpr:
		innerSel, ok := recv.Fun.(*ast.SelectorExpr)
		if !ok || innerSel.Sel.Name != "NewEncoder" {
			return false
		}
		pkg, ok := innerSel.X.(*ast.Ident)
		return ok && pkg.Name == "json"
	}
	return false
}

// finishJSONImports drops the encoding/json import when it became unused and
// adds the common import when a rewrite needs it.
func (r *rewriter) finishJSONImports() {
	if r.jsonWrites == 0 {
		return
	}
	jsonImport := r.importAt(r.jsonImportIdx)
	if !usesPackageIdent(r.file, "json") && jsonImport != nil {
		if r.importAt(r.commonImportIdx) == nil && len(jsonImport.decl.Specs) == 1 && jsonImport.spec.Name == nil {
			// Repurpose the now-unused encoding/json import into the common import.
			jsonImport.spec.Path.Value = strconv.Quote(commonImportPath)
			return
		}
		r.removeImport(jsonImport)
		r.jsonRemoved = true
	}
	if r.importAt(r.commonImportIdx) == nil {
		r.addImport(commonImportPath)
	}
	if r.jsonRemoved || r.importAdded {
		r.normalizeImports()
	}
}

func usesPackageIdent(file *ast.File, name string) bool {
	used := false
	ast.Inspect(file, func(n ast.Node) bool {
		if used {
			return false
		}
		sel, ok := n.(*ast.SelectorExpr)
		if !ok {
			return true
		}
		if id, ok := sel.X.(*ast.Ident); ok && id.Name == name {
			used = true
		}
		return true
	})
	return used
}

func (r *rewriter) removeImport(entry *importEntry) {
	delete(r.entryBySpec, entry.spec)
	specs := entry.decl.Specs
	for i, spec := range specs {
		if spec == ast.Spec(entry.spec) {
			entry.decl.Specs = append(specs[:i:i], specs[i+1:]...)
			break
		}
	}
	if len(entry.decl.Specs) != 0 {
		return
	}
	for i, decl := range r.file.Decls {
		if decl == ast.Decl(entry.decl) {
			r.file.Decls = append(r.file.Decls[:i:i], r.file.Decls[i+1:]...)
			break
		}
	}
}

// importPrefix identifies host packages so a new common import joins the
// repository-internal import group instead of the generic third-party group.
const importPrefix = "github.com/QuantumNous/"

// addImport inserts the import into the group that already holds host
// packages, or into the last group when there is none. Inserting at the group
// level keeps the conventional stdlib / host / third-party grouping after
// gofmt re-sorts the group.
func (r *rewriter) addImport(path string) {
	spec := &ast.ImportSpec{Path: &ast.BasicLit{Kind: token.STRING, Value: strconv.Quote(path)}}
	entry := &importEntry{spec: spec, path: path, local: pathBase(path)}
	if len(r.imports) == 0 {
		decl := &ast.GenDecl{Tok: token.IMPORT, Specs: []ast.Spec{spec}}
		r.file.Decls = append([]ast.Decl{decl}, r.file.Decls...)
		entry.decl = decl
		r.imports = append(r.imports, entry)
		r.entryBySpec[spec] = entry
		r.importAdded = true
		return
	}
	var anchor *importEntry
	for _, e := range r.imports {
		if strings.HasPrefix(e.path, importPrefix) {
			anchor = e
		}
	}
	if anchor == nil {
		for _, e := range r.imports {
			anchor = e
		}
	}
	decl := anchor.decl
	entry.decl = decl
	entry.group = anchor.group
	// Insert after the last spec that belongs to the anchor group.
	insertAt := len(decl.Specs)
	for i, raw := range decl.Specs {
		is, ok := raw.(*ast.ImportSpec)
		if !ok {
			continue
		}
		if e := r.entryBySpec[is]; e != nil && e.group == entry.group {
			insertAt = i + 1
		}
	}
	if !decl.Lparen.IsValid() {
		decl.Lparen = decl.TokPos
		decl.Rparen = decl.TokPos + 1
	}
	decl.Specs = append(decl.Specs, nil)
	copy(decl.Specs[insertAt+1:], decl.Specs[insertAt:])
	decl.Specs[insertAt] = spec
	r.imports = append(r.imports, entry)
	r.entryBySpec[spec] = entry
	r.importAdded = true
}

// normalizeImports assigns synthetic positions to the import specs so the
// printer emits the same blank-line separated groups as before, without the
// gap a removed import leaves behind. gofmt then re-sorts each group.
func (r *rewriter) normalizeImports() {
	file := r.fset.File(r.file.Pos())
	if file == nil {
		return
	}
	lineCount := file.LineCount()
	posAt := func(line int) token.Pos {
		if line < 1 {
			line = 1
		}
		if line > lineCount {
			line = lineCount
		}
		return file.LineStart(line)
	}
	for _, decl := range r.file.Decls {
		gd, ok := decl.(*ast.GenDecl)
		if !ok || gd.Tok != token.IMPORT || !gd.Lparen.IsValid() || len(gd.Specs) == 0 {
			continue
		}
		if r.importDeclHasComments(gd) {
			continue
		}
		specs := make([]*ast.ImportSpec, 0, len(gd.Specs))
		complete := true
		for _, raw := range gd.Specs {
			is, ok := raw.(*ast.ImportSpec)
			if !ok || r.entryBySpec[is] == nil {
				complete = false
				break
			}
			specs = append(specs, is)
		}
		if !complete {
			continue
		}
		target := r.fset.Position(gd.Lparen).Line + 1
		prevGroup := r.entryBySpec[specs[0]].group
		for i, is := range specs {
			if i > 0 {
				if group := r.entryBySpec[is].group; group == prevGroup {
					target++
				} else {
					target += 2
					prevGroup = group
				}
			}
			pos := posAt(target)
			is.Path.ValuePos = pos
			if is.Name != nil {
				is.Name.NamePos = pos
			}
		}
		gd.Rparen = posAt(target + 1)
	}
}

// importDeclHasComments reports whether an import declaration carries any
// comments; their positions are not rewritten, so such blocks keep their
// original layout instead of being normalized.
func (r *rewriter) importDeclHasComments(gd *ast.GenDecl) bool {
	if gd.Doc != nil {
		return true
	}
	for _, raw := range gd.Specs {
		is, ok := raw.(*ast.ImportSpec)
		if ok && (is.Doc != nil || is.Comment != nil) {
			return true
		}
	}
	for _, cg := range r.file.Comments {
		if cg.Pos() >= gd.Pos() && cg.End() <= gd.End() {
			return true
		}
	}
	return false
}

// walkExprs visits every ast.Expr slot reachable from node and lets fn replace
// or mutate it. A non-nil return value replaces the expression.
func walkExprs(node ast.Node, fn func(ast.Expr) ast.Expr) bool {
	if node == nil {
		return false
	}
	return walkValue(reflect.ValueOf(node), fn)
}

func walkValue(v reflect.Value, fn func(ast.Expr) ast.Expr) (changed bool) {
	if !v.IsValid() {
		return false
	}
	switch v.Kind() {
	case reflect.Interface:
		if v.IsNil() {
			return false
		}
		expr, ok := v.Interface().(ast.Expr)
		if !ok {
			return walkValue(v.Elem(), fn)
		}
		if repl := fn(expr); repl != nil {
			v.Set(reflect.ValueOf(repl))
			expr = repl
			changed = true
		}
		if walkValue(reflect.ValueOf(expr), fn) {
			changed = true
		}
		return changed
	case reflect.Pointer:
		if v.IsNil() {
			return false
		}
		return walkValue(v.Elem(), fn)
	case reflect.Struct:
		for i := 0; i < v.NumField(); i++ {
			field := v.Field(i)
			if !field.CanSet() {
				continue
			}
			if walkValue(field, fn) {
				changed = true
			}
		}
		return changed
	case reflect.Slice:
		for i := 0; i < v.Len(); i++ {
			if walkValue(v.Index(i), fn) {
				changed = true
			}
		}
		return changed
	default:
		return false
	}
}

// hasDeclaredIdent reports whether name is declared anywhere in the file
// (types, values, parameters, receiver, struct fields or short variables),
// which would shadow a package name or the predeclared any alias.
func hasDeclaredIdent(file *ast.File, name string) bool {
	found := false
	ast.Inspect(file, func(n ast.Node) bool {
		if found {
			return false
		}
		switch n := n.(type) {
		case *ast.FuncDecl:
			if n.Name.Name == name {
				found = true
			}
		case *ast.TypeSpec:
			if n.Name.Name == name {
				found = true
			}
		case *ast.ValueSpec:
			for _, ident := range n.Names {
				if ident.Name == name {
					found = true
				}
			}
		case *ast.AssignStmt:
			if n.Tok == token.DEFINE {
				found = shortVarDeclares(n.Lhs, name)
			}
		case *ast.RangeStmt:
			if n.Tok == token.DEFINE {
				found = shortVarDeclares([]ast.Expr{n.Key, n.Value}, name)
			}
		case *ast.Field:
			for _, ident := range n.Names {
				if ident.Name == name {
					found = true
				}
			}
		case *ast.ImportSpec:
			if n.Name != nil && n.Name.Name == name {
				found = true
			}
		}
		return !found
	})
	return found
}

func shortVarDeclares(lhs []ast.Expr, name string) bool {
	for _, expr := range lhs {
		if id, ok := expr.(*ast.Ident); ok && id.Name == name {
			return true
		}
	}
	return false
}
