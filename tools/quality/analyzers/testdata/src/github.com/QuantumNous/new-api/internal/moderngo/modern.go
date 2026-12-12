// Package moderngo is an analyzers test fixture for modernGo.
package moderngo

import "reflect"

// Empty is an empty interface type and should be reported.
type Empty interface{} // want `empty interface type: use any instead`

// Value is a non-empty interface type and must not be reported.
type Value interface {
	String() string
}

// AsAny converts a value; the parameter type should be reported.
func AsAny(v interface{}) any { // want `empty interface type: use any instead`
	return v
}

// PtrValue uses the deprecated reflect.Ptr constant.
var PtrValue = reflect.Ptr // want `reflect.Ptr is deprecated: use reflect.Pointer instead`
