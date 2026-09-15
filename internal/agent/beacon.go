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

	// pending is the observation waiting to be confirmed, and confirmations is
	// how many consecutive polls have agreed with it.
	//
	// Edge triggering alone is not enough. A crash-looping service alternates
	// between up and down on successive polls, and each transition is a genuine
	// edge - so the beacon emitted service_down every other poll, the reactor
	// cooldown (5s) is shorter than the poll interval (10s) and so never engaged,
	// and the host converged roughly six times an hour forever, writing a job
	// row, a task row and an audit row each time. Requiring two consecutive
	// agreeing observations turns a flap into silence while leaving a real
	// transition one poll later than it was.
	pending       beaconObservation
	pendingKnown  bool
	confirmations int
}

// confirmationsRequired is how many consecutive polls must agree before a
// transition is emitted.
//
// Two: enough that a single-poll flap or a one-off probe failure is absorbed,
// few enough that a real change is detected within one extra interval. Anything
// higher trades detection latency for a robustness the poll interval already
// bounds.
const confirmationsRequired = 2

// beaconObservation is the current reading for a beacon, separated from the
// transition logic so the edge-triggering can be tested without touching the
// filesystem or service manager.
type beaconObservation struct {
	fileSig   string
	serviceUp bool
	diskUsed  int
	// unreadable marks an observation the host could not answer, as distinct from
	// one it answered negatively.
	//
	// serviceIsRunning returned a bare false for "the service is down" and for
	// "the probe timed out", so a thirty-second systemctl under load was
	// indistinguishable from a crash and emitted service_down - converging a host
	// that was merely busy, which is the worst moment to add work to it.
	unreadable bool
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

	// An observation the host could not give is not an observation. Holding the
	// stored state rather than recording a negative is what stops a slow probe
	// manufacturing a service_down on a host that is only busy.
	if observation.unreadable {
		state.pendingKnown = false
		state.confirmations = 0
		return "", nil
	}

	// A baseline, then confirmation. The first observation of a beacon only takes
	// a baseline, so an agent restart does not flood events for conditions that
	// were already true; after that a change has to hold for
	// confirmationsRequired consecutive polls before it is believed.
	if !state.known {
		state.known = true
		state.adopt(beacon, observation)
		return "", nil
	}

	if !state.matches(beacon, observation) {
		// Something moved, or moved back. Either way this is a fresh candidate.
		if !state.pendingKnown || !sameObservation(beacon, state.pending, observation) {
			state.pending, state.pendingKnown, state.confirmations = observation, true, 1
		} else {
			state.confirmations++
		}
		if state.confirmations < confirmationsRequired {
			return "", nil
		}
	} else {
		// Back to what is already recorded: whatever was pending never settled.
		state.pendingKnown, state.confirmations = false, 0
		return "", nil
	}

	state.pendingKnown, state.confirmations = false, 0

	switch beacon.Type {
	case "file":
		state.adopt(beacon, observation)
		return "file_changed", map[string]interface{}{"path": beacon.Path}

	case "service":
		state.adopt(beacon, observation)
		if observation.serviceUp {
			return "service_up", map[string]interface{}{"service": beacon.Service}
		}
		return "service_down", map[string]interface{}{"service": beacon.Service}

	case "disk":
		rising := !state.diskHigh
		state.adopt(beacon, observation)
		// Only the rising edge is an event - there is no disk_ok in the
		// catalogue - but the falling edge still has to be recorded, or usage
		// oscillating around the threshold never re-arms and re-fires on every
		// crossing. The low-water mark is what makes that oscillation quiet:
		// 89/91 around a threshold of 90 is ordinary with logrotate running, and
		// it used to emit disk_high every time it crossed.
		if rising {
			return "disk_high", map[string]interface{}{
				"mount_point": beacon.MountPoint, "used_percent": observation.diskUsed, "threshold": beacon.Threshold,
			}
		}
	}

	return "", nil
}

// diskRearmMargin is how far below the threshold usage must fall before a
// disk_high can fire again. Without hysteresis a filesystem hovering at the
// threshold re-fires on every crossing.
const diskRearmMargin = 5

// matches reports whether an observation agrees with the state already recorded.
func (state *beaconState) matches(beacon types.Beacon, observation beaconObservation) bool {

	switch beacon.Type {
	case "file":
		return observation.fileSig == state.fileSig
	case "service":
		return observation.serviceUp == state.serviceUp
	case "disk":
		return state.diskLevel(beacon, observation) == state.diskHigh
	}
	return true
}

// diskLevel applies the low-water mark: high once usage reaches the threshold,
// and not low again until it has fallen a margin below it.
func (state *beaconState) diskLevel(beacon types.Beacon, observation beaconObservation) bool {

	if state.diskHigh {
		return observation.diskUsed > beacon.Threshold-diskRearmMargin
	}
	return observation.diskUsed >= beacon.Threshold
}

// adopt records an observation as the new state.
func (state *beaconState) adopt(beacon types.Beacon, observation beaconObservation) {

	switch beacon.Type {
	case "file":
		state.fileSig = observation.fileSig
	case "service":
		state.serviceUp = observation.serviceUp
	case "disk":
		state.diskHigh = state.diskLevel(beacon, observation)
	}
}

// sameObservation reports whether two observations say the same thing about the
// one field this beacon watches.
func sameObservation(beacon types.Beacon, a, b beaconObservation) bool {

	switch beacon.Type {
	case "file":
		return a.fileSig == b.fileSig
	case "service":
		return a.serviceUp == b.serviceUp
	case "disk":
		return a.diskUsed == b.diskUsed
	}
	return true
}

// observeBeacon reads the current value for a beacon (the IO half of a poll).
func observeBeacon(beacon types.Beacon) beaconObservation {
	switch beacon.Type {
	case "file":
		return beaconObservation{fileSig: fileSignature(beacon.Path)}
	case "service":
		up, known := serviceIsRunning(beacon.Service)
		return beaconObservation{serviceUp: up, unreadable: !known}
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

// serviceIsRunning reports whether the named service is running, and whether
// that could be established at all.
//
// The second return is the difference between "down" and "we could not tell",
// which used to be the same bare false - so a host with no init system, or one
// whose systemd was too busy to answer inside the probe deadline, looked exactly
// like a crashed service and got converged for it.
func serviceIsRunning(name string) (up bool, known bool) {

	manager, err := detectServiceManager()
	if err != nil {
		return false, false
	}
	if manager == serviceManagerSystemd {
		return convergeUnits.running(name)
	}
	return manager.serviceRunning(name), true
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
