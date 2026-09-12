package render

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"

	"github.com/kontrolplane/konfig/pkg/types"
)

// manual is a stand-in for the controlplane's store on the manual-apply layer.
type manual struct {
	state types.DesiredState
	err   error
}

func (m manual) GetDesiredState(context.Context, string) (types.DesiredState, error) {
	return m.state, m.err
}

// modules resolves a module by name the way the database lookup does, and errors
// the way it does on a name nothing declares.
func modules(declared ...types.Module) func(string) (types.Module, error) {
	byName := map[string]types.Module{}
	for _, module := range declared {
		byName[module.Name] = module
	}
	return func(name string) (types.Module, error) {
		module, ok := byName[name]
		if !ok {
			return types.Module{}, errors.New("no module " + name)
		}
		return module, nil
	}
}

func webAgent() *types.Agent {
	return &types.Agent{Id: "web-01", Name: "web-01", Facts: map[string]string{"role": "web"}}
}

func roleIs(role string) types.Selector {
	return types.Selector{Requirements: []types.Requirement{
		{Fact: "role", Operator: types.OperatorEquals, Value: role},
	}}
}

// A profile whose selector does not match contributes no layer at all - not an
// empty one. An empty layer would merge to the same state today, but it would
// also appear in Provenance and in the console's "what is this host running and
// why", claiming a profile is responsible for a host it was never targeted at.
func TestAProfileThatDoesNotMatchContributesNoLayer(t *testing.T) {

	profiles := []types.Profile{
		{Name: "web", Selector: roleIs("web"), Document: `package "nginx" { ensure = "present" }`},
		{Name: "db", Selector: roleIs("database"), Document: `package "postgres" { ensure = "present" }`},
	}

	sources := ProfileStates(webAgent(), profiles, nil, modules())

	if len(sources) != 1 {
		t.Fatalf("got %d layers, want only the matching profile's: %+v", len(sources), sources)
	}
	if sources[0].Origin.ProfileName != "web" {
		t.Errorf("layer came from %q, want the profile the agent matches", sources[0].Origin.ProfileName)
	}
	if state := Merge(sources); len(state.Packages) != 1 || state.Packages[0].Name != "nginx" {
		t.Errorf("a profile for another role reached this agent: %+v", state.Packages)
	}
}

// A profile's own document is layered after the modules it includes, so it can
// override what a module produced. Reverse the two and a profile that includes a
// shared module to then adjust one field silently gets the module's value
// instead - the override would be accepted and ignored.
func TestAProfileOverridesTheModulesItIncludes(t *testing.T) {

	profiles := []types.Profile{{
		Name:     "web",
		Selector: roleIs("web"),
		Includes: []types.Include{{Module: "base"}},
		Document: `package "nginx" { ensure = "absent" }`,
	}}
	module := types.Module{Id: uuid.New(), Name: "base", Document: `package "nginx" { ensure = "present" }`}

	sources := ProfileStates(webAgent(), profiles, nil, modules(module))

	if len(sources) != 2 {
		t.Fatalf("got %d layers, want the module then the profile: %+v", len(sources), sources)
	}
	if sources[0].Origin.Origin != "module" || sources[1].Origin.Origin != "profile" {
		t.Fatalf("layer order is %q then %q, want module then profile", sources[0].Origin.Origin, sources[1].Origin.Origin)
	}

	state := Merge(sources)
	if len(state.Packages) != 1 || state.Packages[0].Ensure != "absent" {
		t.Errorf("the profile did not override its module: %+v", state.Packages)
	}
}

// A module's resources are attributed to the module *and* the profile that
// pulled it in. Either half alone leaves the console unable to answer "where do
// I change this": the module says what to edit, the profile says why this host
// has it.
//
// And the profile's own resource carries no module, or the console would
// link a directly declared file to a module that never mentioned it.
func TestModuleResourcesNameBothTheModuleAndTheProfile(t *testing.T) {

	module := types.Module{Id: uuid.New(), Name: "base", Document: `package "curl" { ensure = "present" }`}
	profile := types.Profile{
		Id:       uuid.New(),
		Name:     "web",
		Selector: roleIs("web"),
		Includes: []types.Include{{Module: "base"}},
		Document: "file \"motd\" {\n  path    = \"/etc/motd\"\n  content = \"hi\"\n}\n",
	}

	provenance := Provenance(ProfileStates(webAgent(), []types.Profile{profile}, nil, modules(module)))

	fromModule := provenance["package.curl"]
	if fromModule.ModuleName != "base" || fromModule.ModuleId != module.Id.String() {
		t.Errorf("module attribution is %+v, want the base module's name and id", fromModule)
	}
	if fromModule.ProfileName != "web" || fromModule.ProfileId != profile.Id.String() {
		t.Errorf("module resource does not name the profile that included it: %+v", fromModule)
	}

	fromProfile := provenance["file.motd"]
	if fromProfile.Origin != "profile" || fromProfile.ModuleName != "" {
		t.Errorf("the profile's own resource is attributed to a module: %+v", fromProfile)
	}
}

