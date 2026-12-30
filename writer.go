package main

import (
	"context"
	"errors"
	"net"
	"net/rpc"
	"os"
	"sync"
	"time"
)

// Only API and worker containers mount the private socket directory.
// An interrupted response is ambiguous. Retry with the original key.
type Command struct {
	Req Request
	Key string
	At  time.Time
}
type BatchWriter struct{}
type WriteResult struct{ Body, Problem string }

func (BatchWriter) Submit(c Command, out *WriteResult) error {
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	body, err := execute(ctx, c)
	if errors.Is(err, unavailable) {
		return err
	}
	if err != nil {
		out.Problem = err.Error()
	}
	out.Body = body
	return nil
}

func serveWriter(path string) error {
	if err := os.Remove(path); err != nil && !os.IsNotExist(err) {
		return err
	}
	l, err := net.Listen("unix", path)
	if err != nil {
		return err
	}
	server := rpc.NewServer()
	if err = server.Register(BatchWriter{}); err != nil {
		l.Close()
		return err
	}
	go server.Accept(l)
	return nil
}

var writerMu sync.Mutex
var writerClient *rpc.Client

func forward(ctx context.Context, path string, c Command) (string, error) {
	writerMu.Lock()
	if writerClient == nil {
		conn, err := net.DialTimeout("unix", path, 250*time.Millisecond)
		if err != nil {
			writerMu.Unlock()
			return execute(ctx, c)
		}
		writerClient = rpc.NewClient(conn)
	}
	client := writerClient
	writerMu.Unlock()
	var out WriteResult
	call := client.Go("BatchWriter.Submit", c, &out, nil)
	select {
	case <-ctx.Done():
	case done := <-call.Done:
		if done.Error == nil {
			if out.Problem != "" {
				return "", errors.New(out.Problem)
			}
			return out.Body, nil
		}
	}
	writerMu.Lock()
	if writerClient == client {
		writerClient = nil
		client.Close()
	}
	writerMu.Unlock()
	return "", unavailable
}
