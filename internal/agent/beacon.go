package agent

import (
	"fmt"
	"log/slog"
	"os"
	"sync"
	"syscall"
	"time"

	"github.com/kontrolplane/konfig/pkg/messagebus"
	"github.com/kontrolplane/konfig/pkg/types"
)

const (
	// beaconTick is the base poll resolution. It must be finer than the smallest
	// beacon interval: were it equal, ticker jitter could leave elapsed just under
	// the interval, skip the poll, and double the effective latency to the next
	// tick. A beacon still fires no faster than its own interval.
	beaconTick            = 250 * time.Millisecond
	defaultBeaconInterval = 10 * time.Second
)

// activeBeacons is the process-wide beacon manager, configured by each state
// run (mirrors activeFileSource). Nil in unit tests.
var activeBeacons *beaconManager

// beaconState is a beacon's last observation, so the manager can emit only on a
// change (edge-triggered) rather than every poll while a condition holds.
type beaconState struct {
	known       bool
	lastChecked time.Time
	fileSig     string
	serviceUp   bool
	diskHigh    bool
}

// beaconObservation is the current reading for a beacon, separated from the
// transition logic so the edge-triggering can be tested without touching the
// filesystem or service manager.
type beaconObservation struct {
	fileSig   string
	serviceUp bool
	diskUsed  int
}

// beaconManager polls the agent's configured beacons and publishes a beacon
// event to the controlplane whenever one transitions.
type beaconManager struct {
	messageBus *messagebus.MessageBus
	agentId    string
	token      func() string

	mu      sync.Mutex
	beacons []types.Beacon
	state   map[string]*beaconState
}

func newBeaconManager(messageBus *messagebus.MessageBus, agentId string, token func() string) *beaconManager {
	return &beaconManager{
		messageBus: messageBus,
		agentId:    agentId,
		token:      token,
		state:      map[string]*beaconState{},
	}
}

// configure replaces the watched beacons, preserving the observed state of any
// beacon whose name survives so a steady beacon does not re-baseline (and go
// quiet for a cycle) every time the desired state is re-dispatched.
func (b *beaconManager) configure(beacons []types.Beacon) {
	b.mu.Lock()
	defer b.mu.Unlock()

	kept := make(map[string]*beaconState, len(beacons))
	for _, beacon := range beacons {
		if existing, ok := b.state[beacon.Name]; ok {
			kept[beacon.Name] = existing
		} else {
			kept[beacon.Name] = &beaconState{}
		}
	}
	b.beacons = beacons
	b.state = kept
}

// start emits a one-shot boot beacon, then polls forever at the base tick.
func (b *beaconManager) start() {
	b.emit("agent_booted", "", nil)

	ticker := time.NewTicker(beaconTick)
	defer ticker.Stop()
	for now := range ticker.C {
		b.poll(now)
	}
}

// poll evaluates every beacon that is due and publishes an event for each that
// transitioned. Observations are read under the lock (beacon counts are small
// and reconfigure is infrequent); events are published after releasing it so a
// slow NATS publish never blocks a reconfigure.
func (b *beaconManager) poll(now time.Time) {

	type pending struct {
		event  string
		beacon string
		data   map[string]interface{}
	}
	var emits []pending

	// Which beacons are due is decided under the lock; observing them is not.
	//
	// observeBeacon shells out - `systemctl is-active` for a service beacon,
	// through a PATH walk to find the manager - and that ran with b.mu held. A
	// wedged systemd therefore blocked configure() for up to the thirty-second
	// probe timeout, and configure() is called by every converge, on the message
	// dispatch goroutine. The comment justifying the held lock reasoned about a
	// slow publish and moved those outside it; the exec is the slow part.
	//
	// Marking lastChecked before releasing is what keeps this correct: poll runs
	// on a 250ms ticker, so a beacon still being observed must not be picked up
	// again by the next tick.
	type due struct {
		beacon types.Beacon
		state  *beaconState
	}
	var ready []due

	b.mu.Lock()
	for _, beacon := range b.beacons {
		state := b.state[beacon.Name]
		if state == nil {
			state = &beaconState{}
			b.state[beacon.Name] = state
		}

		interval := defaultBeaconInterval
		if beacon.Interval > 0 {
			interval = time.Duration(beacon.Interval) * time.Second
		}
		if state.known && now.Sub(state.lastChecked) < interval {
			continue
		}
		state.lastChecked = now

		ready = append(ready, due{beacon: beacon, state: state})
	}
	b.mu.Unlock()

	for _, item := range ready {
		observation := observeBeacon(item.beacon)

		b.mu.Lock()
		event, data := item.state.transition(item.beacon, observation)
		b.mu.Unlock()

		if event != "" {
			emits = append(emits, pending{event, item.beacon.Name, data})
		}
	}

	for _, e := range emits {
		b.emit(e.event, e.beacon, e.data)
	}
}