// An include's arguments override the module's declared defaults, and a
// parameter the include omits falls back to its default. This is the whole point
// of a module being parameterised, and it is worth pinning because both halves
// come from one map write that is easy to get backwards.
func TestIncludeArgumentsOverrideModuleDefaults(t *testing.T) {

	port, workers := "8080", "4"
	module := types.Module{
		Id:   uuid.New(),
		Name: "nginx",
		Parameters: []types.ModuleParameter{
			{Name: "port", Default: &port},
			{Name: "workers", Default: &workers},
		},
		Document: "file \"nginx_conf\" {\n  path    = \"/etc/nginx.conf\"\n  content = \"listen ${params.port} workers ${params.workers}\"\n}\n",
	}
	profiles := []types.Profile{{
		Name:     "web",
		Selector: roleIs("web"),
		Includes: []types.Include{{Module: "nginx", Args: map[string]string{"port": "443"}}},
	}}

	state := Merge(ProfileStates(webAgent(), profiles, nil, modules(module)))

	if len(state.Files) != 1 {
		t.Fatalf("the module rendered no file: %+v", state)
	}
	if got, want := state.Files[0].Content, "listen 443 workers 4"; got != want {
		t.Errorf("content = %q, want %q (the argument overriding, the default filling in)", got, want)
	}
}

// A parameter with no default is not a missing key that renders blank - the
// module simply gets the empty string, the same as a declared `default = ""`.
// Rendering treats the two alike on purpose; only the authoring tools flag it.
func TestAParameterWithNoDefaultRendersEmptyRatherThanFailing(t *testing.T) {

	module := types.Module{
		Id:         uuid.New(),
		Name:       "app",
		Parameters: []types.ModuleParameter{{Name: "flag"}},
		Document:   "file \"app_conf\" {\n  path    = \"/etc/app.conf\"\n  content = \"flag=${params.flag}\"\n}\n",
	}
	profiles := []types.Profile{{Name: "app", Selector: types.Selector{}, Includes: []types.Include{{Module: "app"}}}}

	state := Merge(ProfileStates(webAgent(), profiles, nil, modules(module)))

	if len(state.Files) != 1 || state.Files[0].Content != "flag=" {
		t.Errorf("a parameter with no default did not render empty: %+v", state.Files)
	}
}

// The variable context handed to ProfileStates belongs to the caller and has to
// survive the render untouched. Each include writes a `params` key; write it
// into the caller's map rather than a copy and the second include renders with
// the first one's arguments - a module getting another module's port, on some
// agents, depending on profile order.
func TestAnIncludeDoesNotWriteIntoTheCallersVariables(t *testing.T) {

	first, second := "first", "second"
	declared := []types.Module{
		{Id: uuid.New(), Name: "one", Parameters: []types.ModuleParameter{{Name: "who", Default: &first}},
			Document: "file \"one\" {\n  path    = \"/one\"\n  content = \"${params.who}\"\n}\n"},
		{Id: uuid.New(), Name: "two", Parameters: []types.ModuleParameter{{Name: "who", Default: &second}},
			Document: "file \"two\" {\n  path    = \"/two\"\n  content = \"${params.who}\"\n}\n"},
	}
	profiles := []types.Profile{{
		Name:     "both",
		Selector: types.Selector{},
		Includes: []types.Include{{Module: "one"}, {Module: "two"}},
	}}

	vars := map[string]any{"role": "web"}
	state := Merge(ProfileStates(webAgent(), profiles, vars, modules(declared...)))

	if _, leaked := vars["params"]; leaked {
		t.Error("the render wrote params into the caller's variable map")
	}

	byName := map[string]string{}
	for _, file := range state.Files {
		byName[file.Name] = file.Content
	}
	if byName["one"] != "first" || byName["two"] != "second" {
		t.Errorf("one include's parameters reached another: %v", byName)
	}
}

// One unparseable profile must not cost the agent every other profile. It
// already lost the resources that profile declared; taking the rest down turns a
// typo in one document into an unconfigure of the host.
func TestABrokenProfileDoesNotTakeTheOthersDown(t *testing.T) {

	profiles := []types.Profile{
		{Name: "broken", Selector: types.Selector{}, Document: `package "nginx" {`},
		{Name: "good", Selector: types.Selector{}, Document: `package "curl" { ensure = "present" }`},
	}

	state := Merge(ProfileStates(webAgent(), profiles, nil, modules()))

	if len(state.Packages) != 1 || state.Packages[0].Name != "curl" {
		t.Errorf("a broken profile took a working one with it: %+v", state.Packages)
	}
}

