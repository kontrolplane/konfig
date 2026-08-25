package agent

import (
	"encoding/json"
	"fmt"
	"net"
	"os"
	"strconv"
	"strings"
	"syscall"
	"time"
)

// Structured queries: functions that answer a question rather than take an
// action.
//
// All six fleet functions were actions - ping, command, package, service, file,
// converge - so "how full is /var across the fleet" meant `command 'df -h'` and
// a thousand lines of text to eyeball. The answer has to be **data**, or an
// operator is back to grep either way, which is why this waited on the task
// carrying a structured field at all (phase 13's `report`).
//
// Deliberately small. Each of these reuses something the agent already does for
// facts or beacons, and each returns a shape worth grouping by - which is the
// half that makes a fleet-wide query readable. A query that returns free text
// is a `command` with extra steps.

// queryResult is what a query task returns: the kind asked for, and its data.
// Shaped as a list of rows so grouping is uniform across kinds - one disk per
// mount point, one interface per NIC, one row for a host-wide answer.
type queryResult struct {
	Query string              `json:"query"`
	Rows  []map[string]string `json:"rows"`
}

// runQuery answers one structured query. Values are strings throughout: they are
// grouped, filtered and printed, never arithmetic'd, and a uniform type is what
// lets one grouping implementation serve every kind.
func runQuery(payload map[string]interface{}) (string, *queryResult, error) {

	kind, _ := payload["query"].(string)
	if kind == "" {
		return "", nil, fmt.Errorf("query task is missing a query kind")
	}

	var rows []map[string]string
	var err error

	switch kind {
	case "disk":
		rows, err = queryDisk(stringField(payload, "path"))
	case "memory":
		rows, err = queryMemory()
	case "load":
		rows, err = queryLoad()
	case "uptime":
		rows, err = queryUptime()
	case "interfaces":
		rows, err = queryInterfaces()
	case "packages":
		// The one query whose rows are per-*package* rather than per-host, which is
		// what makes "which hosts have openssl 3.0.2" and advisory matching
		// answerable at all. See inventory.go for why it is a query and not a fact.
		rows, err = queryPackages()
	default:
		return "", nil, fmt.Errorf("unknown query %q (disk, memory, load, uptime, interfaces, packages)", kind)
	}
	if err != nil {
		return "", nil, err
	}

	result := &queryResult{Query: kind, Rows: rows}

	// The flat text stays readable on its own, for `konfig jobs` and anything
	// still reading prose; the structure is what the aggregation uses.
	lines := make([]string, 0, len(rows))
	for _, row := range rows {
		parts := make([]string, 0, len(row))
		for _, key := range sortedRowKeys(row) {
			parts = append(parts, key+"="+row[key])
		}
		lines = append(lines, strings.Join(parts, " "))
	}
	return strings.Join(lines, "\n"), result, nil
}

// sortedRowKeys orders a row's columns so two agents' output lines up.
func sortedRowKeys(row map[string]string) []string {
	keys := make([]string, 0, len(row))
	for key := range row {
		keys = append(keys, key)
	}
	// Small maps; insertion sort keeps this dependency-free and obvious.
	for i := 1; i < len(keys); i++ {
		for j := i; j > 0 && keys[j] < keys[j-1]; j-- {
			keys[j], keys[j-1] = keys[j-1], keys[j]
		}
	}
	return keys
}

// queryDisk reports usage for one mount point, or for the root when none is
// named. Reuses the same statfs the disk beacon watches with.
func queryDisk(path string) ([]map[string]string, error) {

	if path == "" {
		path = "/"
	}

	var stat syscall.Statfs_t
	if err := syscall.Statfs(path, &stat); err != nil {
		return nil, fmt.Errorf("reading %s: %w", path, err)
	}
	if stat.Blocks == 0 {
		return nil, fmt.Errorf("%s reports no blocks", path)
	}

	total := stat.Blocks * uint64(stat.Bsize)
	free := stat.Bfree * uint64(stat.Bsize)
	return []map[string]string{{
		"mount_point":  path,
		"used_percent": strconv.Itoa(int((stat.Blocks - stat.Bfree) * 100 / stat.Blocks)),
		"total":        humanizeKiB(int64(total / 1024)),
		"free":         humanizeKiB(int64(free / 1024)),
	}}, nil
}

func queryMemory() ([]map[string]string, error) {
	total := memoryTotal()
	if total == "" {
		return nil, fmt.Errorf("total memory is not readable on this host")
	}
	return []map[string]string{{"total": total}}, nil
}

// queryLoad reads /proc/loadavg. Absent on macOS, where a development agent
// runs, so it says so rather than reporting zero.
func queryLoad() ([]map[string]string, error) {

	data, err := os.ReadFile("/proc/loadavg")
	if err != nil {
		return nil, fmt.Errorf("load average is not readable on this host: %w", err)
	}

	fields := strings.Fields(string(data))
	if len(fields) < 3 {
		return nil, fmt.Errorf("unreadable /proc/loadavg")
	}
	return []map[string]string{{"1m": fields[0], "5m": fields[1], "15m": fields[2]}}, nil
}

// queryUptime reports how long the host has been up, which is the query an
// operator reaches for after a rollout to find what did not come back.
func queryUptime() ([]map[string]string, error) {

	data, err := os.ReadFile("/proc/uptime")
	if err != nil {
		return nil, fmt.Errorf("uptime is not readable on this host: %w", err)
	}

	fields := strings.Fields(string(data))
	if len(fields) < 1 {
		return nil, fmt.Errorf("unreadable /proc/uptime")
	}
	seconds, err := strconv.ParseFloat(fields[0], 64)
	if err != nil {
		return nil, err
	}

	uptime := time.Duration(seconds) * time.Second
	return []map[string]string{{
		"seconds": strconv.FormatInt(int64(seconds), 10),
		"since":   time.Now().Add(-uptime).UTC().Format(time.RFC3339),
		"days":    strconv.Itoa(int(uptime.Hours() / 24)),
	}}, nil
}

// queryInterfaces lists the host's addresses. One row per address rather than
// per interface, so grouping by subnet is a group-by rather than a parse.
func queryInterfaces() ([]map[string]string, error) {

	interfaces, err := net.Interfaces()
	if err != nil {
		return nil, err
	}

	rows := []map[string]string{}
	for _, iface := range interfaces {
		if iface.Flags&net.FlagLoopback != 0 {
			continue
		}
		addresses, err := iface.Addrs()
		if err != nil {
			continue
		}
		for _, address := range addresses {
			prefix, ok := address.(*net.IPNet)
			if !ok || prefix.IP.To4() == nil {
				continue
			}
			ones, _ := prefix.Mask.Size()
			rows = append(rows, map[string]string{
				"interface": iface.Name,
				"address":   prefix.IP.String(),
				"prefix":    strconv.Itoa(ones),
				"up":        strconv.FormatBool(iface.Flags&net.FlagUp != 0),
			})
		}
	}
	return rows, nil
}

// encodeQuery marshals a result for the task's structured field.
func encodeQuery(result *queryResult) json.RawMessage {
	if result == nil {
		return nil
	}
	encoded, err := json.Marshal(result)
	if err != nil {
		return nil
	}
	return encoded
}
