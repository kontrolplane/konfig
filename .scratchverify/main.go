package main

import (
	"fmt"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/nats-io/nats.go"
)

func main() {
	conn, err := nats.Connect("nats://controlplane:cp-secret@localhost:44223")
	if err != nil {
		panic(err)
	}
	defer conn.Close()
	js, err := conn.JetStream()
	if err != nil {
		panic(err)
	}
	_, err = js.AddStream(&nats.StreamConfig{
		Name: "EVENTS", Subjects: []string{"events.>"},
		Retention: nats.LimitsPolicy, Storage: nats.MemoryStorage,
		MaxMsgs: 10000, MaxAge: 24 * time.Hour,
	})
	fmt.Println("stream:", err)
	for _, e := range []*types.Event{
		{Id: "1", OrgId: "org-1", Category: "state", Name: "result", AgentId: "web-01",
			Data: map[string]interface{}{"status": "failed", "error": "boom", "result": "x"}},
		{Id: "2", OrgId: "org-2", Category: "agent", Name: "online", AgentId: "db-01"},
		{Id: "3", OrgId: "none", Category: "inventory", Name: "collected", AgentId: "web-01",
			Data: map[string]interface{}{"packages": 412}},
	} {
		e.Timestamp = time.Now()
		data, _ := jsonMarshal(e)
		if _, err := js.Publish(fmt.Sprintf("events.%s.%s.%s", e.OrgId, e.Category, e.Name), data); err != nil {
			panic(err)
		}
	}
	fmt.Println("published 3")
}
