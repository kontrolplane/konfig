package queries

import (
	"testing"

	"github.com/kontrolplane/konfig/pkg/types"
)

// Modules are looked up by name at render time, not by id: a profile's include
// says `module = "nginx"`, and the resolution is (organisation, name). That makes
// the name lookup the hot path and the one that has to be scoped, because a
// module resolved from the wrong tenant would be rendered into a real host's
// configuration.

func stringPointer(value string) *string { return &value }

// A module's parameters carry the distinction between "no default" and "a
// default that happens to be empty", and Required() is built on exactly that nil
// check. A round trip that flattened a nil default into "" would turn every
// required parameter into an optional one, and an include that forgot to pass it
// would render an empty string instead of failing.
func TestModuleRoundTripKeepsRequiredParameters(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_module_test")

	_, err := CreateModule(t.Context(), db, CreateModuleParams{
		OrganisationId: mine,
		Name:           "nginx",
		Document:       `package "nginx" {}`,
		DocumentPath:   "modules/nginx.hcl",
		Parameters: []types.ModuleParameter{
			{Name: "port", Default: stringPointer("80")},
			{Name: "empty_default", Default: stringPointer("")},
			{Name: "server_name"},
		},
	})
	if err != nil {
		t.Fatal(err)
	}

	module, err := GetModuleByName(t.Context(), db, mine, "nginx")
	if err != nil {
		t.Fatal(err)
	}
	if module.Document != `package "nginx" {}` || module.DocumentPath != "modules/nginx.hcl" {
		t.Errorf("module = %+v, want the one that was written", module)
	}
	if len(module.Parameters) != 3 {
		t.Fatalf("parameters = %+v, want all three", module.Parameters)
	}
	if module.Parameters[0].Value() != "80" || module.Parameters[0].Required() {
		t.Errorf("a parameter with a default came back required: %+v", module.Parameters[0])
	}
	if module.Parameters[1].Required() {
		t.Error("a parameter defaulting to the empty string came back required: an empty default is still a default")
	}
	if !module.Parameters[2].Required() {
		t.Error("a parameter with no default came back optional: an include could omit it and render an empty string")
	}
}

// A module with no parameters is the common case, and the column is NOT NULL
// with a `[]` default. A nil slice must be written as an empty array rather than
// a JSON null the scan cannot read back.
func TestModuleWithNoParametersRoundTrips(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_module_zero_test")

	if _, err := CreateModule(t.Context(), db, CreateModuleParams{OrganisationId: mine, Name: "bare"}); err != nil {
		t.Fatal(err)
	}

	module, err := GetModuleByName(t.Context(), db, mine, "bare")
	if err != nil {
		t.Fatal(err)
	}
	if module.Parameters == nil {
		t.Error("parameters came back nil: the console renders a list here")
	}
	if len(module.Parameters) != 0 || module.Document != "" {
		t.Errorf("an empty module came back with contents: %+v", module)
	}
}

