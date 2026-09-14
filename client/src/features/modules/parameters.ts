import type { ModuleParameter } from '@/lib/api/types'

// A module's parameter contract, read the same way on the list and the detail
// page. Both of them used to spell `p.default == null` out inline, which is the
// one comparison on this feature that must not drift: it is what separates a
// parameter an include *has* to supply from one that simply defaults to
// something falsy, and those two readings tell an operator opposite things about
// what the module does on a machine.
//
// Pure, and in its own file, so it is tested directly rather than through a
// rendered page (§10) - the cases that matter here are values, not markup.

// Whether an include must supply this parameter.
//
// Mirrors ModuleParameter.Required() in pkg/types/module.go, and the `== null`
// is load-bearing. `Default` is a `*string` with `omitempty`, precisely so that
// "no default, an include must supply this" stays distinguishable from
// "defaults to the empty string" - the Go type carries a comment saying so - and
// on the wire those arrive as an absent key and as `""`. `== null` catches the
// absent key (and a JSON `null`, should the tag ever lose its omitempty) and
// nothing else.
//
// `!parameter.default` was the tempting shorthand and is the bug this function
// exists to keep out of two call sites: it also catches `""`, so a parameter an
// operator deliberately declared as `default = ""` would render with a
// "required" badge, and the operator would go and pass an argument that the
// module never asked for.
export function isRequired(parameter: ModuleParameter): boolean {
  return parameter.default == null
}

// How many of a module's parameters an include is obliged to supply.
export function requiredCount(parameters: ModuleParameter[] | undefined): number {
  return (parameters ?? []).filter(isRequired).length
}

// How a declared default is written out beside its parameter name.
//
// Only ever called for a parameter that has one - `isRequired` is the branch in
// front of it - so this is about the shape of a default that exists, and every
// case here is one that renders as *nothing* if the value is handed straight to
// JSX:
//
//   - `""`. A real declaration ("optional, and empty unless passed"), and the
//     reason `Default` is a pointer at all. Written as `""` rather than left as
//     a bare `= `, which reads as a rendering fault rather than as a deliberate
//     default.
//   - whitespace. `default = " "` is a single space in the operator's
//     konfig.hcl, and HTML folds runs of whitespace, so it reached the page as
//     the same bare `= ` - indistinguishable from the empty string it is not.
//   - `false`, `0`. The type says `string`, and the controlplane marshals a
//     `*string`, so these should not arrive - but JSX renders both `false` and
//     `undefined` as *nothing* while rendering `0` as "0", which means a single
//     laxer decoder upstream turns "defaults to false" into "defaults to
//     blank". An operator reading that sets the parameter explicitly and gets
//     the opposite of what they intended either way. String() costs one call
//     and closes the whole class.
//
// Quoting every default was the alternative and it is wrong: an HCL default is
// already written quoted in the file the operator is looking at, so
// `= "8080"` for `default = "8080"` would be the console adding a layer of
// quotes of its own. Quoting only the values that would otherwise vanish keeps
// the quotes meaningful - they say "this really is empty".
// `unknown` rather than `ModuleParameter['default']` on purpose: typed as
// `string | undefined`, TypeScript narrows the non-string branch to `undefined`
// and the String() above reads as dead code that the next person deletes -
// which is exactly the guard that catches a `false` off the wire. The type
// describes what the controlplane promises; this describes what the browser is
// handed.
export function defaultLiteral(value: unknown): string {
  const text = typeof value === 'string' ? value : String(value)
  return text.trim() === '' ? JSON.stringify(text) : text
}
