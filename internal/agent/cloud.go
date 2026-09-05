package agent

import (
	"context"
	"io"
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

// Cloud instance metadata, as facts.
//
// The fact worth having is not "this is a cloud host" - `virtual` already
// implies that - it is the *identity*: which region, which instance type, which
// instance id. Those are the axes a real config tree targets on ("the eu-west-1
// hosts", "the burstable instances that need a different sysctl") and konfig had
// no way to express them without an operator writing the answer into a facts file
// per host, by hand, which is the opposite of what a fact is for.
//
// Two rules shape the implementation, both because this is the one probe that
// touches the network. Detection is local first: the provider is decided from
// DMI, which is a file read, and the metadata service is only contacted on a host
// that has already identified itself. A bare-metal host or a laptop therefore
// makes no request at all, rather than waiting for a link-local address that will
// never answer. And the result is cached for the life of the process rather than
// for the fact TTL, because an instance's id, type and region cannot change
// without the instance being replaced, which restarts the agent.

const (
	// The link-local metadata address every major provider serves on.
	metadataHost = "169.254.169.254"
	// Short, and deliberately so: this address either answers immediately or is
	// not there. A host that has been misidentified must not hold up the
	// heartbeat's fact collection while it finds that out.
	metadataTimeout = 2 * time.Second
)

var (
	cloudOnce  sync.Once
	cloudCache map[string]string
)

// cloudFacts returns the instance's cloud identity, or nothing on a host that is
// not one. Probed once per process.
func cloudFacts() map[string]string {

	cloudOnce.Do(func() { cloudCache = probeCloud() })
	return cloudCache
}

// metadataClient is bounded at every layer, like the archive download and the
// controlplane's forge calls: a link-local address that accepts a connection and
// then says nothing is exactly the failure an overall timeout alone does not
// catch quickly enough.
var metadataClient = &http.Client{
	Timeout: metadataTimeout,
	Transport: &http.Transport{
		DialContext:           (&net.Dialer{Timeout: metadataTimeout}).DialContext,
		ResponseHeaderTimeout: metadataTimeout,
		// The metadata service is link-local and plaintext by design; there is no
		// proxy that should ever stand in front of it, and inheriting one from the
		// environment would send the request somewhere else entirely.
		Proxy: nil,
	},
}

// probeCloud identifies the provider locally, then asks it who this instance is.
func probeCloud() map[string]string {

	switch detectCloudProvider() {
	case "aws":
		return awsFacts()
	case "gcp":
		return gcpFacts()
	case "azure":
		return azureFacts()
	default:
		return map[string]string{}
	}
}

// detectCloudProvider reads the provider off DMI, which costs a file read and no
// network at all. Empty on a host that is not obviously in a cloud, which is the
// case that must stay free.
//
// Nitro instances report the vendor; older Xen ones only stamp the uuid.
// Microsoft Corporation is also Hyper-V on-premises, so the asset tag is
// what separates an Azure instance from a hypervisor guest in someone's
// rack. The constant is Azure's and is the documented way to tell.
func detectCloudProvider() string {

	vendor := readFirstLine("/sys/class/dmi/id/sys_vendor")
	product := readFirstLine("/sys/class/dmi/id/product_name")
	uuid := readFirstLine("/sys/class/dmi/id/product_uuid")

	switch {
	case strings.Contains(vendor, "Amazon EC2"),
		strings.HasPrefix(strings.ToLower(uuid), "ec2"):
		return "aws"

	case strings.Contains(vendor, "Google"), strings.Contains(product, "Google Compute Engine"):
		return "gcp"

	case strings.Contains(vendor, "Microsoft Corporation") &&
		readFirstLine("/sys/class/dmi/id/chassis_asset_tag") == "7783-7084-3265-9085-8269-3286-77":
		return "azure"

	default:
		return ""
	}
}

// awsFacts reads the instance identity from EC2's metadata service, preferring
// IMDSv2. An instance configured to require v2 refuses an unauthenticated read
// outright, so the token comes first and v1 is the fallback rather than the
// other way round.
//
// Older instances serve no placement/region; the zone is the region plus a
// letter, so deriving it is better than leaving the fact most selectors
// want missing.
func awsFacts() map[string]string {

	facts := map[string]string{"cloud": "aws"}

	headers := map[string]string{}
	if token := imdsToken(); token != "" {
		headers["X-aws-ec2-metadata-token"] = token
	}

	base := "http://" + metadataHost + "/latest/meta-data/"
	for fact, path := range map[string]string{
		"instance_id":       "instance-id",
		"instance_type":     "instance-type",
		"availability_zone": "placement/availability-zone",
		"region":            "placement/region",
	} {
		if value := metadataGet(base+path, headers); value != "" {
			facts[fact] = value
		}
	}

	if facts["region"] == "" && facts["availability_zone"] != "" {
		zone := facts["availability_zone"]
		facts["region"] = strings.TrimRight(zone, "abcdefghijklmnopqrstuvwxyz")
	}

	return facts
}

// imdsToken fetches an IMDSv2 session token. Empty when the instance does not
// offer v2, in which case the reads fall back to v1.
func imdsToken() string {

	ctx, cancel := context.WithTimeout(context.Background(), metadataTimeout)
	defer cancel()

	request, err := http.NewRequestWithContext(ctx, http.MethodPut, "http://"+metadataHost+"/latest/api/token", nil)
	if err != nil {
		return ""
	}
	request.Header.Set("X-aws-ec2-metadata-token-ttl-seconds", "60")

	response, err := metadataClient.Do(request)
	if err != nil {
		return ""
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return ""
	}

	body, err := io.ReadAll(io.LimitReader(response.Body, 4096))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(body))
}

