package storage

import (
	"fmt"
	"sync"
	"time"

	"github.com/kontrolplane/konfig/pkg/types"
)

type Storage struct {
	agents map[string]*types.Agent
	tasks  map[string]*types.Task
	mu     sync.RWMutex
}

func NewStorage() *Storage {
	return &Storage{
		agents: make(map[string]*types.Agent),
		tasks:  make(map[string]*types.Task),
	}
}

func (s *Storage) CreateAgent(agent *types.Agent) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.agents[agent.ID] = agent
	return nil
}

func (s *Storage) GetAgent(id string) (*types.Agent, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	agent, exists := s.agents[id]
	if !exists {
		return nil, fmt.Errorf("agent not found")
	}
	return agent, nil
}

func (s *Storage) UpdateAgentStatus(id string, status types.AgentStatus) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if agent, exists := s.agents[id]; exists {
		agent.Status = status
		agent.LastSeen = time.Now()
		return nil
	}
	return fmt.Errorf("agent not found")
}

func (s *Storage) ListAgents() []*types.Agent {
	s.mu.RLock()
	defer s.mu.RUnlock()
	agents := make([]*types.Agent, 0, len(s.agents))
	for _, agent := range s.agents {
		agents = append(agents, agent)
	}
	return agents
}

func (s *Storage) CreateTask(task *types.Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tasks[task.ID] = task
	return nil
}

func (s *Storage) UpdateTask(task *types.Task) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.tasks[task.ID] = task
	return nil
}

func (s *Storage) GetTask(id string) (*types.Task, error) {
	s.mu.RLock()
	defer s.mu.RUnlock()
	task, exists := s.tasks[id]
	if !exists {
		return nil, fmt.Errorf("task not found")
	}
	return task, nil
}