// Same rule one level down: an include naming a module that does not exist drops
// that include, not the profile's own document.
func TestAMissingModuleDropsTheIncludeNotTheProfile(t *testing.T) {

	profiles := []types.Profile{{
		Name:     "web",
		Selector: types.Selector{},
		Includes: []types.Include{{Module: "does-not-exist"}},
		Document: `package "curl" { ensure = "present" }`,
	}}

	sources := ProfileStates(webAgent(), profiles, nil, modules())

	if len(sources) != 1 || sources[0].Origin.Origin != "profile" {
		t.Fatalf("got %+v, want just the profile's own layer", sources)
	}
	if state := Merge(sources); len(state.Packages) != 1 {
		t.Errorf("the profile's own document was lost with its include: %+v", state)
	}
}

// The manual apply is layered last, so `konfig apply -f` wins a conflict with a
// profile. Ordered is what both the dispatch path and the state API derive from,
// so the position of this layer is the rule itself rather than a detail.
func TestTheManualLayerComesLast(t *testing.T) {

	renderer := New(nil, manual{state: types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "absent"}},
	}}, nil)

	sources := renderer.Ordered(t.Context(), webAgent(), true)

	if len(sources) == 0 {
		t.Fatal("no layers at all")
	}
	if last := sources[len(sources)-1]; last.Origin.Origin != "manual" {
		t.Errorf("the last layer is %q, so a profile would beat a manual apply", last.Origin.Origin)
	}
}

// A store that cannot answer contributes no layer rather than an empty one. An
// empty manual layer merges to the same thing, but it would tell the console the
// agent has no manual state - a positive claim - when the truth is the store did
// not answer.
func TestAFailedManualLoadContributesNoLayer(t *testing.T) {

	renderer := New(nil, manual{err: errors.New("store unavailable")}, nil)

	if sources := renderer.Ordered(t.Context(), webAgent(), true); len(sources) != 0 {
		t.Errorf("a failed manual load produced %d layer(s): %+v", len(sources), sources)
	}
}

// Without a database there is no organisation configuration to read, so a
// renderer built that way (a plan, an in-memory controlplane) renders the manual
// layer alone rather than dereferencing a nil handle.
//
// An organisation is set, so it is the missing database and nothing else
// that keeps the profile layers out.
func TestWithoutADatabaseOnlyTheManualLayerRenders(t *testing.T) {

	renderer := New(nil, manual{state: types.DesiredState{
		Files: []types.File{{Name: "motd", Path: "/etc/motd", Content: "hi"}},
	}}, nil)

	agent := webAgent()
	agent.OrganisationId = uuid.New()

	state := renderer.DesiredState(t.Context(), agent)
	if len(state.Files) != 1 || state.Files[0].Name != "motd" {
		t.Errorf("the manual layer did not render: %+v", state)
	}
	if values := renderer.Values(t.Context(), agent, true); len(values) != 0 {
		t.Errorf("values came from nowhere: %v", values)
	}
}

// An agent's documents interpolate its facts and its identity. `agent_id` and
// `name` are set before the facts are merged, so a fact of either name wins -
// the host reports what it is called, and a document that says `${name}` gets
// that rather than the record's copy.
//
// `value` is always present, so a document referencing value.x fails on the
// missing key rather than on a nil map.
func TestVarsCarryFactsAndIdentity(t *testing.T) {

	renderer := New(nil, manual{}, nil)
	agent := &types.Agent{Id: "web-01", Name: "record-name", Facts: map[string]string{
		"role": "web", "name": "reported-name",
	}}

	vars := renderer.Vars(t.Context(), agent, false)

	if vars["agent_id"] != "web-01" {
		t.Errorf("agent_id = %v, want the agent's id", vars["agent_id"])
	}
	if vars["role"] != "web" {
		t.Errorf("facts did not reach the template context: %v", vars)
	}
	if vars["name"] != "reported-name" {
		t.Errorf("name = %v, want the reported fact to win", vars["name"])
	}
	if _, ok := vars["value"].(map[string]string); !ok {
		t.Errorf("value is %T, want a map even when there is nothing in it", vars["value"])
	}
}

// The dispatch and display paths render the same layers; only the secrets
// differ. Nothing else may, or the state the console shows would stop being the
// state the agent converges to.
func TestDisplayAndDispatchRenderTheSameLayers(t *testing.T) {

	renderer := New(nil, manual{state: types.DesiredState{
		Packages: []types.Package{{Name: "nginx", Ensure: "present"}},
	}}, nil)
	agent := webAgent()

	dispatch := renderer.DesiredStateMode(t.Context(), agent, true)
	display := renderer.DesiredStateMode(t.Context(), agent, false)

	if len(dispatch.Packages) != len(display.Packages) {
		t.Fatalf("dispatch rendered %d packages, display %d", len(dispatch.Packages), len(display.Packages))
	}
	if len(Provenance(renderer.Ordered(t.Context(), agent, true))) != len(Provenance(renderer.Ordered(t.Context(), agent, false))) {
		t.Error("the two paths attribute different resources")
	}
}
