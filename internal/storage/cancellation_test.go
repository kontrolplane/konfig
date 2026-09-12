package storage

import (
	"context"
	"database/sql"
	"errors"
	"os"
	"testing"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"

	_ "github.com/jackc/pgx/v5/stdlib"
)

// What the contexts are for.
//
// Every query in this package and in pkg/queries used to be db.Exec or db.Query,
// which is the context variant with context.Background() baked in: nothing could
// ever cancel one. A client that hung up, a background loop the shutdown had
// already stopped - the query carried on regardless, holding a pool connection
// until it finished on its own. With a pool of twenty-five and a fleet-sized
// listing that is how one slow query becomes a controlplane that cannot answer.
//
// So this is the guarantee, not the plumbing: a caller that goes away takes its
// query with it, promptly, while the query is still running. A blocked UPDATE is
// the honest way to hold one in flight - it is exactly the shape the pool cannot
// afford - and it is left blocked for far longer than the test is willing to
// wait, so returning early can only be the cancellation.
func TestACancelledContextEndsAQueryThatIsStillRunning(t *testing.T) {

	url := os.Getenv("KONFIG_TEST_DATABASE_URL")
	if url == "" {
		t.Skip("set KONFIG_TEST_DATABASE_URL to run the postgres cancellation test")
	}

	db, err := sql.Open("pgx", url)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { db.Close() })

	if err := Migrate(db); err != nil {
		t.Fatalf("migrating: %v", err)
	}

	store := &Postgres{db: db}

	agent := &types.Agent{
		Id:       "storage-cancellation-test",
		Name:     "storage-cancellation-test",
		Status:   types.AgentStatusOnline,
		LastSeen: time.Now(),
	}
	if err := store.CreateAgent(context.Background(), agent); err != nil {
		t.Fatalf("CreateAgent: %v", err)
	}
	t.Cleanup(func() {
		db.Exec(`DELETE FROM agents WHERE id = $1`, agent.Id)
	})

	// A second session holds the row, so the update below cannot proceed until
	// this transaction ends - and it does not end until the test is over.
	blocker, err := db.BeginTx(context.Background(), nil)
	if err != nil {
		t.Fatalf("beginning the blocking transaction: %v", err)
	}
	defer blocker.Rollback()
	if _, err := blocker.Exec(`SELECT id FROM agents WHERE id = $1 FOR UPDATE`, agent.Id); err != nil {
		t.Fatalf("locking the agent row: %v", err)
	}

	ctx, cancel := context.WithCancel(context.Background())

	returned := make(chan error, 1)
	go func() { returned <- store.UpdateAgentStatus(ctx, agent.Id, types.AgentStatusOffline) }()

	// It must still be waiting, or the lock is not doing its job and the rest of
	// the test proves nothing.
	select {
	case err := <-returned:
		t.Fatalf("the update returned while the row was locked (%v); the test cannot tell cancellation from completion", err)
	case <-time.After(250 * time.Millisecond):
	}

	cancel()

	select {
	case err := <-returned:
		if !errors.Is(err, context.Canceled) {
			t.Errorf("the cancelled update returned %v, want context.Canceled", err)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the cancelled update did not return; it is still holding a pool connection for a caller that has gone")
	}
}
