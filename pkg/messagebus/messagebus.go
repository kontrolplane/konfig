package messagebus

import (
	"encoding/json"
	"fmt"
	"log"

	"github.com/kontrolplane/konfig/pkg/types"
	"github.com/nats-io/nats.go"
)

type MessageBus struct {
	conn *nats.Conn
}

func NewMessageBus(url string) (*MessageBus, error) {
	conn, err := nats.Connect(url)
	if err != nil {
		return nil, err
	}
	return &MessageBus{conn: conn}, nil
}

func (mb *MessageBus) PublishToAgent(agentID string, message *types.Message) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	subject := fmt.Sprintf("agent.%s", agentID)
	return mb.conn.Publish(subject, data)
}

func (mb *MessageBus) PublishToControlplane(message *types.Message) error {
	data, err := json.Marshal(message)
	if err != nil {
		return err
	}
	return mb.conn.Publish("controlplane", data)
}

func (mb *MessageBus) SubscribeAgent(agentID string, handler func(*types.Message)) error {
	subject := fmt.Sprintf("agent.%s", agentID)
	_, err := mb.conn.Subscribe(subject, func(msg *nats.Msg) {
		var message types.Message
		if err := json.Unmarshal(msg.Data, &message); err != nil {
			log.Printf("Error unmarshaling message: %v", err)
			return
		}
		handler(&message)
	})
	return err
}

func (mb *MessageBus) SubscribeControlplane(handler func(*types.Message)) error {
	_, err := mb.conn.Subscribe("controlplane", func(msg *nats.Msg) {
		var message types.Message
		if err := json.Unmarshal(msg.Data, &message); err != nil {
			log.Printf("Error unmarshaling message: %v", err)
			return
		}
		handler(&message)
	})
	return err
}

func (mb *MessageBus) Close() {
	if mb.conn != nil {
		mb.conn.Close()
	}
}