// gcpFacts reads the instance identity from GCE's metadata service.
//
// GCE returns these as full resource paths
// ("projects/1234/machineTypes/e2-medium"); the last segment is the name an
// operator would write in a selector. A GCE zone is the region plus a
// trailing "-<letter>".
func gcpFacts() map[string]string {

	facts := map[string]string{"cloud": "gcp"}
	headers := map[string]string{"Metadata-Flavor": "Google"}
	base := "http://" + metadataHost + "/computeMetadata/v1/instance/"

	if id := metadataGet(base+"id", headers); id != "" {
		facts["instance_id"] = id
	}
	if machine := metadataGet(base+"machine-type", headers); machine != "" {
		facts["instance_type"] = lastSegment(machine)
	}
	if zone := metadataGet(base+"zone", headers); zone != "" {
		zone = lastSegment(zone)
		facts["availability_zone"] = zone
		if index := strings.LastIndex(zone, "-"); index > 0 {
			facts["region"] = zone[:index]
		}
	}

	return facts
}

// azureFacts reads the instance identity from Azure's instance metadata service.
//
// Azure's IMDS requires an api-version and returns JSON unless asked for
// text.
func azureFacts() map[string]string {

	facts := map[string]string{"cloud": "azure"}
	headers := map[string]string{"Metadata": "true"}
	base := "http://" + metadataHost + "/metadata/instance/compute/"
	query := "?api-version=2021-02-01&format=text"

	for fact, path := range map[string]string{
		"instance_id":   "vmId",
		"instance_type": "vmSize",
		"region":        "location",
		"zone":          "zone",
	} {
		if value := metadataGet(base+path+query, headers); value != "" {
			facts[fact] = value
		}
	}

	return facts
}

// metadataGet performs one bounded metadata read, returning empty on any
// failure: a fact konfig could not read is a fact it does not report, never a
// guess.
//
// Bounded: a metadata value is a short string, and this reads from an
// address the agent did not choose.
func metadataGet(url string, headers map[string]string) string {

	ctx, cancel := context.WithTimeout(context.Background(), metadataTimeout)
	defer cancel()

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, url, nil)
	if err != nil {
		return ""
	}
	for key, value := range headers {
		request.Header.Set(key, value)
	}

	response, err := metadataClient.Do(request)
	if err != nil {
		return ""
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return ""
	}

	body, err := io.ReadAll(io.LimitReader(response.Body, 4096))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(body))
}

// lastSegment returns what follows the final slash, which is how GCE's
// resource-path values are read.
func lastSegment(value string) string {

	if index := strings.LastIndex(value, "/"); index >= 0 {
		return value[index+1:]
	}
	return value
}
