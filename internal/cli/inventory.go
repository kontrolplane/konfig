package cli

import (
	"encoding/json"
	"flag"
	"fmt"
	"net/url"
	"os"
	"strings"
	"text/tabwriter"

	"github.com/kontrolplane/konfig/pkg/types"
)

// The two reads over the package inventory: what a host holds, and what advisory
// data says about what the fleet holds.
//
// Both are read-only and both are here rather than only in the console, because
// this is where a compliance script lives: "produce the list of hosts affected by
// CVE-2024-1234" is a thing somebody is asked for in writing, and it should not
// require a browser.

// cmdInventory lists the packages one agent reported installed.
//
// It reports what was collected, not what is installed right now: an inventory
// arrives when a `query packages` runs, so a host that has never run one has no
// inventory, which the empty case says out loud rather than printing nothing.
//
// Stated rather than blank: an empty ecosystem is why this package can
// never appear in an advisory answer, and a blank column looks like a
// rendering bug instead of a fact about the host.
func cmdInventory(args []string) error {

	fs := flag.NewFlagSet("inventory", flag.ExitOnError)
	o := bindCommon(fs)
	fs.Parse(args)

	if fs.NArg() < 1 {
		return usageErrorf("usage: konfig inventory <agent>")
	}
	agentId := fs.Arg(0)

	data, err := o.do("GET", "/agents/"+url.PathEscape(agentId)+"/inventory", nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var packages []types.InstalledPackage
	if err := json.Unmarshal(data, &packages); err != nil {
		return err
	}

	if len(packages) == 0 {
		fmt.Printf("no inventory for %s: run `konfig run --agent %s query packages` to collect one\n", agentId, agentId)
		return nil
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "PACKAGE\tVERSION\tECOSYSTEM")
	for _, installed := range packages {
		ecosystem := installed.Ecosystem
		if ecosystem == "" {
			ecosystem = "(unmapped)"
		}
		fmt.Fprintf(writer, "%s\t%s\t%s\n", installed.Package, installed.Version, ecosystem)
	}
	writer.Flush()

	fmt.Printf("\n%d package(s)\n", len(packages))
	return nil
}

// cmdVulnerabilities prints the advisories matching the fleet's inventory.
//
// It leads with the coverage line, always, and that is deliberate: an empty list
// means one of three different things - lookup not configured, no inventory
// collected, or a fleet with nothing known against it - and only the last is good
// news. A command that printed nothing for all three would be worse than one that
// refused to run.
// Coverage comes before findings: an answer over nine of a thousand hosts is
// not a statement about the fleet, and the reader has to see that first. The
// source is named, so a relayed verdict is never read as konfig's own. Each row
// carries the CVE beside the database's own id, because a CVE number is what an
// operator has in hand and a DSA is what the database calls it. With one
// advisory asked about, the hosts are the answer, so they are printed rather
// than counted.
func cmdVulnerabilities(args []string) error {

	fs := flag.NewFlagSet("vulnerabilities", flag.ExitOnError)
	o := bindCommon(fs)
	id := fs.String("id", "", "one advisory or CVE identifier")
	fs.Parse(args)

	path := "/vulnerabilities"
	if *id != "" {
		path += "?id=" + url.QueryEscape(*id)
	}

	data, err := o.do("GET", path, nil)
	if err != nil {
		return err
	}
	if o.output == "json" {
		printJSON(data)
		return nil
	}

	var report types.VulnerabilityReport
	if err := json.Unmarshal(data, &report); err != nil {
		return err
	}

	if !report.Enabled {
		fmt.Println("advisory lookup is not configured: no answer, which is not the same as no vulnerabilities.")
		fmt.Println("set KONFIG_ADVISORIES_ENABLED=true on the controlplane to turn it on.")
		fmt.Println("note that doing so sends the fleet's package names and versions to the advisory service.")
		return nil
	}

	fmt.Printf("inventory: %d of %d host(s) have reported one", report.InventoriedHosts, report.TotalHosts)
	if report.OldestCollected != "" {
		fmt.Printf(", oldest collected %s", report.OldestCollected)
	}
	fmt.Println()
	if report.Source != "" {
		fmt.Printf("advisories from: %s\n", report.Source)
	}
	if report.InventoriedHosts < report.TotalHosts {
		fmt.Printf("%d host(s) have no inventory and are not covered by what follows\n", report.TotalHosts-report.InventoriedHosts)
	}
	if report.Error != "" {
		fmt.Printf("lookup incomplete: %s\n", report.Error)
	}
	fmt.Println()

	if len(report.Vulnerabilities) == 0 {
		if *id != "" {
			fmt.Printf("no host's inventory matches %s\n", *id)
			return nil
		}
		fmt.Println("nothing known against the packages the reporting hosts hold.")
		return nil
	}

	writer := tabwriter.NewWriter(os.Stdout, 0, 0, 2, ' ', 0)
	fmt.Fprintln(writer, "ADVISORY\tSEVERITY\tPACKAGE\tVERSION\tHOSTS\tSUMMARY")
	for _, advisory := range report.Vulnerabilities {
		identifier := advisory.Id
		if cve := firstCVE(advisory.Aliases); cve != "" && cve != advisory.Id {
			identifier += " (" + cve + ")"
		}
		fmt.Fprintf(writer, "%s\t%s\t%s\t%s\t%d\t%s\n",
			identifier, orDash(advisory.Severity), advisory.Package, advisory.Version,
			len(advisory.Agents), truncate(advisory.Summary, 60))
	}
	writer.Flush()

	if *id != "" {
		fmt.Println()
		for _, advisory := range report.Vulnerabilities {
			fmt.Printf("%s affects: %s\n", advisory.Id, strings.Join(advisory.Agents, " "))
		}
	}

	return nil
}

// firstCVE picks the CVE number out of an advisory's aliases.
func firstCVE(aliases []string) string {
	for _, alias := range aliases {
		if strings.HasPrefix(strings.ToUpper(alias), "CVE-") {
			return alias
		}
	}
	return ""
}

func orDash(value string) string {
	if value == "" {
		return "-"
	}
	return value
}

// truncate keeps a summary on one line. The full text is in `-o json`, which is
// what a script reads anyway.
func truncate(value string, limit int) string {
	value = strings.ReplaceAll(strings.TrimSpace(value), "\n", " ")
	if len(value) <= limit {
		return value
	}
	return value[:limit-1] + "…"
}
