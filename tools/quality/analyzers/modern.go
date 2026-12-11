package analyzers

import (
	"go/ast"
	"go/types"

	"golang.org/x/tools/go/analysis"
)

// ModernGo reports Go style modernizations that are safe for every module in
// this repository (the modules declare Go 1.25 or newer):
//
//   - empty interface type expressions (`interface{}`, `interface {}`) should
//     be written as `any`;
//   - the deprecated reflect.Ptr constant should be written as
//     reflect.Pointer.
//
// Only empty interface *types* are reported. Non-empty interface types such as
// `interface{ Method() }` are left alone, and a value of dynamic type
// interface{} is never inspected. reflect.Ptr is matched through the type
// checker, so a different package's Ptr selector is not reported.
var ModernGo = &analysis.Analyzer{
	Name: "modernGo",
	Doc: `report Go style modernizations that are safe for the module's Go version

modernGo reports two rewrites:
  - an empty interface type expression (interface{}) should be written as any;
  - the deprecated reflect.Ptr constant should be written as reflect.Pointer.

Non-empty interface types and dynamic values whose type happens to be
interface{} are not reported. reflect.Ptr is matched through type information,
so unrelated Ptr selectors are ignored.`,
	Run: runModernGo,
}

func runModernGo(pass *analysis.Pass) (any, error) {
	for _, file := range pass.Files {
		ast.Inspect(file, func(n ast.Node) bool {
			switch n := n.(type) {
			case *ast.InterfaceType:
				if n.Methods != nil && len(n.Methods.List) > 0 {
					return true
				}
				pass.Reportf(n.Pos(), "empty interface type: use any instead of interface{}")
			case *ast.SelectorExpr:
				reportReflectPtr(pass, n)
			}
			return true
		})
	}
	return nil, nil
}

// reportReflectPtr reports x.Ptr when x resolves to the reflect package.
func reportReflectPtr(pass *analysis.Pass, sel *ast.SelectorExpr) {
	obj := pass.TypesInfo.Uses[sel.Sel]
	if obj == nil || obj.Pkg() == nil || obj.Pkg().Path() != "reflect" || obj.Name() != "Ptr" {
		return
	}
	if _, ok := obj.(*types.Const); !ok {
		return
	}
	pass.Reportf(sel.Pos(), "reflect.Ptr is deprecated: use reflect.Pointer instead")
}