// transition compares a fresh observation against the last one, updates the
// stored state, and returns the event to emit (empty when nothing changed). The
// first observation of a beacon only takes a baseline, so an agent restart does
// not flood events for conditions that were already true.
func (state *beaconState) transition(beacon types.Beacon, observation beaconObservation) (string, map[string]interface{}) {

	first := !state.known
	state.known = true

	switch beacon.Type {
	case "file":
		previous := state.fileSig
		state.fileSig = observation.fileSig
		if !first && observation.fileSig != previous {
			return "file_changed", map[string]interface{}{"path": beacon.Path}
		}

	case "service":
		previous := state.serviceUp
		state.serviceUp = observation.serviceUp
		if !first && observation.serviceUp != previous {
			if observation.serviceUp {
				return "service_up", map[string]interface{}{"service": beacon.Service}
			}
			return "service_down", map[string]interface{}{"service": beacon.Service}
		}

	case "disk":
		previous := state.diskHigh
		high := observation.diskUsed >= beacon.Threshold
		state.diskHigh = high
		if !first && high && !previous {
			return "disk_high", map[string]interface{}{
				"mount_point": beacon.MountPoint, "used_percent": observation.diskUsed, "threshold": beacon.Threshold,
			}
		}
	}

	return "", nil
}

// observeBeacon reads the current value for a beacon (the IO half of a poll).
func observeBeacon(beacon types.Beacon) beaconObservation {
	switch beacon.Type {
	case "file":
		return beaconObservation{fileSig: fileSignature(beacon.Path)}
	case "service":
		return beaconObservation{serviceUp: serviceIsRunning(beacon.Service)}
	case "disk":
		return beaconObservation{diskUsed: diskUsedPercent(beacon.MountPoint)}
	}
	return beaconObservation{}
}

// fileSignature is a cheap change signature for a path: size and modification
// time, or "absent" when it does not exist (so appearing/vanishing is a change).
func fileSignature(path string) string {
	info, err := os.Stat(path)
	if err != nil {
		return "absent"
	}
	return fmt.Sprintf("%d:%d", info.Size(), info.ModTime().UnixNano())
}

// serviceIsRunning reports whether the named service is currently running.
func serviceIsRunning(name string) bool {
	manager, err := detectServiceManager()
	if err != nil {
		return false
	}
	return manager.serviceRunning(name)
}

// diskUsedPercent returns the percent of the filesystem at mountpoint that is
// used, or 0 when it cannot be read.
func diskUsedPercent(mountpoint string) int {
	var stat syscall.Statfs_t
	if err := syscall.Statfs(mountpoint, &stat); err != nil || stat.Blocks == 0 {
		return 0
	}
	used := stat.Blocks - stat.Bfree
	return int(used * 100 / stat.Blocks)
}

// emit publishes a beacon event to the controlplane, which authorises it by the
// agent token and republishes it on the org's events subject. beacon is the
// configured beacon's name (empty for the automatic boot beacon).
func (b *beaconManager) emit(event, beacon string, data map[string]interface{}) {
	if b.messageBus == nil {
		return
	}
	if data == nil {
		data = map[string]interface{}{}
	}
	message := &types.Message{
		Type:    types.MessageTypeEvent,
		AgentId: b.agentId,
		Payload: types.MustPayload(map[string]interface{}{
			"token":  b.token(),
			"event":  event,
			"beacon": beacon,
			"data":   data,
		}),
		Timestamp: time.Now(),
	}
	if err := b.messageBus.PublishToControlplane(message); err != nil {
		slog.Error("publishing beacon event failed", slog.String("event", event), slog.Any("error", err))
	}
}
