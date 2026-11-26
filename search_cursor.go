package main

import (
	"errors"
	"strings"
	"sync"
)

const searchHandlePrefix = "pg_"

// A bounded process-local cache keeps long REST cursors out of tool arguments.
// The result also includes the original cursor for resuming across processes.
type searchCursors struct {
	mu      sync.Mutex
	entries map[string]savedCursor
	order   [1024]string
	next    int
}

type savedCursor struct{ connectionID, raw string }

func (s *searchCursors) remember(connectionID, raw string) string {
	handle := searchHandlePrefix + digest([]string{connectionID, raw})[:16]
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.entries == nil {
		s.entries = make(map[string]savedCursor)
	}
	if _, exists := s.entries[handle]; !exists {
		delete(s.entries, s.order[s.next])
		s.order[s.next] = handle
		s.next = (s.next + 1) % len(s.order)
		s.entries[handle] = savedCursor{connectionID, raw}
	}
	return handle
}

func (s *searchCursors) resolve(connectionID, supplied string) (string, error) {
	if !strings.HasPrefix(supplied, searchHandlePrefix) {
		return supplied, nil
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	c, ok := s.entries[supplied]
	if !ok || c.connectionID != connectionID {
		return "", errors.New("INVALID_CURSOR: copy nextCursor exactly, or use pagination.resumeCursor from the same page")
	}
	return c.raw, nil
}