// The name lookup is the render path, and it is scoped. Two tenants both having
// a module called "nginx" is not a conflict, it is the expected case: the schema
// makes the name unique per organisation, and the read has to agree.
func TestGetModuleByNameIsScoped(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_module_scope_test")

	if _, err := CreateModule(t.Context(), db, CreateModuleParams{OrganisationId: mine, Name: "nginx", Document: "ours"}); err != nil {
		t.Fatal(err)
	}
	if _, err := CreateModule(t.Context(), db, CreateModuleParams{OrganisationId: theirs, Name: "nginx", Document: "theirs"}); err != nil {
		t.Fatalf("two organisations cannot both have a module called nginx: %v", err)
	}

	module, err := GetModuleByName(t.Context(), db, mine, "nginx")
	if err != nil {
		t.Fatal(err)
	}
	if module.Document != "ours" {
		t.Errorf("resolved %q, which is another organisation's module of the same name", module.Document)
	}

	modules, err := ListModules(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if len(modules) != 1 || modules[0].Document != "ours" {
		t.Errorf("listed %+v, want only this organisation's module", modules)
	}
}

// One name per organisation, enforced by the schema. Two modules called "nginx"
// in one tenant would make `module = "nginx"` ambiguous, and an include would
// resolve to whichever row the planner happened to reach first.
func TestModuleNamesAreUniquePerOrganisation(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_module_unique_test")

	if _, err := CreateModule(t.Context(), db, CreateModuleParams{OrganisationId: mine, Name: "nginx"}); err != nil {
		t.Fatal(err)
	}
	if _, err := CreateModule(t.Context(), db, CreateModuleParams{OrganisationId: mine, Name: "nginx"}); err == nil {
		t.Error("the same module name was accepted twice: an include could no longer resolve unambiguously")
	}
}

// Asking for a module that is not there is an error naming the module, not a
// zero-valued one. A blank document rendered as a module is a silently empty
// section of a host's configuration.
func TestGetModuleByNameReportsNotFound(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_module_missing_test")

	if _, err := GetModuleByName(t.Context(), db, mine, "never-written"); err == nil {
		t.Error("a module that was never created still reads")
	}
}

func TestModuleUpdateAndDeleteAreScoped(t *testing.T) {

	db, mine, theirs := twoOrgs(t, "konfig_queries_module_write_test")

	id, err := CreateModule(t.Context(), db, CreateModuleParams{OrganisationId: mine, Name: "nginx", Document: "ours"})
	if err != nil {
		t.Fatal(err)
	}

	if err := UpdateModule(t.Context(), db, id, theirs, UpdateModuleParams{Name: "nginx", Document: "hijacked"}); err == nil {
		t.Error("another organisation updated a module")
	}
	if err := DeleteModule(t.Context(), db, id, theirs); err != nil {
		t.Fatal(err)
	}
	if module, err := GetModuleByName(t.Context(), db, mine, "nginx"); err != nil || module.Document != "ours" {
		t.Errorf("the module was changed or removed by another organisation: %+v (%v)", module, err)
	}

	err = UpdateModule(t.Context(), db, id, mine, UpdateModuleParams{
		Name: "nginx", Document: "updated", Parameters: []types.ModuleParameter{{Name: "port"}},
	})
	if err != nil {
		t.Fatal(err)
	}
	module, err := GetModuleByName(t.Context(), db, mine, "nginx")
	if err != nil {
		t.Fatal(err)
	}
	if module.Document != "updated" || len(module.Parameters) != 1 {
		t.Errorf("the owner's update did not land: %+v", module)
	}

	if err := DeleteModule(t.Context(), db, id, mine); err != nil {
		t.Fatal(err)
	}
	if _, err := GetModuleByName(t.Context(), db, mine, "nginx"); err == nil {
		t.Error("the module survived its own organisation's delete")
	}
}

// Ordered by name, and an empty organisation lists an empty slice rather than
// nil, which the console iterates.
func TestListModulesOrdersByNameAndNeverReturnsNil(t *testing.T) {

	db, mine, _ := twoOrgs(t, "konfig_queries_module_list_test")

	modules, err := ListModules(t.Context(), db, mine)
	if err != nil {
		t.Fatal(err)
	}
	if modules == nil {
		t.Fatal("nil rather than an empty slice: this serialises to null")
	}
	if len(modules) != 0 {
		t.Fatalf("a fresh organisation has %d modules", len(modules))
	}

	for _, name := range []string{"zulu", "alpha", "mike"} {
		if _, err := CreateModule(t.Context(), db, CreateModuleParams{OrganisationId: mine, Name: name}); err != nil {
			t.Fatal(err)
		}
	}

	if modules, err = ListModules(t.Context(), db, mine); err != nil {
		t.Fatal(err)
	}
	if len(modules) != 3 {
		t.Fatalf("listed %d modules, want 3", len(modules))
	}
	if modules[0].Name != "alpha" || modules[1].Name != "mike" || modules[2].Name != "zulu" {
		t.Errorf("order = %s, %s, %s; want them by name", modules[0].Name, modules[1].Name, modules[2].Name)
	}
}
